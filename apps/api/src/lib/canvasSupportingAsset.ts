// Generate Design: a post's supporting PNG/JPG as ONE private Canvas asset per workspace, however often it is asked for. Shared by the
// bridge route (POST /canvas/posts/:id/supporting-assets/canvas-asset) and the AI route, so a photo is converted once and both hand out
// the same asset id. The caller has already checked who may use the post and that `url` is one of its supporting assets; this checks that
// the url is an upload the app accepted (never fetched by address) and never touches the original file.
import type { PrismaClient } from "@prisma/client";
import { AssetRejected, CANVAS_PRIVATE_DIR, processPhotoAsset } from "./canvasAssets.js";
import { isStoredUploadPath } from "./mediaUrl.js";
import type { StorageAdapter } from "./storage.js";

export interface SupportingCanvasAsset {
  id: string;
  width: number;
  height: number;
}

export type SupportingCanvasAssetResult =
  | { ok: true; asset: SupportingCanvasAsset; created: boolean }
  | { ok: false; reason: "unavailable" }
  | { ok: false; reason: "rejected"; message: string; cause: unknown };

const SELECT = { id: true, width: true, height: true } as const;
const errorCode = (err: unknown) => (err as { code?: string } | null)?.code;

/** `url` is the stored spelling (toStoredUrl). Throws only for a real failure (database, storage write); a missing or refused file is a result. */
export async function getOrCreateSupportingCanvasAsset(
  db: Pick<PrismaClient, "designAsset" | "upload">,
  storage: StorageAdapter,
  input: { workspaceId: string; userId: string; url: string },
): Promise<SupportingCanvasAssetResult> {
  const { workspaceId, userId, url } = input;
  if (!isStoredUploadPath(url) || !(await db.upload.findUnique({ where: { url }, select: { id: true } }))) return { ok: false, reason: "unavailable" };

  const existing = await db.designAsset.findFirst({ where: { workspaceId, sourceUploadUrl: url }, select: SELECT });
  if (existing) return { ok: true, asset: existing, created: false };

  let raw: Buffer;
  try {
    raw = await storage.getBuffer(url);
  } catch (err) {
    if (errorCode(err) === "ENOENT" || errorCode(err) === "EINVALIDKEY") return { ok: false, reason: "unavailable" };
    throw err;
  }
  let processed;
  try {
    processed = await processPhotoAsset(raw);
  } catch (err) {
    if (err instanceof AssetRejected) return { ok: false, reason: "rejected", message: err.message, cause: err.cause };
    throw err;
  }

  const storageRef = await storage.upload(processed.png, "image/png", `${CANVAS_PRIVATE_DIR}/${workspaceId}`);
  try {
    const row = await db.designAsset.create({
      data: { workspaceId, storageRef, width: processed.width, height: processed.height, bytes: processed.png.length, sourceFormat: processed.sourceFormat, sourceUploadUrl: url, createdByUserId: userId },
      select: SELECT,
    });
    return { ok: true, asset: row, created: true };
  } catch (err) {
    await storage.delete(storageRef).catch(() => {}); // no row points at the file, or another request's row won the race and has its own copy
    if (errorCode(err) === "P2002") {
      const winner = await db.designAsset.findFirst({ where: { workspaceId, sourceUploadUrl: url }, select: SELECT });
      if (winner) return { ok: true, asset: winner, created: false };
    }
    throw err;
  }
}
