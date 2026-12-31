import type { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { lockDesign } from "../canvasLock.js";
import type { StorageAdapter } from "../storage.js";
import { CANVAS_PRIVATE_DIR } from "../canvasAssets.js";
import { DEFAULT_DESIGN_NAME, NOT_REVISION_BASE, designName } from "../canvas.js";
import { prepareExtractedAsset } from "./assets.js";
import { buildImportArt, imageStoreFailed, type ImportArt } from "./art.js";
import { FigNativeError } from "./types.js";
import type { ConversionCounts, ConversionPlan, ExtractedAsset, ImportWarning, WarningSummary } from "./types.js";

const MAX_WARNING_ROWS = 200;

export interface PersistImportedDesignResult {
  designId: string;
  /** 1 for a new design, the old version + 1 after a replace. */
  version: number;
  warnings: ImportWarning[];
  warningSummary: WarningSummary;
  counts: ConversionCounts;
  assets: { saved: number; failed: number };
  documentNodeCount: number;
  /** The deck's slide ids, in order. Empty for a single frame (a v1 document has no slide ids). */
  slideIds: string[];
  /** Content format from the selected frame count: one frame is single, two or more is carousel. */
  format: "single" | "carousel";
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
 * Replaces the document of one design, all behind the design's row lock (the lock attach and publish take): an unlinked draft
 * with no revision that this person imported, at exactly the version the caller saw. Throws before writing when any of it fails.
 */
async function replaceDesign(
  workspaceId: string,
  userId: string,
  target: { designId: string; version: number },
  document: Prisma.InputJsonObject,
  format: "single" | "carousel",
  record?: (tx: Prisma.TransactionClient, row: { designId: string; version: number }) => Promise<void>,
): Promise<{ designId: string; version: number }> {
  const conflict = () => new FigNativeError("VERSION_CONFLICT", 409, "This design was changed somewhere else.");
  return prisma.$transaction(async (tx) => {
    const notFound = () => new FigNativeError("DESIGN_NOT_FOUND", 404, "Design not found");
    if (!(await lockDesign(tx, target.designId, workspaceId))) throw notFound();
    const row = await tx.design.findFirst({
      where: { id: target.designId, workspaceId, kind: "template", ...NOT_REVISION_BASE }, // a Revision Studio base is not importable
      select: { version: true, createdByUserId: true, template: { select: { id: true } }, _count: { select: { revisions: true } } },
    });
    if (!row || row.createdByUserId !== userId) throw notFound();
    if (row.template) throw new FigNativeError("DESIGN_LINKED", 409, "This design is attached to a template, so it cannot be replaced by an import.");
    if (row._count.revisions > 0) throw new FigNativeError("DESIGN_PUBLISHED", 409, "This design has a published revision, so it cannot be replaced by an import.");
    if (row.version !== target.version) throw conflict();
    const { count } = await tx.design.updateMany({
      where: { id: target.designId, workspaceId, kind: "template", ...NOT_REVISION_BASE, version: target.version, createdByUserId: userId },
      data: { document, format, version: { increment: 1 } },
    });
    if (count !== 1) throw conflict();
    const saved = { designId: target.designId, version: target.version + 1 };
    await record?.(tx, saved); // a throw rolls the replace back
    return saved;
  });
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
  /** Replace the document of the design an earlier import made (its name stays) instead of creating one. */
  replace?: { designId: string; version: number };
  /**
   * Called inside the design's own transaction after the write (create or replace) with exactly what persist then returns; a
   * throw undoes the design write (and the assets are cleaned up). Used to store the idempotent result atomically.
   */
  record?: (tx: Prisma.TransactionClient, saved: PersistImportedDesignResult) => Promise<void>;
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

  // Everything the caller reports except the design's identity: known before the write, so `record` can store the full answer.
  const merged = mergePlans(plans);
  const { total, ...warningSummary } = summarize(merged.summary, added, warnings.length);
  const format = plans.length === 1 ? "single" : "carousel";
  const report = {
    warnings: warnings.slice(0, MAX_WARNING_ROWS),
    warningSummary,
    counts: { ...merged.counts, convertedNodes: nodeCount, warningCount: total },
    assets: { saved: assetIds.size, failed },
    documentNodeCount: nodeCount,
    slideIds,
    format,
  } as const;
  const { record: callerRecord } = input;
  const record = callerRecord && ((tx: Prisma.TransactionClient, row: { designId: string; version: number }) => callerRecord(tx, { ...row, ...report }));

  const name = designName.safeParse(plans[0].frame.name.trim());
  let designId: string;
  let version = 1;
  try {
    if (input.replace) {
      ({ designId, version } = await replaceDesign(input.workspaceId, input.userId, input.replace, stored, format, record));
    } else {
      const data = {
        workspaceId: input.workspaceId,
        kind: "template",
        name: name.success ? name.data : DEFAULT_DESIGN_NAME,
        document: stored,
        format,
        createdByUserId: input.userId,
      };
      const design = record
        ? await prisma.$transaction(async (tx) => {
            const row = await tx.design.create({ data, select: { id: true } });
            await record(tx, { designId: row.id, version: 1 });
            return row;
          })
        : await prisma.design.create({ data, select: { id: true } });
      designId = design.id;
    }
  } catch (error) {
    await rollback(created, input.storage);
    throw error;
  }

  return { designId, version, ...report };
}
