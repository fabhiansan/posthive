// TEMPORARY Cloudflare Workers AI image adapter (flux-1-schnell), for local/testing use only: the config and the factory both refuse it
// in production unless AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME=true (this low-level factory itself is ungated). One request per variation (the model returns a single image, no count/seed parameter), four in parallel.
// Never logs and never returns a body, key or URL: every failure is an ImageProviderError with a fixed kind.
import { MAX_ASSET_BYTES } from "../canvasAssets.js";
import { MAX_IMAGE_PIXELS, withinImageBounds } from "../canvasImageBounds.js";
import type { ImageConfig } from "./imageConfig.js";
import {
  IMAGE_DIMENSIONS,
  IMAGE_VARIATIONS,
  ImageProviderError,
  type ImageGenerationInput,
  type ImageProvider,
  type ImageStyle,
} from "./imageProviderCore.js";

/** Diffusion steps per image: the model's default and its documented maximum is 8. */
export const CLOUDFLARE_IMAGE_STEPS = 4;
/** Ceiling for one JSON answer (base64 included); the stream is cut off at this size, never buffered without limit. */
export const CLOUDFLARE_RESPONSE_MAX_BYTES = 12_000_000;

// The API takes only `prompt` and `steps` (no size, style or negative prompt), so the style is worded into the prompt.
const STYLE_GUIDANCE: Record<ImageStyle, string> = {
  Photo: "photorealistic photograph, natural light",
  Illustration: "illustration",
  "3D": "3D render",
  Minimal: "minimalist design",
};

const RASTER_FORMATS = new Set(["png", "jpeg", "webp"]);
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const invalid = () => new ImageProviderError("invalid_response");

/** A transport failure: the caller's abort is a cancel, a TimeoutError a timeout, anything else the provider being unreachable. */
function transportError(err: unknown, outer: AbortSignal): ImageProviderError {
  if (outer.aborted) return new ImageProviderError("cancelled");
  return new ImageProviderError((err as { name?: string } | null)?.name === "TimeoutError" ? "timeout" : "unavailable");
}

function statusError(status: number): ImageProviderError {
  // shortcut: prompt_rejected is never inferred from HTTP 400/422, because Cloudflare documents no reliable prompt-rejection
  // code (400 also means bad schema, unknown model, ...); revisit if Cloudflare publishes an official classification.
  if (status === 408) return new ImageProviderError("timeout");
  if (status === 429) return new ImageProviderError("rate_limited");
  return new ImageProviderError("unavailable");
}

async function readCapped(res: Response, outer: AbortSignal): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length"));
  const reader = res.body?.getReader();
  if (!reader) throw invalid();
  if (Number.isFinite(declared) && declared > CLOUDFLARE_RESPONSE_MAX_BYTES) {
    await reader.cancel().catch(() => {});
    throw invalid();
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > CLOUDFLARE_RESPONSE_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        throw invalid();
      }
      chunks.push(value);
    }
  } catch (err) {
    throw err instanceof ImageProviderError ? err : transportError(err, outer);
  }
  return Buffer.concat(chunks);
}

/** `{ result: { image: <base64> } }` -> the decoded bytes. Strict base64, bounded before it is decoded. */
function decodeImage(json: Buffer): Buffer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json.toString("utf8"));
  } catch {
    throw invalid();
  }
  const image = (parsed as { result?: { image?: unknown } } | null)?.result?.image;
  if (typeof image !== "string" || image.length === 0 || image.length % 4 !== 0 || !BASE64.test(image)) throw invalid();
  const padding = image.endsWith("==") ? 2 : image.endsWith("=") ? 1 : 0;
  const decodedLength = (image.length / 4) * 3 - padding;
  if (decodedLength < 1 || decodedLength > MAX_ASSET_BYTES) throw invalid();
  return Buffer.from(image, "base64");
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function hasRasterMagic(b: Buffer): boolean {
  const jpeg = b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const png = b.length >= 8 && b.subarray(0, 8).equals(PNG_MAGIC);
  const webp = b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP";
  return jpeg || png || webp;
}

/**
 * Any PNG/JPEG/WebP -> a PNG of exactly the target size. The model's own aspect ratio is not controllable, so the image is
 * scaled to cover the target and the overflow is cropped evenly from the centre: never stretched or distorted.
 */
async function toTargetPng(bytes: Buffer, aspect: ImageGenerationInput["aspectRatio"]): Promise<Buffer> {
  // Magic bytes first: anything that is not a JPEG, PNG or WebP (SVG, gzip, garbage) never reaches sharp.
  if (!hasRasterMagic(bytes)) throw invalid();
  try {
    const sharp = (await import("sharp")).default;
    const meta = await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS }).metadata();
    if (!meta.format || !RASTER_FORMATS.has(meta.format) || !withinImageBounds(meta.width, meta.height)) throw invalid();
    const { width, height } = IMAGE_DIMENSIONS[aspect];
    return await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS })
      .rotate()
      .resize(width, height, { fit: "cover", position: "centre" })
      .png()
      .toBuffer();
  } catch (err) {
    throw err instanceof ImageProviderError ? err : invalid();
  }
}

export function createCloudflareImageProvider(config: ImageConfig, options: { fetchImpl?: typeof fetch } = {}): ImageProvider {
  const url = `${config.baseUrl}/${config.model}`;
  const callFetch: typeof fetch = (...args) => (options.fetchImpl ?? globalThis.fetch)(...args);

  return {
    async generate(input, { signal }) {
      if (signal.aborted) throw new ImageProviderError("cancelled");

      // Shared by the four requests: the caller's abort or the first failure cancels all of them.
      const shared = new AbortController();
      const onAbort = () => shared.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      const body = JSON.stringify({ prompt: `${input.prompt}\n\nStyle: ${STYLE_GUIDANCE[input.style]}`, steps: CLOUDFLARE_IMAGE_STEPS });

      const variation = async (): Promise<Buffer> => {
        let res: Response;
        try {
          res = await callFetch(url, {
            method: "POST",
            headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
            body,
            redirect: "error", // never follow a redirect with the key attached
            signal: shared.signal,
          });
        } catch (err) {
          throw transportError(err, signal);
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          if (signal.aborted) throw new ImageProviderError("cancelled"); // the caller left while the body was being dropped
          throw statusError(res.status);
        }
        const bytes = decodeImage(await readCapped(res, signal));
        if (signal.aborted) throw new ImageProviderError("cancelled");
        return toTargetPng(bytes, input.aspectRatio);
      };

      try {
        const images = await Promise.all(
          Array.from({ length: IMAGE_VARIATIONS }, () =>
            variation().catch((err) => {
              shared.abort(); // all or nothing: stop the other requests as soon as one fails
              throw err;
            }),
          ),
        );
        if (signal.aborted) throw new ImageProviderError("cancelled");
        return { images };
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
  };
}
