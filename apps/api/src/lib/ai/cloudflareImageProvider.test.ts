// The temporary Cloudflare adapter. Every fetch here is a fake: no test reaches Cloudflare or any other host.
import { describe, expect, it, vi } from "vitest";

// Wraps the real sharp so a test can tell whether the adapter ever called it (statics are copied over).
const sharpCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("sharp", async (importOriginal) => {
  const real = ((await importOriginal()) as { default: (...a: unknown[]) => unknown }).default;
  const counted = Object.assign((...args: unknown[]) => {
    sharpCalls.count++;
    return real(...args);
  }, real);
  return { default: counted };
});
import sharp from "sharp";
import { CLOUDFLARE_IMAGE_STEPS, CLOUDFLARE_RESPONSE_MAX_BYTES, createCloudflareImageProvider } from "./cloudflareImageProvider.js";
import { generateImagePreviews, type ImageGenerationOptions } from "./imageGeneration.js";
import { IMAGE_DIMENSIONS, ImageProviderError, createImageProvider, type ImageAspectRatio, type ImageGenerationInput, type ImageStyle } from "./imageProvider.js";

const BASE = "https://api.cloudflare.com/client/v4/accounts/acct123/ai/run";
const MODEL = "@cf/black-forest-labs/flux-1-schnell";
const KEY = "cf-secret-token";
const CFG = { provider: "cloudflare", baseUrl: BASE, apiKey: KEY, model: MODEL };
const INPUT: ImageGenerationInput = { prompt: "A red fox", style: "Photo", aspectRatio: "1:1" };
const RATIOS: ImageAspectRatio[] = ["1:1", "4:5", "9:16", "16:9"];
const live = () => new AbortController().signal;

type Init = RequestInit & { signal: AbortSignal };
type Handler = (url: string, init: Init, call: number) => Response | Promise<Response>;

