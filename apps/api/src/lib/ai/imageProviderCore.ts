// Types and constants shared by every image provider. Lives apart from imageProvider.ts (the factory) so adapters can import
// it without a cycle; imageProvider.ts re-exports everything here, so existing imports keep working.

export type ImageStyle = "Photo" | "Illustration" | "3D" | "Minimal";
export type ImageAspectRatio = "1:1" | "4:5" | "9:16" | "16:9";

export interface ImageGenerationInput {
  prompt: string;
  style: ImageStyle;
  aspectRatio: ImageAspectRatio;
}

/** Hard ceiling for one image request, from "Generate" to the last variation. Own constant: not the text AI timeout. */
export const IMAGE_REQUEST_TIMEOUT_MS = 60_000;

export type ImageErrorKind =
  | "timeout"
  | "rate_limited"
  | "unavailable"
  | "invalid_response"
  | "empty_result"
  | "prompt_rejected"
  | "cancelled";

/** The message is fixed on purpose: it never carries a provider body, key or URL. */
export class ImageProviderError extends Error {
  constructor(readonly kind: ImageErrorKind) {
    super(`Image provider error: ${kind}`);
    this.name = "ImageProviderError";
  }
}

export interface ImageProviderOutput {
  /** The adapter returns exactly four; the service validates it. */
  images: Buffer[];
}

export interface ImageProvider {
  generate(input: ImageGenerationInput, options: { signal: AbortSignal }): Promise<ImageProviderOutput>;
}

export const IMAGE_VARIATIONS = 4;

/** Target pixel size of every preview, per aspect ratio (the mock draws it, real adapters crop to it). */
export const IMAGE_DIMENSIONS: Record<ImageAspectRatio, { width: number; height: number }> = {
  "1:1": { width: 512, height: 512 },
  "4:5": { width: 512, height: 640 },
  "9:16": { width: 450, height: 800 },
  "16:9": { width: 640, height: 360 },
};
