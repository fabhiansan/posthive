// The editor's pure logic: undo/redo history and document operations. Nothing here needs Konva or a DOM.
import { describe, expect, it } from "vitest";
import {
  addNode,
  applyOverrides,
  canAdd,
  cleanName,
  clearOverride,
  containCrop,
  coverCrop,
  createDocument,
  createImage,
  createShape,
  createText,
  editableLayers,
  foldScale,
  imageShapeProps,
  isContainer,
  konvaFill,
  konvaStroke,
  limitPatch,
  moveNode,
  nodeById,
  nodeFills,
  nodeStrokes,
  normalizeOverrides,
  normalizePathData,
  paintPlan,
  paintTotals,
  removeNode,
  sameOverrides,
  scalePath,
  setOverride,
  textRoom,
  textTotal,
  updateNode,
  type CanvasDocument,
  type CanvasNode,
  type FieldManifest,
  type NodePatch,
  type OverrideEntry,
  type Paint,
  type StrokePaint,
} from "./document";
import { canUndo, canRedo, commit, createHistory, MAX_HISTORY, redo, seal, undo } from "./history";
import { LIMITS } from "./limits";

const MAX_NODES = LIMITS.nodes;

const ids = (doc: CanvasDocument) => doc.nodes.map((n) => n.id);

function docWith(n: number): CanvasDocument {
  let doc = createDocument();
  for (let i = 0; i < n; i++) doc = addNode(doc, { ...createShape(doc, "rect"), id: `n${i}` });
  return doc;
}

describe("history", () => {
  it("undoes and redoes one entry per commit", () => {
    let h = createHistory(0);
    h = commit(h, 1);
    h = commit(h, 2);
    expect(h.present).toBe(2);
    h = undo(h);
    expect(h.present).toBe(1);
    h = undo(h);
    expect(h.present).toBe(0);
    expect(canUndo(h)).toBe(false);
    expect(undo(h)).toBe(h); // nothing more to undo
    h = redo(h);
    h = redo(h);
    expect(h.present).toBe(2);
    expect(canRedo(h)).toBe(false);
    expect(redo(h)).toBe(h);
  });

  it("a new edit clears redo", () => {
    let h = commit(commit(createHistory(0), 1), 2);
    h = undo(h);
    expect(canRedo(h)).toBe(true);
    h = commit(h, 9);
    expect(canRedo(h)).toBe(false);
    expect(h.future).toEqual([]);
  });

  it("ignores a commit that changes nothing", () => {
    const h = createHistory({ a: 1 });
    expect(commit(h, h.present)).toBe(h);
  });

  it("merges edits that share a key into one undo step", () => {
    let h = createHistory("");
    h = commit(h, "h", "text:1");
    h = commit(h, "he", "text:1");
    h = commit(h, "hel", "text:1");
    expect(h.past).toEqual([""]);
    expect(undo(h).present).toBe("");
  });

  it("starts a new step when the key changes, is missing, or was sealed", () => {
    let h = commit(createHistory(0), 1, "a");
    h = commit(h, 2, "b");
    expect(h.past).toEqual([0, 1]);
    h = commit(h, 3); // no key
    h = commit(h, 4); // no key: never merges
    expect(h.past).toEqual([0, 1, 2, 3]);

    let s = commit(createHistory(0), 1, "a");
    s = seal(s);
    s = commit(s, 2, "a");
    expect(s.past).toEqual([0, 1]);
  });

  it("a merged edit still clears redo, and undo ends the merge", () => {
    let h = commit(commit(createHistory(0), 1, "k"), 2, "k");
    h = undo(h);
    expect(h.lastKey).toBeNull();
    h = commit(h, 5, "k");
    expect(h.past).toEqual([0]);
    expect(h.future).toEqual([]);
  });

  it(`keeps at most ${MAX_HISTORY} steps, dropping the oldest`, () => {
    let h = createHistory(0);
    for (let i = 1; i <= MAX_HISTORY + 20; i++) h = commit(h, i);
    expect(h.past).toHaveLength(MAX_HISTORY);
    expect(h.past[0]).toBe(20);
    expect(h.present).toBe(MAX_HISTORY + 20);
  });
});

describe("document operations", () => {
  it("never mutate the document they are given", () => {
    const doc = docWith(3);
    const frozen = JSON.stringify(doc);
    updateNode(doc, "n0", { x: 5 });
    moveNode(doc, "n0", "top");
    removeNode(doc, "n1");
    addNode(doc, createText(doc));
    expect(JSON.stringify(doc)).toBe(frozen);
  });

  it("adds new layers on top, centered, with numbered names", () => {
    let doc = createDocument();
    const a = createShape(doc, "rect");
    doc = addNode(doc, a);
    const b = createShape(doc, "rect");
    doc = addNode(doc, b);
    expect(ids(doc)).toEqual([a.id, b.id]);
    expect([a.name, b.name]).toEqual(["Rectangle 1", "Rectangle 2"]);
    expect(a.x + a.width / 2).toBeCloseTo(doc.width / 2, 1);
    expect(a.y + a.height / 2).toBeCloseTo(doc.height / 2, 1);
    expect(a.permission).toBe("protected");
  });

  it(`stops at ${MAX_NODES} layers`, () => {
    const full = docWith(MAX_NODES);
    expect(addNode(full, createShape(full, "ellipse"))).toBe(full);
  });

  it("sizes an imported image to fit inside the artboard, keeping its proportions", () => {
    const doc = createDocument();
    const wide = createImage(doc, { id: "a", width: 4000, height: 1000, name: "logo.svg" });
    expect(wide.width / wide.height).toBeCloseTo(4, 1);
    expect(wide.width).toBeLessThanOrEqual(doc.width * 0.6 + 1);
    expect(wide.name).toBe("logo.svg");
    const tall = createImage(doc, { id: "b", width: 10, height: 1000 });
    expect(tall.height).toBeLessThanOrEqual(doc.height * 0.6 + 1);
    expect(tall.width).toBeGreaterThanOrEqual(1);
  });

  it("updateNode changes one layer, and returns the same document when nothing changes", () => {
    const doc = docWith(2);
    const moved = updateNode(doc, "n0", { x: 10, y: 20 });
    expect(nodeById(moved, "n0")).toMatchObject({ x: 10, y: 20 });
    expect(nodeById(moved, "n1")).toBe(nodeById(doc, "n1"));
    expect(updateNode(moved, "n0", { x: 10 })).toBe(moved);
    expect(updateNode(doc, "missing", { x: 1 })).toBe(doc);
  });

  it("keeps a text layer's height estimate in step with its text and size", () => {
    let doc = addNode(createDocument(), { ...createText(createDocument()), id: "t" });
    const one = nodeById(doc, "t")!.height;
    doc = updateNode(doc, "t", { text: "a\nb\nc" });
    expect(nodeById(doc, "t")!.height).toBeCloseTo(one * 3, 1);
    doc = updateNode(doc, "t", { fontSize: 36 });
    expect(nodeById(doc, "t")!.height).toBeCloseTo(36 * 1.2 * 3, 1);
  });

  it("removes a layer together with anything grouped under it", () => {
    let doc = docWith(3);
    doc = updateNode(doc, "n1", { parentId: "n0" });
    expect(ids(removeNode(doc, "n0"))).toEqual(["n2"]);
    expect(ids(removeNode(doc, "n2"))).toEqual(["n0", "n1"]);
    expect(removeNode(doc, "missing")).toBe(doc);
  });

  describe("moveNode", () => {
    const doc = docWith(4); // n0 (bottom) .. n3 (top)
    it.each([
      ["up", "n1", ["n0", "n2", "n1", "n3"]],
      ["down", "n2", ["n0", "n2", "n1", "n3"]],
      ["top", "n0", ["n1", "n2", "n3", "n0"]],
      ["bottom", "n3", ["n3", "n0", "n1", "n2"]],
    ] as const)("%s", (to, id, expected) => {
      expect(ids(moveNode(doc, id, to))).toEqual(expected);
    });
    it("does nothing at the ends", () => {
      expect(moveNode(doc, "n3", "up")).toBe(doc);
      expect(moveNode(doc, "n3", "top")).toBe(doc);
      expect(moveNode(doc, "n0", "down")).toBe(doc);
      expect(moveNode(doc, "missing", "up")).toBe(doc);
    });
    it("reorders only among siblings", () => {
      let d = updateNode(doc, "n1", { parentId: "g" });
      d = updateNode(d, "n3", { parentId: "g" });
      // top level: n0, n2. group g: n1, n3 (interleaved in the array)
      expect(ids(moveNode(d, "n0", "up"))).toEqual(["n2", "n1", "n0", "n3"]);
      expect(ids(moveNode(d, "n1", "up"))).toEqual(["n0", "n3", "n2", "n1"]);
    });
  });

  describe("foldScale", () => {
    const doc = docWith(1);
    it("turns the scale left by a resize into width and height", () => {
      const n = nodeById(doc, "n0")!;
      expect(foldScale(n, 2, 0.5)).toEqual({ width: n.width * 2, height: n.height * 0.5 });
    });
    it("never goes below 1px", () => {
      expect(foldScale(nodeById(doc, "n0")!, 0, 0)).toEqual({ width: 1, height: 1 });
    });
    it("grows text by its width, and its font by the vertical scale", () => {
      const t = createText(createDocument());
      expect(foldScale(t, 1.5, 1)).toEqual({ width: t.width * 1.5, fontSize: t.fontSize });
      expect(foldScale(t, 2, 2)).toEqual({ width: t.width * 2, fontSize: t.fontSize * 2 });
    });
  });

  describe("path layers", () => {
    const empty = createDocument();
    const pathNode = (extra: Record<string, unknown> = {}) =>
      ({ ...createShape(empty, "rect"), id: "p", type: "path", name: "Path 1", path: "M0 0L1000 0L1000 1000Z", width: 200, height: 100, ...extra }) as unknown as CanvasNode;
    const pathDoc = () => addNode(empty, pathNode());

    it("is added like any layer and keeps its fields through an edit", () => {
      const doc = updateNode(pathDoc(), "p", { x: 5, rotation: 30, opacity: 0.5, fill: "#112233", fillRule: "evenodd" });
      expect(nodeById(doc, "p")).toMatchObject({ type: "path", x: 5, rotation: 30, opacity: 0.5, fill: "#112233", fillRule: "evenodd", path: "M0 0L1000 0L1000 1000Z" });
    });

    it("foldScale is relative like every layer: a path is drawn in pixels, so Konva leaves scale 1 on an untouched one", () => {
      expect(foldScale(pathNode(), 2, 0.5)).toEqual({ width: 400, height: 50 });
      expect(foldScale(pathNode(), 1, 1)).toEqual({ width: 200, height: 100 }); // unchanged
      expect(foldScale(pathNode(), 1e9, 0)).toEqual({ width: LIMITS.size.max, height: LIMITS.size.min });
      expect(foldScale(pathNode(), Number.NaN, 0.0004)).toEqual({ width: 200, height: 1 });
    });

    it("limitPatch accepts valid path data and a fill rule, and drops the rest", () => {
      const n = pathNode();
      expect(limitPatch(n, { path: "M10 10 C 20,20 30,30 40,40 Z", fillRule: "nonzero" })).toEqual({ path: "M10 10 C 20,20 30,30 40,40 Z", fillRule: "nonzero" });
      expect(limitPatch(n, { fillRule: undefined })).toEqual({ fillRule: undefined });
      for (const bad of ["", "L0 0", "m0 0", "M0 0A5 5 0 0 1 10 10", "M0 0<", 'M0 0"', "M0 0\u0000", 5, null, "M0 0" + "L1 1".repeat(LIMITS.path.length)]) {
        expect(limitPatch(n, patch("path", bad)), String(bad).slice(0, 20)).toEqual({});
      }
      expect(limitPatch(n, patch("fillRule", "other"))).toEqual({});
      expect(limitPatch(n, { path: "M" + "0".repeat(LIMITS.path.length - 1) }).path).toHaveLength(LIMITS.path.length);
    });

    it("a path field is dropped on any other layer, and the layer stays protected", () => {
      expect(limitPatch(createShape(empty, "rect"), { path: "M0 0" })).toEqual({});
      expect(limitPatch(pathNode(), { permission: "text" })).toEqual({});
      expect(limitPatch(pathNode(), { permission: "image" })).toEqual({});
    });
  });

  it("coverCrop fills the box without distortion, centered", () => {
    const wide = coverCrop(200, 100, 100, 100); // a wide image in a square box loses its sides
    expect(wide).toEqual({ x: 50, y: 0, width: 100, height: 100 });
    const tall = coverCrop(100, 200, 100, 100);
    expect(tall).toEqual({ x: 0, y: 50, width: 100, height: 100 });
    const same = coverCrop(300, 150, 600, 300);
    expect(same).toEqual({ x: 0, y: 0, width: 300, height: 150 });
  });

  it("imageShapeProps keeps the stored corner radius and picks the right crop", () => {
    const image = { naturalWidth: 200, naturalHeight: 100 };
    const cover = imageShapeProps({ width: 100, height: 100, cornerRadius: 12, fit: "cover" }, image);
    expect(cover.cornerRadius).toBe(12);
    expect(cover.crop).toEqual(coverCrop(200, 100, 100, 100));
    expect(imageShapeProps({ width: 100, height: 100, fit: "contain" }, image).crop).toEqual(containCrop(200, 100, 100, 100));
    expect(imageShapeProps({ width: 100, height: 100, fit: "cover" }, image).cornerRadius).toBe(0);
  });
});

