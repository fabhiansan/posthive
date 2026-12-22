// AI image provider seam. Only a deterministic mock exists in this phase: it uses sharp alone (no network, no key)
// and is refused in production. A real adapter is added to `createImageProvider` later, behind the same interface.
import { createHash } from "node:crypto";
import type { ImageConfig } from "./imageConfig.js";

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

const DIMENSIONS: Record<ImageAspectRatio, { width: number; height: number }> = {
  "1:1": { width: 512, height: 512 },
  "4:5": { width: 512, height: 640 },
  "9:16": { width: 450, height: 800 },
  "16:9": { width: 640, height: 360 },
};

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new ImageProviderError("cancelled");
}

/** Deterministic: the same prompt, style, ratio and variation always give the same bytes. */
function createMockImageProvider(): ImageProvider {
  return {
    async generate(input, { signal }) {
      throwIfAborted(signal);
      const sharp = (await import("sharp")).default;
      const { width, height } = DIMENSIONS[input.aspectRatio];
      const images: Buffer[] = [];
      for (let variation = 0; variation < IMAGE_VARIATIONS; variation++) {
        throwIfAborted(signal);
        const seed = createHash("sha256").update(`${input.prompt}\n${input.style}\n${input.aspectRatio}\n${variation}`).digest();
        // Two seeded colours blended along a seeded diagonal, plus a seeded band: smooth, so the PNG stays small.
        const [r1, g1, b1, r2, g2, b2] = seed;
        const angle = seed[6] / 255;
        const band = Math.floor((seed[7] / 255) * (width + height));
        const raw = Buffer.alloc(width * height * 3);
        let o = 0;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const t = (x * angle + y * (1 - angle)) / (width * angle + height * (1 - angle));
            const lift = Math.abs(x + y - band) < 12 ? 40 : 0;
            raw[o++] = Math.min(255, Math.round(r1 + (r2 - r1) * t) + lift);
            raw[o++] = Math.min(255, Math.round(g1 + (g2 - g1) * t) + lift);
            raw[o++] = Math.min(255, Math.round(b1 + (b2 - b1) * t) + lift);
          }
        }
        images.push(await sharp(raw, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 6 }).toBuffer());
      }
      throwIfAborted(signal);
      return { images };
    },
  };
}

export function createImageProvider(config: ImageConfig, opts: { nodeEnv?: string } = {}): ImageProvider {
  const nodeEnv = (opts.nodeEnv ?? process.env.NODE_ENV)?.trim().toLowerCase();
  if (config.provider === "mock" && nodeEnv !== "production") return createMockImageProvider();
  throw new ImageProviderError("unavailable");
}
