import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { prepareExtractedAsset } from "./assets.js";
import type { ExtractedAsset } from "./types.js";

/** One prepared image of a live import session: the file is server-named inside the session folder, never built from a request value. */
export type PreviewAssets = Map<string, Promise<{ file: string; bytes: number } | null>>;

/**
 * Prepare one image once per session (the same prepare convert uses) and keep the PNG on disk, not in memory. The promise is
 * stored, so overlapping requests share one sharp run; a failure removes the entry so a later request may try again.
 */
export function ensurePreviewAsset(store: PreviewAssets, dir: string, asset: ExtractedAsset): Promise<boolean> {
  let entry = store.get(asset.hash);
  if (!entry) {
    const started: Promise<{ file: string; bytes: number } | null> = (async () => {
      const prepared = await prepareExtractedAsset(asset);
      const file = `${crypto.randomUUID()}.preview`;
      await fs.writeFile(path.join(dir, file), prepared.png, { mode: 0o600 });
      return { file, bytes: prepared.bytes };
    })().catch(() => {
      if (store.get(asset.hash) === started) store.delete(asset.hash);
      return null;
    });
    store.set(asset.hash, started);
    entry = started;
  }
  return entry.then((value) => value !== null);
}

/** The prepared PNG for a hash the session prepared; null for anything else (unknown hash, failed image, vanished file). */
export async function readPreviewAsset(store: PreviewAssets, dir: string, hash: string): Promise<Buffer | null> {
  const entry = await store.get(hash);
  if (!entry) return null;
  return fs.readFile(path.join(dir, entry.file)).catch(() => null);
}