// ── Limits: normal editing cannot produce a document the server would refuse ──────────────────────
// Whole documents are checked against the server's real schema in apps/api/src/lib/canvas.test.ts (random operations, the factories and the largest document), so this file cannot drift from it.

const rectDoc = () => addNode(createDocument(), { ...createShape(createDocument(), "rect"), id: "r" });
const textDoc1 = () => addNode(createDocument(), { ...createText(createDocument()), id: "t" });
const imageDoc = () => addNode(createDocument(), { ...createImage(createDocument(), { id: "asset-1", width: 100, height: 100 }), id: "i" });
const field = (doc: CanvasDocument, id: string, key: string) => (nodeById(doc, id) as unknown as Record<string, unknown>)[key];
const patch = (key: string, value: unknown) => ({ [key]: value }) as NodePatch;

/** A document of text layers with exactly these lengths, built directly so the caps cannot interfere. */
function textDocOf(lengths: number[]): CanvasDocument {
  const doc = createDocument();
  return { ...doc, nodes: lengths.map((length, i) => ({ ...createText(doc), id: `t${i}`, name: `Text ${i}`, text: "a".repeat(length) })) };
}

const NOT_NUMBERS: unknown[] = [Number.NaN, Infinity, -Infinity, "5", null, true, {}, []];

describe("every numeric field stays inside its limit", () => {
  describe.each([
    ["x", LIMITS.position],
    ["y", LIMITS.position],
    ["width", LIMITS.size],
    ["height", LIMITS.size],
    ["rotation", LIMITS.rotation],
    ["opacity", LIMITS.opacity],
    ["strokeWidth", LIMITS.strokeWidth],
    ["cornerRadius", LIMITS.cornerRadius],
  ] as const)("%s", (key, { min, max }) => {
    const set = (v: unknown) => field(updateNode(rectDoc(), "r", patch(key, v)), "r", key);
    it("keeps the limits themselves", () => {
      expect(set(min)).toBe(min);
      expect(set(max)).toBe(max);
    });
    it("clamps a value beyond them", () => {
      expect(set(max + 1)).toBe(max);
      expect(set(min - 1)).toBe(min);
      expect(set(1e12)).toBe(max);
      expect(set(-1e12)).toBe(min);
    });
    it("ignores what is not a finite number", () => {
      const doc = rectDoc();
      for (const bad of NOT_NUMBERS) expect(updateNode(doc, "r", patch(key, bad))).toBe(doc);
    });
  });

  describe.each([
    ["fontSize", LIMITS.text.fontSize],
    ["lineHeight", LIMITS.text.lineHeight],
    ["letterSpacing", LIMITS.text.letterSpacing],
  ] as const)("text %s", (key, { min, max }) => {
    const set = (v: unknown) => field(updateNode(textDoc1(), "t", patch(key, v)), "t", key);
    it("keeps the limits, clamps beyond them, ignores non-numbers", () => {
      expect(set(min)).toBe(min);
      expect(set(max)).toBe(max);
      expect(set(max + 1)).toBe(max);
      expect(set(min - 1)).toBe(min);
      const doc = textDoc1();
      for (const bad of NOT_NUMBERS) expect(updateNode(doc, "t", patch(key, bad))).toBe(doc);
    });
  });

  it("holds a shadow to its limits and drops a malformed one", () => {
    const ok = field(updateNode(rectDoc(), "r", { shadow: { color: "#000000", blur: 9999, offsetX: -9999, offsetY: 9999, opacity: 7 } }), "r", "shadow");
    expect(ok).toEqual({ color: "#000000", blur: LIMITS.shadow.blur.max, offsetX: LIMITS.shadow.offset.min, offsetY: LIMITS.shadow.offset.max, opacity: 1 });
    const doc = rectDoc();
    for (const bad of [{ color: "red", blur: 1, offsetX: 0, offsetY: 0, opacity: 1 }, { color: "#000000" }, "x", 5, null]) {
      expect(updateNode(doc, "r", patch("shadow", bad))).toBe(doc);
    }
  });
});

describe("enums, colours, ids and types", () => {
  it("accepts a known font, weight, alignment and fit, and ignores anything else", () => {
    const doc = textDoc1();
    expect(field(updateNode(doc, "t", { fontFamily: "Barlow" }), "t", "fontFamily")).toBe("Barlow");
    expect(field(updateNode(doc, "t", { fontStyle: "400" }), "t", "fontStyle")).toBe("400");
    expect(field(updateNode(doc, "t", { fontStyle: "700" }), "t", "fontStyle")).toBe("700");
    expect(field(updateNode(doc, "t", { align: "center" }), "t", "align")).toBe("center");
    for (const [key, bad] of [["fontFamily", "Comic Sans"], ["fontStyle", "300"], ["fontStyle", 600], ["align", "justify"], ["align", null]] as const) {
      expect(updateNode(doc, "t", patch(key, bad))).toBe(doc);
    }
    const image = imageDoc();
    expect(field(updateNode(image, "i", { fit: "contain" }), "i", "fit")).toBe("contain");
    expect(updateNode(image, "i", patch("fit", "stretch"))).toBe(image);
  });

  it("accepts #rrggbb only", () => {
    const doc = rectDoc();
    expect(field(updateNode(doc, "r", { fill: "#abcdef" }), "r", "fill")).toBe("#abcdef");
    for (const bad of ["red", "#fff", "#GGGGGG", "#12345678", "javascript:alert(1)", "url(#a)", "", 5, null]) {
      expect(updateNode(doc, "r", patch("fill", bad))).toBe(doc);
      expect(updateNode(doc, "r", patch("stroke", bad))).toBe(doc);
    }
  });

  it("accepts an asset id that is plain, and nothing that could change a URL", () => {
    const doc = imageDoc();
    expect(field(updateNode(doc, "i", { assetId: "abc_12-3" }), "i", "assetId")).toBe("abc_12-3");
    for (const bad of ["../x", "https://evil.example/x.png", "//evil.example", "a/b", "a\\b", "a?b", "a#b", "a%2e", "a b", "", "x".repeat(65), 5, null]) {
      expect(updateNode(doc, "i", patch("assetId", bad))).toBe(doc);
    }
  });

  it("ignores a field the layer's type does not have, and unknown keys", () => {
    const rect = rectDoc();
    expect(updateNode(rect, "r", patch("text", "hi"))).toBe(rect);
    expect(updateNode(rect, "r", patch("fontSize", 20))).toBe(rect);
    expect(updateNode(rect, "r", patch("assetId", "abc"))).toBe(rect);
    expect(updateNode(textDoc1(), "t", patch("assetId", "abc"))).toSatisfy((d: CanvasDocument) => field(d, "t", "assetId") === undefined);
    expect(updateNode(rect, "r", patch("foo", 1))).toBe(rect);
    expect(updateNode(rect, "r", JSON.parse('{"__proto__": {"x": 1}, "url": "https://evil.example"}'))).toBe(rect);
    expect(limitPatch(nodeById(rect, "r")!, { x: Number.NaN, y: 5, ...patch("foo", 1) })).toEqual({ y: 5 });
  });

  it("allows a layer permission only on the type it is for", () => {
    const rect = rectDoc();
    expect(updateNode(rect, "r", { permission: "text" })).toBe(rect);
    expect(updateNode(rect, "r", { permission: "image" })).toBe(rect);
    expect(updateNode(textDoc1(), "t", { permission: "image" })).toSatisfy((d: CanvasDocument) => field(d, "t", "permission") === "protected");
    expect(field(updateNode(textDoc1(), "t", { permission: "text" }), "t", "permission")).toBe("text");
    expect(field(updateNode(imageDoc(), "i", { permission: "image" }), "i", "permission")).toBe("image");
  });

  it("ignores a visibility that is not a boolean, and clears an optional field with undefined", () => {
    const doc = rectDoc();
    expect(updateNode(doc, "r", patch("visible", "yes"))).toBe(doc);
    expect(field(updateNode(doc, "r", { visible: false }), "r", "visible")).toBe(false);
    const stroked = updateNode(doc, "r", { stroke: "#000000", strokeWidth: 4 });
    const cleared = updateNode(stroked, "r", { stroke: undefined, strokeWidth: undefined });
    expect("stroke" in (nodeById(cleared, "r") as object)).toBe(false);
    expect("strokeWidth" in (nodeById(cleared, "r") as object)).toBe(false);
  });

  it("only checks the shape of a parent id", () => {
    const doc = rectDoc();
    expect(field(updateNode(doc, "r", { parentId: "g1" }), "r", "parentId")).toBe("g1");
    expect(updateNode(doc, "r", patch("parentId", "a/b"))).toBe(doc);
    expect(updateNode(doc, "r", { parentId: null })).toBe(doc); // already null
  });
});

