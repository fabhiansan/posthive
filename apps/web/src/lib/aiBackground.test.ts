import { describe, expect, it } from "vitest";
import type { CanvasDocument, CanvasNode, ImageNode, OverrideEntry } from "posthive-canvas";
import { findEligibleMarketingBackground, insertBackgroundImage, replaceBackgroundAsset, resolveDesignerBackgroundTarget, withBackgroundOverride } from "./aiBackground";

const W = 1080;
const H = 1350;
const base = { parentId: null, x: 0, y: 0, width: W, height: H, rotation: 0, opacity: 1, visible: true, permission: "protected" as const };
const rect = (id: string, over: Partial<CanvasNode> = {}) => ({ ...base, id, name: id, type: "rect", ...over }) as CanvasNode;
const path = (id: string) => ({ ...base, id, name: id, type: "path", path: "M0 0L1000 0L1000 1000Z" }) as CanvasNode;
const image = (id: string, over: Partial<ImageNode> = {}): ImageNode => ({ ...base, id, name: id, type: "image", assetId: `a-${id}`, fit: "contain", ...over }) as ImageNode;
const text = (id: string) => ({ ...base, id, name: id, type: "text", text: "Hi", fontFamily: "Inter", fontSize: 40, fontStyle: "400", align: "left", lineHeight: 1.2, letterSpacing: 0, width: 300, height: 60 }) as CanvasNode;
const doc = (...nodes: CanvasNode[]): CanvasDocument => ({ schemaVersion: 1, width: W, height: H, background: { color: "#FFFFFF" }, nodes });

describe("resolveDesignerBackgroundTarget", () => {
  it("replaces a full-artboard image at the bottom", () => {
    expect(resolveDesignerBackgroundTarget(doc(image("bg"), text("t")))).toEqual({ mode: "replace", index: 0, nodeId: "bg" });
  });
  it("skips leading full-artboard shapes, then replaces the image above them", () => {
    expect(resolveDesignerBackgroundTarget(doc(rect("wash"), path("wash2"), image("bg"), text("t")))).toEqual({ mode: "replace", index: 2, nodeId: "bg" });
  });
  it("inserts after the leading full-artboard shapes when no image follows", () => {
    expect(resolveDesignerBackgroundTarget(doc(rect("wash"), text("t")))).toEqual({ mode: "insert", index: 1 });
  });
  it("inserts at 0 for an empty design or one starting with content", () => {
    expect(resolveDesignerBackgroundTarget(doc())).toEqual({ mode: "insert", index: 0 });
    expect(resolveDesignerBackgroundTarget(doc(text("t"), image("bg")))).toEqual({ mode: "insert", index: 0 });
  });
  it("replaces only a visible, non-transparent full-artboard image; a hidden or opacity 0 one stays and a new layer goes in", () => {
    expect(resolveDesignerBackgroundTarget(doc(image("bg", { visible: true, opacity: 0.1 }), text("t")))).toEqual({ mode: "replace", index: 0, nodeId: "bg" });
    expect(resolveDesignerBackgroundTarget(doc(image("bg", { visible: false }), text("t")))).toEqual({ mode: "insert", index: 0 });
    expect(resolveDesignerBackgroundTarget(doc(image("bg", { opacity: 0 }), text("t")))).toEqual({ mode: "insert", index: 0 });
    expect(resolveDesignerBackgroundTarget(doc(rect("wash"), image("bg", { visible: false })))).toEqual({ mode: "insert", index: 1 });
  });
  it("does not skip a shape that is smaller, offset, rotated or nested, and does not replace a partial image", () => {
    expect(resolveDesignerBackgroundTarget(doc(rect("small", { width: W - 1 }), image("bg")))).toEqual({ mode: "insert", index: 0 });
    expect(resolveDesignerBackgroundTarget(doc(rect("off", { x: 1 }), image("bg")))).toEqual({ mode: "insert", index: 0 });
    expect(resolveDesignerBackgroundTarget(doc(rect("rot", { rotation: 90 }), image("bg")))).toEqual({ mode: "insert", index: 0 });
    expect(resolveDesignerBackgroundTarget(doc(rect("kid", { parentId: "g" }), image("bg")))).toEqual({ mode: "insert", index: 0 });
    expect(resolveDesignerBackgroundTarget(doc(image("part", { height: 10 })))).toEqual({ mode: "insert", index: 0 });
  });
});

