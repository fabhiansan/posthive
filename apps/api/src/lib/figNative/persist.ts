import type { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import type { StorageAdapter } from "../storage.js";
import { CANVAS_PRIVATE_DIR } from "../canvasAssets.js";
import { DEFAULT_DESIGN_NAME, canvasDocument, designName, firstIssue } from "../canvas.js";
import { prepareExtractedAsset } from "./assets.js";
import { finalizeImportDocument } from "./convert.js";
import { FigNativeError } from "./types.js";
import type { ConversionCounts, ConversionPlan, ImportWarning, WarningSummary } from "./types.js";

const MAX_WARNING_ROWS = 200;

export interface PersistImportedDesignResult {
  designId: string;
  warnings: ImportWarning[];
  warningSummary: WarningSummary;
  counts: ConversionCounts;
  assets: { saved: number; failed: number };
  documentNodeCount: number;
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

/**
 * Persist one conversion plan: private image assets first, then the draft design. There is no partial import:
 * every row and file made here is removed again if the final document or the design insert is refused.
 */
export async function persistImportedDesign(input: {
  workspaceId: string;
  userId: string;
  plan: ConversionPlan;
  storage: StorageAdapter;
}): Promise<PersistImportedDesignResult> {
  const created: Array<{ id: string; storageRef: string }> = [];
  const assetIds = new Map<string, string>();
  const storeWarnings: ImportWarning[] = [];
  let failed = 0;

  for (const asset of input.plan.assets) {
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
      storeWarnings.push({
        code: "image-store-failed",
        message: `Image ${asset.hash.slice(0, 8)} could not be stored and was left out.`,
      });
    }
  }

  let document: unknown;
  let warnings: ImportWarning[];
  try {
    const finalized = finalizeImportDocument(input.plan, assetIds);
    document = finalized.document;
    warnings = [...finalized.warnings, ...storeWarnings];
  } catch (error) {
    await rollback(created, input.storage);
    throw error;
  }

  const parsed = canvasDocument.safeParse(document);
  if (!parsed.success) {
    await rollback(created, input.storage);
    throw new FigNativeError("FIG_CONVERT_FAILED", 422, `The converted design is not valid: ${firstIssue(parsed.error).message}`);
  }

  const name = designName.safeParse(input.plan.frame.name.trim());
  let designId: string;
  try {
    const design = await prisma.design.create({
      data: {
        workspaceId: input.workspaceId,
        kind: "template",
        name: name.success ? name.data : DEFAULT_DESIGN_NAME,
        document: parsed.data as unknown as Prisma.InputJsonObject,
        createdByUserId: input.userId,
      },
      select: { id: true },
    });
    designId = design.id;
  } catch (error) {
    await rollback(created, input.storage);
    throw error;
  }

  const { total, ...warningSummary } = summarize(input.plan.warningSummary, warnings.slice(input.plan.warnings.length), warnings.length);
  return {
    designId,
    warnings: warnings.slice(0, MAX_WARNING_ROWS),
    warningSummary,
    counts: { ...input.plan.counts, convertedNodes: parsed.data.nodes.length, warningCount: total },
    assets: { saved: assetIds.size, failed },
    documentNodeCount: parsed.data.nodes.length,
  };
}