describe("names are trimmed; text content never is", () => {
  it("cleans a layer name", () => {
    expect(cleanName("  Layer  ")).toBe("Layer");
    expect(cleanName("a\nb\tc")).toBe("a b c");
    expect(cleanName("")).toBeNull();
    expect(cleanName("   ")).toBeNull();
    expect(cleanName("\u0000\u0001\u007f")).toBeNull();
    expect(cleanName("a\ud83db")).toBe("ab"); // an unpaired surrogate cannot be stored
    expect(cleanName("a😀b")).toBe("a😀b");
    expect(cleanName("x".repeat(81))).toHaveLength(LIMITS.nodeName.max);
    expect(cleanName("x".repeat(LIMITS.nodeName.max))).toHaveLength(LIMITS.nodeName.max);
    expect(cleanName("x".repeat(79) + "😀")).toBe("x".repeat(79)); // never half an emoji
    expect(cleanName("x".repeat(100), LIMITS.designName.max)).toHaveLength(LIMITS.designName.max);
  });

  it("applies it to a rename, and ignores a blank one", () => {
    const doc = rectDoc();
    expect(field(updateNode(doc, "r", { name: "  Hero  " }), "r", "name")).toBe("Hero");
    expect(updateNode(doc, "r", { name: "   " })).toBe(doc);
    expect(updateNode(doc, "r", patch("name", 5))).toBe(doc);
    expect(field(updateNode(doc, "r", { name: "y".repeat(500) }), "r", "name")).toHaveLength(LIMITS.nodeName.max);
  });

  it.each([
    ["leading spaces", "  leading"],
    ["trailing spaces", "trailing  "],
    ["blank lines around", "\n\nblank lines\n\n"],
    ["a line break", "line1\nline2"],
    ["Windows line endings", "a\r\nb"],
    ["a tab", "\ttab"],
    ["only spaces", "   "],
    ["only a line break", "\n"],
    ["nothing at all", ""],
    ["non-Latin text and an emoji", "日本語 😀 emoji"],
    ["a control character", "a\u0001b"],
  ])("keeps text exactly, byte for byte: %s", (_label, text) => {
    const next = updateNode(textDoc1(), "t", { text });
    expect(field(next, "t", "text")).toBe(text);
  });

  it("removes only what cannot be stored: NUL and unpaired surrogates", () => {
    expect(field(updateNode(textDoc1(), "t", { text: "a\u0000b" }), "t", "text")).toBe("ab");
    expect(field(updateNode(textDoc1(), "t", { text: "x\ud83d" }), "t", "text")).toBe("x");
    expect(field(updateNode(textDoc1(), "t", { text: "\ude00y" }), "t", "text")).toBe("y");
    expect(field(updateNode(textDoc1(), "t", { text: "😀" }), "t", "text")).toBe("😀");
  });

  it("cuts an over-long text at the layer limit without splitting an emoji", () => {
    const long = field(updateNode(textDoc1(), "t", { text: "z".repeat(LIMITS.text.length + 50) }), "t", "text") as string;
    expect(long).toHaveLength(LIMITS.text.length);
    const emoji = field(updateNode(textDoc1(), "t", { text: "z".repeat(LIMITS.text.length - 1) + "😀" }), "t", "text") as string;
    expect(emoji).toBe("z".repeat(LIMITS.text.length - 1));
  });
});

describe("the text budget", () => {
  const cap = LIMITS.totalText;
  const full = LIMITS.text.length;

  it("textRoom is the layer's text plus what is left of the budget, up to one layer's limit, never below what it holds", () => {
    expect(textRoom(textDocOf([10]), "t0")).toBe(full); // plenty left
    const near = textDocOf([10, ...Array(15).fill(full), cap - 10 - 15 * full - 10]); // 10 characters left in the budget
    expect(textTotal(near)).toBe(cap - 10);
    expect(textRoom(near, "t0")).toBe(20); // 10 it holds + 10 left
    const atCap = textDocOf(Array(cap / full).fill(full));
    expect(textTotal(atCap)).toBe(cap);
    expect(textRoom(atCap, "t0")).toBe(full); // nothing left, but it may keep what it has
    const over = textDocOf([...Array(cap / full).fill(full), 3000]); // already over the budget (an older document)
    expect(textRoom(over, "t16")).toBe(3000); // may be edited or shortened, not lengthened
    expect(textRoom(over, "t0")).toBe(full);
    const longer = textDocOf([full + 1000]); // longer than one layer may be: still never cut
    expect(textRoom(longer, "t0")).toBe(full + 1000);
    expect(textRoom(rectDoc(), "r")).toBe(0); // not a text layer
    expect(textRoom(rectDoc(), "missing")).toBe(0);
  });

  it("editing a long text at the cap does not truncate it", () => {
    const doc = textDocOf(Array(cap / full).fill(full));
    const middle = "A".repeat(2500) + "B" + "C".repeat(2499);
    const withText = updateNode(doc, "t3", { text: middle });
    const edited = updateNode(withText, "t3", { text: "A".repeat(2500) + "Z" + "C".repeat(2499) });
    expect(field(edited, "t3", "text")).toBe("A".repeat(2500) + "Z" + "C".repeat(2499));
    expect(textTotal(edited)).toBe(cap);
    // the other layers are untouched
    expect(field(edited, "t4", "text")).toBe("a".repeat(full));
  });

  it("cuts what does not fit, accepts what is shorter", () => {
    const doc = textDocOf([100, ...Array(15).fill(full), 4900]); // 100 + 75,000 + 4,900 = 80,000
    expect(textTotal(doc)).toBe(cap);
    expect(field(updateNode(doc, "t0", { text: "b".repeat(101) }), "t0", "text")).toBe("b".repeat(100)); // the 101st is refused
    expect(field(updateNode(doc, "t0", { text: "b".repeat(2000) }), "t0", "text")).toBe("b".repeat(100)); // a paste is cut to what fits
    expect(field(updateNode(doc, "t0", { text: "b".repeat(40) }), "t0", "text")).toBe("b".repeat(40)); // shorter is always fine
    expect(field(updateNode(doc, "t0", { text: "" }), "t0", "text")).toBe("");
  });

  it("refuses a new text layer that would pass the budget, and the 501st layer", () => {
    const doc = textDocOf([cap - 5]);
    expect(canAdd(doc, createText(doc))).toBe("This design has reached its text limit."); // "Your text here" is 14
    expect(addNode(doc, createText(doc))).toBe(doc);
    const room = textDocOf([cap - 14]);
    expect(canAdd(room, createText(room))).toBeNull();
    expect(canAdd(room, createShape(room, "rect"))).toBeNull();

    const nearly = docWith(MAX_NODES - 1);
    expect(canAdd(nearly, createShape(nearly, "rect"))).toBeNull(); // the 500th is accepted
    expect(addNode(nearly, createShape(nearly, "rect")).nodes).toHaveLength(MAX_NODES);
    const full500 = docWith(MAX_NODES);
    expect(canAdd(full500, createShape(full500, "rect"))).toBe(`A design can have up to ${MAX_NODES} layers.`);
    expect(addNode(full500, createShape(full500, "rect"))).toBe(full500);
  });
});

