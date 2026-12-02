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

  describe("path layers", () => {
    const square = "M0 0L1000 0L1000 1000L0 1000Z";
    const hole = "M250 250L750 250L750 750L250 750Z"; // same winding as the outer square: nonzero fills it, evenodd cuts it out
    const path = (extra: Record<string, unknown> = {}) =>
      ({ id: "p", name: "Shape", type: "path", x: 10, y: 20, width: 50, height: 40, rotation: 0, opacity: 1, visible: true, permission: "protected", path: square, fill: "#ff0000", ...extra }) as CanvasDocumentJson["nodes"][number];
    const pixel = async (nodes: CanvasDocumentJson["nodes"], x: number, y: number) => {
      const [png] = await renderCanvasPreviews([doc("#ffffff", nodes)], new Map());
      const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      const i = (y * info.width + x) * info.channels;
      return [data[i], data[i + 1], data[i + 2]];
    };

    it("stretches the 0..1000 data to the layer's box at its x/y", async () => {
      const nodes = [path()];
      expect(await pixel(nodes, 30, 40)).toEqual([255, 0, 0]); // inside (10..60, 20..60)
      expect(await pixel(nodes, 5, 40)).toEqual([255, 255, 255]); // left of it
      expect(await pixel(nodes, 70, 40)).toEqual([255, 255, 255]); // right of it
      expect(await pixel(nodes, 30, 65)).toEqual([255, 255, 255]); // below it
    });

    it("applies the fill rule", async () => {
      expect(await pixel([path({ path: square + hole })], 35, 40)).toEqual([255, 0, 0]); // nonzero (default)
      expect(await pixel([path({ path: square + hole, fillRule: "evenodd" })], 35, 40)).toEqual([255, 255, 255]);
    });

    it("hides a hidden path and does not fill a path with no fill", async () => {
      expect(await pixel([path({ visible: false })], 30, 40)).toEqual([255, 255, 255]);
      expect(await pixel([path({ fill: undefined })], 30, 40)).toEqual([255, 255, 255]);
    });
  });

  it("draws text and shapes, and skips an image whose bytes are missing instead of failing the publish", async () => {
    const out = await renderCanvasPreviews([doc("#ffffff", [text(), image("missing")])], new Map());
    expect(out).toHaveLength(1);
    expect((await sharp(out[0]).metadata()).width).toBe(100);
  });
});
