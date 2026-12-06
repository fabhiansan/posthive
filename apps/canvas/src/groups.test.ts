// Pure group transforms: nothing here needs Konva or a DOM.
import { describe, expect, it } from "vitest";
import { createDocument, type CanvasDocument, type CanvasNode, type GroupNode, type RectNode, type TextNode } from "./document";
import { groupBounds, moveSubtree, reorderSubtree, subtreeHasRotation, subtreeIds, transformSubtree } from "./groups";

const N = (over: Partial<CanvasNode> & Pick<CanvasNode, "id" | "type">): CanvasNode =>
  ({ name: over.id, parentId: null, x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, visible: true, permission: "protected", ...over }) as CanvasNode;

const rect = (over: Partial<RectNode> & Pick<RectNode, "id">): RectNode => N({ type: "rect", ...over }) as RectNode;
const group = (over: Partial<GroupNode> & Pick<GroupNode, "id">): GroupNode => N({ type: "group", ...over }) as GroupNode;
const text = (over: Partial<TextNode> & Pick<TextNode, "id">): TextNode =>
  N({ type: "text", text: "Hi", fontFamily: "Inter", fontSize: 20, fontStyle: "600", align: "left", lineHeight: 1.2, letterSpacing: 0, ...over }) as TextNode;

const docWith = (nodes: CanvasNode[]): CanvasDocument => ({ ...createDocument(), nodes });

const at = (doc: CanvasDocument, id: string): CanvasNode => {
  const n = doc.nodes.find((x) => x.id === id);
  if (!n) throw new Error(`missing ${id}`);
  return n;
};

const CENTRE = { x: 200, y: 200 };

describe("subtreeIds / subtreeHasRotation", () => {
  it("lists a subtree in document order and [] for an unknown id", () => {
    const doc = docWith([group({ id: "g" }), rect({ id: "r", parentId: "g" }), rect({ id: "x" }), group({ id: "ng", parentId: "g" }), rect({ id: "nr", parentId: "ng" })]);
    expect(subtreeIds(doc, "g")).toEqual(["g", "r", "ng", "nr"]);
    expect(subtreeIds(doc, "ng")).toEqual(["ng", "nr"]);
    expect(subtreeIds(doc, "nope")).toEqual([]);
  });

  it("sees rotation on any descendant node or clip, normalized mod 360", () => {
    const doc = docWith([group({ id: "g", clip: { x: 0, y: 0, width: 10, height: 10 } }), rect({ id: "r", parentId: "g" })]);
    expect(subtreeHasRotation(doc, "g")).toBe(false);
    expect(subtreeHasRotation(docWith([group({ id: "g" }), rect({ id: "r", parentId: "g", rotation: 360 })]), "g")).toBe(false);
    expect(subtreeHasRotation(docWith([{ ...at(doc, "r"), rotation: 45 }], ), "g")).toBe(true);
    expect(subtreeHasRotation(docWith([group({ id: "g", clip: { x: 0, y: 0, width: 10, height: 10, rotation: -90 } })]), "g")).toBe(true);
    expect(subtreeHasRotation(doc, "nope")).toBe(false);
  });
});

describe("groupBounds", () => {
  it("encloses all four rotated corners of a rotated child", () => {
    const doc = docWith([group({ id: "g" }), rect({ id: "r", parentId: "g", x: 100, y: 100, width: 100, height: 50, rotation: 90 })]);
    // corners of 100x50 turned 90° about (100,100) span x 50..100, y 100..200
    expect(groupBounds(doc, "g")).toEqual({ x: 50, y: 100, width: 50, height: 100 });
  });

  it("falls back to the stored box for an empty group and null for non-groups", () => {
    const doc = docWith([group({ id: "g", x: 10, y: 20, width: 30, height: 40 }), rect({ id: "r" })]);
    expect(groupBounds(doc, "g")).toEqual({ x: 10, y: 20, width: 30, height: 40 });
    expect(groupBounds(doc, "r")).toBeNull();
    expect(groupBounds(doc, "nope")).toBeNull();
  });
});

describe("moveSubtree", () => {
  it("translates nodes, nested groups and clips together, leaves others alone, and never mutates the input", () => {
    const doc = docWith([
      group({ id: "g", x: 100, y: 100, width: 200, height: 200, clip: { x: 110, y: 110, width: 180, height: 180 } }),
      rect({ id: "r", parentId: "g", x: 150, y: 150, width: 50, height: 50 }),
      group({ id: "ng", parentId: "g", x: 200, y: 120, width: 60, height: 60 }),
      rect({ id: "nr", parentId: "ng", x: 210, y: 130, width: 20, height: 20 }),
      rect({ id: "x", x: 500, y: 500 }),
    ]);
    const before = structuredClone(doc);
    const out = moveSubtree(doc, "g", 10, 20) as CanvasDocument;
    expect("error" in out).toBe(false);
    expect([at(out, "g"), at(out, "r"), at(out, "ng"), at(out, "nr")].map((n) => [n.x, n.y])).toEqual([[110, 120], [160, 170], [210, 140], [220, 150]]);
    expect((at(out, "g") as GroupNode).clip).toEqual({ x: 120, y: 130, width: 180, height: 180 });
    expect([at(out, "x").x, at(out, "x").y]).toEqual([500, 500]);
    expect(doc).toEqual(before);
  });
});