describe("derived and created values stay valid", () => {
  it("a text layer's height is bounded however many line breaks it has", () => {
    const doc = updateNode(textDoc1(), "t", { fontSize: LIMITS.text.fontSize.max, lineHeight: LIMITS.text.lineHeight.max, text: "\n".repeat(LIMITS.text.length - 1) });
    expect(field(doc, "t", "height")).toBe(LIMITS.size.max);
    const tiny = updateNode(textDoc1(), "t", { fontSize: 1, lineHeight: 0.5, text: "" });
    expect(field(tiny, "t", "height")).toBeGreaterThanOrEqual(LIMITS.size.min);
  });

  it("every factory makes a valid layer on the smallest and the largest artboard", () => {
    for (const side of [LIMITS.side.min, 2, LIMITS.side.max]) {
      let doc: CanvasDocument = { ...createDocument(), width: side, height: side };
      doc = addNode(doc, createShape(doc, "rect"));
      doc = addNode(doc, createShape(doc, "ellipse"));
      doc = addNode(doc, createText(doc));
      for (const [width, height] of [[1, 1], [8192, 8192], [1, 8192], [8192, 1], [4000, 1000]]) {
        doc = addNode(doc, createImage(doc, { id: "asset-1", width, height, name: "  \u0001  " }));
      }
      expect(doc.nodes).toHaveLength(8);
      for (const n of doc.nodes) {
        expect(n.width).toBeGreaterThanOrEqual(LIMITS.size.min);
        expect(n.height).toBeGreaterThanOrEqual(LIMITS.size.min);
        expect(n.width).toBeLessThanOrEqual(LIMITS.size.max);
        expect(n.height).toBeLessThanOrEqual(LIMITS.size.max);
        expect(n.name.trim()).not.toBe("");
      }
    }
  });

  it("foldScale keeps width, height and font size inside their limits", () => {
    const rect = nodeById(rectDoc(), "r")!;
    expect(foldScale(rect, 1e9, 1e9)).toEqual({ width: LIMITS.size.max, height: LIMITS.size.max });
    expect(foldScale(rect, -5, 1e-12)).toEqual({ width: LIMITS.size.min, height: LIMITS.size.min });
    expect(foldScale(rect, Number.NaN, Infinity)).toEqual({ width: rect.width, height: rect.height }); // not a scale: treated as 1
    const text = nodeById(textDoc1(), "t")!;
    expect(foldScale(text, 1e9, 1e9)).toEqual({ width: LIMITS.size.max, fontSize: LIMITS.text.fontSize.max });
    expect(foldScale(text, 0, 0)).toEqual({ width: LIMITS.size.min, fontSize: LIMITS.text.fontSize.min });
  });

  it("a drag or a resize that ends at the position limit comes out inside it", () => {
    const moved = updateNode(rectDoc(), "r", { x: 1e9, y: -1e9, ...foldScale(nodeById(rectDoc(), "r")!, 1e6, 1e6) });
    expect(field(moved, "r", "x")).toBe(LIMITS.position.max);
    expect(field(moved, "r", "y")).toBe(LIMITS.position.min);
    expect(field(moved, "r", "width")).toBe(LIMITS.size.max);
  });
});

// ── Who may change a layer once the design is published (phase 4) ──────────────────────────────────────────────

describe("setting a layer's Marketing access", () => {
  it("a text layer can be Text editable and back to Protected, as one undoable step each", () => {
    const doc = textDoc1();
    expect(field(doc, "t", "permission")).toBe("protected");
    let h = createHistory(doc);
    h = commit(h, updateNode(h.present, "t", { permission: "text" }), "permission");
    expect(field(h.present, "t", "permission")).toBe("text");
    h = seal(h);
    h = commit(h, updateNode(h.present, "t", { permission: "protected" }), "permission");
    expect(field(h.present, "t", "permission")).toBe("protected");
    h = undo(h);
    expect(field(h.present, "t", "permission")).toBe("text");
    h = undo(h);
    expect(field(h.present, "t", "permission")).toBe("protected");
    h = redo(h);
    expect(field(h.present, "t", "permission")).toBe("text");
  });

  it("an image layer can be Image replaceable", () => {
    expect(field(updateNode(imageDoc(), "i", { permission: "image" }), "i", "permission")).toBe("image");
  });

  it("a layer can never hold the permission of another kind of layer", () => {
    const text = textDoc1();
    const image = imageDoc();
    const rect = rectDoc();
    expect(updateNode(text, "t", { permission: "image" })).toBe(text);
    expect(updateNode(image, "i", { permission: "text" })).toBe(image);
    for (const p of ["text", "image"] as const) expect(updateNode(rect, "r", { permission: p })).toBe(rect);
  });

  it("anything that is not a permission is ignored, so no edit can invent one", () => {
    const text = textDoc1();
    for (const bad of ["admin", "TEXT", "", null, undefined, 1, {}, ["text"]]) {
      expect(updateNode(text, "t", { permission: bad as never }), String(bad)).toBe(text);
    }
    expect(field(text, "t", "permission")).toBe("protected");
  });

  it("setting the permission it already has changes nothing (so it is no undo step)", () => {
    const doc = updateNode(textDoc1(), "t", { permission: "text" });
    expect(updateNode(doc, "t", { permission: "text" })).toBe(doc);
  });

  it("changing the permission changes nothing else about the layer", () => {
    const before = textDoc1();
    const after = updateNode(before, "t", { permission: "text" });
    expect({ ...(nodeById(after, "t") as object), permission: "protected" }).toEqual(nodeById(before, "t"));
  });
});

describe("editableLayers", () => {
  const layer = (type: "text" | "image" | "rect" | "group", over: Partial<CanvasNode> & { id: string }): CanvasNode => {
    const blank = createDocument();
    const base = type === "text" ? createText(blank) : type === "image" ? createImage(blank, { id: "asset-1", width: 10, height: 10 }) : createShape(blank, type === "group" ? "rect" : type);
    return { ...base, ...(type === "group" ? { type: "group" } : {}), name: `Layer ${over.id}`, ...over } as CanvasNode;
  };
  const docOf = (...nodes: CanvasNode[]): CanvasDocument => ({ ...createDocument(), nodes });
  const idsOf = (list: Array<{ nodeId: string }>) => list.map((f) => f.nodeId);

  it("lists a text layer set to text and an image layer set to image, in paint order, with what each is", () => {
    const { fields, hidden } = editableLayers(docOf(layer("text", { id: "a", permission: "text" }), layer("rect", { id: "b" }), layer("image", { id: "c", permission: "image" }), layer("text", { id: "d" })));
    expect(fields).toEqual([{ nodeId: "a", kind: "text" }, { nodeId: "c", kind: "image" }]);
    expect(hidden).toEqual([]);
  });

  it("an empty design has nothing editable", () => {
    expect(editableLayers(createDocument())).toEqual({ fields: [], hidden: [] });
  });

  it("an editable layer that is hidden is reported, not listed", () => {
    const { fields, hidden } = editableLayers(docOf(layer("text", { id: "a", permission: "text", visible: false })));
    expect(fields).toEqual([]);
    expect(hidden).toEqual([{ nodeId: "a", name: "Layer a", group: null }]);
  });

  it("an editable layer inside a hidden group is hidden, and the group is named", () => {
    const { fields, hidden } = editableLayers(docOf(layer("group", { id: "g", visible: false }), layer("text", { id: "a", permission: "text", parentId: "g" })));
    expect(fields).toEqual([]);
    expect(hidden).toEqual([{ nodeId: "a", name: "Layer a", group: "Layer g" }]);
  });

  it("a hidden grandparent hides a grandchild", () => {
    const { fields, hidden } = editableLayers(docOf(layer("group", { id: "g1", visible: false }), layer("group", { id: "g2", parentId: "g1" }), layer("image", { id: "a", permission: "image", parentId: "g2" })));
    expect(fields).toEqual([]);
    expect(hidden).toMatchObject([{ nodeId: "a", group: "Layer g1" }]);
  });

  it("a visible child of visible groups is listed", () => {
    const { fields, hidden } = editableLayers(docOf(layer("group", { id: "g1" }), layer("group", { id: "g2", parentId: "g1" }), layer("text", { id: "a", permission: "text", parentId: "g2" })));
    expect(idsOf(fields)).toEqual(["a"]);
    expect(hidden).toEqual([]);
  });

  it("hidden layers that are protected never matter", () => {
    expect(editableLayers(docOf(layer("group", { id: "g", visible: false }), layer("rect", { id: "r", parentId: "g" }), layer("text", { id: "t", visible: false }))).hidden).toEqual([]);
  });

  it("a parent that is missing, or a loop, fails closed and never hangs", () => {
    expect(editableLayers(docOf(layer("text", { id: "a", permission: "text", parentId: "nope" }))).hidden).toHaveLength(1);
    expect(editableLayers(docOf(layer("group", { id: "g1", parentId: "g2" }), layer("group", { id: "g2", parentId: "g1" }), layer("text", { id: "a", permission: "text", parentId: "g1" }))).hidden).toHaveLength(1);
  });

  it("follows edits made through the editor: hiding the layer, or setting it back to protected, changes the answer", () => {
    let doc = updateNode(textDoc1(), "t", { permission: "text" });
    expect(idsOf(editableLayers(doc).fields)).toEqual(["t"]);
    doc = updateNode(doc, "t", { visible: false });
    expect(editableLayers(doc)).toMatchObject({ fields: [], hidden: [{ nodeId: "t" }] });
    doc = updateNode(doc, "t", { permission: "protected" });
    expect(editableLayers(doc)).toEqual({ fields: [], hidden: [] });
  });

  it("does not change its input", () => {
    const doc = updateNode(textDoc1(), "t", { permission: "text" });
    const copy = JSON.stringify(doc);
    editableLayers(doc);
    expect(JSON.stringify(doc)).toBe(copy);
  });
});

// ── Marketing's overrides (phase 5) ─────────────────────────────────────────

