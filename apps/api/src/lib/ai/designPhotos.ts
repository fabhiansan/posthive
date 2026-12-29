// Generate Design: the post's eligible photos as small images for the vision model. Read from storage (never fetched by address) and
// downscaled, so the request stays light and the original file is never sent.
import { MAX_IMAGE_PIXELS } from "../canvasImageBounds.js";
import type { SupportingAsset } from "../supportingAssets.js";
import type { StorageAdapter } from "../storage.js";
import type { PhotoInput } from "./generateDesign.js";

/** shortcut: only the first 10 photos are offered to the model (request size), raise it when a gateway's image limit is known. */
export const MAX_DESIGN_PHOTOS = 10;
const EDGE = 768;

/** The photos the model can see: unreadable or broken files are left out (the caller treats an empty list as "no eligible photos"). */
export async function loadDesignPhotos(storage: StorageAdapter, photos: readonly SupportingAsset[]): Promise<PhotoInput[]> {
  const sharp = (await import("sharp")).default;
  const out: PhotoInput[] = [];
  for (const photo of photos) {
    if (out.length >= MAX_DESIGN_PHOTOS) break;
    try {
      const small = await sharp(await storage.getBuffer(photo.url), { limitInputPixels: MAX_IMAGE_PIXELS })
        .rotate()
        .resize(EDGE, EDGE, { fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 72 })
        .toBuffer();
      out.push({ url: photo.url, name: photo.name, image: { mimeType: "image/jpeg", data: small.toString("base64"), name: photo.name } });
    } catch {
      /* missing or not an image: not offered */
    }
  }
  return out;
}