describe("transformSubtree", () => {
  const rotatedDoc = () =>
    docWith([group({ id: "g", x: 100, y: 100, width: 200, height: 200, clip: { x: 120, y: 120, width: 160, height: 160 } }), rect({ id: "r", parentId: "g", x: 150, y: 150, width: 100, height: 100 })]);

  it("rotates about the pivot exactly: box corners, rotations and clip centre", () => {
    const out = transformSubtree(rotatedDoc(), "g", { pivot: CENTRE, rotate: 90 }) as CanvasDocument;
    expect([at(out, "g").x, at(out, "g").y, at(out, "g").rotation]).toEqual([300, 100, 90]);
    expect([at(out, "r").x, at(out, "r").y, at(out, "r").rotation]).toEqual([250, 150, 90]);
    expect((at(out, "g") as GroupNode).clip).toEqual({ x: 120, y: 120, width: 160, height: 160, rotation: 90 });
    expect([at(out, "g").width, at(out, "g").height]).toEqual([200, 200]);
  });

  it("scales uniformly exactly once across descendants, text, strokes and clip", () => {
    const doc = docWith([
      group({ id: "g", x: 0, y: 0, width: 100, height: 100, clip: { x: 10, y: 10, width: 80, height: 80, radius: 4 } }),
      rect({ id: "r", parentId: "g", x: 20, y: 20, width: 40, height: 40, strokeWidth: 4, cornerRadius: 6, strokes: [{ paint: { type: "solid", color: "#000000" }, width: 3 }] }),
      text({ id: "t", parentId: "g", x: 30, y: 30, width: 50, height: 30, fontSize: 24 }),
    ]);
    const out = transformSubtree(doc, "g", { pivot: { x: 0, y: 0 }, scaleX: 2, scaleY: 2 }) as CanvasDocument;
    const r = at(out, "r") as RectNode;
    expect([r.x, r.y, r.width, r.height, r.strokeWidth, r.cornerRadius]).toEqual([40, 40, 80, 80, 8, 12]);
    expect(r.strokes?.[0].width).toBe(6);
    const t = at(out, "t") as TextNode;
    expect([t.x, t.y, t.width, t.height, t.fontSize]).toEqual([60, 60, 100, 60, 48]);
    expect((at(out, "g") as GroupNode).clip).toEqual({ x: 20, y: 20, width: 160, height: 160, radius: 8 });
    expect([at(out, "g").width, at(out, "g").height]).toEqual([200, 200]);
  });

  it("allows non-uniform scale on axis-aligned content", () => {
    const out = transformSubtree(rotatedDoc(), "g", { pivot: { x: 0, y: 0 }, scaleX: 2, scaleY: 1 }) as CanvasDocument;
    expect([at(out, "r").x, at(out, "r").y, at(out, "r").width]).toEqual([300, 150, 200]);
  });

  it("refuses non-uniform scale over turned content, changing nothing", () => {
    const doc = rotatedDoc();
    const turned = docWith([group({ id: "g" }), rect({ id: "r", parentId: "g", rotation: 45 })]);
    const before = structuredClone(turned);
    expect(transformSubtree(turned, "g", { pivot: { x: 0, y: 0 }, scaleX: 2, scaleY: 1 })).toEqual({ error: "GROUP_SHEAR" });
    expect(turned).toEqual(before);
  });

  it("refuses the whole gesture when any result would breach a limit", () => {
    const before = structuredClone(rotatedDoc());
    expect(transformSubtree(rotatedDoc(), "g", { pivot: { x: 0, y: 0 }, scaleX: 300, scaleY: 300 })).toEqual({ error: "GROUP_LIMIT" }); // 200 → 60,000 wide
    expect(transformSubtree(rotatedDoc(), "g", { pivot: { x: 0, y: 0 }, translateX: 200_000 })).toEqual({ error: "GROUP_LIMIT" }); // x past 100,000
    const turned = docWith([group({ id: "g" }), rect({ id: "r", parentId: "g", rotation: 3550 })]);
    expect(transformSubtree(turned, "g", { pivot: { x: 0, y: 0 }, rotate: 90 })).toEqual({ error: "GROUP_LIMIT" }); // 3640 > 3600
    expect(transformSubtree(rotatedDoc(), "g", { pivot: { x: 0, y: 0 }, scaleX: 0, scaleY: 1 })).toEqual({ error: "GROUP_LIMIT" });
    expect(rotatedDoc()).toEqual(before);
  });

  it("transforms an empty group's own box and answers GROUP_NOT_FOUND for unknown or non-group ids", () => {
    const doc = docWith([group({ id: "g", x: 100, y: 100, width: 50, height: 50 }), rect({ id: "r" })]);
    const out = transformSubtree(doc, "g", { pivot: { x: 125, y: 125 }, rotate: 90 }) as CanvasDocument;
    expect([at(out, "g").x, at(out, "g").y, at(out, "g").rotation]).toEqual([150, 100, 90]);
    expect(transformSubtree(doc, "nope", { pivot: CENTRE, rotate: 90 })).toEqual({ error: "GROUP_NOT_FOUND" });
    expect(transformSubtree(doc, "r", { pivot: CENTRE, rotate: 90 })).toEqual({ error: "GROUP_NOT_FOUND" });
  });

  it("returns the same document for a no-op gesture", () => {
    const doc = rotatedDoc();
    expect(transformSubtree(doc, "g", { pivot: CENTRE, translateX: 0, translateY: 0, rotate: 0, scaleX: 1, scaleY: 1 })).toBe(doc);
    expect(transformSubtree(doc, "g", { pivot: CENTRE })).toBe(doc);
  });

  it("transforms nested groups exactly once and leaves the outer tree alone when an inner group moves", () => {
    const doc = docWith([
      group({ id: "o", x: 0, y: 0, width: 300, height: 300 }),
      group({ id: "i", parentId: "o", x: 50, y: 50, width: 100, height: 100 }),
      rect({ id: "rc", parentId: "i", x: 60, y: 60, width: 20, height: 20 }),
      rect({ id: "s", x: 400, y: 400 }),
    ]);
    const out = transformSubtree(doc, "o", { pivot: { x: 0, y: 0 }, translateX: 10, translateY: 10 }) as CanvasDocument;
    expect([at(out, "o"), at(out, "i"), at(out, "rc"), at(out, "s")].map((n) => [n.x, n.y])).toEqual([[10, 10], [60, 60], [70, 70], [400, 400]]);
    const inner = transformSubtree(doc, "i", { pivot: { x: 0, y: 0 }, translateX: 5, translateY: 5 }) as CanvasDocument;
    expect([at(inner, "i").x, at(inner, "i").y, at(inner, "rc").x, at(inner, "rc").y]).toEqual([55, 55, 65, 65]);
    expect([at(inner, "o").x, at(inner, "o").y, at(inner, "s").x, at(inner, "s").y]).toEqual([0, 0, 400, 400]);
  });
});