describe("overrides: a published revision plus what Marketing changed", () => {
  // A revision with two editable layers (a headline and a photo) and a protected text, a shape and an editable-looking
  // image the manifest does not list.
  const make = (): { base: CanvasDocument; manifest: FieldManifest } => {
    const blank = createDocument();
    const text = (id: string, text: string, permission: "protected" | "text"): CanvasNode => ({ ...createText(blank), id, text, permission }) as CanvasNode;
    const image = (id: string, assetId: string, permission: "protected" | "image"): CanvasNode => ({ ...createImage(blank, { id: assetId, width: 10, height: 10 }), id, assetId, permission }) as CanvasNode;
    const base: CanvasDocument = {
      ...blank,
      nodes: [text("head", "Original headline", "text"), image("photo", "asset-1", "image"), text("legal", "Fixed legal text", "protected"), { ...createShape(blank, "rect"), id: "box" }, image("logo", "asset-logo", "protected")],
    };
    return { base, manifest: { schemaVersion: 1, fields: [{ nodeId: "head", kind: "text" }, { nodeId: "photo", kind: "image" }] } };
  };
  const text = (nodeId: string, t: string): OverrideEntry => ({ nodeId, text: t });
  const asset = (nodeId: string, assetId: string): OverrideEntry => ({ nodeId, assetId });
  const node = (doc: CanvasDocument, id: string) => nodeById(doc, id) as unknown as Record<string, unknown>;

  describe("applyOverrides", () => {
    it("changes only the text of a text field and only the asset of an image field", () => {
      const { base, manifest } = make();
      const out = applyOverrides(base, manifest, [text("head", "New headline"), asset("photo", "asset-2")]);
      expect(node(out, "head").text).toBe("New headline");
      expect(node(out, "photo").assetId).toBe("asset-2");
    });

    it("leaves everything else of those layers, and every other layer, exactly as the revision has it", () => {
      const { base, manifest } = make();
      const out = applyOverrides(base, manifest, [text("head", "New headline"), asset("photo", "asset-2")]);
      const strip = (n: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(n).filter(([k]) => k !== key));
      expect(strip(node(out, "head"), "text")).toEqual(strip(node(base, "head"), "text")); // position, size, rotation, style, font, permission
      expect(strip(node(out, "photo"), "assetId")).toEqual(strip(node(base, "photo"), "assetId")); // including its fit
      for (const id of ["legal", "box", "logo"]) expect(node(out, id)).toEqual(node(base, id));
      expect(out.nodes.map((n) => n.id)).toEqual(base.nodes.map((n) => n.id));
      expect({ ...out, nodes: [] }).toEqual({ ...base, nodes: [] });
    });

    it("never changes the base, and a base with nothing to apply is returned as it is", () => {
      const { base, manifest } = make();
      const copy = JSON.stringify(base);
      applyOverrides(base, manifest, [text("head", "x"), asset("photo", "y")]);
      expect(JSON.stringify(base)).toBe(copy);
      expect(applyOverrides(base, manifest, [])).toBe(base);
      expect(applyOverrides(base, manifest, [text("head", "Original headline")])).toBe(base); // equal to the base: nothing to do
    });

    it("ignores an entry for a locked layer, a shape, an unknown layer, the wrong kind or a prototype key, however it got there", () => {
      const { base, manifest } = make();
      const hostile: OverrideEntry[] = [
        text("legal", "Changed legal"), // protected text
        asset("logo", "asset-evil"), // protected image
        text("box", "on a rectangle"), // a shape
        text("nope", "no such layer"),
        asset("head", "asset-9"), // an image value on a text field
        text("photo", "text on an image field"), // a text value on an image field
        text("__proto__", "x"),
        text("constructor", "x"),
      ];
      expect(applyOverrides(base, manifest, hostile)).toBe(base);
    });

    it("an empty or unknown-kind manifest locks everything", () => {
      const { base } = make();
      expect(applyOverrides(base, { schemaVersion: 1, fields: [] }, [text("head", "x"), asset("photo", "y")])).toBe(base);
    });

    it("takes a whole layer with its properties changed, and nothing else of it from the revision", () => {
      const { base, manifest } = make();
      const head = updateNode(base, "head", { fontSize: 96, fill: "#123456", align: "center", x: 12 });
      const photo = updateNode(base, "photo", { fit: "contain", rotation: 15, opacity: 0.5 });
      const out = applyOverrides(base, manifest, [
        { nodeId: "head", node: nodeById(head, "head")! },
        { nodeId: "photo", node: nodeById(photo, "photo")! },
      ]);
      expect(node(out, "head")).toEqual(node(head, "head"));
      expect(node(out, "photo")).toEqual(node(photo, "photo"));
      for (const id of ["legal", "box", "logo"]) expect(node(out, id)).toEqual(node(base, id));
      expect(out.nodes.map((n) => n.id)).toEqual(base.nodes.map((n) => n.id));
      expect(node(base, "head").fontSize).not.toBe(node(out, "head").fontSize); // the revision itself is untouched
      expect({ ...out, nodes: [] }).toEqual({ ...base, nodes: [] });
    });

    it("ignores a whole-layer entry that names a locked layer, the wrong layer or a different kind", () => {
      const { base, manifest } = make();
      const head = nodeById(base, "head")!;
      const changedLegal = { nodeId: "legal", node: nodeById(updateNode(base, "legal", { fontSize: 40 }), "legal")! };
      const textOnImageField = { nodeId: "photo", node: { ...head, id: "photo" } }; // an image field given a text layer
      const namesAnotherLayer = { nodeId: "head", node: { ...head, id: "photo" } };
      expect(applyOverrides(base, manifest, [changedLegal, textOnImageField, namesAnotherLayer])).toBe(base);
    });
  });

  describe("normalizeOverrides", () => {
    it("keeps valid entries in the manifest's order, whatever order they came in", () => {
      const { base, manifest } = make();
      expect(normalizeOverrides(base, manifest, [asset("photo", "asset-2"), text("head", "New")])).toEqual([text("head", "New"), asset("photo", "asset-2")]);
    });

    it("drops what equals the base, what is locked, unknown or of the wrong kind, and keeps one entry per layer (the last)", () => {
      const { base, manifest } = make();
      expect(normalizeOverrides(base, manifest, [text("head", "Original headline"), asset("photo", "asset-1"), text("legal", "x"), text("nope", "x"), asset("head", "x")])).toEqual([]);
      expect(normalizeOverrides(base, manifest, [text("head", "first"), text("head", "second")])).toEqual([text("head", "second")]);
    });

    it("is idempotent", () => {
      const { base, manifest } = make();
      const once = normalizeOverrides(base, manifest, [asset("photo", "asset-2"), text("head", "New")]);
      expect(normalizeOverrides(base, manifest, once)).toEqual(once);
    });

    it("keeps a whole layer whose properties changed, in the manifest's order", () => {
      const { base, manifest } = make();
      const head = updateNode(base, "head", { fontSize: 88, fill: "#FF0000" });
      const photo = updateNode(base, "photo", { fit: "contain", x: 40 });
      const entry = (doc: CanvasDocument, id: string): OverrideEntry => ({ nodeId: id, node: nodeById(doc, id)! });
      expect(normalizeOverrides(base, manifest, [entry(photo, "photo"), entry(head, "head")])).toEqual([entry(head, "head"), entry(photo, "photo")]);
      expect(normalizeOverrides(base, manifest, [entry(base, "head")])).toEqual([]); // equal to the revision: nothing stored
      expect(normalizeOverrides(base, manifest, [entry(base, "legal")])).toEqual([]); // locked
      expect(normalizeOverrides(base, manifest, [{ nodeId: "head", node: nodeById(base, "photo")! }])).toEqual([]); // another layer
    });
  });

  describe("setOverride and clearOverride (the editor's only way to change an override)", () => {
    it("sets, replaces and removes a field, keeping the list normalized", () => {
      const { base, manifest } = make();
      let list: readonly OverrideEntry[] = [];
      list = setOverride(base, manifest, list, text("head", "One"));
      expect(list).toEqual([text("head", "One")]);
      list = setOverride(base, manifest, list, asset("photo", "asset-2"));
      expect(list).toEqual([text("head", "One"), asset("photo", "asset-2")]);
      list = setOverride(base, manifest, list, text("head", "Two"));
      expect(list).toEqual([text("head", "Two"), asset("photo", "asset-2")]);
      list = clearOverride(list, "head");
      expect(list).toEqual([asset("photo", "asset-2")]);
    });

    it("typing the base value back removes the override, and a no-op returns the SAME list (never an undo step)", () => {
      const { base, manifest } = make();
      const one = setOverride(base, manifest, [], text("head", "One"));
      expect(setOverride(base, manifest, one, text("head", "Original headline"))).toEqual([]);
      expect(setOverride(base, manifest, one, text("head", "One"))).toBe(one);
      expect(setOverride(base, manifest, [], text("head", "Original headline"))).toEqual([]);
      expect(clearOverride(one, "photo")).toBe(one);
    });

    it("refuses a locked layer, an unknown one and the wrong kind", () => {
      const { base, manifest } = make();
      const none: readonly OverrideEntry[] = [];
      expect(setOverride(base, manifest, none, text("legal", "x"))).toBe(none);
      expect(setOverride(base, manifest, none, text("box", "x"))).toBe(none);
      expect(setOverride(base, manifest, none, asset("head", "x"))).toBe(none);
      expect(setOverride(base, manifest, none, text("__proto__", "x"))).toBe(none);
    });

    it("keeps text exactly as typed (spaces, line breaks, empty) and removes only what cannot be stored", () => {
      const { base, manifest } = make();
      expect(setOverride(base, manifest, [], text("head", "  two\n\nlines  "))).toEqual([text("head", "  two\n\nlines  ")]);
      expect(setOverride(base, manifest, [], text("head", ""))).toEqual([text("head", "")]);
      expect(setOverride(base, manifest, [], text("head", "a\u0000b"))).toEqual([text("head", "ab")]);
    });

    it("cuts text to the field limit and to what the design's text budget leaves, so the server never refuses what the editor made", () => {
      const { base, manifest } = make();
      const long = setOverride(base, manifest, [], text("head", "x".repeat(LIMITS.text.length + 50)));
      expect((long[0] as { text: string }).text).toHaveLength(LIMITS.text.length);
      // A design whose other text already uses most of the budget leaves less for the headline. The filler is spread over
      // layers of at most LIMITS.text.length, like a design the server would accept.
      const filler = LIMITS.totalText - 100 - "Original headline".length - textTotal(base) + "Original headline".length;
      const pieces = Array.from({ length: Math.ceil(filler / LIMITS.text.length) }, (_, i) => "y".repeat(Math.min(LIMITS.text.length, filler - i * LIMITS.text.length)));
      const full: CanvasDocument = { ...base, nodes: [...base.nodes, ...pieces.map((text, i) => ({ ...createText(createDocument()), id: `fill${i}`, text, permission: "protected" }) as CanvasNode)] };
      expect(full.nodes.every((n) => n.type !== "text" || n.text.length <= LIMITS.text.length)).toBe(true);
      expect(textTotal(full)).toBe(LIMITS.totalText - 100);
      const capped = setOverride(full, manifest, [], text("head", "x".repeat(500)));
      expect(textTotal(applyOverrides(full, manifest, capped))).toBeLessThanOrEqual(LIMITS.totalText);
    });
  });

  it("sameOverrides compares entries and order", () => {
    expect(sameOverrides([text("a", "x")], [text("a", "x")])).toBe(true);
    expect(sameOverrides([text("a", "x")], [text("a", "y")])).toBe(false);
    expect(sameOverrides([text("a", "x")], [asset("a", "x")])).toBe(false);
    expect(sameOverrides([text("a", "x"), text("b", "y")], [text("b", "y"), text("a", "x")])).toBe(false);
    expect(sameOverrides([], [])).toBe(true);
  });

  it("sameOverrides compares a whole layer by what it holds, whatever order its keys were written in", () => {
    const { base } = make();
    const head = nodeById(base, "head")!;
    const a: OverrideEntry = { nodeId: "head", node: head };
    const reordered = Object.fromEntries(Object.entries(head).reverse()) as CanvasNode;
    expect(sameOverrides([a], [{ nodeId: "head", node: reordered }])).toBe(true);
    expect(sameOverrides([a], [{ nodeId: "head", node: { ...head, x: head.x + 1 } as CanvasNode }])).toBe(false);
  });

  it("an override edit is one undo step, and undo puts the field back", () => {
    const { base, manifest } = make();
    let h = createHistory<readonly OverrideEntry[]>([]);
    h = commit(h, setOverride(base, manifest, h.present, text("head", "One")));
    h = commit(h, setOverride(base, manifest, h.present, text("head", "One"))); // a no-op: the same list, so no entry
    expect(h.past).toHaveLength(1);
    h = undo(h);
    expect(h.present).toEqual([]);
    expect(node(applyOverrides(base, manifest, h.present), "head").text).toBe("Original headline");
    h = redo(h);
    expect(node(applyOverrides(base, manifest, h.present), "head").text).toBe("One");
  });
});