const solid = (width: number, height: number, r = 200, g = 30, b = 30) => ({ create: { width, height, channels: 3 as const, background: { r, g, b } } });
const jpeg = () => sharp(solid(300, 200)).jpeg().toBuffer();
const envelope = (image: Buffer | string) =>
  new Response(JSON.stringify({ result: { image: typeof image === "string" ? image : image.toString("base64") }, success: true, errors: [], messages: [] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const json = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
/** A fetch that records every call, then answers with `handler`. */
function fakeFetch(handler: Handler) {
  const calls: Array<{ url: string; init: Init }> = [];
  const impl = vi.fn(async (url: string, init: Init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length - 1);
  }) as unknown as typeof fetch;
  return { impl, calls };
}
/** Never answers; rejects with an AbortError once its signal aborts, like a real fetch. */
const hang: Handler = (_u, init) =>
  new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError")), { once: true }));
const provider = (impl: typeof fetch) => createCloudflareImageProvider(CFG, { fetchImpl: impl });

async function pixel(png: Buffer, x: number, y: number): Promise<[number, number, number]> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const o = (y * info.width + x) * 3;
  return [data[o], data[o + 1], data[o + 2]];
}
const isRed = ([r, g]: number[]) => r > 150 && g < 80;
const isGreen = ([r, g]: number[]) => g > 150 && r < 80;

describe("request", () => {
  it("POSTs exactly prompt + steps to baseUrl/model with the key, no redirects", async () => {
    const jpg = await jpeg();
    const { impl, calls } = fakeFetch(() => envelope(jpg));
    await provider(impl).generate(INPUT, { signal: live() });
    expect(calls).toHaveLength(4);
    for (const { url, init } of calls) {
      expect(url).toBe(`${BASE}/${MODEL}`);
      expect(init.method).toBe("POST");
      expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" });
      expect(init.redirect).toBe("error");
      expect(Object.keys(JSON.parse(init.body as string)).sort()).toEqual(["prompt", "steps"]);
      expect(JSON.parse(init.body as string).steps).toBe(4);
    }
    expect(CLOUDFLARE_IMAGE_STEPS).toBe(4);
    expect(new Set(calls.map((c) => c.init.body)).size).toBe(1); // same body: no seeds, the model varies the result itself
  });

  it.each([
    ["Photo", "photorealistic photograph, natural light"],
    ["Illustration", "illustration"],
    ["3D", "3D render"],
    ["Minimal", "minimalist design"],
  ] as Array<[ImageStyle, string]>)("keeps the original prompt and words the %s style", async (style, guidance) => {
    const jpg = await jpeg();
    const { impl, calls } = fakeFetch(() => envelope(jpg));
    const prompt = '  "Quoted" fox, 狐 & <b>  ';
    await provider(impl).generate({ ...INPUT, prompt, style }, { signal: live() });
    const sent = JSON.parse(calls[0].init.body as string).prompt as string;
    expect(sent).toContain(prompt);
    expect(sent).toContain(guidance);
    expect(sent.length).toBeLessThanOrEqual(2048);
    expect(calls[0].init.body).not.toMatch(/seed|width|height|aspect|guidance_|negative/);
  });

  it("launches the four requests at once, before any answer", () => {
    const { impl, calls } = fakeFetch(hang);
    const ctrl = new AbortController();
    const run = provider(impl).generate(INPUT, { signal: ctrl.signal });
    run.catch(() => {});
    expect(calls).toHaveLength(4);
    ctrl.abort();
  });

  it("makes no request before generate, nor when the signal is already aborted", async () => {
    const { impl } = fakeFetch(() => envelope("AAAA"));
    const p = provider(impl);
    expect(impl).not.toHaveBeenCalled();
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(p.generate(INPUT, { signal: ctrl.signal })).rejects.toMatchObject({ kind: "cancelled" });
    expect(impl).not.toHaveBeenCalled();
  });

  it("uses the global fetch at call time when none is injected", async () => {
    const original = globalThis.fetch;
    const jpg = await jpeg();
    const spy = vi.fn(async () => envelope(jpg));
    globalThis.fetch = spy as unknown as typeof fetch;
    try {
      const p = createCloudflareImageProvider(CFG);
      await p.generate(INPUT, { signal: live() });
      expect(spy).toHaveBeenCalledTimes(4);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("success", () => {
  it.each(RATIOS)("turns four JPEGs into four PNGs of the %s target size", async (aspectRatio) => {
    const jpg = await jpeg();
    const { impl } = fakeFetch(() => envelope(jpg));
    const { images } = await provider(impl).generate({ ...INPUT, aspectRatio }, { signal: live() });
    expect(images).toHaveLength(4);
    const { width, height } = IMAGE_DIMENSIONS[aspectRatio];
    for (const png of images) {
      const meta = await sharp(png).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(["png", width, height]);
    }
  });

  it("accepts PNG and WebP answers too", async () => {
    for (const format of ["png", "webp"] as const) {
      const img = await sharp(solid(64, 64)).toFormat(format).toBuffer();
      const { impl } = fakeFetch(() => envelope(img));
      const { images } = await provider(impl).generate(INPUT, { signal: live() });
      expect((await sharp(images[0]).metadata()).format).toBe("png");
    }
  });

  it("is a PNG data URL x4 through the image service, built by the factory", async () => {
    const jpg = await jpeg();
    const { impl } = fakeFetch(() => envelope(jpg));
    const res = await generateImagePreviews(createImageProvider(CFG, { nodeEnv: "test", fetchImpl: impl }), { ...INPUT, aspectRatio: "4:5" });
    expect(res.images).toHaveLength(4);
    for (const img of res.images) {
      expect([img.mimeType, img.width, img.height]).toEqual(["image/png", 512, 640]);
      expect(img.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
      const bytes = Buffer.from(img.dataUrl.split(",")[1], "base64");
      expect(bytes.length).toBe(img.bytes);
      expect((await sharp(bytes).metadata()).format).toBe("png");
    }
  });

  // 1000x500 source: 100px red at each side, green between. Cover + centre crop, never a stretch.
  describe("centre crop", () => {
    const source = async () => {
      const green = await sharp(solid(800, 500, 30, 200, 30)).png().toBuffer();
      const red = await sharp(solid(100, 500)).png().toBuffer();
      return sharp({ create: { width: 1000, height: 500, channels: 3, background: { r: 0, g: 0, b: 0 } } })
        .composite([{ input: red, left: 0, top: 0 }, { input: green, left: 100, top: 0 }, { input: red, left: 900, top: 0 }])
        .png()
        .toBuffer();
    };
    const run = async (aspectRatio: ImageAspectRatio) => {
      const src = await source();
      const { impl } = fakeFetch(() => envelope(src));
      return (await provider(impl).generate({ ...INPUT, aspectRatio }, { signal: live() })).images[0];
    };

    it.each(["1:1", "4:5", "9:16"] as ImageAspectRatio[])("%s crops both red sides away", async (ratio) => {
      const png = await run(ratio);
      const { width, height } = IMAGE_DIMENSIONS[ratio];
      for (const x of [0, 2, width >> 1, width - 3, width - 1]) expect(isGreen(await pixel(png, x, height >> 1))).toBe(true);
    });

    it("16:9 keeps 32px of each red side (a stretch would keep 64px)", async () => {
      const png = await run("16:9");
      expect(isRed(await pixel(png, 5, 180))).toBe(true);
      expect(isRed(await pixel(png, 634, 180))).toBe(true);
      expect(isGreen(await pixel(png, 48, 180))).toBe(true);
      expect(isGreen(await pixel(png, 591, 180))).toBe(true);
      expect(isGreen(await pixel(png, 320, 180))).toBe(true);
    });

    // 500x1000 tall source: 100px red at top and bottom, green between.
    describe("vertical", () => {
      const tall = async () => {
        const green = await sharp(solid(500, 800, 30, 200, 30)).png().toBuffer();
        const red = await sharp(solid(500, 100)).png().toBuffer();
        return sharp({ create: { width: 500, height: 1000, channels: 3, background: { r: 0, g: 0, b: 0 } } })
          .composite([{ input: red, left: 0, top: 0 }, { input: green, left: 0, top: 100 }, { input: red, left: 0, top: 900 }])
          .png()
          .toBuffer();
      };
      const runTall = async (aspectRatio: ImageAspectRatio) => {
        const src = await tall();
        const { impl } = fakeFetch(() => envelope(src));
        return (await provider(impl).generate({ ...INPUT, aspectRatio }, { signal: live() })).images[0];
      };

      it.each(["16:9", "4:5"] as ImageAspectRatio[])("%s crops the red top and bottom away, keeping the centre", async (ratio) => {
        const png = await runTall(ratio);
        const { width, height } = IMAGE_DIMENSIONS[ratio];
        expect((await sharp(png).metadata()).height).toBe(height);
        for (const y of [0, 2, height >> 1, height - 3, height - 1]) expect(isGreen(await pixel(png, width >> 1, y))).toBe(true);
      });

      it("9:16 keeps 40px of each red end (a stretch would keep 80px)", async () => {
        const png = await runTall("9:16");
        expect(isRed(await pixel(png, 225, 10))).toBe(true);
        expect(isRed(await pixel(png, 225, 789))).toBe(true);
        expect(isGreen(await pixel(png, 225, 60))).toBe(true);
        expect(isGreen(await pixel(png, 225, 739))).toBe(true);
      });
    });

    it("applies the EXIF orientation before cropping", async () => {
      const green = await sharp(solid(200, 200, 30, 200, 30)).png().toBuffer();
      const red = await sharp(solid(200, 200)).png().toBuffer();
      // Stored 400x200 with red on the left; orientation 6 shows it rotated 90 degrees clockwise: red on top.
      const src = await sharp({ create: { width: 400, height: 200, channels: 3, background: { r: 0, g: 0, b: 0 } } })
        .composite([{ input: red, left: 0, top: 0 }, { input: green, left: 200, top: 0 }])
        .jpeg({ quality: 95 })
        .withMetadata({ orientation: 6 })
        .toBuffer();
      const { impl } = fakeFetch(() => envelope(src));
      const [png] = (await provider(impl).generate(INPUT, { signal: live() })).images;
      expect(isRed(await pixel(png, 256, 50))).toBe(true);
      expect(isGreen(await pixel(png, 256, 460))).toBe(true);
    });
  });
});

describe("failures", () => {
  const fail = (impl: typeof fetch, signal = live()) => provider(impl).generate(INPUT, { signal });

  it.each([
    [400, "unavailable"], [401, "unavailable"], [403, "unavailable"], [404, "unavailable"], [422, "unavailable"],
    [500, "unavailable"], [502, "unavailable"], [503, "unavailable"],
    [429, "rate_limited"], [408, "timeout"],
  ])("HTTP %i -> %s, with a fixed message that holds no upstream text or key", async (status, kind) => {
    const { impl } = fakeFetch(() => json({ errors: [{ message: `upstream says ${KEY} ${BASE}` }] }, status));
    const err = await fail(impl).catch((e) => e);
    expect(err).toBeInstanceOf(ImageProviderError);
    expect(err.kind).toBe(kind);
    expect(err.message).toBe(`Image provider error: ${kind}`);
    expect(err.message).not.toContain(KEY);
  });

  it("a fetch TimeoutError -> timeout; a network failure or a refused redirect -> unavailable", async () => {
    const timeout = fakeFetch(() => Promise.reject(new DOMException("timed out", "TimeoutError")));
    await expect(fail(timeout.impl)).rejects.toMatchObject({ kind: "timeout" });
    for (const cause of [new TypeError("fetch failed"), new TypeError("redirect mode is set to error")]) {
      const net = fakeFetch(() => Promise.reject(cause));
      await expect(fail(net.impl)).rejects.toMatchObject({ kind: "unavailable" });
    }
  });

  it.each([
    ["not JSON", "<html>oops</html>"],
    ["empty body", ""],
    ["null", "null"],
    ["an array", "[]"],
    ["no result", "{}"],
    ["a null result", '{"result":null}'],
    ["no image", '{"result":{}}'],
    ["a numeric image", '{"result":{"image":5}}'],
    ["an empty image", '{"result":{"image":""}}'],
    ["base64 with a bad character", '{"result":{"image":"!!!!"}}'],
    ["base64 of the wrong length", '{"result":{"image":"abcde"}}'],
    ["base64 with whitespace", '{"result":{"image":"abcd abcd"}}'],
    ["base64 with padding in the middle", '{"result":{"image":"ab==abcd"}}'],
    ["base64 that is not an image", `{"result":{"image":"${Buffer.from("hello, not an image").toString("base64")}"}}`],
  ])("%s -> invalid_response", async (_n, body) => {
    const { impl } = fakeFetch(() => json(body));
    await expect(fail(impl)).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("SVG, gzip, GIF, a RIFF that is not WebP and other non-raster bytes -> invalid_response before sharp is ever called", async () => {
    const bad = [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>'),
      Buffer.from('\uFEFF<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'),
      Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]),
      await sharp(solid(16, 16)).gif().toBuffer(),
      Buffer.from("RIFF\u0000\u0000\u0000\u0000WAVEfmt "),
      Buffer.from([0xff, 0xd8]), // a JPEG start that is one byte short
    ];
    for (const image of bad) {
      const { impl } = fakeFetch(() => envelope(image));
      const before = sharpCalls.count;
      await expect(fail(impl)).rejects.toMatchObject({ kind: "invalid_response" });
      expect(sharpCalls.count).toBe(before);
    }
  });

  it("a truncated image that has valid magic bytes -> invalid_response (sharp is the second check)", async () => {
    const jpg = await jpeg();
    const { impl } = fakeFetch(() => envelope(jpg.subarray(0, 40)));
    await expect(fail(impl)).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("a fetch that throws synchronously -> unavailable, in all four requests or in one", async () => {
    const all = fakeFetch(() => { throw new TypeError("sync boom"); });
    await expect(fail(all.impl)).rejects.toMatchObject({ kind: "unavailable" });
    expect(all.calls).toHaveLength(4);

    // Same through a plain function (not async): the throw happens before any promise exists.
    let n = 0;
    const one = vi.fn((url: string, init: Init) => {
      if (++n === 2) throw new TypeError("sync boom");
      return hang(url, init, n);
    });
    await expect(fail(one as unknown as typeof fetch)).rejects.toMatchObject({ kind: "unavailable" });
    expect(one).toHaveBeenCalledTimes(4);
  });

  it("the caller leaving while a failed answer's body is dropped -> cancelled, not the HTTP error", async () => {
    const ctrl = new AbortController();
    const { impl } = fakeFetch(() =>
      new Response(new ReadableStream({ cancel: () => ctrl.abort() }), { status: 503 }));
    await expect(fail(impl, ctrl.signal)).rejects.toMatchObject({ kind: "cancelled" });
  });

  it("a single bad variation fails the whole run: no partial result", async () => {
    const jpg = await jpeg();
    const { impl } = fakeFetch((_u, _i, n) => (n === 2 ? json("{}") : envelope(jpg)));
    const out = await fail(impl).then(() => "resolved", (e) => e.kind);
    expect(out).toBe("invalid_response");
  });

  it("one failing variation aborts the other requests and rejects the run", async () => {
    const { impl, calls } = fakeFetch((_u, init, n) => (n === 1 ? json({}, 500) : hang(_u, init, n)));
    await expect(fail(impl)).rejects.toMatchObject({ kind: "unavailable" });
    expect(calls).toHaveLength(4);
    for (const c of calls) expect(c.init.signal.aborted).toBe(true);
  });

  it("a rate limit on one variation wins over the aborts it causes in the others", async () => {
    const { impl } = fakeFetch((_u, init, n) => (n === 3 ? json({}, 429) : hang(_u, init, n)));
    await expect(fail(impl)).rejects.toMatchObject({ kind: "rate_limited" });
  });

  it("an abort in flight -> cancelled, every request aborted", async () => {
    const { impl, calls } = fakeFetch(hang);
    const ctrl = new AbortController();
    const run = fail(impl, ctrl.signal);
    expect(calls.every((c) => !c.init.signal.aborted)).toBe(true);
    ctrl.abort();
    await expect(run).rejects.toMatchObject({ kind: "cancelled" });
    expect(calls).toHaveLength(4);
    for (const c of calls) expect(c.init.signal.aborted).toBe(true);
  });

  it("the service timeout (20ms) -> timeout and aborts every request", async () => {
    const { impl, calls } = fakeFetch(hang);
    await expect(generateImagePreviews(provider(impl), INPUT, { timeoutMs: 20 })).rejects.toMatchObject({ kind: "timeout" });
    await vi.waitFor(() => expect(calls.every((c) => c.init.signal.aborted)).toBe(true));
  });

  it("an abort after the answers came back still yields cancelled, not images", async () => {
    const jpg = await jpeg();
    const ctrl = new AbortController();
    const { impl } = fakeFetch(() => {
      queueMicrotask(() => ctrl.abort());
      return envelope(jpg);
    });
    await expect(fail(impl, ctrl.signal)).rejects.toMatchObject({ kind: "cancelled" });
  });
});

describe("service size caps still apply to the normalized Cloudflare output", () => {
  const run = async (limits?: ImageGenerationOptions["limits"]) => {
    const jpg = await jpeg();
    const { impl } = fakeFetch(() => envelope(jpg));
    return generateImagePreviews(provider(impl), INPUT, { limits });
  };

  it("passes under the defaults and reports each preview's size", async () => {
    const res = await run();
    expect(res.images).toHaveLength(4);
    expect(res.images[0].bytes).toBeGreaterThan(100);
  });

  it("rejects when one PNG is over the per-preview cap", async () => {
    await expect(run({ maxPreviewBytes: 100 })).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("rejects when the four together are over the total cap", async () => {
    const { bytes } = (await run()).images[0];
    await expect(run({ maxTotalPreviewBytes: bytes * 3 })).rejects.toMatchObject({ kind: "invalid_response" });
    await expect(run({ maxTotalPreviewBytes: bytes * 4 })).resolves.toBeDefined();
  });

  it("rejects when the JSON response is over the response cap", async () => {
    await expect(run({ maxResponseBytes: 100 })).rejects.toMatchObject({ kind: "invalid_response" });
  });
});

describe("response size", () => {
  // One fresh body per request (the adapter sends four); `cancel` is shared so the test can see a reader being cancelled.
  const streamed = (chunks: Uint8Array[], headers: Record<string, string> = {}) => {
    const cancel = vi.fn();
    const response = () => {
      let i = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (i < chunks.length) controller.enqueue(chunks[i++]);
          else controller.close();
        },
        cancel,
      });
      return new Response(body, { status: 200, headers });
    };
    return { response, cancel };
  };

  it("refuses a declared length over the cap and cancels the body", async () => {
    const { response, cancel } = streamed([new Uint8Array(10)], { "content-length": String(CLOUDFLARE_RESPONSE_MAX_BYTES + 1) });
    const { impl } = fakeFetch(() => response());
    await expect(provider(impl).generate(INPUT, { signal: live() })).rejects.toMatchObject({ kind: "invalid_response" });
    expect(cancel).toHaveBeenCalled();
  });

  it("cuts off a stream that grows past the cap with no length header, and cancels the reader", async () => {
    const half = new Uint8Array(CLOUDFLARE_RESPONSE_MAX_BYTES / 2 + 1);
    const { response, cancel } = streamed([half, half, half]);
    const { impl } = fakeFetch(() => response());
    await expect(provider(impl).generate(INPUT, { signal: live() })).rejects.toMatchObject({ kind: "invalid_response" });
    expect(cancel).toHaveBeenCalled();
  });

  it("an answer without a body -> invalid_response", async () => {
    const { impl } = fakeFetch(() => new Response(null, { status: 200 }));
    await expect(provider(impl).generate(INPUT, { signal: live() })).rejects.toMatchObject({ kind: "invalid_response" });
  });
});

describe("production refusal", () => {
  it("the factory never builds the Cloudflare provider in production, and makes no request", () => {
    const { impl } = fakeFetch(() => envelope("AAAA"));
    for (const nodeEnv of ["production", " PRODUCTION "]) {
      expect(() => createImageProvider(CFG, { nodeEnv, fetchImpl: impl })).toThrow(expect.objectContaining({ name: "ImageProviderError", kind: "unavailable" }));
    }
    expect(impl).not.toHaveBeenCalled();
  });
});
