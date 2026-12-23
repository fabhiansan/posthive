import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE } from "../canvasImageBounds.js";
import { IMAGE_REQUEST_TIMEOUT_MS, ImageProviderError, createImageProvider, type ImageAspectRatio } from "./imageProvider.js";

const CFG = { provider: "mock", baseUrl: "https://img.example.test", apiKey: "sk-image-secret", model: "m" };
const live = () => new AbortController().signal;
const INPUT = { prompt: "A red fox", style: "Photo", aspectRatio: "1:1" } as const;
const SIZES: Array<[ImageAspectRatio, number, number]> = [["1:1", 512, 512], ["4:5", 512, 640], ["9:16", 450, 800], ["16:9", 640, 360]];

describe("createImageProvider", () => {
  it("refuses the mock in production and any unsupported provider, with a safe error", () => {
    for (const nodeEnv of ["production", " PRODUCTION "]) {
      expect(() => createImageProvider(CFG, { nodeEnv })).toThrow(expect.objectContaining({ name: "ImageProviderError", kind: "unavailable" }));
    }
    for (const provider of ["openai", "", "constructor"]) {
      expect(() => createImageProvider({ ...CFG, provider }, { nodeEnv: "development" })).toThrow(ImageProviderError);
    }
    try {
      createImageProvider({ ...CFG, provider: "openai" });
    } catch (err) {
      expect((err as Error).message).toBe("Image provider error: unavailable");
      expect((err as Error).message).not.toContain("sk-image-secret");
    }
  });

  it("builds the Cloudflare provider outside production (no request until generate) and refuses it in production", () => {
    const cf = { provider: "cloudflare", baseUrl: "https://api.cloudflare.com/client/v4/accounts/a/ai/run", apiKey: "sk-image-secret", model: "@cf/m" };
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    for (const nodeEnv of ["test", "development", undefined]) {
      expect(typeof createImageProvider(cf, { nodeEnv, fetchImpl }).generate).toBe("function");
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(() => createImageProvider(cf, { nodeEnv: "production", fetchImpl })).toThrow(expect.objectContaining({ kind: "unavailable" }));
    expect(() => createImageProvider(cf, { nodeEnv: " Production ", fetchImpl })).toThrow(ImageProviderError);
  });

  it("keeps the shared exports available from imageProvider", async () => {
    const core = await import("./imageProviderCore.js");
    expect(core.ImageProviderError).toBe(ImageProviderError);
    expect(core.IMAGE_VARIATIONS).toBe(4);
    expect(core.IMAGE_DIMENSIONS["9:16"]).toEqual({ width: 450, height: 800 });
  });

  it("has its own timeout, not the text AI one", () => {
    expect(IMAGE_REQUEST_TIMEOUT_MS).toBe(60_000);
  });
});

describe("mock provider", () => {
  const mock = () => createImageProvider(CFG, { nodeEnv: "test" });

  it.each(SIZES)("gives four distinct valid PNGs for %s at %ix%i, well under the byte cap", async (aspectRatio, width, height) => {
    const { images } = await mock().generate({ ...INPUT, aspectRatio }, { signal: live() });
    expect(images).toHaveLength(4);
    expect(new Set(images.map((b) => b.toString("base64"))).size).toBe(4);
    for (const png of images) {
      const meta = await sharp(png).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(["png", width, height]);
      expect(width).toBeLessThanOrEqual(MAX_IMAGE_SIDE);
      expect(width * height).toBeLessThanOrEqual(MAX_IMAGE_PIXELS);
      expect(png.length).toBeLessThan(2_000_000);
    }
  });

  it("is deterministic for the same input and differs when any input differs", async () => {
    const a = await mock().generate(INPUT, { signal: live() });
    const b = await mock().generate(INPUT, { signal: live() });
    expect(b.images.map((x) => x.toString("hex"))).toEqual(a.images.map((x) => x.toString("hex")));
    for (const other of [{ ...INPUT, prompt: "A blue fox" }, { ...INPUT, style: "3D" as const }, { ...INPUT, aspectRatio: "4:5" as const }]) {
      const c = await mock().generate(other, { signal: live() });
      expect(c.images[0].equals(a.images[0])).toBe(false);
    }
  });

  it("never calls fetch (network is disabled under test, so a call would throw)", async () => {
    await expect(mock().generate(INPUT, { signal: live() })).resolves.toBeDefined();
  });

  it("throws cancelled when the signal is already aborted or aborts mid-run", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(mock().generate(INPUT, { signal: ctrl.signal })).rejects.toMatchObject({ kind: "cancelled" });

    const mid = new AbortController();
    const run = mock().generate(INPUT, { signal: mid.signal });
    mid.abort();
    await expect(run).rejects.toMatchObject({ kind: "cancelled" });
  });
});