describe("containCrop (fit: contain)", () => {
  it("shows the whole image centered, with bars where it does not fill the box", () => {
    // A 200x100 image in a 100x100 box: scaled to fit the width, so it fills the middle half of the height.
    expect(containCrop(200, 100, 100, 100)).toEqual({ x: 0, y: -50, width: 200, height: 200 });
    // A 100x200 image in the same box: the bars are on the sides.
    expect(containCrop(100, 200, 100, 100)).toEqual({ x: -50, y: 0, width: 200, height: 200 });
  });

  it("an image that already has the box's proportions is drawn whole, like cover", () => {
    expect(containCrop(300, 150, 200, 100)).toEqual(coverCrop(300, 150, 200, 100));
    expect(containCrop(100, 100, 50, 50)).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });

  it("always contains the whole image: the crop reaches past it, never inside it", () => {
    for (const [iw, ih, bw, bh] of [[800, 600, 1080, 1080], [10, 4000, 500, 300], [4000, 10, 300, 500], [1, 1, 8000, 20]] as const) {
      const c = containCrop(iw, ih, bw, bh);
      expect(c.x).toBeLessThanOrEqual(0.000001);
      expect(c.y).toBeLessThanOrEqual(0.000001);
      expect(c.x + c.width).toBeGreaterThanOrEqual(iw - 0.000001);
      expect(c.y + c.height).toBeGreaterThanOrEqual(ih - 0.000001);
      expect(c.width / c.height).toBeCloseTo(bw / bh, 6); // the box's proportions, so the picture is never stretched
    }
  });

  it("the designer can set an image layer's fit, and nothing else about the layer changes", () => {
    const blank = createDocument();
    const doc: CanvasDocument = { ...blank, nodes: [createImage(blank, { id: "a1", width: 10, height: 10 })] };
    const id = doc.nodes[0].id;
    const after = updateNode(doc, id, { fit: "contain" });
    expect(nodeById(after, id)).toEqual({ ...nodeById(doc, id), fit: "contain" });
    expect(updateNode(after, id, { fit: "stretch" as never })).toBe(after); // not a fit: dropped
  });
});

describe("clip metadata (protected, never edited)", () => {
  const clip = { x: 10, y: 20, width: 300, height: 200, rotation: 15, radius: 12 };
  const clipped = (): CanvasDocument => {
    const blank = createDocument();
    const group: CanvasNode = { id: "g", name: "Frame", type: "group", parentId: null, x: 0, y: 0, width: 300, height: 200, rotation: 0, opacity: 1, visible: true, permission: "protected", clip };
    return { ...blank, clip, nodes: [group, { ...createShape(blank, "rect"), id: "r", parentId: "g" }] };
  };

  it("keeps a document and group clip through updateNode, addNode, moveNode and removeNode of other layers", () => {
    let doc = updateNode(clipped(), "g", { opacity: 0.5 } as NodePatch);
    expect(nodeById(doc, "g")).toMatchObject({ opacity: 0.5, clip });
    doc = updateNode(doc, "r", { x: 50 });
    doc = addNode(doc, { ...createShape(doc, "ellipse"), id: "e" });
    doc = moveNode(doc, "e", "bottom");
    doc = removeNode(doc, "e");
    expect(doc.clip).toEqual(clip);
    expect(nodeById(doc, "g")).toMatchObject({ clip });
  });

  it("limitPatch never lets a patch set or clear a clip", () => {
    const group = nodeById(clipped(), "g")!;
    expect(limitPatch(group, { clip: undefined, x: 4 } as unknown as NodePatch)).toEqual({ x: 4 });
    expect(limitPatch(group, { clip: { x: 0, y: 0, width: 1, height: 1 } } as unknown as NodePatch)).toEqual({});
  });

  it("an old document has no clip and stays as it was", () => {
    expect("clip" in createDocument()).toBe(false);
    const doc = addNode(createDocument(), { ...createShape(createDocument(), "rect"), id: "r" });
    expect(updateNode(doc, "r", { x: 3 })).not.toHaveProperty("clip");
  });
});

// ── F4.3: gradients, several paints, blend modes ───────────────────────────
const stops2 = [
  { position: 0, color: "#FF0000", opacity: 1 },
  { position: 1, color: "#0000FF", opacity: 0.5 },
];
const linear = (extra: Record<string, unknown> = {}): Paint => ({ type: "linear-gradient", stops: stops2, start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, ...extra }) as Paint;
const radial = (extra: Record<string, unknown> = {}): Paint => ({ type: "radial-gradient", stops: stops2, center: { x: 0.5, y: 0.5 }, radius: 0.5, ...extra }) as Paint;
const solid = (color = "#112233", opacity?: number): Paint => ({ type: "solid", color, ...(opacity !== undefined && { opacity }) });
const typed = (type: CanvasNode["type"], extra: Record<string, unknown> = {}) =>
  addNode(createDocument(), { ...createShape(createDocument(), "rect"), id: "n", type, ...(type === "text" ? { text: "hi", fontFamily: "Inter", fontSize: 20, fontStyle: "600", align: "left", lineHeight: 1.2, letterSpacing: 0 } : {}), ...(type === "image" ? { assetId: "a", fit: "cover" } : {}), ...(type === "path" ? { path: "M0 0L1000 1000" } : {}), ...extra } as unknown as CanvasNode);
const node = (doc: CanvasDocument) => nodeById(doc, "r")!;

