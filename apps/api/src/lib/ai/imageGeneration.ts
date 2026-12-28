// Image generation service: runs a provider and validates EVERYTHING it returns before anything leaves the server.
// All-or-nothing: exactly four valid PNG previews, or one safe ImageProviderError. It never touches the database or storage.
import { z } from "zod";
import { MAX_ASSET_BYTES, processAsset } from "../canvasAssets.js";
import { MAX_IMAGE_PIXELS, withinImageBounds } from "../canvasImageBounds.js";
import {
  IMAGE_REQUEST_TIMEOUT_MS,
  IMAGE_VARIATIONS,
  ImageProviderError,
  type ImageErrorKind,
  type ImageGenerationInput,
  type ImageProvider,
} from "./imageProvider.js";
import { marketingContextSchema } from "./marketingContext.js";

export const IMAGE_PROMPT_MAX = 300;
/** One normalized PNG preview. */
export const IMAGE_PREVIEW_MAX_BYTES = 2_000_000;
/** The four normalized PNGs together. */
export const IMAGE_PREVIEW_TOTAL_MAX_BYTES = 8_000_000;
/** The serialized JSON response (base64 data URLs included). */
export const IMAGE_PREVIEW_RESPONSE_MAX_BYTES = 12_000_000;

export const generateImageSchema = z
  .object({
    prompt: z
      .string({ required_error: "Prompt is required.", invalid_type_error: "Prompt is required." })
      .max(IMAGE_PROMPT_MAX, `Prompt must be ${IMAGE_PROMPT_MAX} characters or fewer.`)
      .trim()
      .min(1, "Prompt is required."),
    style: z.enum(["Photo", "Illustration", "3D", "Minimal"]),
    aspectRatio: z.enum(["1:1", "4:5", "9:16", "16:9"]),
    // Marketing's post words (never a text selection: an image has none). Authorized by the route before any provider work.
    context: z.object({ marketing: marketingContextSchema.optional() }).strict().optional(),
  })
  .strict();

/** A message safe to show: names the field, never echoes the value. */
export function requestProblem(err: z.ZodError): string {
  const issue = err.issues[0];
  if (issue?.path[0] === "prompt") return issue.message;
  const field = issue?.path.join(".");
  return field ? `Invalid ${field}.` : "Invalid request.";
}

export interface ImagePreview {
  dataUrl: string;
  width: number;
  height: number;
  mimeType: "image/png";
  bytes: number;
}
export interface ImageGenerationResponse {
  images: ImagePreview[];
}

export interface ImageGenerationOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Only for unit tests, to exercise the aggregate caps without multi-MB fixtures. */
  limits?: Partial<{ maxPreviewBytes: number; maxTotalPreviewBytes: number; maxResponseBytes: number }>;
}

const invalid = () => new ImageProviderError("invalid_response");
const cancelled = () => new ImageProviderError("cancelled");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CONVERTIBLE = new Set(["jpeg", "webp"]);

function checkDimensions(width: number | undefined, height: number | undefined): void {
  if (!withinImageBounds(width, height)) throw invalid();
}

/** One provider image -> a checked PNG. Anything wrong is invalid_response; AssetRejected never escapes. */
async function normalize(raw: unknown): Promise<{ png: Buffer; width: number; height: number }> {
  if (!(raw instanceof Uint8Array) || raw.length === 0 || raw.length > MAX_ASSET_BYTES) throw invalid();
  const input = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  // processAsset also accepts SVG; a provider must never be able to hand us one (or a gzip of one).
  if (/^\uFEFF?\s*</.test(input.subarray(0, 256).toString("utf8")) || (input[0] === 0x1f && input[1] === 0x8b)) throw invalid();

  try {
    const sharp = (await import("sharp")).default;
    const meta = await sharp(input, { limitInputPixels: MAX_IMAGE_PIXELS }).metadata();
    if (!meta.format || (meta.format !== "png" && !CONVERTIBLE.has(meta.format))) throw invalid();
    checkDimensions(meta.width, meta.height);

    const png = meta.format === "png"
      ? input
      : await sharp(input, { limitInputPixels: MAX_IMAGE_PIXELS }).png().toBuffer();
    if (!png.subarray(0, 8).equals(PNG_MAGIC)) throw invalid();

    const processed = await processAsset(png);
    if (processed.sourceFormat !== "png") throw invalid();
    checkDimensions(processed.width, processed.height);
    return { png: processed.png, width: processed.width, height: processed.height };
  } catch (err) {
    throw err instanceof ImageProviderError ? err : invalid(); // AssetRejected, sharp and decoder errors all end here
  }
}