describe("designer builders", () => {
  it("replace changes only the assetId and mutates nothing", () => {
    const d = doc(rect("wash"), image("bg", { fit: "contain", permission: "image", opacity: 0.5 }), text("t"));
    const before = JSON.stringify(d);
    const next = replaceBackgroundAsset(d, "bg", "new");
    expect(JSON.stringify(d)).toBe(before);
    expect(next.nodes[1]).toEqual({ ...d.nodes[1], assetId: "new" });
    expect(next.nodes[0]).toBe(d.nodes[0]);
    expect(next.nodes[2]).toBe(d.nodes[2]);
    expect(next.background).toEqual(d.background);
  });

  it("insert adds a protected, full-artboard, cover image at the index and leaves the rest alone", () => {
    const d = doc(rect("wash"), text("t"));
    const before = JSON.stringify(d);
    const next = insertBackgroundImage(d, 1, "n1", "asset");
    expect(JSON.stringify(d)).toBe(before);
    expect(next.nodes.map((n) => n.id)).toEqual(["wash", "n1", "t"]);
    expect(next.nodes[1]).toEqual({ id: "n1", type: "image", name: "AI image", parentId: null, x: 0, y: 0, width: W, height: H, rotation: 0, opacity: 1, visible: true, permission: "protected", assetId: "asset", fit: "cover" });
    expect(next.background).toBe(d.background);
  });
});

describe("findEligibleMarketingBackground", () => {
  const manifest = (...ids: string[]) => ({ fields: ids.map((nodeId) => ({ nodeId, kind: "image" as const })) });
  const bg = (id: string, over: Partial<ImageNode> = {}) => image(id, { permission: "image", ...over });

  it("returns the bottom-most eligible image", () => {
    expect(findEligibleMarketingBackground(doc(bg("a"), bg("b")), manifest("b", "a"))).toBe("a");
  });
  it("needs a manifest image field (a text field or no field is not enough)", () => {
    expect(findEligibleMarketingBackground(doc(bg("a")), { fields: [{ nodeId: "a", kind: "text" }] })).toBeNull();
    expect(findEligibleMarketingBackground(doc(bg("a")), manifest())).toBeNull();
  });
  it("ignores nested, hidden, protected, partial, rotated, offset and non-image layers", () => {
    const d = doc(
      bg("nested", { parentId: "g" }),
      bg("hidden", { visible: false }),
      image("prot", { permission: "protected" }),
      bg("part", { width: W - 1 }),
      bg("rot", { rotation: 5 }),
      bg("off", { y: 2 }),
      rect("shape", { permission: "image" }),
    );
    expect(findEligibleMarketingBackground(d, manifest("nested", "hidden", "prot", "part", "rot", "off", "shape"))).toBeNull();
    expect(findEligibleMarketingBackground(doc(...d.nodes, bg("ok")), manifest("nested", "ok"))).toBe("ok");
  });
});

describe("withBackgroundOverride", () => {
  const text1: OverrideEntry = { nodeId: "t", text: "Hello" };
  it("adds the compact form when there is no entry, keeping the others in order", () => {
    const list: OverrideEntry[] = [text1];
    expect(withBackgroundOverride(list, "bg", "x")).toEqual([text1, { nodeId: "bg", assetId: "x" }]);
    expect(list).toEqual([text1]);
  });
  it("replaces the assetId of an existing compact entry in place", () => {
    expect(withBackgroundOverride([{ nodeId: "bg", assetId: "old" }, text1], "bg", "x")).toEqual([{ nodeId: "bg", assetId: "x" }, text1]);
  });
  it("keeps the other properties of a whole-layer entry", () => {
    const node = image("bg", { x: 10, width: 500, opacity: 0.4, fit: "cover", assetId: "old" });
    const list: OverrideEntry[] = [{ nodeId: "bg", node }];
    const out = withBackgroundOverride(list, "bg", "x");
    expect(out).toEqual([{ nodeId: "bg", node: { ...node, assetId: "x" } }]);
    expect(list[0]).toEqual({ nodeId: "bg", node }); // not mutated
  });
  it("refuses a text entry or a whole layer that is not an image", () => {
    expect(withBackgroundOverride([{ nodeId: "bg", text: "x" }], "bg", "a")).toBeNull();
    expect(withBackgroundOverride([{ nodeId: "bg", node: text("bg") }], "bg", "a")).toBeNull();
  });
});