describe("reorderSubtree", () => {
  it("moves a group's whole block over one sibling, preserving order inside both blocks", () => {
    const doc = docWith([rect({ id: "a" }), group({ id: "g" }), rect({ id: "c", parentId: "g" }), rect({ id: "b" })]);
    const up = reorderSubtree(doc, "g", "up");
    expect(up.nodes.map((n) => n.id)).toEqual(["a", "b", "g", "c"]);
    expect(reorderSubtree(up, "g", "down").nodes.map((n) => n.id)).toEqual(["a", "g", "c", "b"]);
  });

  it("moves a leaf over a group's whole block and treats both ends as no-ops", () => {
    const doc = docWith([rect({ id: "a" }), group({ id: "g" }), rect({ id: "c", parentId: "g" }), rect({ id: "b" })]);
    expect(reorderSubtree(doc, "a", "up").nodes.map((n) => n.id)).toEqual(["g", "c", "a", "b"]);
    expect(reorderSubtree(doc, "a", "down")).toBe(doc);
    expect(reorderSubtree(doc, "b", "up")).toBe(doc);
  });

  it("reassembles an interleaved subtree as one block", () => {
    const doc = docWith([group({ id: "g" }), rect({ id: "x" }), rect({ id: "c", parentId: "g" }), rect({ id: "b" })]);
    expect(reorderSubtree(doc, "g", "up").nodes.map((n) => n.id)).toEqual(["x", "b", "g", "c"]);
    expect(reorderSubtree(doc, "g", "down")).toBe(doc); // already at the back: no change
  });
});

describe("legacy flat documents", () => {
  it("are safe for every group query", () => {
    const doc = docWith([rect({ id: "r1" }), text({ id: "t1" })]);
    expect(subtreeIds(doc, "r1")).toEqual(["r1"]);
    expect(groupBounds(doc, "r1")).toBeNull();
    expect(groupBounds(doc, "t1")).toBeNull();
    expect(subtreeHasRotation(doc, "r1")).toBe(false);
    expect(transformSubtree(doc, "r1", { pivot: { x: 0, y: 0 }, rotate: 90 })).toEqual({ error: "GROUP_NOT_FOUND" });
  });
});
