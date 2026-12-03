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

describe("clipped previews", () => {
  const rect = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, name: id, type: "rect", parentId: null, x: 0, y: 0, width: 100, height: 80, rotation: 0, opacity: 1, visible: true, permission: "protected", fill: "#ff0000", ...extra }) as CanvasDocumentJson["nodes"][number];
  const group = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, name: id, type: "group", parentId: null, x: 0, y: 0, width: 100, height: 80, rotation: 0, opacity: 1, visible: true, permission: "protected", ...extra }) as CanvasDocumentJson["nodes"][number];
  const pixel = async (d: CanvasDocumentJson, x: number, y: number) => {
    const [png] = await renderCanvasPreviews([d], new Map());
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    const i = (y * info.width + x) * info.channels;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const RED = [255, 0, 0];
  const WHITE = [255, 255, 255];

  it("clips every layer to the document clip but not the background", async () => {
    const d = { ...doc("#00ff00", [rect("a")]), clip: { x: 20, y: 10, width: 40, height: 30 } };
    expect(await pixel(d, 30, 20)).toEqual(RED);
    expect(await pixel(d, 70, 20)).toEqual([0, 255, 0]); // outside the clip: the background shows
    expect(await pixel(d, 30, 60)).toEqual([0, 255, 0]);
  });

  it("clips a group's descendants only, and nested clips compose", async () => {
    const nodes = [
      group("g", { clip: { x: 0, y: 0, width: 60, height: 80 } }),
      group("h", { parentId: "g", clip: { x: 0, y: 0, width: 100, height: 40 } }),
      rect("in", { parentId: "h" }),
      rect("free", { x: 90, y: 70, width: 10, height: 10, fill: "#0000ff" }),
    ];
    const d = doc("#ffffff", nodes);
    expect(await pixel(d, 30, 20)).toEqual(RED);
    expect(await pixel(d, 80, 20)).toEqual(WHITE); // outside g
    expect(await pixel(d, 30, 60)).toEqual(WHITE); // outside h
    expect(await pixel(d, 95, 75)).toEqual([0, 0, 255]); // not under a clipped group
  });

  it("clips to a path (stretched from 0..1000, evenodd honoured) and to a rotated rectangle", async () => {
    const square = "M0 0L1000 0L1000 1000L0 1000Z";
    const hole = "M250 250L750 250L750 750L250 750Z";
    const d = { ...doc("#ffffff", [rect("a")]), clip: { x: 0, y: 0, width: 100, height: 80, path: square + hole, fillRule: "evenodd" as const } };
    expect(await pixel(d, 10, 10)).toEqual(RED);
    expect(await pixel(d, 50, 40)).toEqual(WHITE); // the hole
    const turned = { ...doc("#ffffff", [rect("a")]), clip: { x: 0, y: 30, width: 100, height: 10, rotation: 90 } }; // a vertical bar through (50, 35)
    expect(await pixel(turned, 50, 5)).toEqual(RED);
    expect(await pixel(turned, 20, 35)).toEqual(WHITE);
  });

  it("leaves a document with no clip drawn exactly as before (no defs, no wrapper)", async () => {
    const plain = doc("#ffffff", [rect("a"), group("g", { clip: undefined })]);
    const png = (await renderCanvasPreviews([plain], new Map()))[0];
    const ref = (await renderCanvasPreviews([doc("#ffffff", [rect("a")])], new Map()))[0];
    expect(png.equals(ref)).toBe(true);
  });
});

describe("F4.3 paint previews", () => {
  const box = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, name: id, type: "rect", parentId: null, x: 0, y: 0, width: 100, height: 80, rotation: 0, opacity: 1, visible: true, permission: "protected", fill: undefined, ...extra }) as CanvasDocumentJson["nodes"][number];
  const pixel = async (d: CanvasDocumentJson, x: number, y: number) => {
    const [png] = await renderCanvasPreviews([d], new Map());
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    const i = (y * info.width + x) * info.channels;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const solid = (color: string, extra: Record<string, unknown> = {}) => ({ type: "solid", color, ...extra });

  it("draws a native linear gradient from its stored points", async () => {
    const g = { type: "linear-gradient", stops: [{ position: 0, color: "#FF0000", opacity: 1 }, { position: 1, color: "#0000FF", opacity: 1 }], start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } };
    const d = doc("#ffffff", [box("g", { fills: [g] })]);
    const left = await pixel(d, 4, 40);
    const right = await pixel(d, 96, 40);
    expect(left[0]).toBeGreaterThan(180);
    expect(left[2]).toBeLessThan(70);
    expect(right[2]).toBeGreaterThan(180);
    expect(right[0]).toBeLessThan(70);
  });

  it("stacks several fills bottom to top", async () => {
    const d = doc("#ffffff", [box("g", { fills: [solid("#FF0000"), solid("#0000FF", { opacity: 0.5 })] })]);
    const px = await pixel(d, 50, 40);
    expect(px[1]).toBeLessThan(20);
    expect(px[0]).toBeGreaterThan(90);
    expect(px[2]).toBeGreaterThan(90);
  });

  it("applies a supported node blend mode to the finished layer", async () => {
    const d = doc("#ffffff", [box("under", { fills: [solid("#FF0000")] }), box("over", { fills: [solid("#0000FF")], blendMode: "multiply" })]);
    const px = await pixel(d, 50, 40);
    expect(px[0]).toBeLessThan(20);
    expect(px[1]).toBeLessThan(20);
    expect(px[2]).toBeLessThan(20);
  });
});
