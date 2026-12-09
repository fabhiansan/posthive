import type { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import type { StorageAdapter } from "../storage.js";
import { CANVAS_PRIVATE_DIR } from "../canvasAssets.js";
import { DEFAULT_DESIGN_NAME, designName } from "../canvas.js";
import { prepareExtractedAsset } from "./assets.js";
import { buildImportArt, imageStoreFailed, type ImportArt } from "./art.js";
import { FigNativeError } from "./types.js";
import type { ConversionCounts, ConversionPlan, ExtractedAsset, ImportWarning, WarningSummary } from "./types.js";

const MAX_WARNING_ROWS = 200;

export interface PersistImportedDesignResult {
  designId: string;
  warnings: ImportWarning[];
  warningSummary: WarningSummary;
  counts: ConversionCounts;
  assets: { saved: number; failed: number };
  documentNodeCount: number;
  /** The deck's slide ids, in order. Empty for a single frame (a v1 document has no slide ids). */
  slideIds: string[];
}

/** The plan's summary already counts every plan warning (kept or omitted); add only the rows made after it, by their counts. */
function summarize(plan: WarningSummary, added: ImportWarning[], keptRows: number): WarningSummary & { total: number } {
  const countByCode = { ...plan.countByCode };
  for (const warning of added) countByCode[warning.code] = (countByCode[warning.code] ?? 0) + (warning.count ?? 1);
  const total = Object.values(countByCode).reduce((sum, n) => sum + n, 0);
  return { countByCode, omittedWarnings: plan.omittedWarnings + Math.max(0, keptRows - MAX_WARNING_ROWS), total };
}

async function rollback(created: Array<{ id: string; storageRef: string }>, storage: StorageAdapter): Promise<void> {
  if (created.length === 0) return;
  await prisma.designAsset.deleteMany({ where: { id: { in: created.map((row) => row.id) } } }).catch(() => undefined);
  await Promise.all(created.map((row) => storage.delete(row.storageRef).catch(() => undefined)));
}

/** One summary for all plans: the numbers add up, a code's counts add up. */
function mergePlans(plans: ConversionPlan[]): { summary: WarningSummary; counts: ConversionCounts } {
  if (plans.length === 1) return { summary: plans[0].warningSummary, counts: plans[0].counts };
  const countByCode: Record<string, number> = {};
  let omittedWarnings = 0;
  const counts = { ...plans[0].counts };
  for (const key of Object.keys(counts) as Array<keyof ConversionCounts>) counts[key] = 0;
  for (const plan of plans) {
    omittedWarnings += plan.warningSummary.omittedWarnings;
    for (const [code, n] of Object.entries(plan.warningSummary.countByCode)) countByCode[code] = (countByCode[code] ?? 0) + n;
    for (const key of Object.keys(counts) as Array<keyof ConversionCounts>) counts[key] += plan.counts[key] ?? 0;
  }
  return { summary: { countByCode, omittedWarnings }, counts };
}

/**
 * Persist the plans of one import: private image assets first (one shared set, an image used on two slides is stored once),
 * then ONE draft design: a v1 document for one plan, a carousel deck for two or more. There is no partial import: every
 * row and file made here is removed again if the final document or the design insert is refused.
 */
export async function persistImportedDesign(input: {
  workspaceId: string;
  userId: string;
  plans: ConversionPlan[];
  storage: StorageAdapter;
}): Promise<PersistImportedDesignResult> {
  const { plans } = input;
  if (plans.length === 0) throw new FigNativeError("FIG_CONVERT_FAILED", 422, "There is no frame to import.");
  const created: Array<{ id: string; storageRef: string }> = [];
  const assetIds = new Map<string, string>();
  const storeWarnings: ImportWarning[] = [];
  let failed = 0;

  const unique = new Map<string, ExtractedAsset>();
  for (const plan of plans) for (const asset of plan.assets) if (!unique.has(asset.hash)) unique.set(asset.hash, asset);

  for (const asset of unique.values()) {
    try {
      const prepared = await prepareExtractedAsset(asset);
      const storageRef = await input.storage.upload(prepared.png, "image/png", `${CANVAS_PRIVATE_DIR}/${input.workspaceId}`);
      try {
        const row = await prisma.designAsset.create({
          data: {
            workspaceId: input.workspaceId,
            storageRef,
            width: prepared.width,
            height: prepared.height,
            bytes: prepared.bytes,
            sourceFormat: prepared.sourceFormat,
            createdByUserId: input.userId,
          },
          select: { id: true },
        });
        created.push({ id: row.id, storageRef });
        assetIds.set(asset.hash, row.id);
      } catch (error) {
        await input.storage.delete(storageRef).catch(() => undefined);
        throw error;
      }
    } catch {
      failed++;
      storeWarnings.push(imageStoreFailed(asset.hash));
    }
  }

  let built: ImportArt;
  try {
    built = buildImportArt(plans, assetIds, storeWarnings);
  } catch (error) {
    await rollback(created, input.storage);
    throw error;
  }
  const { warnings, added, nodeCount, slideIds } = built;
  const stored = built.art as unknown as Prisma.InputJsonObject;

  const name = designName.safeParse(plans[0].frame.name.trim());
  let designId: string;
  try {
    const design = await prisma.design.create({
      data: {
        workspaceId: input.workspaceId,
        kind: "template",
        name: name.success ? name.data : DEFAULT_DESIGN_NAME,
        document: stored,
        createdByUserId: input.userId,
      },
      select: { id: true },
    });
    designId = design.id;
  } catch (error) {
    await rollback(created, input.storage);
    throw error;
  }

  const merged = mergePlans(plans);
  const { total, ...warningSummary } = summarize(merged.summary, added, warnings.length);
  return {
    designId,
    warnings: warnings.slice(0, MAX_WARNING_ROWS),
    warningSummary,
    counts: { ...merged.counts, convertedNodes: nodeCount, warningCount: total },
    assets: { saved: assetIds.size, failed },
    documentNodeCount: nodeCount,
    slideIds,
  };
}