async function runAndValidate(
  provider: ImageProvider,
  input: ImageGenerationInput,
  signal: AbortSignal,
  limits: { maxPreviewBytes: number; maxTotalPreviewBytes: number; maxResponseBytes: number },
): Promise<ImageGenerationResponse> {
  const output = await provider.generate(input, { signal });
  const list: unknown = (output as { images?: unknown } | null | undefined)?.images;
  if (!Array.isArray(list)) throw invalid();
  if (list.length === 0) throw new ImageProviderError("empty_result");
  if (list.length !== IMAGE_VARIATIONS) throw invalid();

  const images: ImagePreview[] = [];
  let total = 0;
  for (const item of list) {
    if (signal.aborted) throw cancelled();
    const { png, width, height } = await normalize(item);
    if (png.length > limits.maxPreviewBytes) throw invalid();
    total += png.length;
    if (total > limits.maxTotalPreviewBytes) throw invalid();
    images.push({ dataUrl: `data:image/png;base64,${png.toString("base64")}`, width, height, mimeType: "image/png", bytes: png.length });
  }
  if (signal.aborted) throw cancelled();

  const payload = { images };
  if (Buffer.byteLength(JSON.stringify(payload), "utf8") > limits.maxResponseBytes) throw invalid();
  return payload;
}

export async function generateImagePreviews(
  provider: ImageProvider,
  input: ImageGenerationInput,
  options: ImageGenerationOptions = {},
): Promise<ImageGenerationResponse> {
  const outer = options.signal;
  if (outer?.aborted) throw cancelled();

  const limits = {
    maxPreviewBytes: options.limits?.maxPreviewBytes ?? IMAGE_PREVIEW_MAX_BYTES,
    maxTotalPreviewBytes: options.limits?.maxTotalPreviewBytes ?? IMAGE_PREVIEW_TOTAL_MAX_BYTES,
    maxResponseBytes: options.limits?.maxResponseBytes ?? IMAGE_PREVIEW_RESPONSE_MAX_BYTES,
  };
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onOuterAbort: (() => void) | undefined;

  // Rejects on timeout or client abort, even if the provider ignores its signal.
  const stop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ImageProviderError("timeout"));
      ctrl.abort();
    }, options.timeoutMs ?? IMAGE_REQUEST_TIMEOUT_MS);
    onOuterAbort = () => {
      reject(cancelled());
      ctrl.abort();
    };
    outer?.addEventListener("abort", onOuterAbort, { once: true });
  });
  stop.catch(() => {}); // never unhandled when the work wins the race

  const work = runAndValidate(provider, input, ctrl.signal, limits);
  work.catch(() => {}); // a provider that settles after the race was lost must not raise an unhandled rejection

  try {
    return await Promise.race([work, stop]);
  } finally {
    clearTimeout(timer);
    if (onOuterAbort) outer?.removeEventListener("abort", onOuterAbort);
  }
}

export const IMAGE_ERRORS: Record<ImageErrorKind, { status: number; code: string; error: string }> = {
  timeout: { status: 504, code: "AI_TIMEOUT", error: "The AI service didn't respond in time. Please try again." },
  rate_limited: { status: 429, code: "AI_RATE_LIMITED", error: "The AI service is busy right now. Wait a moment and try again." },
  unavailable: { status: 502, code: "AI_PROVIDER_UNAVAILABLE", error: "The AI service is unavailable right now. Please try again." },
  invalid_response: { status: 502, code: "AI_INVALID_RESPONSE", error: "The AI service returned an unexpected response. Please try again." },
  empty_result: { status: 502, code: "AI_EMPTY_RESULT", error: "The AI service didn't return any images. Please try again." },
  prompt_rejected: { status: 422, code: "AI_PROMPT_REJECTED", error: "This prompt can't be used." },
  cancelled: { status: 499, code: "AI_CANCELLED", error: "The request was cancelled." },
};

export const IMAGE_FALLBACK_ERROR = { status: 500, code: "AI_GENERATION_FAILED", error: "Couldn't generate images. Please try again." };

export function mapImageError(err: unknown): { status: number; code: string; error: string } {
  return err instanceof ImageProviderError ? IMAGE_ERRORS[err.kind] : IMAGE_FALLBACK_ERROR;
}