describe("paints in the document", () => {
  it("an old document keeps its legacy fields and gains none", () => {
    const doc = updateNode(rectDoc(), "r", { stroke: "#000000", strokeWidth: 3, x: 9 });
    const n = node(doc);
    expect(n).toMatchObject({ fill: "#FFD43B", stroke: "#000000", strokeWidth: 3 });
    for (const k of ["fills", "strokes", "blendMode"]) expect(k in n).toBe(false);
  });

  it("one opaque solid is stored as `fill`, anything else as `fills`, and the two never coexist", () => {
    let doc = updateNode(rectDoc(), "r", { fills: [linear()] });
    expect(node(doc)).toMatchObject({ fills: [linear()] });
    expect("fill" in node(doc)).toBe(false);
    doc = updateNode(doc, "r", { fills: [solid("#abcdef")] }); // back to one opaque solid
    expect(node(doc)).toMatchObject({ fill: "#abcdef" });
    expect("fills" in node(doc)).toBe(false);
    doc = updateNode(doc, "r", { fills: [solid("#abcdef", 0.5)] }); // see-through: stays an array
    expect(node(doc)).toMatchObject({ fills: [{ type: "solid", color: "#abcdef", opacity: 0.5 }] });
    expect("fill" in node(doc)).toBe(false);
    doc = updateNode(doc, "r", { fill: "#000000" }); // a legacy write replaces the array
    expect(node(doc)).toMatchObject({ fill: "#000000" });
    expect("fills" in node(doc)).toBe(false);
  });

  it("an empty list is its own state and a no-op patch is no change", () => {
    const empty = updateNode(rectDoc(), "r", { fills: [], strokes: [] });
    expect(node(empty)).toMatchObject({ fills: [], strokes: [] });
    expect("fill" in node(empty)).toBe(false);
    expect(updateNode(empty, "r", { fills: [], strokes: [] })).toBe(empty);
    const doc = updateNode(rectDoc(), "r", { fills: [linear(), solid()] });
    expect(updateNode(doc, "r", { fills: JSON.parse(JSON.stringify(node(doc).fills)) })).toBe(doc); // deep equality
    expect(updateNode(doc, "r", { fills: [linear(), solid("#112234")] })).not.toBe(doc);
  });

  it("a paint list is refused whole when any paint is wrong, and held to its limits", () => {
    const n = node(rectDoc());
    const bad: unknown[] = [
      [solid(), { type: "solid", color: "red" }],
      [{ type: "conic", stops: stops2 }],
      [linear({ stops: [stops2[0]] })], // too few stops
      [linear({ stops: Array.from({ length: 17 }, (_, i) => ({ position: i / 16, color: "#000000", opacity: 1 })) })],
      [linear({ start: { x: 0.3, y: 0.3 }, end: { x: 0.3, y: 0.3 } })], // degenerate
      [linear({ start: { x: Number.NaN, y: 0 } })],
      [radial({ radius: Number.NaN })],
      [solid("#000000", Number.NaN)],
      Array.from({ length: LIMITS.paints + 1 }, () => solid()),
      "nope",
      null,
    ];
    for (const fills of bad) expect(limitPatch(n, { fills } as unknown as NodePatch), JSON.stringify(fills).slice(0, 60)).toEqual({});
    expect(limitPatch(n, { fills: Array.from({ length: LIMITS.paints }, () => solid("#000000", 0.5)) }).fills).toHaveLength(LIMITS.paints);
    const clamped = limitPatch(n, { fills: [linear({ start: { x: -99, y: 99 }, end: { x: 0, y: 0 }, opacity: 7 }), radial({ radius: 0 })] }).fills as Paint[];
    expect(clamped[0]).toMatchObject({ start: { x: -LIMITS.gradientPoint.max, y: LIMITS.gradientPoint.max }, opacity: 1 });
    expect(clamped[1]).toMatchObject({ radius: LIMITS.radialRadius.min });
  });

  it("sorts stops by position without resampling and keeps duplicate positions", () => {
    const unsorted = [
      { position: 1, color: "#0000FF", opacity: 1 },
      { position: 0.5, color: "#00FF00", opacity: 1 },
      { position: 0.5, color: "#FFFF00", opacity: 1 },
      { position: 0, color: "#FF0000", opacity: 1 },
    ];
    const out = limitPatch(node(rectDoc()), { fills: [linear({ stops: unsorted })] }).fills as Array<{ stops: Array<{ position: number; color: string }> }>;
    expect(out[0].stops.map((s) => s.color)).toEqual(["#FF0000", "#00FF00", "#FFFF00", "#0000FF"]);
  });

  it("strokes: one opaque centred solid is `stroke` + `strokeWidth`, the rest `strokes`; a bare strokeWidth cannot drop them", () => {
    let doc = updateNode(rectDoc(), "r", { strokes: [{ paint: solid("#101010"), width: 4, align: "center" }] });
    expect(node(doc)).toMatchObject({ stroke: "#101010", strokeWidth: 4 });
    expect("strokes" in node(doc)).toBe(false);
    doc = updateNode(doc, "r", { strokes: [{ paint: linear(), width: 6 }, { paint: solid(), width: 2 }] });
    expect(node(doc)).toMatchObject({ strokes: [{ width: 6 }, { width: 2 }] });
    expect("stroke" in node(doc) || "strokeWidth" in node(doc)).toBe(false);
    expect(updateNode(doc, "r", { strokeWidth: 9 })).toBe(doc);
    expect("strokes" in node(updateNode(doc, "r", { stroke: "#ffffff", strokeWidth: 9 }))).toBe(false);
    for (const strokes of [[{ paint: solid(), width: 1, align: "inside" }], Array.from({ length: LIMITS.strokes + 1 }, () => ({ paint: solid(), width: 1 }))]) {
      expect(limitPatch(node(doc), { strokes } as unknown as NodePatch)).toEqual({});
    }
    expect(limitPatch(node(doc), { strokes: [{ paint: solid(), width: 501 }] }).strokeWidth).toBe(LIMITS.strokeWidth.max); // clamped
  });

  it("blend mode: the schema list only, no normal, on every layer type; paint arrays only on shapes and text", () => {
    expect(node(updateNode(rectDoc(), "r", { blendMode: "multiply" })).blendMode).toBe("multiply");
    expect("blendMode" in node(updateNode(updateNode(rectDoc(), "r", { blendMode: "screen" }), "r", { blendMode: undefined }))).toBe(false);
    for (const bad of ["normal", "linear-burn", "linear-dodge", "pass-through", "lighter", "destination-out", "copy", "xor", "", 3]) {
      expect(limitPatch(node(rectDoc()), { blendMode: bad } as unknown as NodePatch), String(bad)).toEqual({});
    }
    for (const mode of LIMITS.blendModes) expect(limitPatch(node(rectDoc()), { blendMode: mode })).toEqual({ blendMode: mode });
    for (const type of ["image", "group"] as const) {
      const n = nodeById(typed(type), "n")!;
      expect(limitPatch(n, { blendMode: "overlay" })).toEqual({ blendMode: "overlay" });
      expect(limitPatch(n, { fills: [linear()], strokes: [] })).toEqual({});
    }
    for (const type of ["rect", "ellipse", "text", "path"] as const) expect(limitPatch(nodeById(typed(type), "n")!, { fills: [linear()] })).toHaveProperty("fills");
  });

  it("the document budget counts fills, strokes and stops, and refuses what would go past it", () => {
    expect(paintTotals([])).toEqual({ paints: 0, stops: 0 });
    let doc = createDocument();
    const full = Array.from({ length: LIMITS.paints }, () => linear({ stops: stops2 }));
    for (let i = 0; i < LIMITS.totalPaints / LIMITS.paints; i++) {
      doc = addNode(doc, { ...createShape(doc, "rect"), id: `r${i}` });
      doc = updateNode(doc, `r${i}`, { fills: full });
    }
    expect(paintTotals(doc.nodes)).toEqual({ paints: LIMITS.totalPaints, stops: LIMITS.totalPaints * 2 });
    expect(JSON.stringify(doc).length).toBeLessThan(1_000_000);
    const more = addNode(doc, { ...createShape(doc, "rect"), id: "extra" });
    expect(canAdd(doc, { ...createShape(doc, "rect"), id: "x", fills: [solid("#000000", 0.5)] })).toMatch(/paint limit/);
    expect(updateNode(more, "extra", { fills: [solid("#000000", 0.5)] })).toBe(more); // one paint too many
    expect(updateNode(more, "extra", { fills: [solid("#000000")] })).toBe(more); // a legacy fill also counts
    expect(updateNode(doc, "r0", { fill: "#000000" })).not.toBe(doc); // one layer with fewer paints is fine
    expect(updateNode(doc, "r0", { fills: full.slice(1) })).not.toBe(doc); // fewer is always fine
    const stopsHeavy = { ...doc, nodes: doc.nodes.slice(0, 1) };
    expect(updateNode(stopsHeavy, "r0", { fills: [linear({ stops: Array.from({ length: 16 }, (_, i) => ({ position: i / 15, color: "#000000", opacity: 1 })) })] })).not.toBe(stopsHeavy);
  });

  it("Marketing cannot change paints or blend with a whole-layer override", () => {
    const t = nodeById(typed("text", { fills: [linear()], blendMode: "screen", permission: "text" }), "n")!;
    const doc = { ...createDocument(), nodes: [t] };
    const m: FieldManifest = { schemaVersion: 1, fields: [{ nodeId: "n", kind: "text" }] };
    const ok = [{ nodeId: "n", node: { ...t, x: 5 } }] as OverrideEntry[];
    expect(normalizeOverrides(doc, m, ok)).toEqual(ok);
    for (const tamper of [{ fills: [solid()] }, { fills: undefined }, { strokes: [{ paint: solid(), width: 3 }] }, { blendMode: undefined }, { blendMode: "multiply" }]) {
      const entries = [{ nodeId: "n", node: { ...t, ...tamper, x: 5 } }] as unknown as OverrideEntry[];
      expect(normalizeOverrides(doc, m, entries)).toEqual([]);
      expect(applyOverrides(doc, m, entries)).toBe(doc);
    }
    expect(nodeById(applyOverrides(doc, m, ok), "n")).toMatchObject({ x: 5, fills: [linear()] });
  });
});

