import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { renderCanvasPreviews } from "./canvasPreview.js";
import type { CanvasDocumentJson } from "./canvas.js";

const doc = (color: string, nodes: CanvasDocumentJson["nodes"] = []): CanvasDocumentJson => ({ schemaVersion: 1, width: 100, height: 80, background: { color }, nodes });

const text = (extra: Record<string, unknown> = {}) =>
  ({ id: "t", name: "Title", type: "text", x: 5, y: 5, width: 90, height: 30, rotation: 0, opacity: 1, visible: true, permission: "protected", text: "Hello", fontFamily: "Inter", fontSize: 20, fontStyle: "400", align: "left", lineHeight: 1.2, letterSpacing: 0, fill: "#000000", ...extra }) as CanvasDocumentJson["nodes"][number];

const image = (assetId: string) =>
  ({ id: "i", name: "Photo", type: "image", x: 0, y: 0, width: 100, height: 80, rotation: 0, opacity: 1, visible: true, permission: "protected", assetId, fit: "cover" }) as CanvasDocumentJson["nodes"][number];

describe("renderCanvasPreviews", () => {
  it("renders one PNG per slide, in order, at the document's own size", async () => {
    const out = await renderCanvasPreviews([doc("#ff0000"), doc("#00ff00")], new Map());
    expect(out).toHaveLength(2);
    for (const png of out) expect((await sharp(png).metadata()).format).toBe("png");
    const first = await sharp(out[0]).metadata();
    expect([first.width, first.height]).toEqual([100, 80]);
    expect(out[0].equals(out[1])).toBe(false);
  });

  it("draws text and shapes, and skips an image whose bytes are missing instead of failing the publish", async () => {
    const out = await renderCanvasPreviews([doc("#ffffff", [text(), image("missing")])], new Map());
    expect(out).toHaveLength(1);
    expect((await sharp(out[0]).metadata()).width).toBe(100);
  });
});
