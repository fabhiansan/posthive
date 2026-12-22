import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  IMAGE_PREVIEW_MAX_BYTES,
  IMAGE_PREVIEW_RESPONSE_MAX_BYTES,
  IMAGE_PREVIEW_TOTAL_MAX_BYTES,
  generateImagePreviews,
  generateImageSchema,
  mapImageError,
  requestProblem,
} from "./imageGeneration.js";
import { ImageProviderError, createImageProvider, type ImageErrorKind, type ImageProvider } from "./imageProvider.js";

const INPUT = { prompt: "A red fox", style: "Photo", aspectRatio: "1:1" } as const;
const mock = () => createImageProvider({ provider: "mock", baseUrl: "https://x.test", apiKey: "k", model: "m" }, { nodeEnv: "test" });
const returning = (images: unknown): ImageProvider => ({ generate: async () => ({ images }) as never });

const solid = (width: number, height: number, r = 200) => sharp({ create: { width, height, channels: 3, background: { r, g: 50, b: 50 } } });
const png = (width = 8, height = 8, r = 200) => solid(width, height, r).png().toBuffer();
const four = async () => Promise.all([10, 60, 110, 160].map((r) => png(8, 8, r)));

/** A tiny PNG whose header claims a size, with a correct CRC: only the header is ever read. */
function forgedPng(width: number, height: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const kind = (k: ImageErrorKind) => expect.objectContaining({ name: "ImageProviderError", kind: k });

describe("limits", () => {
  it("uses the specified caps", () => {
    expect([IMAGE_PREVIEW_MAX_BYTES, IMAGE_PREVIEW_TOTAL_MAX_BYTES, IMAGE_PREVIEW_RESPONSE_MAX_BYTES]).toEqual([2_000_000, 8_000_000, 12_000_000]);
  });
});

describe("generateImageSchema", () => {
  it("trims the prompt and accepts the four styles and ratios", () => {
    expect(generateImageSchema.parse({ prompt: "  hi  ", style: "3D", aspectRatio: "9:16" })).toEqual({ prompt: "hi", style: "3D", aspectRatio: "9:16" });
  });
  it.each([
    [{ ...INPUT, prompt: "  " }],
    [{ ...INPUT, prompt: "x".repeat(301) }],
    [{ ...INPUT, style: "Anime" }],
    [{ ...INPUT, aspectRatio: "3:2" }],
    [{ ...INPUT, model: "m" }],
    [{ ...INPUT, count: 1 }],
  ])("rejects %j without echoing values", (body) => {
    const r = generateImageSchema.safeParse(body);
    expect(r.success).toBe(false);
    if (!r.success) expect(requestProblem(r.error)).not.toContain("Anime");
  });
});

describe("success", () => {
  it("returns four PNG data URLs for the real mock, with sizes and byte counts", async () => {
    const res = await generateImagePreviews(mock(), { ...INPUT, aspectRatio: "16:9" });
    expect(Object.keys(res)).toEqual(["images"]);
    expect(res.images).toHaveLength(4);
    for (const img of res.images) {
      expect(Object.keys(img).sort()).toEqual(["bytes", "dataUrl", "height", "mimeType", "width"]);
      expect([img.width, img.height, img.mimeType]).toEqual([640, 360, "image/png"]);
      expect(img.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
      const bytes = Buffer.from(img.dataUrl.slice("data:image/png;base64,".length), "base64");
      expect(bytes.length).toBe(img.bytes);
      expect((await sharp(bytes).metadata()).format).toBe("png");
    }
  });

  it("converts JPEG and WebP to PNG", async () => {
    const jpeg = await solid(16, 8).jpeg().toBuffer();
    const webp = await solid(16, 8).webp().toBuffer();
    const res = await generateImagePreviews(returning([jpeg, webp, await png(), await png(4, 4)]), INPUT);
    for (const img of res.images) {
      const meta = await sharp(Buffer.from(img.dataUrl.split(",")[1], "base64")).metadata();
      expect(meta.format).toBe("png");
    }
    expect([res.images[0].width, res.images[0].height]).toEqual([16, 8]);
  });
});

describe("provider output validation", () => {
  it.each([
    ["no images", [], "empty_result"],
    ["three images", async () => (await four()).slice(0, 3), "invalid_response"],
    ["five images", async () => [...(await four()), await png()], "invalid_response"],
    ["not an array", "nope", "invalid_response"],
    ["missing images", undefined, "invalid_response"],
    ["strings instead of buffers", ["a", "b", "c", "d"], "invalid_response"],
    ["empty buffers", async () => [Buffer.alloc(0), ...(await four()).slice(1)], "invalid_response"],
    ["corrupt bytes", async () => [Buffer.from("not an image at all"), ...(await four()).slice(1)], "invalid_response"],
    ["truncated PNG", async () => [(await png(64, 64)).subarray(0, 60), ...(await four()).slice(1)], "invalid_response"],
    ["SVG", async () => [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>'), ...(await four()).slice(1)], "invalid_response"],
    ["GIF", async () => [await solid(8, 8).gif().toBuffer(), ...(await four()).slice(1)], "invalid_response"],
    ["side over 8192", async () => [await png(8193, 1), ...(await four()).slice(1)], "invalid_response"],
    ["header over 40 megapixels", async () => [forgedPng(8192, 4883), ...(await four()).slice(1)], "invalid_response"],
    ["header with zero width", async () => [forgedPng(0, 8), ...(await four()).slice(1)], "invalid_response"],
    ["input over 10 MB", async () => [Buffer.alloc(10_000_001, 1), ...(await four()).slice(1)], "invalid_response"],
  ])("%s -> %s and no partial result", async (_n, images, expected) => {
    const value = typeof images === "function" ? await images() : images;
    await expect(generateImagePreviews(returning(value), INPUT)).rejects.toEqual(kind(expected as ImageErrorKind));
  });

  it("rejects a null provider result", async () => {
    await expect(generateImagePreviews({ generate: async () => null as never }, INPUT)).rejects.toEqual(kind("invalid_response"));
  });

  it("fails everything when only the last variation is bad", async () => {
    const good = await four();
    await expect(generateImagePreviews(returning([...good.slice(0, 3), Buffer.from("junk")]), INPUT)).rejects.toEqual(kind("invalid_response"));
    await expect(generateImagePreviews(returning(good), INPUT)).resolves.toMatchObject({ images: expect.any(Array) });
  });

  it("enforces the per-image, total and response byte caps", async () => {
    const good = await four();
    const size = (await generateImagePreviews(returning(good), INPUT)).images[0].bytes;
    const ok = await generateImagePreviews(returning(good), INPUT, { limits: { maxPreviewBytes: 1_000_000, maxTotalPreviewBytes: 8_000_000, maxResponseBytes: 12_000_000 } });
    expect(ok.images).toHaveLength(4);

    await expect(generateImagePreviews(returning(good), INPUT, { limits: { maxPreviewBytes: 10 } })).rejects.toEqual(kind("invalid_response"));
    await expect(generateImagePreviews(returning(good), INPUT, { limits: { maxTotalPreviewBytes: size * 2 } })).rejects.toEqual(kind("invalid_response"));
    await expect(generateImagePreviews(returning(good), INPUT, { limits: { maxResponseBytes: 100 } })).rejects.toEqual(kind("invalid_response"));
  });
});

describe("provider errors, timeout and cancellation", () => {
  it.each(["timeout", "rate_limited", "unavailable", "invalid_response", "empty_result", "prompt_rejected", "cancelled"] as const)(
    "passes a provider %s error through",
    async (k) => {
      const p: ImageProvider = { generate: async () => { throw new ImageProviderError(k); } };
      await expect(generateImagePreviews(p, INPUT)).rejects.toEqual(kind(k));
    },
  );

  it("passes an unexpected error through for the route fallback", async () => {
    const err = new Error("boom");
    await expect(generateImagePreviews({ generate: async () => { throw err; } }, INPUT)).rejects.toBe(err);
  });

  it("passes prompt, style and ratio and a live signal to the provider", async () => {
    const generate = vi.fn(async () => ({ images: await four() }));
    await generateImagePreviews({ generate }, INPUT);
    expect(generate).toHaveBeenCalledWith(INPUT, { signal: expect.any(AbortSignal) });
    expect((generate.mock.calls[0] as unknown[])[1]).toMatchObject({ signal: { aborted: false } });
  });

  it("times out a provider that never answers and aborts its signal", async () => {
    let seen: AbortSignal | undefined;
    const p: ImageProvider = { generate: (_i, { signal }) => { seen = signal; return new Promise(() => {}); } };
    await expect(generateImagePreviews(p, INPUT, { timeoutMs: 20 })).rejects.toEqual(kind("timeout"));
    expect(seen?.aborted).toBe(true);
  });

  it("rejects cancelled on an external abort, even if the provider ignores the signal", async () => {
    const ctrl = new AbortController();
    let seen: AbortSignal | undefined;
    const p: ImageProvider = { generate: (_i, { signal }) => { seen = signal; return new Promise(() => {}); } };
    const run = generateImagePreviews(p, INPUT, { signal: ctrl.signal, timeoutMs: 5_000 });
    ctrl.abort();
    await expect(run).rejects.toEqual(kind("cancelled"));
    expect(seen?.aborted).toBe(true);
  });

  it("does not call the provider when already aborted", async () => {
    const generate = vi.fn();
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(generateImagePreviews({ generate }, INPUT, { signal: ctrl.signal })).rejects.toEqual(kind("cancelled"));
    expect(generate).not.toHaveBeenCalled();
  });

  it("raises no unhandled rejection when the provider fails after the timeout", async () => {
    const p: ImageProvider = { generate: () => new Promise((_, rej) => setTimeout(() => rej(new Error("late")), 40)) };
    await expect(generateImagePreviews(p, INPUT, { timeoutMs: 10 })).rejects.toEqual(kind("timeout"));
    await new Promise((r) => setTimeout(r, 80)); // vitest fails the run on an unhandled rejection
  });

  it("removes its listener from the external signal", async () => {
    const ctrl = new AbortController();
    const remove = vi.spyOn(ctrl.signal, "removeEventListener");
    await generateImagePreviews(returning(await four()), INPUT, { signal: ctrl.signal });
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });
});

describe("mapImageError", () => {
  it.each([
    ["timeout", 504, "AI_TIMEOUT"],
    ["rate_limited", 429, "AI_RATE_LIMITED"],
    ["unavailable", 502, "AI_PROVIDER_UNAVAILABLE"],
    ["invalid_response", 502, "AI_INVALID_RESPONSE"],
    ["empty_result", 502, "AI_EMPTY_RESULT"],
    ["prompt_rejected", 422, "AI_PROMPT_REJECTED"],
    ["cancelled", 499, "AI_CANCELLED"],
  ] as const)("%s -> %i %s", (k, status, code) => {
    const mapped = mapImageError(new ImageProviderError(k));
    expect([mapped.status, mapped.code]).toEqual([status, code]);
    expect(mapped.error).not.toMatch(/sk-|https?:|storage/i);
  });
  it("says what the prompt rule is, and falls back to 500 for anything else", () => {
    expect(mapImageError(new ImageProviderError("prompt_rejected")).error).toBe("This prompt can't be used.");
    expect(mapImageError(new Error("secret sk-1 https://x"))).toMatchObject({ status: 500, code: "AI_GENERATION_FAILED" });
    expect(mapImageError("x").error).not.toContain("secret");
  });
});
