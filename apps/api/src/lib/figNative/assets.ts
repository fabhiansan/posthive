import fs from "node:fs/promises";
import { AssetRejected, MAX_ASSET_BYTES, processAsset } from "../canvasAssets.js";
import { MAX_IMAGE_PIXELS } from "../canvasImageBounds.js";
import { FigNativeError } from "./types.js";
import type { ExtractedAsset } from "./types.js";

export interface PreparedAsset {
  png: Buffer;
  width: number;
  height: number;
  bytes: number;
  sourceFormat: "png" | "svg";
}

/** Validate and normalise one image extracted from the archive. PNG passes through the existing asset path. */
export async function prepareExtractedAsset(asset: ExtractedAsset): Promise<PreparedAsset> {
  let raw: Buffer;
  try {
    raw = await fs.readFile(asset.tempPath);
  } catch {
    throw new FigNativeError("FIG_UNSUPPORTED", 422, "An image could not be read.");
  }
  if (raw.byteLength > MAX_ASSET_BYTES) throw new FigNativeError("FIG_UNSUPPORTED", 422, "An image is larger than 10 MB.");
  let buffer = raw;
  if (asset.format !== "png" && asset.format !== "svg" && asset.format !== "svg+xml") {
    try {
      const sharp = (await import("sharp")).default;
      buffer = await sharp(raw, { limitInputPixels: MAX_IMAGE_PIXELS }).png().toBuffer();
    } catch {
      throw new FigNativeError("FIG_UNSUPPORTED", 422, "An image could not be converted to PNG.");
    }
  }
  try {
    const processed = await processAsset(buffer);
    return {
      png: processed.png,
      width: processed.width,
      height: processed.height,
      bytes: processed.png.byteLength,
      sourceFormat: processed.sourceFormat,
    };
  } catch (error) {
    throw new FigNativeError("FIG_UNSUPPORTED", 422, error instanceof AssetRejected ? error.message : "An image could not be read.");
  }
}