describe("how paints become Konva props", () => {
  const box = { width: 200, height: 100 };

  it("plans one shape for one fill and one stroke, a group for more, isolated only when the node blends or is see-through", () => {
    const rect = (extra: Record<string, unknown>) => ({ ...createShape(createDocument(), "rect"), ...extra }) as CanvasNode;
    expect(paintPlan(rect({}))).toMatchObject({ grouped: false, isolated: false });
    expect(paintPlan(rect({ fills: [linear()], strokes: [{ paint: radial(), width: 2 }] }))).toMatchObject({ grouped: false });
    expect(paintPlan(rect({ fills: [], strokes: [] }))).toMatchObject({ grouped: false });
    expect(paintPlan(rect({ fills: [solid(), linear()] }))).toMatchObject({ grouped: true, isolated: false });
    expect(paintPlan(rect({ fills: [solid(), linear()], blendMode: "multiply" }))).toMatchObject({ grouped: true, isolated: true });
    expect(paintPlan(rect({ fills: [solid(), linear()], opacity: 0.5 }))).toMatchObject({ grouped: true, isolated: true });
    expect(paintPlan(rect({ strokes: [{ paint: solid(), width: 1 }, { paint: solid(), width: 2 }] }))).toMatchObject({ grouped: true });
    // a stroke of width 0 draws nothing and does not make a group
    expect(paintPlan(rect({ stroke: "#000000", strokeWidth: 0 })).strokes).toEqual([]);
    expect(paintPlan(rect({ strokes: [{ paint: solid(), width: 0 }, { paint: solid(), width: 2 }] }))).toMatchObject({ grouped: false });
    // single and blended: still one shape (the node's blend goes on it)
    expect(paintPlan(rect({ blendMode: "screen" }))).toMatchObject({ grouped: false, isolated: false });
  });

  it("legacy fill and stroke read as one paint each (stroke width defaults to 1)", () => {
    const rect = { ...createShape(createDocument(), "rect"), fill: "#102030", stroke: "#405060" } as CanvasNode;
    expect(nodeFills(rect)).toEqual([{ type: "solid", color: "#102030" }]);
    expect(nodeStrokes(rect)).toEqual<StrokePaint[]>([{ paint: { type: "solid", color: "#405060" }, width: 1 }]);
    expect(nodeFills({ ...rect, fills: [] } as CanvasNode)).toEqual([]);
  });

  it("a container is a group that clips or blends", () => {
    const g = { ...createShape(createDocument(), "rect"), type: "group" } as unknown as CanvasNode;
    expect(isContainer(g)).toBe(false);
    expect(isContainer({ ...g, blendMode: "multiply" } as CanvasNode)).toBe(true);
    expect(isContainer({ ...g, clip: { x: 0, y: 0, width: 1, height: 1 } } as CanvasNode)).toBe(true);
    expect(isContainer({ ...g, type: "rect", blendMode: "multiply" } as CanvasNode)).toBe(false);
  });

  it("solid: paint opacity is in the colour, never the shape's opacity", () => {
    expect(konvaFill(solid("#FF8000"), box)).toEqual({ fill: "#FF8000", fillPriority: "color" });
    expect(konvaFill(solid("#FF8000", 0.5), box)).toEqual({ fill: "rgba(255,128,0,0.5)", fillPriority: "color" });
    expect(konvaFill(undefined, box)).toMatchObject({ fill: undefined, fillPriority: "color" });
    expect(konvaStroke(undefined, box)).toMatchObject({ stroke: undefined, strokeWidth: 0 });
    expect(konvaStroke({ paint: solid("#000000", 0.25), width: 3 }, box)).toEqual({ stroke: "rgba(0,0,0,0.25)", strokeWidth: 3 });
  });

  it("linear fill: points are normalized to the box; stop and paint opacity multiply", () => {
    const p = konvaFill(linear({ start: { x: 0, y: 0.5 }, end: { x: 1.5, y: 0.5 }, opacity: 0.5 }), box);
    expect(p).toMatchObject({
      fillPriority: "linear-gradient",
      fillLinearGradientStartPoint: { x: 0, y: 50 },
      fillLinearGradientEndPoint: { x: 300, y: 50 },
      fillLinearGradientColorStops: [0, "rgba(255,0,0,0.5)", 1, "rgba(0,0,255,0.25)"],
    });
    expect(p.fill).toBeUndefined();
  });

  it("an ellipse draws from its centre, so its gradient points move by (width / 2, height / 2); a rect does not", () => {
    const centre = { x: 0.5, y: 0.5 };
    const l = konvaFill(linear({ start: { x: 0, y: 0 }, end: centre }), { ...box, offsetX: 100, offsetY: 50 });
    expect(l).toMatchObject({ fillLinearGradientStartPoint: { x: -100, y: -50 }, fillLinearGradientEndPoint: { x: 0, y: 0 } });
    const r = konvaFill(radial({ center: centre, radius: 0.5 }), { ...box, offsetX: 100, offsetY: 50 });
    expect(r).toMatchObject({ fillRadialGradientStartPoint: { x: 0, y: 0 }, fillRadialGradientEndPoint: { x: 0, y: 0 }, fillRadialGradientStartRadius: 0, fillRadialGradientEndRadius: 100 });
    expect(konvaFill(radial({ center: centre }), box)).toMatchObject({ fillRadialGradientStartPoint: { x: 100, y: 50 } });
  });

  it("strokes: a linear gradient is native; a radial one is a CanvasGradient (Konva has none)", () => {
    const l = konvaStroke({ paint: linear(), width: 4 }, box);
    expect(l).toMatchObject({ strokeWidth: 4, strokeLinearGradientStartPoint: { x: 0, y: 0 }, strokeLinearGradientEndPoint: { x: 200, y: 100 } });
    expect(l.stroke).toBeUndefined();
    const calls: unknown[][] = [];
    const made = {} as CanvasGradient;
    const r = konvaStroke({ paint: radial({ opacity: 0.5 }), width: 2 }, { ...box, offsetX: 100, offsetY: 50 }, (...a) => (calls.push(a), made));
    expect(r).toEqual({ strokeWidth: 2, stroke: made });
    expect(calls).toEqual([[0, 0, 100, [0, "rgba(255,0,0,0.5)", 1, "rgba(0,0,255,0.25)"]]]);
  });
});

describe("path data", () => {
  const nums = (d: string) => d.match(/-?\d*\.?\d+(?:e-?\d+)?/gi)!.map(Number);

  it("normalizes to one explicit command per segment", () => {
    expect(normalizePathData("M0 0L10 10 20 20z")).toBe("M 0 0 L 10 10 L 20 20 z");
    expect(normalizePathData("m1.5.5-2,3 4 5")).toBe("m 1.5 0.5 l -2 3 l 4 5");
    expect(normalizePathData("M0 0 C1 2 3 4 5 6 7 8")).toBe("M 0 0 C 1 2 3 4 5 6"); // a short trailing group is dropped
    expect(normalizePathData("M1e2 0H5V6")).toBe("M 100 0 H 5 V 6");
    expect(normalizePathData(normalizePathData("M0 0Q1 2 3 4T5 6S7 8 9 10Z"))).toBe(normalizePathData("M0 0Q1 2 3 4T5 6S7 8 9 10Z"));
  });

  it("scalePath(normalizePathData(d), 1, 1) draws the same numbers", () => {
    for (const d of ["M0 0L1000 0L1000 1000Z", "M10.25 20.5 C 20,20 30,30 40,40 Z", "M0 0h10v20l-5 5q1 2 3 4t2 2s1 2 3 4z", "M-5 -6L7 8"]) {
      const a = nums(scalePath(normalizePathData(d), 1, 1));
      const b = nums(d);
      expect(a).toHaveLength(b.length);
      a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 5));
    }
  });

  it("scales x by sx and y by sy, H by sx, V by sy, relative commands too; a non-finite scale counts as 1", () => {
    expect(scalePath("M0 0H1000V500L1000 1000", 0.2, 0.1)).toBe("M 0 0 H 200 V 50 L 200 100");
    expect(scalePath("M10 10 l 100 200 c 10 20 30 40 50 60", 2, 0.5)).toBe("M 20 5 l 200 100 c 20 10 60 20 100 30");
    expect(scalePath("M10 10", Number.NaN, Infinity)).toBe("M 10 10");
  });
});

// Smart Crop: a focal point moves what a "cover" photo shows, never the box.
describe("focal point (Smart Crop)", () => {
  it("absent, null and a non-finite point are centered, exactly as before", () => {
    const centered = coverCrop(200, 100, 100, 100);
    expect(centered).toEqual({ x: 50, y: 0, width: 100, height: 100 });
    expect(coverCrop(200, 100, 100, 100, null)).toEqual(centered);
    expect(coverCrop(200, 100, 100, 100, { x: Number.NaN, y: Number.POSITIVE_INFINITY })).toEqual(centered);
    expect(coverCrop(200, 100, 100, 100, { x: 0.5, y: 0.5 })).toEqual(centered);
  });

  it("centres the crop on the point and keeps it inside the image (offset bounds)", () => {
    expect(coverCrop(200, 100, 100, 100, { x: 0.25, y: 0.9 })).toEqual({ x: 0, y: 0, width: 100, height: 100 }); // wide: x centred on 50 -> 0; no vertical room
    expect(coverCrop(200, 100, 100, 100, { x: 0.75, y: 0 })).toEqual({ x: 100, y: 0, width: 100, height: 100 });
    for (const f of [0, 0.1, 0.5, 0.97, 1, -3, 7]) {
      const c = coverCrop(400, 300, 100, 100, { x: f, y: f });
      expect(c.x).toBeGreaterThanOrEqual(0);
      expect(c.y).toBeGreaterThanOrEqual(0);
      expect(c.x + c.width).toBeLessThanOrEqual(400 + 1e-9);
      expect(c.y + c.height).toBeLessThanOrEqual(300 + 1e-9);
    }
    const tall = coverCrop(100, 400, 100, 100, { x: 0.5, y: 0.25 });
    expect(tall).toEqual({ x: 0, y: 50, width: 100, height: 100 });
  });

  it("imageShapeProps uses it for cover only; contain ignores it and the box is unchanged", () => {
    const image = { naturalWidth: 200, naturalHeight: 100 };
    const focal = { x: 1, y: 1 };
    const cover = imageShapeProps({ width: 100, height: 100, fit: "cover", focalPoint: focal }, image);
    expect(cover.crop.x).toBe(100);
    expect([cover.width, cover.height]).toEqual([100, 100]);
    expect(imageShapeProps({ width: 100, height: 100, fit: "contain", focalPoint: focal }, image).crop).toEqual(containCrop(200, 100, 100, 100));
  });

  it("a patch keeps a valid point, clamps it, drops garbage and null clears it", () => {
    const doc = imageDoc();
    const image = nodeById(doc, "i")!;
    expect(limitPatch(image, { focalPoint: { x: 0.2, y: 0.8 } } as NodePatch)).toEqual({ focalPoint: { x: 0.2, y: 0.8 } });
    expect(limitPatch(image, { focalPoint: { x: 4, y: -1 } } as NodePatch)).toEqual({ focalPoint: { x: 1, y: 0 } });
    expect(limitPatch(image, { focalPoint: { x: "a", y: 0 } } as unknown as NodePatch)).toEqual({});
    expect(limitPatch(image, { focalPoint: null } as NodePatch)).toEqual({ focalPoint: undefined });
    expect(limitPatch(rectDoc().nodes[0], { focalPoint: { x: 0.2, y: 0.8 } } as NodePatch)).toEqual({}); // an image-only key
    const next = updateNode(doc, "i", { focalPoint: { x: 0.3, y: 0.3 } } as NodePatch);
    expect(next).not.toBe(doc);
    expect(updateNode(next, "i", { focalPoint: { x: 0.3, y: 0.3 } } as NodePatch)).toBe(next); // no undo step for a no-op
  });

  it("a whole-layer override carries assetId, fit and focalPoint and survives normalizing", () => {
    const blank = createDocument();
    const photo = { ...createImage(blank, { id: "asset-1", width: 10, height: 10 }), id: "photo", permission: "image" } as CanvasNode;
    const base: CanvasDocument = { ...blank, nodes: [photo] };
    const manifest: FieldManifest = { schemaVersion: 1, fields: [{ nodeId: "photo", kind: "image" }] };
    const entry = { nodeId: "photo", node: { ...photo, assetId: "asset-2", fit: "contain", focalPoint: { x: 0.4, y: 0.6 } } as CanvasNode };
    const list = setOverride(base, manifest, [], entry);
    expect(list).toEqual([entry]);
    expect(normalizeOverrides(base, manifest, list)).toEqual(list);
    const drawn = nodeById(applyOverrides(base, manifest, list), "photo") as unknown as Record<string, unknown>;
    expect(drawn).toMatchObject({ assetId: "asset-2", fit: "contain", focalPoint: { x: 0.4, y: 0.6 } });
  });
});