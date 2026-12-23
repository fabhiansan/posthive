// AI image provider factory. The deterministic mock uses sharp alone (no network, no key) and is refused in production;
// the temporary Cloudflare adapter (local/testing only, also refused in production) lives in cloudflareImageProvider.ts.
// Types and shared constants are in imageProviderCore.ts and re-exported here, so existing imports keep working.
import { createHash } from "node:crypto";
import type { ImageConfig } from "./imageConfig.js";
import { createCloudflareImageProvider } from "./cloudflareImageProvider.js";
import { IMAGE_DIMENSIONS, IMAGE_VARIATIONS, ImageProviderError, type ImageProvider } from "./imageProviderCore.js";

export * from "./imageProviderCore.js";

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new ImageProviderError("cancelled");
}

/** Deterministic: the same prompt, style, ratio and variation always give the same bytes. */
function createMockImageProvider(): ImageProvider {
  return {
    async generate(input, { signal }) {
      throwIfAborted(signal);
      const sharp = (await import("sharp")).default;
      const { width, height } = IMAGE_DIMENSIONS[input.aspectRatio];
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

export function createImageProvider(config: ImageConfig, opts: { nodeEnv?: string; fetchImpl?: typeof fetch } = {}): ImageProvider {
  const nodeEnv = (opts.nodeEnv ?? process.env.NODE_ENV)?.trim().toLowerCase();
  if (config.provider === "mock" && nodeEnv !== "production") return createMockImageProvider();
  if (config.provider === "cloudflare" && nodeEnv !== "production") return createCloudflareImageProvider(config, { fetchImpl: opts.fetchImpl });
  throw new ImageProviderError("unavailable");
}
