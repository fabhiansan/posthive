// A post's supporting assets (Generate Design, Step 3): the photos and files Marketing uploads for the AI and the designer.
// Stored in the post's content JSON under `supportingAssets`, in the order sent. They are NOT publish media: never in mediaUrls,
// canvasDesigns or the platform checks. The legacy `assetNotes` (a link or a note) is a different thing and is never parsed into this.
// There is deliberately no file-count rule. Pure: no database, no network.
import { createHash } from "node:crypto";
import { z } from "zod";
import { externalMediaUrl, isStoredUploadPath, toStoredUrl } from "./mediaUrl.js";

export const SUPPORTING_ASSET_MAX_BYTES = 10_000_000;
// A PDF is legacy: uploaded before the Studio Photos decision. It is still read and kept, never accepted as a new entry.
export const SUPPORTING_ASSET_TYPES = ["image/png", "image/jpeg", "application/pdf"] as const;
export const SUPPORTING_ASSET_UPLOAD_TYPES = ["image/png", "image/jpeg"] as const;

export interface SupportingAsset {
  url: string;
  name: string;
  size: number;
  type: (typeof SUPPORTING_ASSET_TYPES)[number];
}

const shape = {
  // the stored spelling, like mediaUrls: the API's own origin in front of /uploads/ is dropped so it can match the Upload row
  url: z.string().min(1).max(2048).transform((u) => toStoredUrl(u)),
  name: z.string().trim().min(1).max(255),
  size: z.number().int().min(0).max(SUPPORTING_ASSET_MAX_BYTES),
};
const asset = z.object({ ...shape, type: z.enum(SUPPORTING_ASSET_TYPES) }).strict();
const newAsset = z.object({ ...shape, type: z.enum(SUPPORTING_ASSET_UPLOAD_TYPES) }).strict();

/** `content.supportingAssets` in an edit: still parses a legacy PDF (a whole-list save resends it); `legacyPdfProblem` decides which PDFs may stay. */
export const supportingAssetsSchema = z.array(asset);
/** `content.supportingAssets` of a new post: PNG or JPG only. Whether each url is the caller's own upload is checked by attachUploads. */
export const newSupportingAssetsSchema = z.array(newAsset);

export const SUPPORTING_ASSET_PDF = { error: "Supporting assets accept PNG or JPG only. A PDF cannot be added or changed.", code: "SUPPORTING_ASSET_PDF" } as const;

/** Refusal for an edit that adds or changes a PDF: a sent PDF is fine only when the post already holds that exact entry. Null: nothing wrong. */
export function legacyPdfProblem(sent: readonly SupportingAsset[], stored: unknown): typeof SUPPORTING_ASSET_PDF | null {
  const legacy = readSupportingAssets(stored).filter((a) => a.type === "application/pdf");
  const kept = (a: SupportingAsset) => legacy.some((l) => l.url === a.url && l.name === a.name && l.size === a.size && l.type === a.type);
  return sent.some((a) => a.type === "application/pdf" && !kept(a)) ? SUPPORTING_ASSET_PDF : null;
}

/** What a stored value holds: the valid entries, in order. Anything malformed (or not an upload / http(s) address) is dropped; never throws. */
export function readSupportingAssets(raw: unknown): SupportingAsset[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const parsed = asset.safeParse(item);
    return parsed.success && (isStoredUploadPath(parsed.data.url) || externalMediaUrl(parsed.data.url) !== null) ? [parsed.data] : [];
  });
}

/**
 * The RAW stored list without the readable entries whose stored url is `url` (every duplicate, order kept). Entries it cannot read, a legacy
 * PDF of another url and any extra key are returned untouched, as the same objects. `removed`: how many it took out.
 */
export function withoutSupportingAsset(raw: unknown, url: string): { list: unknown[]; removed: number } {
  const stored = Array.isArray(raw) ? (raw as unknown[]) : [];
  const list = stored.filter((item) => readSupportingAssets([item])[0]?.url !== url);
  return { list, removed: stored.length - list.length };
}

/** A post's photos in the order sent: only PNG and JPG files stored by this app (a legacy PDF is never a photo; an external address is never fetched). */
export function eligiblePhotos(raw: unknown): SupportingAsset[] {
  return readSupportingAssets(raw).filter((a) => (a.type === "image/png" || a.type === "image/jpeg") && isStoredUploadPath(a.url));
}

/** A fingerprint of the ordered photo list (url, name, size, type): a candidate made from one list is stale once the list changes or is reordered. */
export function supportingAssetsVersion(photos: readonly SupportingAsset[]): string {
  return createHash("sha256").update(JSON.stringify(photos.map((a) => [a.url, a.name, a.size, a.type]))).digest("hex");
}
