// The server's schema for a saved design. The canvas engine's limits.ts is imported on purpose (a test is the one
// place the API may reach into apps/canvas): every boundary below is driven by the ENGINE's numbers, so if the two
// sides drift apart, a document the editor can make is refused here, or one the editor forbids gets through.
import { describe, expect, it } from "vitest";
import { PHOTO_BINDINGS as ENGINE_PHOTO_BINDINGS, addNode, applyOverrides, createDocument, createImage, createShape, createText, editableLayers, foldScale, moveNode, normalizeOverrides, removeNode, setOverride, updateNode, type CanvasDocument, type CanvasNode, type NodePatch, type OverrideEntry as EngineEntry } from "../../../canvas/src/document";
import { LIMITS as ENGINE } from "../../../canvas/src/limits";
import {
  BLANK_DOCUMENT,
  INSTANCE_PAGE,
  LIMITS,
  RevisionUnreadable,
  attachBody,
  buildDeckManifest,
  buildManifest,
  canvasAssetIds,
  canvasDeck,
  canvasDocument,
  createBody,
  createInstanceBody,
  decodeCursor,
  deckManifestSchema,
  designName,
  documentAssetIds,
  encodeCursor,
  firstIssue,
  hasAdded,
  hasPaintArrays,
  hiddenMessage,
  paintStateWouldChange,
  paintWriteEnabled,
  deckWriteEnabled,
  parseLimit,
  publishBody,
  readCanvasDeck,
  readInstanceOverrides,
  readOverrides,
  sameInstanceOverrides,
  sameOverrides,
  saveBody,
  saveInstanceBody,
  validateAdded,
  validateBackgroundApply,
  resolveBackgroundTarget,
  validateBackgroundDelta,
  validateInstanceOverrides,
  validateOverrides,
  type InstanceOverrides,
  type OverrideEntry,
} from "./canvas.js";
import { PHOTO_BINDINGS } from "./copywriting.js";

const accepts = (doc: unknown) => canvasDocument.safeParse(doc).success;
const issuePath = (doc: unknown) => {
  const r = canvasDocument.safeParse(doc);
  return r.success ? null : firstIssue(r.error).path;
};

const blank = createDocument();
/** One of every layer the editor creates. Fields are changed per test, on a copy. */
function sample() {
  return {
    ...blank,
    nodes: [
      { ...createShape(blank, "rect"), id: "r" },
      { ...createShape(blank, "ellipse"), id: "e" },
      { ...createText(blank), id: "t" },
      { ...createImage(blank, { id: "asset-1", width: 10, height: 10 }), id: "i" },
    ],
  } as ReturnType<typeof createDocument> & { nodes: Array<Record<string, unknown>> };
}
function withNode(id: string, change: Record<string, unknown>) {
  const doc = sample();
  doc.nodes = doc.nodes.map((n) => (n.id === id ? { ...n, ...change } : n));
  return doc;
}
const textLayers = (lengths: number[]) => ({
  ...blank,
  nodes: lengths.map((length, i) => ({ ...createText(blank), id: `t${i}`, name: `Text ${i}`, text: "a".repeat(length) })),
});

describe("the schema and the editor share one set of limits", () => {
  it("has exactly the numbers, lists and patterns the engine holds", () => {
    expect(LIMITS).toEqual(ENGINE);
  });

  it("starts a new design from the blank document the editor starts from", () => {
    expect(BLANK_DOCUMENT).toEqual(createDocument());
    expect(accepts(BLANK_DOCUMENT)).toBe(true);
  });

  it("accepts every kind of layer the editor creates, with a shadow, a group child and a source", () => {
    const doc = sample();
    doc.nodes.push({ ...createShape(blank, "rect"), id: "g", type: "group" });
    doc.nodes.push({ ...createShape(blank, "rect"), id: "child", parentId: "g", shadow: { color: "#000000", blur: 4, offsetX: 1, offsetY: -1, opacity: 0.5 }, stroke: "#112233", strokeWidth: 2, cornerRadius: 8 });
    expect(canvasDocument.safeParse({ ...doc, source: { kind: "figma", ref: "abc", importedAt: "2026-11-17T00:00:00Z" } }).success).toBe(true);
  });

  describe.each([
    ["x", "r", ENGINE.position],
    ["y", "r", ENGINE.position],
    ["width", "r", ENGINE.size],
    ["height", "r", ENGINE.size],
    ["rotation", "r", ENGINE.rotation],
    ["opacity", "r", ENGINE.opacity],
    ["strokeWidth", "r", ENGINE.strokeWidth],
    ["cornerRadius", "r", ENGINE.cornerRadius],
    ["fontSize", "t", ENGINE.text.fontSize],
    ["lineHeight", "t", ENGINE.text.lineHeight],
    ["letterSpacing", "t", ENGINE.text.letterSpacing],
  ] as const)("%s", (key, id, { min, max }) => {
    it("accepts the limits and refuses a hair beyond them", () => {
      expect(accepts(withNode(id, { [key]: min }))).toBe(true);
      expect(accepts(withNode(id, { [key]: max }))).toBe(true);
      expect(accepts(withNode(id, { [key]: max + 0.01 }))).toBe(false);
      expect(accepts(withNode(id, { [key]: min - 0.01 }))).toBe(false);
    });
    it("refuses what is not a finite number", () => {
      for (const bad of [Number.NaN, Infinity, -Infinity, "5", null, true, {}]) expect(accepts(withNode(id, { [key]: bad }))).toBe(false);
      // JSON.parse turns 1e400 into Infinity: it must not slip through
      expect(accepts(withNode(id, { [key]: JSON.parse("1e400") }))).toBe(false);
    });
  });

  it("holds a shadow to the engine's limits", () => {
    const shadow = (change: Record<string, unknown>) => withNode("r", { shadow: { color: "#000000", blur: 0, offsetX: 0, offsetY: 0, opacity: 1, ...change } });
    expect(accepts(shadow({}))).toBe(true);
    for (const [key, { min, max }] of [["blur", ENGINE.shadow.blur], ["offsetX", ENGINE.shadow.offset], ["offsetY", ENGINE.shadow.offset], ["opacity", ENGINE.shadow.opacity]] as const) {
      expect(accepts(shadow({ [key]: min }))).toBe(true);
      expect(accepts(shadow({ [key]: max }))).toBe(true);
      expect(accepts(shadow({ [key]: max + 0.01 }))).toBe(false);
      expect(accepts(shadow({ [key]: min - 0.01 }))).toBe(false);
    }
    expect(accepts(shadow({ extra: 1 }))).toBe(false);
  });

  it("holds the artboard to whole pixels inside the engine's range", () => {
    for (const key of ["width", "height"]) {
      expect(accepts({ ...sample(), [key]: ENGINE.side.min })).toBe(true);
      expect(accepts({ ...sample(), [key]: ENGINE.side.max })).toBe(true);
      expect(accepts({ ...sample(), [key]: ENGINE.side.max + 1 })).toBe(false);
      expect(accepts({ ...sample(), [key]: ENGINE.side.min - 1 })).toBe(false);
      expect(accepts({ ...sample(), [key]: 1080.5 })).toBe(false);
    }
  });

  it("accepts the engine's fonts, weights, alignments and fits and nothing else", () => {
    for (const fontFamily of ENGINE.text.fonts) expect(accepts(withNode("t", { fontFamily }))).toBe(true);
    for (const fontStyle of ENGINE.text.weights) expect(accepts(withNode("t", { fontStyle }))).toBe(true);
    for (const align of ENGINE.text.aligns) expect(accepts(withNode("t", { align }))).toBe(true);
    for (const fit of ENGINE.fits) expect(accepts(withNode("i", { fit }))).toBe(true);
    for (const [id, change] of [["t", { fontFamily: "Comic Sans" }], ["t", { fontStyle: "300" }], ["t", { fontStyle: 600 }], ["t", { align: "justify" }], ["i", { fit: "stretch" }]] as const) {
      expect(accepts(withNode(id, change))).toBe(false);
    }
  });

  it("allows a layer permission only on the type it is for (every permission on every type)", () => {
    const own: Record<string, string> = { text: "text", image: "image" };
    for (const node of sample().nodes) {
      for (const permission of ["protected", "text", "image"]) {
        const allowed = permission === "protected" || own[node.type as string] === permission;
        expect(accepts(withNode(node.id as string, { permission })), `${String(node.type)} ${permission}`).toBe(allowed);
      }
    }
  });

  it("accepts #rrggbb only, as a fill, a stroke and the background", () => {
    for (const ok of ["#000000", "#abcdef", "#ABCDEF"]) expect(accepts(withNode("r", { fill: ok, stroke: ok }))).toBe(true);
    for (const bad of ["red", "#fff", "#GGGGGG", "#12345678", "url(#a)", "javascript:alert(1)", "", 5, null]) {
      expect(accepts(withNode("r", { fill: bad }))).toBe(false);
      expect(accepts(withNode("r", { stroke: bad }))).toBe(false);
      expect(accepts({ ...sample(), background: { color: bad } })).toBe(false);
    }
  });

  it("accepts only plain ids and asset ids, nothing that could change a URL", () => {
    for (const ok of ["abc", "a-b_c", "x".repeat(64), "550e8400-e29b-41d4-a716-446655440000", "ckx1y2z3a0000abcd"]) {
      expect(accepts(withNode("i", { assetId: ok }))).toBe(true);
    }
    for (const bad of ["../x", "https://evil.example/x.png", "//evil.example", "/user/me", "a/b", "a\\b", "a?b", "a#b", "a%2e%2e", "a b", "a\n", "", "x".repeat(65), 5, null]) {
      expect(accepts(withNode("i", { assetId: bad })), `assetId ${String(bad)}`).toBe(false);
      expect(accepts(withNode("r", { id: bad })), `id ${String(bad)}`).toBe(false);
    }
  });
});

describe("counts", () => {
  const rects = (n: number) => ({ ...blank, nodes: Array.from({ length: n }, (_, i) => ({ ...createShape(blank, "rect"), id: `n${i}`, name: `R${i}` })) });

  it("accepts the 500th layer and refuses the 501st", () => {
    expect(accepts(rects(ENGINE.nodes))).toBe(true);
    expect(accepts(rects(ENGINE.nodes + 1))).toBe(false);
  });

  it("accepts text up to one layer's limit and the design's budget, and refuses a character more", () => {
    const full = ENGINE.text.length;
    expect(accepts(textLayers([full]))).toBe(true);
    expect(accepts(textLayers([full + 1]))).toBe(false);
    expect(accepts(textLayers(Array(ENGINE.totalText / full).fill(full)))).toBe(true); // exactly the budget
    expect(accepts(textLayers([...Array(ENGINE.totalText / full - 1).fill(full), full - 1]))).toBe(true);
    expect(accepts(textLayers([...Array(ENGINE.totalText / full).fill(full), 1]))).toBe(false); // one character over
  });
});

describe("rejections", () => {
  it("duplicate layer ids", () => {
    const doc = sample();
    doc.nodes[1] = { ...doc.nodes[1], id: "r" };
    expect(accepts(doc)).toBe(false);
    expect(issuePath(doc)).toBe("nodes.1.id");
  });

  it("a parent that is missing or is not a group, and a layer that is its own parent", () => {
    expect(accepts(withNode("r", { parentId: "nope" }))).toBe(false);
    expect(accepts(withNode("r", { parentId: "e" }))).toBe(false); // a rectangle is not a group
    const own = { ...sample(), nodes: [{ ...createShape(blank, "rect"), id: "g", type: "group", parentId: "g" }] };
    expect(accepts(own)).toBe(false);
  });

  it("a group cycle, and accepts a valid group tree", () => {
    const group = (id: string, parentId: string | null) => ({ ...createShape(blank, "rect"), id, type: "group", name: id, parentId });
    expect(accepts({ ...blank, nodes: [group("a", "b"), group("b", "a")] })).toBe(false);
    expect(accepts({ ...blank, nodes: [group("a", "b"), group("b", "c"), group("c", "a")] })).toBe(false);
    expect(accepts({ ...blank, nodes: [group("a", null), group("b", "a"), group("c", "b")] })).toBe(true);
  });

  describe("path layers", () => {
    const path = (change: Record<string, unknown> = {}) => ({ ...createShape(blank, "rect"), id: "p", type: "path", name: "Path", path: "M0 0L1000 0L1000 1000Z", ...change });
    const withPath = (change: Record<string, unknown> = {}) => ({ ...sample(), nodes: [...sample().nodes, path(change)] });

    it("accepts a path with or without a fill rule, stroke and a group parent; old layers still validate", () => {
      expect(accepts(withPath())).toBe(true);
      expect(accepts(withPath({ fillRule: "evenodd", fill: "#112233", stroke: "#000000", strokeWidth: 2 }))).toBe(true);
      expect(accepts(withPath({ fillRule: "nonzero", path: "M0,0 c1e2 -3.5 +4 5 6 7 S1 2 3 4 Q1 2 3 4 T5 6 h1 v2 z" }))).toBe(true);
      const group = { ...createShape(blank, "rect"), id: "g", type: "group", name: "G" };
      expect(accepts({ ...blank, nodes: [group, path({ parentId: "g" })] })).toBe(true);
      expect(accepts(sample())).toBe(true);
      for (const rule of ENGINE.path.rules) expect(accepts(withPath({ fillRule: rule }))).toBe(true);
    });

    it("holds the data to the length, the charset and a leading M", () => {
      expect(accepts(withPath({ path: "M" + "0".repeat(ENGINE.path.length - 1) }))).toBe(true);
      expect(accepts(withPath({ path: "M" + "0".repeat(ENGINE.path.length) }))).toBe(false);
      for (const bad of ["", "L0 0", "m0 0", " M0 0", "M0 0A5 5 0 0 1 10 10", "M0 0<", 'M0 0"', "M0 0'", "M0 0&", "M0 0\u0000", "M0 0\nL1 1", 5, null, undefined]) {
        expect(accepts(withPath({ path: bad })), String(bad)).toBe(false);
      }
      expect(accepts(withPath({ fillRule: "other" }))).toBe(false);
      expect(accepts(withPath({ extra: 1 }))).toBe(false);
    });

    it("is never a Marketing field: the permission must be protected", () => {
      for (const permission of ["text", "image"]) expect(accepts(withPath({ permission }))).toBe(false);
    });

    it("refuses path data on another layer type", () => {
      expect(accepts(withNode("r", { path: "M0 0" }))).toBe(false);
      expect(accepts(withNode("t", { fillRule: "evenodd" }))).toBe(false);
    });
  });

  it("an unknown key on the document, a layer, the background, a shadow or the source", () => {
    for (const key of ["url", "src", "href", "__proto__"]) {
      const extra = JSON.parse(`{"${key}": "https://evil.example/x"}`) as Record<string, unknown>;
      expect(accepts({ ...sample(), ...extra }), `document ${key}`).toBe(false);
      expect(accepts({ ...sample(), background: { color: "#FFFFFF", ...extra } }), `background ${key}`).toBe(false);
      expect(accepts(withNode("r", extra)), `layer ${key}`).toBe(false);
      expect(accepts(withNode("i", extra)), `image ${key}`).toBe(false);
      expect(accepts(withNode("r", { shadow: { color: "#000000", blur: 0, offsetX: 0, offsetY: 0, opacity: 1, ...extra } })), `shadow ${key}`).toBe(false);
      expect(accepts({ ...sample(), source: { kind: "x", ...extra } }), `source ${key}`).toBe(false);
    }
  });

  it("another schema version, a missing field and a wrong type", () => {
    expect(accepts({ ...sample(), schemaVersion: 2 })).toBe(false);
    expect(accepts({ ...sample(), schemaVersion: "1" })).toBe(false);
    expect(accepts({ ...sample(), nodes: "none" })).toBe(false);
    expect(accepts(null)).toBe(false);
    expect(accepts(withNode("r", { visible: "yes" }))).toBe(false);
    expect(accepts(withNode("r", { type: "polygon" }))).toBe(false);
    const { name: _name, ...noName } = sample().nodes[0];
    expect(accepts({ ...sample(), nodes: [noName] })).toBe(false);
  });

  it("a source that is too long or cannot be stored", () => {
    for (const [key, max] of [["kind", ENGINE.source.kind], ["ref", ENGINE.source.ref], ["importedAt", ENGINE.source.importedAt]] as const) {
      expect(accepts({ ...sample(), source: { kind: "k", [key]: "x".repeat(max) } })).toBe(true);
      expect(accepts({ ...sample(), source: { kind: "k", [key]: "x".repeat(max + 1) } })).toBe(false);
      expect(accepts({ ...sample(), source: { kind: "k", [key]: "a\u0000b" } })).toBe(false);
    }
  });
});

describe("layer names", () => {
  it("are 1 to 80 characters after trimming, with no control character, and are never rewritten", () => {
    const parsed = canvasDocument.safeParse(withNode("r", { name: "  x " }));
    expect(parsed.success && parsed.data.nodes[0].name).toBe("  x ");
    expect(accepts(withNode("r", { name: "x".repeat(ENGINE.nodeName.max) }))).toBe(true);
    expect(accepts(withNode("r", { name: "x".repeat(ENGINE.nodeName.max + 1) }))).toBe(false);
    for (const bad of ["", "   ", "a\nb", "a\tb", "a\u0000b", "a\u007fb", "a\u0085b", "a\ud83db", 5, null]) {
      expect(accepts(withNode("r", { name: bad })), JSON.stringify(bad)).toBe(false);
    }
    expect(accepts(withNode("r", { name: "日本語 😀" }))).toBe(true);
  });
});

describe("text content is validated, never rewritten", () => {
  it.each([
    ["leading spaces", "  leading"],
    ["trailing spaces", "trailing  "],
    ["blank lines around", "\n\nblank lines\n\n"],
    ["a line break", "line1\nline2"],
    ["Windows line endings", "a\r\nb"],
    ["a tab", "\ttab"],
    ["only spaces", "   "],
    ["only a line break", "\n"],
    ["nothing", ""],
    ["non-Latin and an emoji", "日本語 😀 emoji"],
    ["a control character", "a\u0001b"],
  ])("accepts and returns it unchanged: %s", (_label, text) => {
    const parsed = canvasDocument.safeParse(withNode("t", { text }));
    expect(parsed.success).toBe(true);
    expect(parsed.success && (parsed.data.nodes.find((n) => n.id === "t") as { text: string }).text).toBe(text);
  });

  it("refuses only what cannot be stored: NUL and an unpaired surrogate, naming the path", () => {
    for (const text of ["a\u0000b", "x\ud83d", "\ude00y"]) {
      const doc = withNode("t", { text });
      expect(accepts(doc)).toBe(false);
      expect(issuePath(doc)).toBe("nodes.2.text");
    }
  });
});

describe("the largest valid document", () => {
  it("passes the schema and fits the API's 1 MB request limit with control characters as text", () => {
    const text = "\u0001".repeat(ENGINE.totalText / ENGINE.nodes);
    const nodes = Array.from({ length: ENGINE.nodes }, (_, i) => ({
      ...createText(blank),
      id: `aaaaaaaa-aaaa-aaaa-aaaa-${String(i).padStart(12, "0")}`,
      name: "界".repeat(ENGINE.nodeName.max),
      x: -99_999.99,
      y: -99_999.99,
      width: 19_999.99,
      height: 19_999.99,
      rotation: -3599.99,
      opacity: 0.99,
      fill: "#FFFFFF",
      stroke: "#FFFFFF",
      strokeWidth: 499.99,
      cornerRadius: 19_999.99,
      shadow: { color: "#FFFFFF", blur: 499.99, offsetX: -999.99, offsetY: -999.99, opacity: 0.99 },
      permission: "text",
      text,
      fontStyle: "600",
      align: "center",
      fontSize: 999.99,
      lineHeight: 2.99,
      letterSpacing: -49.99,
    }));
    const source = { kind: "k".repeat(ENGINE.source.kind), ref: "r".repeat(ENGINE.source.ref), importedAt: "i".repeat(ENGINE.source.importedAt) };
    const full = { ...blank, nodes, source };
    const body = JSON.stringify({ version: 2_147_483_647 - 1, document: full, name: "界".repeat(ENGINE.designName.max) });
    expect(new TextEncoder().encode(body).length).toBeLessThan(1_048_576);
    expect(saveBody.safeParse({ version: 2_000_000_000, document: full, name: "界".repeat(ENGINE.designName.max) }).success).toBe(true);
  });
});

// ── What the editor can make, judged by the real schema ─────────────────────────────────────────────
// The engine's own tests hold each field to the limits. These ask the question that matters: is what the editor
// produces accepted by the server? Judged by canvasDocument itself, not a copy of its rules, so a rule added on the
// server fails here at once.

const whyRefused = (doc: unknown): string | null => {
  const r = canvasDocument.safeParse(doc);
  return r.success ? null : r.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
};
const rectOnly = () => addNode(createDocument(), { ...createShape(createDocument(), "rect"), id: "r" });
const textOnly = () => addNode(createDocument(), { ...createText(createDocument()), id: "t" });

describe("what the editor makes, the server accepts", () => {
  it("a text layer with 5,000 line breaks at the largest font and line height", () => {
    const doc = updateNode(textOnly(), "t", { fontSize: ENGINE.text.fontSize.max, lineHeight: ENGINE.text.lineHeight.max, text: "\n".repeat(ENGINE.text.length - 1) });
    expect(whyRefused(doc)).toBeNull();
    expect(whyRefused(updateNode(textOnly(), "t", { fontSize: 1, lineHeight: 0.5, text: "" }))).toBeNull();
  });

  it("every factory, on the smallest and the largest artboard, with odd image sizes and names", () => {
    for (const side of [ENGINE.side.min, 2, ENGINE.side.max]) {
      let doc: CanvasDocument = { ...createDocument(), width: side, height: side };
      doc = addNode(doc, createShape(doc, "rect"));
      doc = addNode(doc, createShape(doc, "ellipse"));
      doc = addNode(doc, createText(doc));
      for (const [width, height] of [[1, 1], [8192, 8192], [1, 8192], [8192, 1], [4000, 1000]]) {
        doc = addNode(doc, createImage(doc, { id: "asset-1", width, height, name: "  \u0001  " }));
      }
      expect(doc.nodes).toHaveLength(8);
      expect(whyRefused(doc), `artboard ${side}`).toBeNull();
    }
  });

  it("a drag or a resize that ends far beyond the limits", () => {
    const moved = updateNode(rectOnly(), "r", { x: 1e9, y: -1e9, ...foldScale(rectOnly().nodes[0], 1e6, 1e6) });
    expect(whyRefused(moved)).toBeNull();
    const text = updateNode(textOnly(), "t", { x: -1e9, ...foldScale(textOnly().nodes[0], 1e9, 1e9) });
    expect(whyRefused(text)).toBeNull();
  });

  it("every edit that is held back leaves a document the server still accepts", () => {
    // A value the editor refuses must not change anything, and what it keeps must be valid.
    for (const bad of [Number.NaN, Infinity, 1e12, "x", null, {}, []]) {
      for (const key of ["x", "y", "width", "height", "rotation", "opacity", "strokeWidth", "cornerRadius", "fontSize", "lineHeight", "letterSpacing"]) {
        expect(whyRefused(updateNode(textOnly(), "t", { [key]: bad } as NodePatch)), `${key} = ${String(bad)}`).toBeNull();
      }
    }
  });

  // A small seeded generator, so a failure can be repeated.
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const EXTREME: unknown[] = [Number.NaN, Infinity, -Infinity, 1e12, -1e12, 0, -1, 0.5, 1, 1e-9, 99_999, 100_001, 20_001, 3601, 5000, "x", "", null, undefined, true, {}, [], "#fff", "#ABCDEF", "Inter", "Barlow", "Comic", "600", "left", "asset-1", "protected", "text", "image"];
  // parentId is left out on purpose: the editor only checks its shape (nothing sets it yet), so a random one would dangle.
  const FIELDS = ["x", "y", "width", "height", "rotation", "opacity", "visible", "permission", "fill", "stroke", "strokeWidth", "cornerRadius", "shadow", "name", "text", "fontFamily", "fontSize", "fontStyle", "align", "lineHeight", "letterSpacing", "assetId", "fit", "foo", "__proto__"];
  const SCALES = [0, -2, Number.NaN, 1e9, 1e-9, 0.5, 2, Infinity, 1];

  // Parsing a whole document of hundreds of layers takes about 10 ms, so each step checks the layer it just changed
  // (alone, through the real schema) and every 25th step, and the last, checks the whole document for the rules that
  // span layers: how many there are, unique ids, the total text.
  it.each([1, 2, 3, 4, 5])("after every one of 1,500 random operations (seed %i)", { timeout: 120_000 }, (seed) => {
    const rnd = random(seed);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
    const randomText = () => {
      const pieces = ["a", " ", "\n", "\r\n", "\t", "😀", "\u0000", "\ud83d", "日", "\u0001"];
      return Array.from({ length: Math.floor(rnd() * rnd() * 6500) }, () => pick(pieces)).join("");
    };
    const field = (key: string, value: unknown) => ({ [key]: value }) as NodePatch;
    const STEPS = 1500;
    let doc = createDocument();
    for (let step = 0; step < STEPS; step++) {
      const roll = rnd();
      const node = doc.nodes.length ? pick(doc.nodes) : undefined;
      let changed: CanvasNode | undefined; // the one layer this step touched
      if (roll < 0.35 || !node) {
        const kind = pick(["rect", "ellipse", "text", "image"] as const);
        const before = doc.nodes.length;
        doc = addNode(doc, kind === "text" ? createText(doc) : kind === "image" ? createImage(doc, { id: "asset-1", width: 1 + Math.floor(rnd() * 8192), height: 1 + Math.floor(rnd() * 8192), name: randomText().slice(0, 100) }) : createShape(doc, kind));
        if (doc.nodes.length > before) changed = doc.nodes[doc.nodes.length - 1];
      } else if (roll < 0.65) {
        const key = pick(FIELDS);
        doc = updateNode(doc, node.id, field(key, key === "text" || key === "name" ? randomText() : pick(EXTREME)));
        changed = doc.nodes.find((n) => n.id === node.id);
      } else if (roll < 0.8) {
        const many: Record<string, unknown> = {};
        for (let i = 0; i < 4; i++) many[pick(FIELDS)] = pick(EXTREME);
        doc = updateNode(doc, node.id, many as NodePatch);
        changed = doc.nodes.find((n) => n.id === node.id);
      } else if (roll < 0.9) {
        doc = updateNode(doc, node.id, { x: pick(EXTREME) as number, y: pick(EXTREME) as number, ...foldScale(node, pick(SCALES), pick(SCALES)) });
        changed = doc.nodes.find((n) => n.id === node.id);
      } else if (roll < 0.95) {
        doc = moveNode(doc, node.id, pick(["up", "down", "top", "bottom"] as const));
      } else {
        doc = removeNode(doc, node.id);
      }
      const why = (changed ? whyRefused({ ...doc, nodes: [changed] }) : null) ?? (step % 25 === 24 || step === STEPS - 1 ? whyRefused(doc) : null);
      if (why) throw new Error(`step ${step} (seed ${seed}): the server would refuse this document: ${why}`);
    }
    expect(doc.nodes.length).toBeGreaterThan(0);
  });
});

describe("documentAssetIds", () => {
  it("lists each image's asset once", () => {
    const doc = sample();
    doc.nodes.push({ ...createImage(blank, { id: "asset-1", width: 5, height: 5 }), id: "i2" }, { ...createImage(blank, { id: "asset-2", width: 5, height: 5 }), id: "i3" });
    const parsed = canvasDocument.parse(doc);
    expect(documentAssetIds(parsed).sort()).toEqual(["asset-1", "asset-2"]);
    expect(documentAssetIds(canvasDocument.parse(blank))).toEqual([]);
  });
});

describe("design names", () => {
  const long = (n: number) => "x".repeat(n);
  const ok = (value: unknown) => designName.safeParse(value);

  it.each([
    ["x", "x"],
    ["  Spring sale  ", "Spring sale"],
    [long(ENGINE.designName.max), long(ENGINE.designName.max)],
    [`  ${long(ENGINE.designName.max)}  `, long(ENGINE.designName.max)], // the limit applies after trimming
    ["Rencana 日本語 😀", "Rencana 日本語 😀"],
    ["a  b", "a  b"], // inside a name nothing is collapsed
    ["trailing\n", "trailing"], // a line break at the end is trimmed like a space
  ])("accepts %j and stores %j", (input, stored) => {
    const parsed = ok(input);
    expect(parsed.success && parsed.data).toBe(stored);
  });

  it.each([
    ["empty", ""],
    ["only spaces", "   "],
    ["only a line break", "\n"],
    ["101 characters", "x".repeat(ENGINE.designName.max + 1)],
    ["a line break inside", "a\nb"],
    ["NUL", "\u0000"],
    ["a tab inside", "a\tb"],
    ["a C1 control", "a\u0085b"],
    ["an unpaired surrogate", "x\ud83d"],
    ["a number", 5],
    ["null", null],
    ["an array", ["x"]],
    ["an object", { name: "x" }],
  ])("refuses %s", (_label, value) => {
    expect(ok(value).success).toBe(false);
  });

  it("is the same rule on create and on save, with or without a name", () => {
    const document = BLANK_DOCUMENT;
    expect(createBody.safeParse({}).success).toBe(true);
    expect(createBody.safeParse({ name: "  A " })).toMatchObject({ success: true, data: { name: "A" } });
    expect(saveBody.safeParse({ version: 1, document }).success).toBe(true);
    expect(saveBody.safeParse({ version: 1, document, name: "  A " })).toMatchObject({ success: true, data: { name: "A" } });
    for (const name of ["", "   ", "x".repeat(101), "a\nb", null, 5]) {
      expect(createBody.safeParse({ name }).success, `create ${JSON.stringify(name)}`).toBe(false);
      expect(saveBody.safeParse({ version: 1, document, name }).success, `save ${JSON.stringify(name)}`).toBe(false);
    }
  });

  it("names the failing field so the API can answer INVALID_NAME or INVALID_DOCUMENT", () => {
    const badName = saveBody.safeParse({ version: 1, document: BLANK_DOCUMENT, name: "" });
    expect(!badName.success && firstIssue(badName.error)).toMatchObject({ field: "name", message: expect.stringContaining("name") });
    const badDoc = saveBody.safeParse({ version: 1, document: { ...BLANK_DOCUMENT, schemaVersion: 2 } });
    expect(!badDoc.success && firstIssue(badDoc.error)).toMatchObject({ field: "document", path: "document" });
  });
});

describe("the request bodies", () => {
  const document = BLANK_DOCUMENT;
  it("take a whole, positive version and nothing extra", () => {
    expect(saveBody.safeParse({ version: 1, document }).success).toBe(true);
    for (const version of [0, -1, 1.5, "1", null, undefined, 2_000_000_001]) expect(saveBody.safeParse({ version, document }).success, String(version)).toBe(false);
    expect(saveBody.safeParse({ document }).success).toBe(false);
    expect(saveBody.safeParse({ version: 1 }).success).toBe(false);
    expect(saveBody.safeParse({ version: 1, document, kind: "instance" }).success).toBe(false); // the client never picks the kind
    expect(saveBody.safeParse({ version: 1, document, workspaceId: "other" }).success).toBe(false);
    expect(createBody.safeParse({ name: "A", kind: "instance" }).success).toBe(false);
    expect(saveBody.safeParse(undefined).success).toBe(false);
  });

  it("a publish names a version and nothing else: no document, manifest, number or author comes from the client", () => {
    expect(publishBody.safeParse({ version: 3 }).success).toBe(true);
    for (const version of [0, -1, 1.5, "3", null, undefined, 2_000_000_001]) expect(publishBody.safeParse({ version }).success, String(version)).toBe(false);
    for (const extra of [{ document: BLANK_DOCUMENT }, { manifest: { schemaVersion: 1, fields: [] } }, { number: 9 }, { designId: "x" }, { createdByUserId: "u" }, { workspaceId: "w" }, { kind: "template" }]) {
      expect(publishBody.safeParse({ version: 3, ...extra }).success, JSON.stringify(Object.keys(extra))).toBe(false);
    }
    expect(publishBody.safeParse({}).success).toBe(false);
    expect(publishBody.safeParse(undefined).success).toBe(false);
    expect(publishBody.safeParse(null).success).toBe(false);
  });

  it("an attach names a well-formed design id and nothing else", () => {
    expect(attachBody.safeParse({ designId: "clx1y2z3a0000abcd" }).success).toBe(true);
    for (const designId of ["", "a b", "a/b", "../x", "a\u0000b", "x".repeat(65), 5, null, undefined]) expect(attachBody.safeParse({ designId }).success, String(designId)).toBe(false);
    expect(attachBody.safeParse({ designId: "d1", templateId: "t1" }).success).toBe(false);
    expect(attachBody.safeParse({ designId: "d1", published: true }).success).toBe(false);
  });
});

// ── The field manifest (phase 4) ────────────────────────────────────────────

type Edit = Record<string, unknown>;
/** A design of the given layers; each is [id, type, change]. Layers are made by the editor's own factories. */
function design(...layers: Array<[string, "text" | "image" | "rect" | "group", Edit?]>) {
  const nodes = layers.map(([id, type, change]) => {
    const base = type === "text" ? createText(blank) : type === "image" ? createImage(blank, { id: "asset-1", width: 10, height: 10 }) : createShape(blank, type === "group" ? "rect" : type);
    return { ...base, id, name: `Layer ${id}`, ...(type === "group" ? { type: "group" } : {}), ...change } as unknown as CanvasNode;
  });
  return { ...blank, nodes } as CanvasDocument;
}
const ids = (m: { fields: Array<{ nodeId: string }> }) => m.fields.map((f) => f.nodeId);

describe("buildManifest: default deny", () => {
  it("lists only a text layer set to text and an image layer set to image, in paint order", () => {
    const doc = design(["a", "text", { permission: "text" }], ["b", "rect"], ["c", "image", { permission: "image" }], ["d", "text"], ["e", "image"], ["f", "text", { permission: "text" }]);
    const { manifest, hidden } = buildManifest(doc);
    expect(manifest).toEqual({
      schemaVersion: 1,
      fields: [
        { nodeId: "a", kind: "text" },
        { nodeId: "c", kind: "image" },
        { nodeId: "f", kind: "text" },
      ],
    });
    expect(hidden).toEqual([]);
  });

  it("an empty design, and a design with nothing editable, has an empty manifest (that is allowed)", () => {
    expect(buildManifest(blank).manifest).toEqual({ schemaVersion: 1, fields: [] });
    expect(buildManifest(design(["a", "text"], ["b", "rect"], ["c", "image"])).manifest.fields).toEqual([]);
  });

  it("shapes and groups are protected by absence, whatever they carry", () => {
    const doc = design(["r", "rect", { permission: "text" }], ["g", "group", { permission: "image" }]); // the schema refuses these; the manifest must not list them anyway
    expect(buildManifest(doc).manifest.fields).toEqual([]);
  });

  it("is deterministic and does not change its input", () => {
    const doc = design(["a", "text", { permission: "text" }], ["b", "image", { permission: "image" }]);
    const before = JSON.stringify(doc);
    expect(JSON.stringify(buildManifest(doc))).toBe(JSON.stringify(buildManifest(doc)));
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("follows the document, not a client: the same document always gives the same manifest", () => {
    const a = design(["a", "text", { permission: "text" }]);
    const b = design(["a", "text", { permission: "protected" }]);
    expect(ids(buildManifest(a).manifest)).toEqual(["a"]);
    expect(ids(buildManifest(b).manifest)).toEqual([]);
  });
});

describe("buildManifest: effective visibility", () => {
  it("an editable layer that is hidden itself is reported, not listed", () => {
    const { manifest, hidden } = buildManifest(design(["a", "text", { permission: "text", visible: false }], ["b", "text", { permission: "text" }]));
    expect(ids(manifest)).toEqual(["b"]);
    expect(hidden).toEqual([{ nodeId: "a", name: "Layer a", group: null }]);
  });

  it("an editable child of a hidden group is hidden, and the group is named", () => {
    const doc = design(["g", "group", { visible: false }], ["a", "text", { permission: "text", parentId: "g" }]);
    const { manifest, hidden } = buildManifest(doc);
    expect(manifest.fields).toEqual([]);
    expect(hidden).toEqual([{ nodeId: "a", name: "Layer a", group: "Layer g" }]);
  });

  it("a hidden grandparent hides a grandchild: the whole chain is checked", () => {
    const doc = design(["g1", "group", { visible: false }], ["g2", "group", { parentId: "g1" }], ["a", "image", { permission: "image", parentId: "g2" }]);
    const { manifest, hidden } = buildManifest(doc);
    expect(manifest.fields).toEqual([]);
    expect(hidden).toMatchObject([{ nodeId: "a", group: "Layer g1" }]);
  });

  it("a visible child of visible groups is listed", () => {
    const doc = design(["g1", "group"], ["g2", "group", { parentId: "g1" }], ["a", "text", { permission: "text", parentId: "g2" }]);
    expect(ids(buildManifest(doc).manifest)).toEqual(["a"]);
    expect(buildManifest(doc).hidden).toEqual([]);
  });

  it("a visible child of a hidden group next to a visible one: only the first is hidden", () => {
    const doc = design(["g", "group", { visible: false }], ["h", "group"], ["a", "text", { permission: "text", parentId: "g" }], ["b", "text", { permission: "text", parentId: "h" }]);
    const { manifest, hidden } = buildManifest(doc);
    expect(ids(manifest)).toEqual(["b"]);
    expect(hidden.map((x) => x.nodeId)).toEqual(["a"]);
  });

  it("hidden protected layers do not matter: only editable ones can block a publish", () => {
    const doc = design(["g", "group", { visible: false }], ["r", "rect", { parentId: "g" }], ["t", "text", { visible: false }]);
    expect(buildManifest(doc).hidden).toEqual([]);
  });

  it("a parent chain that cannot be followed fails closed (hidden), and the walk always ends", () => {
    const missing = design(["a", "text", { permission: "text", parentId: "nope" }]);
    expect(buildManifest(missing).hidden).toHaveLength(1);
    const loop = design(["g1", "group", { parentId: "g2" }], ["g2", "group", { parentId: "g1" }], ["a", "text", { permission: "text", parentId: "g1" }]); // the schema refuses a cycle; this must not hang
    expect(buildManifest(loop).hidden).toHaveLength(1);
  });

  it("the message names the layers (the first five, then a count)", () => {
    const one = hiddenMessage([{ nodeId: "a", name: "Title", group: null }]);
    expect(one).toContain('"Title" is editable but hidden');
    expect(hiddenMessage([{ nodeId: "a", name: "Title", group: "Hero" }])).toContain('"Title" is editable but hidden because its group "Hero" is hidden');
    const seven = hiddenMessage(Array.from({ length: 7 }, (_, i) => ({ nodeId: `n${i}`, name: `L${i}`, group: null })));
    expect(seven).toContain('"L4"');
    expect(seven).not.toContain('"L5"');
    expect(seven).toContain("and 2 more");
  });
});

describe("the engine and the server derive the same manifest (parity)", () => {
  const docs: Array<[string, CanvasDocument]> = [
    ["empty", blank],
    ["nothing editable", design(["a", "text"], ["b", "image"], ["c", "rect"])],
    ["editable and shown", design(["a", "text", { permission: "text" }], ["b", "image", { permission: "image" }], ["c", "rect"])],
    ["editable but hidden", design(["a", "text", { permission: "text", visible: false }], ["b", "image", { permission: "image" }])],
    ["hidden group", design(["g", "group", { visible: false }], ["a", "text", { permission: "text", parentId: "g" }], ["b", "image", { permission: "image" }])],
    ["hidden grandparent", design(["g1", "group", { visible: false }], ["g2", "group", { parentId: "g1" }], ["a", "image", { permission: "image", parentId: "g2" }])],
    ["visible nest", design(["g1", "group"], ["g2", "group", { parentId: "g1" }], ["a", "text", { permission: "text", parentId: "g2" }])],
    ["missing parent", design(["a", "text", { permission: "text", parentId: "nope" }])],
    ["a loop", design(["g1", "group", { parentId: "g2" }], ["g2", "group", { parentId: "g1" }], ["a", "text", { permission: "text", parentId: "g1" }])],
  ];
  it.each(docs)("%s", (_label, doc) => {
    const engine = editableLayers(doc);
    const server = buildManifest(doc);
    expect(server.manifest.fields).toEqual(engine.fields);
    expect(server.hidden).toEqual(engine.hidden);
  });

  it("a permission the editor sets is one the schema accepts, and the manifest lists it", () => {
    const withText = updateNode(addNode(createDocument(), { ...createText(createDocument()), id: "t" }), "t", { permission: "text" });
    expect(accepts(withText)).toBe(true);
    expect(buildManifest(canvasDocument.parse(withText)).manifest.fields).toEqual([{ nodeId: "t", kind: "text" }]);
    const withImage = updateNode(addNode(createDocument(), { ...createImage(createDocument(), { id: "asset-1", width: 4, height: 4 }), id: "i" }), "i", { permission: "image" });
    expect(accepts(withImage)).toBe(true);
    expect(buildManifest(canvasDocument.parse(withImage)).manifest.fields).toEqual([{ nodeId: "i", kind: "image" }]);
  });

  it("the editor and the schema both refuse a permission the layer's type cannot have", () => {
    const rectDoc = addNode(createDocument(), { ...createShape(createDocument(), "rect"), id: "r" });
    expect(updateNode(rectDoc, "r", { permission: "text" })).toBe(rectDoc);
    expect(accepts(withNode("r", { permission: "text" }))).toBe(false);
    expect(accepts(withNode("t", { permission: "image" }))).toBe(false);
    expect(accepts(withNode("i", { permission: "text" }))).toBe(false);
  });
});

// ── Instance overrides (phase 5) ────────────────────────────────────────────

describe("the instance request bodies", () => {
  const deck = (fields: unknown[] = []) => ({ schemaVersion: 2, format: "single", slides: 1, fields: [fields] });
  it("a customize request names a template and nothing else: no revision, kind, workspace or author comes from the client", () => {
    expect(createInstanceBody.safeParse({ templateId: "tpl_1" }).success).toBe(true);
    for (const bad of [{}, { templateId: "" }, { templateId: "a/b" }, { templateId: "a\u0000b" }, { templateId: 5 }, { templateId: "x".repeat(65) }, undefined, null, []]) expect(createInstanceBody.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    for (const extra of ["baseRevisionId", "revisionId", "kind", "workspaceId", "createdByUserId", "document", "overrides"]) expect(createInstanceBody.safeParse({ templateId: "t", [extra]: "x" }).success, extra).toBe(false);
  });

  it("a save is a whole version, the COMPLETE deck (required, possibly empty) and an optional name, and nothing else", () => {
    expect(saveInstanceBody.safeParse({ version: 1, overrides: deck() }).success).toBe(true);
    expect(saveInstanceBody.safeParse({ version: 2, overrides: deck([{ nodeId: "a", text: "x" }, { nodeId: "b", assetId: "asset-1" }]), name: " Spring post " }).success).toBe(true);
    expect(saveInstanceBody.parse({ version: 1, overrides: deck(), name: "  Trim me " }).name).toBe("Trim me");
    for (const version of [0, -1, 1.5, "1", null, undefined]) expect(saveInstanceBody.safeParse({ version, overrides: deck() }).success, String(version)).toBe(false);
    expect(saveInstanceBody.safeParse({ version: 1 }).success, "overrides is required: a missing deck is never 'no change'").toBe(false);
    expect(saveInstanceBody.safeParse({ version: 1, overrides: null }).success).toBe(false);
    expect(saveInstanceBody.safeParse({ version: 1, overrides: {} }).success).toBe(false);
    expect(saveInstanceBody.safeParse({ version: 1, overrides: deck(), name: "" }).success).toBe(false);
    for (const extra of ["document", "manifest", "baseRevisionId", "kind", "workspaceId", "createdByUserId", "createdAt"]) expect(saveInstanceBody.safeParse({ version: 1, overrides: deck(), [extra]: "x" }).success, extra).toBe(false);
  });

  it("an entry carries a node id and EXACTLY one of text or assetId, and nothing else", () => {
    const entry = (e: unknown) => saveInstanceBody.safeParse({ version: 1, overrides: deck([e]) }).success;
    expect(entry({ nodeId: "a", text: "x" })).toBe(true);
    expect(entry({ nodeId: "a", text: "" })).toBe(true); // empty text is text
    expect(entry({ nodeId: "a", assetId: "asset-1" })).toBe(true);
    expect(entry({ nodeId: "a" })).toBe(false); // neither
    expect(entry({ nodeId: "a", text: "x", assetId: "asset-1" })).toBe(false); // both
    expect(entry({ text: "x" })).toBe(false);
    expect(entry({ nodeId: "a b", text: "x" })).toBe(false);
    expect(entry({ nodeId: "a", text: 5 })).toBe(false);
    expect(entry({ nodeId: "a", assetId: "../x" })).toBe(false);
    // None of the properties of a layer can be carried: only the two values.
    for (const key of ["x", "y", "width", "height", "rotation", "opacity", "visible", "fill", "stroke", "fontSize", "fontFamily", "fontStyle", "align", "fit", "permission", "parentId", "name", "type", "url", "href"]) {
      expect(entry({ nodeId: "a", text: "x", [key]: key === "visible" ? true : 1 }), key).toBe(false);
    }
  });

  it("an entry may also carry the whole layer, so its properties can change; the layer is held to the document's own schema", () => {
    const entry = (e: unknown) => saveInstanceBody.safeParse({ version: 1, overrides: deck([e]) });
    const head = updateNode(campaign(), "head", { fontSize: 90, fill: "#FF0000" }).nodes.find((n) => n.id === "head");
    expect(entry({ nodeId: "head", node: head }).success).toBe(true);
    expect(entry({ nodeId: "head", node: { ...head, fontSize: 0 } }).success).toBe(false); // outside the font limits
    expect(entry({ nodeId: "head", node: { ...head, extra: true } }).success).toBe(false); // a layer has no other property
    expect(entry({ nodeId: "head", node: { ...head, type: "rect" } }).success).toBe(false); // a shape cannot be a layer here
    expect(entry({ nodeId: "head", node: head, text: "x" }).success).toBe(false); // still exactly one of the three
  });

  it("text is held to the same limits as a designer's: 5,000 characters, nothing PostgreSQL cannot store, and it is never trimmed", () => {
    const text = (t: string) => saveInstanceBody.safeParse({ version: 1, overrides: deck([{ nodeId: "a", text: t }]) });
    expect(text("x".repeat(LIMITS.text.length)).success).toBe(true);
    expect(text("x".repeat(LIMITS.text.length + 1)).success).toBe(false);
    expect(text("a\u0000b").success).toBe(false);
    expect(text("\uD800").success).toBe(false);
    const kept = text("  two\n\nlines  ");
    expect(kept.success && (kept.data.overrides.fields[0][0] as { text: string }).text).toBe("  two\n\nlines  ");
  });

  it("at most as many entries as a design has layers", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ nodeId: `n${i}`, text: "x" }));
    expect(saveInstanceBody.safeParse({ version: 1, overrides: deck(many(LIMITS.nodes)) }).success).toBe(true);
    expect(saveInstanceBody.safeParse({ version: 1, overrides: deck(many(LIMITS.nodes + 1)) }).success).toBe(false);
  });

  it("an override error is worded for the overrides field, so the route answers INVALID_OVERRIDES", () => {
    const bad = saveInstanceBody.safeParse({ version: 1, overrides: deck([{ nodeId: "a" }]) });
    expect(!bad.success && firstIssue(bad.error)).toMatchObject({ field: "overrides", path: "overrides" });
  });
});

describe("readOverrides: what is stored", () => {
  it("reads the stored shape and refuses anything else, so a damaged row fails closed", () => {
    expect(readOverrides({ schemaVersion: 1, fields: [] })).toEqual([]);
    expect(readOverrides({ schemaVersion: 1, fields: [{ nodeId: "a", text: "x" }, { nodeId: "b", assetId: "asset-1" }] })).toEqual([{ nodeId: "a", text: "x" }, { nodeId: "b", assetId: "asset-1" }]);
    for (const bad of [null, undefined, [], {}, { schemaVersion: 2, fields: [] }, { schemaVersion: 1 }, { schemaVersion: 1, fields: {} }, { schemaVersion: 1, fields: [{ nodeId: "a" }] }, { schemaVersion: 1, fields: [], extra: 1 }, "text"]) {
      expect(readOverrides(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

// A revision as publishing stores it: the document, and the manifest derived from it.
function revisionOf(doc: CanvasDocument) {
  return { document: JSON.parse(JSON.stringify(doc)) as unknown, manifest: buildManifest(canvasDocument.parse(doc)).manifest as unknown };
}
function campaign(): CanvasDocument {
  const empty = createDocument();
  const text = (id: string, t: string, permission: "protected" | "text"): CanvasNode => ({ ...createText(empty), id, text: t, permission }) as CanvasNode;
  const image = (id: string, assetId: string, permission: "protected" | "image"): CanvasNode => ({ ...createImage(empty, { id: assetId, width: 10, height: 10 }), id, assetId, permission }) as CanvasNode;
  return {
    ...empty,
    nodes: [text("head", "Original headline", "text"), image("photo", "asset-1", "image"), text("legal", "Fixed legal text", "protected"), { ...createShape(empty, "rect"), id: "box" }, image("logo", "asset-logo", "protected"), text("sub", "Original subline", "text")],
  };
}
const txt = (nodeId: string, text: string): OverrideEntry => ({ nodeId, text });
const img = (nodeId: string, assetId: string): OverrideEntry => ({ nodeId, assetId });
const ok = (entries: OverrideEntry[], rev = revisionOf(campaign())) => {
  const r = validateOverrides(rev, entries);
  if (!r.ok) throw new Error(`${r.code}: ${r.error}`);
  return r.fields;
};
const fails = (entries: OverrideEntry[], rev = revisionOf(campaign())) => {
  const r = validateOverrides(rev, entries);
  return r.ok ? null : r.code;
};

describe("validateOverrides: only what the pinned revision's manifest allows", () => {
  it("accepts the text of a text field and the asset of an image field", () => {
    expect(ok([txt("head", "New"), img("photo", "asset-2")])).toEqual([txt("head", "New"), img("photo", "asset-2")]);
  });

  it("refuses every layer the manifest does not list: LOCKED_NODE", () => {
    expect(fails([txt("legal", "x")]), "protected text").toBe("LOCKED_NODE");
    expect(fails([img("logo", "asset-9")]), "protected image").toBe("LOCKED_NODE");
    expect(fails([txt("box", "x")]), "a shape").toBe("LOCKED_NODE");
    expect(fails([txt("head", "ok"), txt("legal", "x")]), "one bad entry refuses the whole set").toBe("LOCKED_NODE");
  });

  it("refuses the wrong kind of value for a field, both ways", () => {
    expect(fails([img("head", "asset-2")])).toBe("LOCKED_NODE");
    expect(fails([txt("photo", "text on an image")])).toBe("LOCKED_NODE");
  });

  it("a layer that is not in the revision is UNKNOWN_NODE; a prototype key finds nothing", () => {
    expect(fails([txt("nope", "x")])).toBe("UNKNOWN_NODE");
    expect(fails([txt("__proto__", "x")])).toBe("UNKNOWN_NODE");
    expect(fails([txt("constructor", "x")])).toBe("UNKNOWN_NODE");
    expect(fails([txt("toString", "x")])).toBe("UNKNOWN_NODE");
  });

  it("a layer named twice is DUPLICATE_NODE, even with the same value", () => {
    expect(fails([txt("head", "a"), txt("head", "b")])).toBe("DUPLICATE_NODE");
    expect(fails([txt("head", "a"), txt("head", "a")])).toBe("DUPLICATE_NODE");
  });

  it("a field whose layer is the wrong type in the document (a damaged revision) is locked, not written", () => {
    const rev = revisionOf(campaign());
    (rev.manifest as { fields: Array<{ nodeId: string; kind: string }> }).fields.push({ nodeId: "box", kind: "text" }); // the manifest says a rectangle is text
    expect(fails([txt("box", "x")], rev)).toBe("LOCKED_NODE");
  });

  it("an entry the same as the revision is dropped, and the result is in the manifest's order", () => {
    expect(ok([txt("head", "Original headline"), img("photo", "asset-1")])).toEqual([]);
    expect(ok([txt("sub", "Two"), img("photo", "asset-2"), txt("head", "One")])).toEqual([txt("head", "One"), img("photo", "asset-2"), txt("sub", "Two")]);
  });

  it("is a pure check: it changes neither the revision nor the entries", () => {
    const rev = revisionOf(campaign());
    const copy = JSON.stringify(rev);
    const entries = [txt("sub", "Two"), txt("head", "One")];
    const entriesCopy = JSON.stringify(entries);
    ok(entries, rev);
    expect(JSON.stringify(rev)).toBe(copy);
    expect(JSON.stringify(entries)).toBe(entriesCopy);
  });

  it("an empty revision manifest locks everything", () => {
    const rev = { ...revisionOf(campaign()), manifest: { schemaVersion: 1, fields: [] } };
    expect(fails([txt("head", "x")], rev)).toBe("LOCKED_NODE");
    expect(ok([], rev)).toEqual([]);
  });

  it("a manifest or document that is not what publishing wrote fails CLOSED: it throws and nothing is accepted", () => {
    const good = revisionOf(campaign());
    for (const manifest of [null, undefined, {}, [], { schemaVersion: 2, fields: [] }, { schemaVersion: 1, fields: [{ nodeId: "head", kind: "audio" }] }, { schemaVersion: 1, fields: [], extra: true }, "x"]) {
      expect(() => validateOverrides({ document: good.document, manifest }, [txt("head", "x")]), JSON.stringify(manifest)).toThrow(RevisionUnreadable);
    }
    for (const document of [null, {}, { nodes: "x" }, { nodes: [null] }, { nodes: [{ id: 1, type: "text" }] }, { nodes: [{ id: "head", type: "text" }] }, { nodes: [{ id: "photo", type: "image" }] }]) {
      expect(() => validateOverrides({ document, manifest: good.manifest }, [txt("head", "x")]), JSON.stringify(document)).toThrow(RevisionUnreadable);
    }
  });
});

describe("validateOverrides: a whole layer with its properties changed", () => {
  /** The revision's layer after the editor's own change, as the editor would send it back. */
  const layer = (id: string, patch: NodePatch, doc = campaign()): OverrideEntry => {
    const next = updateNode(doc, id, patch).nodes.find((n) => n.id === id);
    if (!next) throw new Error(`no layer ${id}`);
    return { nodeId: id, node: JSON.parse(JSON.stringify(next)) };
  };

  it("accepts properties changed on a text field and on an image field, and keeps the manifest's order", () => {
    const out = ok([layer("photo", { fit: "contain", rotation: 10 }), layer("head", { fontFamily: "Barlow", fontSize: 84, fontStyle: "400", align: "right", lineHeight: 1.5, letterSpacing: 2, fill: "#112233" })]);
    expect(out.map((e) => e.nodeId)).toEqual(["head", "photo"]);
    expect(out[0]).toMatchObject({ node: { id: "head", fontFamily: "Barlow", fontSize: 84, align: "right", fill: "#112233" } });
    expect(out[1]).toMatchObject({ node: { id: "photo", fit: "contain", rotation: 10 } });
  });

  it("carries a Smart Crop focal point in a whole-layer override: bounds enforced, null or absent = centred, the engine agrees", () => {
    const rev = revisionOf(campaign());
    const saved = (e: OverrideEntry) => saveInstanceBody.safeParse({ version: 1, overrides: { schemaVersion: 2, format: "single", slides: 1, fields: [[e]] } }).success;
    const photo = (focalPoint: unknown): OverrideEntry => ({ nodeId: "photo", node: { ...(layer("photo", {}).node as object), assetId: "asset-2", focalPoint } as CanvasNode });
    for (const good of [{ x: 0, y: 1 }, { x: 0.25, y: 0.75 }, null]) {
      expect(saved(photo(good)), JSON.stringify(good)).toBe(true);
      expect(validateOverrides(rev, [photo(good)]).ok).toBe(true);
    }
    expect(saved({ nodeId: "photo", node: { ...(layer("photo", {}).node as object), assetId: "asset-2" } } as OverrideEntry)).toBe(true); // old documents stay valid
    for (const bad of [{ x: 1.01, y: 0 }, { x: -0.01, y: 0 }, { x: 0.5 }, { x: 0.5, y: 0.5, z: 1 }, { x: "0.5", y: 0.5 }, { x: Number.NaN, y: 0.5 }, 0.5]) {
      expect(saved(photo(bad)), JSON.stringify(bad)).toBe(false);
    }
    // what the editor makes for a cover photo with a focal point round-trips through the server unchanged
    const entry: OverrideEntry = { nodeId: "photo", node: { ...(layer("photo", {}).node as object), assetId: "asset-2", fit: "cover", focalPoint: { x: 0.4, y: 0.6 } } as CanvasNode };
    expect(ok([entry], rev)).toEqual([entry]);
  });

  it("accepts movement, resizing and opacity, which are the properties the design team's inspector offers", () => {
    expect(validateOverrides(revisionOf(campaign()), [layer("head", { x: 40, y: 50, width: 300, opacity: 0.5 })]).ok).toBe(true);
    expect(validateOverrides(revisionOf(campaign()), [layer("photo", { width: 200, height: 120, rotation: 45 })]).ok).toBe(true);
  });

  it("drops a layer that carries no change, and treats the same layer with its keys in another order as no change", () => {
    expect(ok([layer("head", {})])).toEqual([]);
    const head = updateNode(campaign(), "head", { fontSize: 80 }).nodes.find((n) => n.id === "head")!;
    const reordered = Object.fromEntries(Object.entries(head).reverse()) as CanvasNode;
    expect(ok([layer("head", { fontSize: 80 })])).toHaveLength(1);
    expect(ok([{ nodeId: "head", node: reordered }])).toHaveLength(1);
  });

  it("refuses a change to what identifies or opens up the layer: INVALID_LAYER", () => {
    const head = updateNode(campaign(), "head", { fontSize: 80 }).nodes.find((n) => n.id === "head")!;
    expect(fails([{ nodeId: "head", node: { ...head, permission: "protected" } }]), "Marketing access").toBe("INVALID_LAYER");
    expect(fails([{ nodeId: "head", node: { ...head, name: "Renamed" } }]), "name").toBe("INVALID_LAYER");
    expect(fails([{ nodeId: "head", node: { ...head, parentId: "legal" } }]), "place in the tree").toBe("INVALID_LAYER");
    expect(fails([{ nodeId: "head", node: { ...head, id: "photo" } }]), "another layer's id").toBe("INVALID_LAYER");
    expect(fails([{ nodeId: "head", node: { ...head, type: "image" } }]), "another type").toBe("INVALID_LAYER");
  });

  it("refuses a Marketing override that sets, changes or removes an image's Photo binding", () => {
    const photo = campaign().nodes.find((n) => n.id === "photo")!;
    const bound = updateNode(campaign(), "photo", { marketingBinding: "field_photo", permission: "image" });
    const boundRev = revisionOf(bound);
    const boundPhoto = bound.nodes.find((n) => n.id === "photo")!;
    expect(fails([{ nodeId: "photo", node: { ...photo, marketingBinding: "field_photo" } as CanvasNode }]), "added").toBe("INVALID_LAYER");
    const removed = validateOverrides(boundRev, [{ nodeId: "photo", node: { ...boundPhoto, marketingBinding: null, x: 9 } as CanvasNode }]);
    expect(removed).toMatchObject({ ok: false, code: "INVALID_LAYER" });
    const kept = validateOverrides(boundRev, [{ nodeId: "photo", node: { ...boundPhoto, x: 9 } as CanvasNode }]);
    expect(kept.ok, "a change that keeps the binding still passes").toBe(true);
  });

  it("still refuses a layer the manifest does not list, and one that is not in the revision", () => {
    expect(fails([layer("legal", { fontSize: 40 })]), "protected text").toBe("LOCKED_NODE");
    expect(fails([layer("box", { opacity: 0.5 })]), "a shape").toBe("LOCKED_NODE");
    expect(fails([{ nodeId: "nope", node: layer("head", { fontSize: 80 }).node! }])).toBe("UNKNOWN_NODE");
    expect(fails([layer("head", { fontSize: 80 }), layer("head", { fontSize: 90 })]), "the same layer twice").toBe("DUPLICATE_NODE");
  });

  it("counts the text a whole layer carries by what it replaces, never on top of it", () => {
    const rev = revisionOf(campaign());
    const head = campaign().nodes.find((n) => n.type === "text" && n.id === "head") as CanvasNode;
    const longer = { ...head, text: "x".repeat(head.type === "text" ? head.text.length + 10 : 10) } as CanvasNode;
    expect(validateOverrides(rev, [{ nodeId: "head", node: longer }]).ok).toBe(true);
  });
});

describe("validateOverrides: the text budget", () => {
  // A revision whose protected text (the "legal" layer and as many filler layers as needed) adds up to `otherText`
  // characters. Spread over layers of at most 5,000, because a real revision cannot hold more in one: it is parsed here
  // with the real schema, so the fixture itself is proven valid.
  const withBudget = (otherText: number) => {
    const doc = campaign();
    const chunks = Array.from({ length: Math.ceil(otherText / LIMITS.text.length) }, (_, i) => "y".repeat(Math.min(LIMITS.text.length, otherText - i * LIMITS.text.length)));
    doc.nodes = doc.nodes.map((n) => (n.id === "legal" && n.type === "text" ? { ...n, text: chunks[0] ?? "" } : n));
    chunks.slice(1).forEach((text, i) => doc.nodes.push({ ...createText(createDocument()), id: `fill${i}`, text, permission: "protected" } as CanvasNode));
    return revisionOf(doc);
  };
  const fixed = "Original headline".length + "Original subline".length;

  it("accepts text that brings the design exactly to the budget, and refuses one more character", () => {
    const rev = withBudget(LIMITS.totalText - fixed - 1000);
    const room = 1000 + "Original headline".length; // what the headline may become
    expect(validateOverrides(rev, [txt("head", "x".repeat(room))]).ok).toBe(true);
    expect(fails([txt("head", "x".repeat(room + 1))], rev)).toBe("TEXT_TOO_LONG");
  });

  it("counts the text a field REPLACES, not the original plus the new", () => {
    const rev = withBudget(LIMITS.totalText - fixed); // the design is exactly full
    expect(validateOverrides(rev, [txt("head", "Short")]).ok, "shorter text always fits").toBe(true);
    expect(validateOverrides(rev, [txt("head", "x".repeat("Original headline".length))]).ok, "same length fits").toBe(true);
    expect(fails([txt("head", "x".repeat("Original headline".length + 1))], rev)).toBe("TEXT_TOO_LONG");
  });

  it("a set of several fields is held to one budget together", () => {
    const rev = withBudget(LIMITS.totalText - fixed - 100);
    const each = 100 + "Original headline".length;
    expect(fails([txt("head", "x".repeat(each)), txt("sub", "z".repeat(each))], rev)).toBe("TEXT_TOO_LONG");
  });

  it("a whole-layer entry is held to the budget by the text it carries", () => {
    const rev = withBudget(LIMITS.totalText - fixed); // the design is exactly full
    const head = campaign().nodes.find((n) => n.type === "text" && n.id === "head") as CanvasNode;
    const asText = (length: number): OverrideEntry => ({ nodeId: "head", node: { ...head, text: "x".repeat(length) } as CanvasNode });
    expect(validateOverrides(rev, [asText("Original headline".length)]).ok, "the same length fits").toBe(true);
    expect(fails([asText("Original headline".length + 1)], rev)).toBe("TEXT_TOO_LONG");
  });

  it("every set it accepts makes a document the real schema accepts", () => {
    const doc = campaign();
    const rev = revisionOf(doc);
    const sets: OverrideEntry[][] = [[], [txt("head", "")], [txt("head", "x".repeat(LIMITS.text.length))], [txt("head", "a\nb"), txt("sub", "  ")], [img("photo", "asset-2")], [txt("head", "New"), img("photo", "asset-2"), txt("sub", "Newer")]];
    for (const set of sets) {
      const stored = ok(set, rev);
      const effective = applyOverrides(doc, buildManifest(canvasDocument.parse(doc)).manifest, stored as EngineEntry[]);
      expect(canvasDocument.safeParse(effective).success, JSON.stringify(set).slice(0, 80)).toBe(true);
    }
  });
});

describe("a save replaces the WHOLE override set (not a patch): replace, remove, reset", () => {
  // What the route does with a body: validate it, and the result IS the new stored set, nothing merged from the old one.
  const store = (entries: OverrideEntry[]) => ok(entries);

  it("REPLACE: the stored set is exactly the one sent", () => {
    const first = store([txt("head", "One"), img("photo", "asset-2")]);
    const second = store([txt("sub", "Only the subline now")]);
    expect(first).toHaveLength(2);
    expect(second).toEqual([txt("sub", "Only the subline now")]); // head and photo are NOT kept from `first`
  });

  it("REMOVE: leaving one field out sets it back to the revision's value", () => {
    const before = store([txt("head", "One"), txt("sub", "Two")]);
    const after = store(before.filter((e) => e.nodeId !== "head"));
    expect(after).toEqual([txt("sub", "Two")]);
    const base = campaign();
    const manifest = buildManifest(canvasDocument.parse(base)).manifest;
    const shown = applyOverrides(base, manifest, after as EngineEntry[]);
    expect((shown.nodes.find((n) => n.id === "head") as { text: string }).text).toBe("Original headline"); // back to the base
  });

  it("RESET: an empty list puts every field back, and sending a field's base value is the same as sending nothing", () => {
    expect(store([])).toEqual([]);
    expect(store([txt("head", "Original headline")])).toEqual([]);
    expect(store([img("photo", "asset-1")])).toEqual([]);
  });

  it("saving the same set twice stores the same thing (nothing to write the second time)", () => {
    const set = [img("photo", "asset-2"), txt("head", "One")];
    const once = store(set);
    expect(sameOverrides(store(once), once)).toBe(true);
    expect(sameOverrides(store(set), once)).toBe(true); // a different order in the body is the same set
    expect(sameOverrides(store([txt("head", "Other")]), once)).toBe(false);
  });
});

describe("the server and the engine agree on what a valid set looks like (parity)", () => {
  const doc = campaign();
  const manifest = buildManifest(canvasDocument.parse(doc)).manifest;
  const rev = revisionOf(doc);
  const cases: Array<[string, OverrideEntry[]]> = [
    ["nothing", []],
    ["a text", [txt("head", "New")]],
    ["an image", [img("photo", "asset-2")]],
    ["both, out of order", [img("photo", "asset-2"), txt("sub", "S"), txt("head", "H")]],
    ["equal to the base", [txt("head", "Original headline"), img("photo", "asset-1")]],
    ["empty text", [txt("head", "")]],
    ["line breaks and spaces", [txt("head", "  a\n\nb  ")]],
  ];
  it.each(cases)("%s", (_label, entries) => {
    const server = ok(entries, rev);
    expect(normalizeOverrides(doc, manifest, entries as EngineEntry[])).toEqual(server);
  });

  it("what the editor's setOverride makes, one field after another, the server accepts and stores unchanged", () => {
    let list: readonly EngineEntry[] = [];
    for (const e of [txt("head", "H1"), img("photo", "asset-2"), txt("sub", "S1"), txt("head", "H2"), txt("sub", "Original subline")]) list = setOverride(doc, manifest, list, e as EngineEntry);
    expect(ok([...list] as OverrideEntry[], rev)).toEqual(list);
  });

  it("the editor and the server agree on a whole layer too, whatever order its properties are in", () => {
    const head = updateNode(doc, "head", { fontSize: 90, fill: "#010203", x: 10 }).nodes.find((n) => n.id === "head")!;
    const photo = updateNode(doc, "photo", { fit: "contain", rotation: 5 }).nodes.find((n) => n.id === "photo")!;
    const entries: OverrideEntry[] = [
      { nodeId: "photo", node: JSON.parse(JSON.stringify(photo)) },
      { nodeId: "head", node: JSON.parse(JSON.stringify(head)) },
    ];
    const server = ok(entries, rev);
    expect(normalizeOverrides(doc, manifest, entries as EngineEntry[])).toEqual(server);
    expect(server.map((e) => e.nodeId)).toEqual(["head", "photo"]);
  });

  it("the editor and the server refuse (or ignore) the same locked layers", () => {
    for (const e of [txt("legal", "x"), img("logo", "x"), txt("box", "x"), txt("nope", "x")]) {
      expect(fails([e], rev), JSON.stringify(e)).not.toBeNull(); // the server refuses
      expect(normalizeOverrides(doc, manifest, [e as EngineEntry]), JSON.stringify(e)).toEqual([]); // the editor never makes one
    }
  });
});

describe("parseLimit: a page is 50 by default, at most 100, and a bad value is never guessed", () => {
  it("absent is the default; a whole number from 1 is accepted and capped", () => {
    expect(parseLimit(undefined)).toBe(INSTANCE_PAGE.default);
    expect(INSTANCE_PAGE.default).toBe(50);
    expect(parseLimit("1")).toBe(1);
    expect(parseLimit("50")).toBe(50);
    expect(parseLimit("100")).toBe(100);
    expect(parseLimit("101")).toBe(100);
    expect(parseLimit("9999999999999999999999")).toBe(100);
    expect(parseLimit("007")).toBe(7);
  });

  it("everything else is refused (a 400), never turned into an empty or a default page", () => {
    for (const bad of ["0", "-1", "+5", "1.5", "5.", ".5", "1e2", "0x10", "", " ", " 5", "5 ", "abc", "5abc", "NaN", "Infinity", "-Infinity", ["5", "10"], ["5"], 5, null, {}, true, "١٢"]) {
      expect(parseLimit(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("the page cursor: a value from the last row, in exactly one spelling", () => {
  const row = { createdAt: new Date("2026-11-18T10:20:30.456Z"), id: "cld_abc-123" };

  it("round-trips the creation time (to the millisecond, which is what the column holds) and the id", () => {
    const decoded = decodeCursor(encodeCursor(row));
    expect(decoded).toEqual({ t: row.createdAt.getTime(), i: row.id });
    expect(new Date(decoded!.t).toISOString()).toBe("2026-11-18T10:20:30.456Z");
  });

  it("keeps rows whose times differ by one millisecond apart", () => {
    const a = decodeCursor(encodeCursor({ createdAt: new Date(1_700_000_000_000), id: "a" }))!;
    const b = decodeCursor(encodeCursor({ createdAt: new Date(1_700_000_000_001), id: "a" }))!;
    expect(b.t - a.t).toBe(1);
  });

  it("is URL-safe (base64url, no padding)", () => {
    expect(encodeCursor(row)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("refuses anything that is not exactly what encodeCursor writes", () => {
    const forge = (v: unknown) => Buffer.from(JSON.stringify(v), "utf8").toString("base64url");
    const bad: unknown[] = [
      undefined, null, 5, {}, "", "   ", "!!!", "a".repeat(201), "e30", // {}
      forge([]), forge(null), forge("x"), forge({ t: 1 }), forge({ i: "a" }), forge({ t: 1, i: "a", x: 1 }),
      forge({ t: "1", i: "a" }), forge({ t: 1.5, i: "a" }), forge({ t: -1, i: "a" }), forge({ t: 1e300, i: "a" }), forge({ t: null, i: "a" }),
      forge({ t: 1, i: "" }), forge({ t: 1, i: 5 }), forge({ t: 1, i: "a/b" }), forge({ t: 1, i: "a\u0000b" }), forge({ t: 1, i: "x".repeat(65) }),
      Buffer.from('{"t":1,"i":"ab"}', "utf8").toString("base64"), // standard base64: this one ends in "==" padding
      `${encodeCursor(row)}=`, `${encodeCursor(row)}A`,
    ];
    for (const raw of bad) expect(decodeCursor(raw), JSON.stringify(raw)).toBeNull();
    expect(decodeCursor(forge({ t: 1, i: "a" }))).toEqual({ t: 1, i: "a" }); // and the forge helper itself writes a valid one
  });

  it("a time past the year 9999 is refused: it serializes as +010000-… and the database layer would fail on it, so a forged cursor must not be a 500", () => {
    const LAST = 253_402_300_799_999; // 9999-12-31T23:59:59.999Z
    const forge = (t: number) => Buffer.from(JSON.stringify({ t, i: "a" }), "utf8").toString("base64url");
    expect(decodeCursor(forge(LAST))).toEqual({ t: LAST, i: "a" });
    expect(new Date(LAST).toISOString()).toBe("9999-12-31T23:59:59.999Z");
    for (const t of [LAST + 1, 8.64e15, Number.MAX_SAFE_INTEGER]) expect(decodeCursor(forge(t)), String(t)).toBeNull();
  });

  it("two spellings of the same value are not both accepted", () => {
    const spaced = Buffer.from('{ "t": 1, "i": "a" }', "utf8").toString("base64url");
    expect(decodeCursor(spaced)).toBeNull();
    const swapped = Buffer.from('{"i":"a","t":1}', "utf8").toString("base64url");
    expect(decodeCursor(swapped)).toBeNull();
  });
});

describe("the carousel deck (v2) and the v1 reader", () => {
  const slide = (id: string, text = "Slide") => ({ ...blank, nodes: [{ ...createText(blank), id, permission: "text" as const, text }] }) as CanvasDocument;
  const imageSlide = (assetId: string) => ({ ...blank, nodes: [{ ...createImage(blank, { id: assetId, width: 10, height: 10 }), id: "img", assetId }] }) as CanvasDocument;
  const deck = (n: number) => ({
    schemaVersion: 2 as const,
    format: "carousel" as const,
    slides: Array.from({ length: n }, (_, i) => slide(`t${i}`, `Slide ${i + 1}`)),
    slideIds: Array.from({ length: n }, (_, i) => `slide-${i + 1}`),
  });

  it("accepts 2 to 20 independent slides and keeps their stored order", () => {
    for (const n of [2, 5, 20]) {
      const parsed = canvasDeck.safeParse(deck(n));
      expect(parsed.success, String(n)).toBe(true);
      if (parsed.success) expect(parsed.data.slides.map((s) => s.nodes[0].id)).toEqual(Array.from({ length: n }, (_, i) => `t${i}`));
    }
    for (const n of [0, 1, 21]) expect(canvasDeck.safeParse(deck(n)).success, String(n)).toBe(false);
  });

  it("refuses a missing, repeated or duplicated slide id, and slides of different sizes", () => {
    const base = deck(2);
    expect(canvasDeck.safeParse({ ...base, slideIds: ["one"] }).success).toBe(false);
    expect(canvasDeck.safeParse({ ...base, slideIds: ["same", "same"] }).success).toBe(false);
    expect(canvasDeck.safeParse({ ...base, slides: [base.slides[0], { ...base.slides[1], width: 720 }] }).success).toBe(false);
  });

  it("allows the same node ids on different slides: they are different documents", () => {
    const same = slide("title", "One");
    const other = slide("title", "Two");
    const parsed = canvasDeck.safeParse({ ...deck(2), slides: [same, other] });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const built = buildDeckManifest(parsed.data);
    expect(built.manifest.slides).toEqual([
      { schemaVersion: 1, fields: [{ nodeId: "title", kind: "text" }] },
      { schemaVersion: 1, fields: [{ nodeId: "title", kind: "text" }] },
    ]);
    expect(built.manifest.slideIds).toEqual(["slide-1", "slide-2"]);
    expect(built.hidden).toEqual([]);
  });

  it("reads a v1 document as a one-slide deck, or repeats it for a legacy carousel's count", () => {
    const one = slide("t");
    const single = readCanvasDeck(one, 1)!;
    expect(single.slides).toEqual([one]);
    expect(single.slideIds).toEqual(["slide-1"]);
    const legacy = readCanvasDeck(one, 4)!;
    expect(legacy.slides).toEqual([one, one, one, one]);
    expect(legacy.slideIds).toEqual(["legacy-slide-1", "legacy-slide-2", "legacy-slide-3", "legacy-slide-4"]);
    const v2 = deck(3);
    expect(readCanvasDeck(v2, 9)).toEqual(v2);
    expect(readCanvasDeck({ schemaVersion: 9 }, 2)).toBeNull();
  });

  it("counts every image of every slide once, and validates one manifest per slide", () => {
    const a = imageSlide("asset-1");
    const b = imageSlide("asset-2");
    const d = { ...deck(2), slides: [a, b] };
    expect(canvasAssetIds(d).sort()).toEqual(["asset-1", "asset-2"]);
    const built = buildDeckManifest(d);
    expect(deckManifestSchema.safeParse(built.manifest).success).toBe(true);
    expect(deckManifestSchema.safeParse({ ...built.manifest, slideIds: ["slide-1"] }).success).toBe(false);
  });

  it("still accepts every v1 document exactly as before: no schemaVersion 2 key leaks into it", () => {
    expect(canvasDocument.safeParse(deck(2)).success).toBe(false);
    expect(canvasDocument.safeParse(slide("t")).success).toBe(true);
  });
});

describe("the layers Marketing added to its own design", () => {
  const layer = (over: Record<string, unknown> = {}) => ({ ...createText(blank), id: "mine", permission: "protected", text: "Added", ...over });
  const deck = (added: unknown, extra: Record<string, unknown> = {}) => ({ schemaVersion: 2, format: "single", slides: 1, fields: [[]], added: [added], ...extra });

  it("a save accepts them in the v2 deck and the stored row reads back exactly, so they survive a reload", () => {
    const body = { version: 1, overrides: deck([layer()]) };
    const parsed = saveInstanceBody.safeParse(body);
    expect(parsed.success).toBe(true);
    const stored = readInstanceOverrides(body.overrides)!;
    expect(stored.added).toEqual([[layer()]]);
    expect(hasAdded(stored)).toBe(true);
    expect(hasAdded({ schemaVersion: 2, format: "single", slides: 1, fields: [[]] })).toBe(false);
  });

  it("refuses a layer that would be an editable field, an unknown property, and a list that does not match the slides", () => {
    expect(saveInstanceBody.safeParse({ version: 1, overrides: deck([{ ...layer(), permission: "text" }]) }).success, "protected only").toBe(false);
    expect(saveInstanceBody.safeParse({ version: 1, overrides: deck([{ ...layer(), parentId: "legal" }]) }).success, "never inside a revision group").toBe(false);
    expect(saveInstanceBody.safeParse({ version: 1, overrides: deck([{ ...layer(), extra: 1 }]) }).success, "strict layers").toBe(false);
    expect(saveInstanceBody.safeParse({ version: 1, overrides: deck([layer()], { added: [[layer()], []] }) }).success, "one list per slide").toBe(false);
    expect(saveInstanceBody.safeParse({ version: 1, overrides: { ...deck([layer()]), added: [] } }).success, "one list per slide").toBe(false);
    expect(saveInstanceBody.safeParse({ version: 1, overrides: deck([{ ...layer(), id: "a b" }]) }).success, "a layer id like every other").toBe(false);
  });

  it("validateAdded: a new id and room in the budgets; the revision's own id, or its text room, is refused", () => {
    const rev = revisionOf(campaign());
    expect(validateAdded(rev.document, [layer() as never])).toEqual({ ok: true });
    expect(validateAdded(rev.document, [layer({ id: "head" }) as never])).toMatchObject({ ok: false, code: "DUPLICATE_NODE" });
    expect(validateAdded(rev.document, [layer({ id: "x" }) as never, layer({ id: "x" }) as never])).toMatchObject({ ok: false, code: "DUPLICATE_NODE" });
    const used = campaign().nodes.reduce((n, x) => n + (x.type === "text" ? x.text.length : 0), 0);
    expect(validateAdded(rev.document, [layer({ id: "a", text: "x".repeat(LIMITS.totalText - used + 1) }) as never])).toMatchObject({ ok: false, code: "TEXT_TOO_LONG" });
    expect(validateAdded(rev.document, [layer({ id: "a", text: "x".repeat(LIMITS.totalText - used) }) as never])).toEqual({ ok: true });
  });

  it("validateAdded: the layer budget counts the revision's layers", () => {
    const full = { ...blank, nodes: Array.from({ length: LIMITS.nodes }, (_, i) => ({ ...createShape(blank, "rect"), id: `r${i}` })) };
    expect(validateAdded(full, [layer() as never])).toMatchObject({ ok: false, code: "TOO_MANY_LAYERS" });
    expect(validateAdded(full, [])).toEqual({ ok: true });
  });

  it("validateInstanceOverrides keeps them, and reports a bad one with its slide", () => {
    const rev = revisionOf(campaign());
    const one = (added: unknown): InstanceOverrides => ({ schemaVersion: 2, format: "single", slides: 1, fields: [[]], added: [added as never] });
    const good = validateInstanceOverrides(rev, one([layer()]));
    expect(good.ok && good.overrides.added).toEqual([[layer()]]);
    expect(validateInstanceOverrides(rev, one([layer({ id: "legal" })]))).toMatchObject({ ok: false, slide: 1, code: "DUPLICATE_NODE" });
  });

  it("sameInstanceOverrides: a different added layer is a change; absent and empty are the same", () => {
    const none: InstanceOverrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[]] };
    const empty: InstanceOverrides = { ...none, added: [[]] };
    const withLayer: InstanceOverrides = { ...none, added: [[layer() as never]] };
    expect(sameInstanceOverrides(none, empty)).toBe(true);
    expect(sameInstanceOverrides(withLayer, empty)).toBe(false);
    expect(sameInstanceOverrides(withLayer, { ...none, added: [[layer({ text: "Other" }) as never]] })).toBe(false);
    expect(sameInstanceOverrides(withLayer, { ...none, added: [[layer() as never]] })).toBe(true);
  });
});

describe("the Photo binding of an image layer (Generate Design)", () => {
  const photo = (id: string, extra: Record<string, unknown> = {}) => ({ ...createImage(blank, { id: "asset-1", width: 10, height: 10 }), id, name: id, permission: "image" as const, marketingBinding: "field_photo", ...extra });
  const page = (...nodes: unknown[]) => ({ ...blank, nodes }) as unknown;

  it("the server's list is the engine's list", () => {
    expect([...PHOTO_BINDINGS]).toEqual([...ENGINE_PHOTO_BINDINGS]);
  });

  it("accepts Photo on an image, and null; an old image without the key stays valid and means None", () => {
    expect(accepts(page(photo("p")))).toBe(true);
    expect(accepts(page(photo("p", { marketingBinding: null })))).toBe(true);
    expect(accepts(withNode("i", {}))).toBe(true); // the engine's image has no key at all
    const parsed = canvasDocument.safeParse(sample());
    expect(parsed.success && "marketingBinding" in (parsed.data.nodes.find((n) => n.id === "i") ?? {})).toBe(false); // nothing is added when read
  });

  it("refuses anything but field_photo on an image, and a text variable on an image or a Photo on text", () => {
    for (const bad of ["field_headline", "field_body", "Photo", "", 1, true, {}, "field_photo "]) expect(accepts(withNode("i", { marketingBinding: bad })), String(bad)).toBe(false);
    expect(accepts(withNode("t", { marketingBinding: "field_photo" }))).toBe(false);
    expect(accepts(withNode("r", { marketingBinding: "field_photo" }))).toBe(false);
  });

  it("allows one Photo per page and refuses a second, naming the rule", () => {
    expect(accepts(page(photo("a"), photo("b", { marketingBinding: null })))).toBe(true);
    const two = canvasDocument.safeParse(page(photo("a"), photo("b")));
    expect(two.success).toBe(false);
    if (!two.success) expect(firstIssue(two.error).message).toMatch(/only one image layer bound to Photo/);
  });

  it("counts per page: each slide of a carousel may have its own Photo, but not two on one slide", () => {
    const deck = (slides: unknown[]) => ({ schemaVersion: 2, format: "carousel", slides, slideIds: slides.map((_, i) => `slide-${i + 1}`) });
    expect(canvasDeck.safeParse(deck([page(photo("a")), page(photo("a"))])).success).toBe(true);
    expect(canvasDeck.safeParse(deck([page(photo("a")), page(photo("a"), photo("b"))])).success).toBe(false);
  });

  it("the manifest keeps its { nodeId, kind } shape: the binding lives in the document, not the manifest", () => {
    const built = buildManifest(canvasDocument.parse(page(photo("p"))));
    expect(built.manifest.fields).toEqual([{ nodeId: "p", kind: "image" }]);
    expect(JSON.stringify(built.manifest)).not.toContain("field_photo");
  });

  it("Marketing can neither add a bound image nor set, change or remove the binding on a whole-layer override", () => {
    const added = { ...createImage(blank, { id: "asset-1", width: 10, height: 10 }), id: "mine", permission: "protected", marketingBinding: "field_photo" };
    expect(saveInstanceBody.safeParse({ version: 1, overrides: { schemaVersion: 2, format: "single", slides: 1, fields: [[]], added: [[added]] } }).success).toBe(false);
    expect(saveInstanceBody.safeParse({ version: 1, overrides: { schemaVersion: 2, format: "single", slides: 1, fields: [[]], added: [[{ ...added, marketingBinding: undefined }]] } }).success).toBe(true);
  });
});

describe("clip metadata", () => {
  const clip = { x: 10, y: 20, width: 300, height: 200, rotation: 15, radius: 12 };
  const group = { ...createShape(blank, "rect"), id: "g", type: "group", name: "Frame" } as Record<string, unknown>;
  const docWithClip = (c: unknown, g: unknown = { ...group, clip: c }) => ({ ...blank, clip: c, nodes: [g] });

  it("accepts a rectangle, a rounded and rotated one, and a path clip, on the document and on a group", () => {
    expect(accepts(docWithClip(clip))).toBe(true);
    expect(accepts(docWithClip({ x: 0, y: 0, width: 1, height: 1 }))).toBe(true);
    expect(accepts(docWithClip({ ...clip, path: "M0 0L1000 0L500 1000Z", fillRule: "evenodd" }))).toBe(true);
  });

  it("leaves old documents and the blank document unchanged", () => {
    expect(accepts(sample())).toBe(true);
    expect("clip" in BLANK_DOCUMENT).toBe(false);
    expect(canvasDocument.parse(sample())).not.toHaveProperty("clip");
  });

  it("rejects unknown keys, bad paths, bad sizes and a clip on a layer that is not a group", () => {
    expect(accepts(docWithClip({ ...clip, url: "x" }))).toBe(false);
    expect(accepts(docWithClip({ ...clip, path: "L0 0" }))).toBe(false); // must start with M
    expect(accepts(docWithClip({ ...clip, path: "M0 0A5 5 0 0 1 10 10" }))).toBe(false); // no arcs
    expect(accepts(docWithClip({ ...clip, path: "M0 0".padEnd(ENGINE.path.length + 1, " ") }))).toBe(false);
    expect(accepts(docWithClip({ ...clip, fillRule: "winding" }))).toBe(false);
    expect(accepts(docWithClip({ ...clip, width: 0 }))).toBe(false);
    expect(accepts(docWithClip({ ...clip, x: Number.NaN }))).toBe(false);
    expect(accepts(docWithClip({ ...clip, rotation: 3601 }))).toBe(false);
    expect(accepts(docWithClip({ ...clip, radius: -1 }))).toBe(false);
    expect(accepts(withNode("r", { clip }))).toBe(false); // a rect cannot carry one
  });
});

describe("F4.3 paints", () => {
  const solid = { type: "solid", color: "#112233" } as const;
  const gradient = {
    type: "linear-gradient",
    stops: [
      { position: 0, color: "#FFFFFF", opacity: 1 },
      { position: 1, color: "#000000", opacity: 0 },
    ],
    start: { x: 0, y: 0.5 },
    end: { x: 1, y: 0.5 },
  } as const;

  it("accepts native gradients, several paints, a blend mode and old singular paints", () => {
    expect(accepts(design(["r", "rect", { fill: undefined, fills: [gradient], blendMode: "overlay", strokes: [{ paint: solid, width: 2 }] }]))).toBe(true);
    expect(accepts(design(["r", "rect", { fill: undefined, fills: [solid, gradient] }]))).toBe(true);
    expect(accepts(design(["r", "rect"]))).toBe(true);
  });

  it("refuses both the singular and the array form on one layer, and paints on image/group", () => {
    expect(accepts(design(["r", "rect", { fills: [gradient] }]))).toBe(false); // createShape's fill is still there
    expect(accepts(design(["r", "rect", { fill: undefined, fills: [gradient], stroke: "#000000" }]))).toBe(true);
    expect(accepts(design(["r", "rect", { fill: undefined, strokes: [{ paint: solid, width: 1 }], stroke: "#000000" }]))).toBe(false);
    for (const type of ["image", "group"] as const) expect(accepts(design([type, type, { fills: [gradient] }])), type).toBe(false);
  });

  it("holds stops, geometry and blend modes to the limits", () => {
    const bad = (change: Record<string, unknown>) => design(["r", "rect", { fill: undefined, fills: [{ ...gradient, ...change }] }]);
    expect(accepts(bad({ stops: [{ position: 0.5, color: "#FFFFFF", opacity: 1 }, { position: 0, color: "#000000", opacity: 0 }] }))).toBe(false);
    expect(accepts(bad({ stops: [{ position: 0, color: "#FFFFFF", opacity: 1 }] }))).toBe(false);
    expect(accepts(bad({ start: { x: 0.5, y: 0.5 }, end: { x: 0.5, y: 0.5 } }))).toBe(false);
    expect(accepts(bad({ start: { x: 11, y: 0.5 } }))).toBe(false);
    expect(accepts(design(["r", "rect", { fill: undefined, fills: [{ type: "radial-gradient", stops: gradient.stops, center: { x: 0.5, y: 0.5 }, radius: 0 }] }]))).toBe(false);
    for (const mode of ["normal", "copy", "destination-out", "pass-through"] as const) expect(accepts(design(["r", "rect", { blendMode: mode as never }])), mode).toBe(false);
  });

  it("counts paints, including the legacy one, and refuses a document over budget", () => {
    const full = Array.from({ length: 8 }, () => solid);
    const nodes = Array.from({ length: 129 }, (_, i) => ({ ...createShape(blank, "rect"), id: `r${i}`, fill: undefined, fills: full }));
    expect(accepts({ ...blank, nodes })).toBe(false);
  });

  it("keeps Marketing from changing paints or a blend mode", () => {
    const t = { ...createText(blank), id: "t", permission: "text" as const, fill: undefined, fills: [gradient], blendMode: "multiply" as const };
    const revision = { document: { ...blank, nodes: [t] }, manifest: { schemaVersion: 1, fields: [{ nodeId: "t", kind: "text" }] } };
    const tampered = { nodeId: "t", node: { ...t, x: 2, fills: [solid], blendMode: undefined } };
    expect(validateOverrides(revision, [tampered as OverrideEntry]).ok).toBe(false);
    const added = { ...createShape(blank, "rect"), id: "a", fill: undefined, fills: [gradient] };
    expect(validateAdded(blank, [added as never]).ok).toBe(false);
  });
});

describe("F4.3 paint compatibility", () => {
  const painted = { ...createShape(blank, "rect"), id: "r", fills: [{ type: "solid", color: "#112233" }], blendMode: "multiply" as const };
  const stored = { ...blank, nodes: [painted] };

  it("ignores documents that only have the legacy singular paint", () => {
    const legacy = { ...blank, nodes: [{ ...createShape(blank, "rect"), id: "r", fill: "#112233" }] };
    expect(paintStateWouldChange(legacy, blank)).toBe(false);
  });

  it("allows a save that keeps every stored paint setting", () => {
    expect(paintStateWouldChange(stored, { ...stored, background: { color: "#000000" } })).toBe(false);
  });

  it("refuses a save that removes, changes or empties a stored paint setting", () => {
    expect(paintStateWouldChange(stored, blank)).toBe(true);
    expect(paintStateWouldChange(stored, { ...stored, nodes: [{ ...painted, fills: [] }] })).toBe(true);
    expect(paintStateWouldChange(stored, { ...stored, nodes: [{ ...painted, blendMode: "screen" }] })).toBe(true);
    expect(paintStateWouldChange({ ...stored, nodes: [{ ...painted, fills: [] }] }, blank)).toBe(true); // [] is a setting too
  });

  it("tracks slide position in a carousel, not only the node id", () => {
    const deck = (second: unknown[]) => ({ schemaVersion: 2, format: "carousel", width: 100, height: 100, background: { color: "#FFFFFF" }, slides: [{ id: "one", nodes: [] }, { id: "two", nodes: second }] });
    expect(paintStateWouldChange(deck([painted]), deck([painted]))).toBe(false);
    expect(paintStateWouldChange(deck([painted]), deck([]))).toBe(true);
    expect(paintStateWouldChange(deck([painted]), { ...blank, nodes: [painted] })).toBe(true);
  });

  it("hasPaintArrays: true for the paint arrays and blend modes, false for the legacy singular paints", () => {
    expect(hasPaintArrays(stored)).toBe(true);
    expect(hasPaintArrays(blank)).toBe(false);
    expect(hasPaintArrays({ ...blank, nodes: [{ ...createShape(blank, "rect"), id: "r", fill: "#112233", stroke: "#000000" }] })).toBe(false);
    const deck = (first: unknown[]) => ({ schemaVersion: 2, format: "carousel", width: 100, height: 100, background: { color: "#FFFFFF" }, slides: [{ id: "one", nodes: first }, { id: "two", nodes: [] }] });
    expect(hasPaintArrays(deck([painted]))).toBe(true);
    expect(hasPaintArrays(deck([{ ...createShape(blank, "rect"), id: "r", fill: "#112233" }]))).toBe(false);
  });

  it("paintWriteEnabled reads CANVAS_PAINT_WRITE per call: on only for exactly \"1\"", () => {
    delete process.env.CANVAS_PAINT_WRITE;
    expect(paintWriteEnabled()).toBe(false);
    for (const value of ["0", "true", "1 ", "01"]) {
      process.env.CANVAS_PAINT_WRITE = value;
      expect(paintWriteEnabled()).toBe(false);
    }
    process.env.CANVAS_PAINT_WRITE = "1";
    expect(paintWriteEnabled()).toBe(true);
    delete process.env.CANVAS_PAINT_WRITE;
  });

  it("deckWriteEnabled keeps CANVAS_DECK_WRITE default on", () => {
    delete process.env.CANVAS_DECK_WRITE;
    expect(deckWriteEnabled()).toBe(true);
    process.env.CANVAS_DECK_WRITE = "0";
    expect(deckWriteEnabled()).toBe(false);
    delete process.env.CANVAS_DECK_WRITE;
  });
});

// ── Marketing background apply ──────────────────────────────────────────────────────────────────────────────────

describe("saveInstanceBody: the request-only backgroundApply intent", () => {
  const body = (backgroundApply: unknown) => ({ version: 1, overrides: [{ nodeId: "bg", assetId: "asset-2" }], backgroundApply });
  it("accepts a slide 1..20 and a node id, with overrides and a name", () => {
    for (const slide of [1, 2, 20]) expect(saveInstanceBody.safeParse(body({ slide, nodeId: "bg" })).success, String(slide)).toBe(true);
    expect(saveInstanceBody.safeParse({ ...body({ slide: 1, nodeId: "bg" }), name: " Mine " }).success).toBe(true);
    expect(saveInstanceBody.safeParse({ version: 1, overrides: [] }).success).toBe(true); // optional
  });
  it("refuses a malformed intent, extra keys and null", () => {
    for (const bad of [null, {}, [], "bg", { slide: 0, nodeId: "bg" }, { slide: 21, nodeId: "bg" }, { slide: 1.5, nodeId: "bg" }, { slide: "1", nodeId: "bg" }, { slide: -1, nodeId: "bg" }, { slide: 1 }, { nodeId: "bg" }, { slide: 1, nodeId: "" }, { slide: 1, nodeId: "a b" }, { slide: 1, nodeId: "a/b" }, { slide: 1, nodeId: 5 }, { slide: 1, nodeId: "x".repeat(65) }, { slide: 1, nodeId: "bg", assetId: "a" }, { slide: 1, nodeId: "bg", x: 0 }]) {
      expect(saveInstanceBody.safeParse(body(bad)).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it("is not a designer save field", () => {
    expect(saveBody.safeParse({ version: 1, document: BLANK_DOCUMENT, backgroundApply: { slide: 1, nodeId: "bg" } }).success).toBe(false);
  });
});

describe("validateBackgroundApply: only the full-artboard image layer, and only its assetId", () => {
  const W = BLANK_DOCUMENT.width;
  const H = BLANK_DOCUMENT.height;
  const bgNode = (c: Record<string, unknown> = {}) => ({
    id: "bg", name: "Background", parentId: null, x: 0, y: 0, width: W, height: H, rotation: 0, opacity: 1, visible: true, permission: "image", type: "image", assetId: "asset-bg", fit: "cover", ...c,
  });
  const headNode = () => ({ ...createText(blank), id: "head", permission: "text", text: "Hi" });
  const bgRevision = (c: Record<string, unknown> = {}, manifest: unknown = { schemaVersion: 1, fields: [{ nodeId: "bg", kind: "image" }, { nodeId: "head", kind: "text" }] }) => ({
    document: { ...BLANK_DOCUMENT, nodes: [bgNode(c), headNode()] } as unknown,
    manifest,
  });
  const deckOf = (fields: OverrideEntry[][]): InstanceOverrides => ({ schemaVersion: 2, format: fields.length > 1 ? "carousel" : "single", slides: fields.length, fields });
  const intent = { slide: 1, nodeId: "bg" };
  const run = (next: OverrideEntry[], prior: OverrideEntry[] = [], rev = bgRevision(), at = intent) => validateBackgroundApply({ revision: rev }, at, deckOf([prior]), deckOf([next]));
  const code = (r: ReturnType<typeof run>) => (r.ok ? null : r.code);
  const whole = (c: Record<string, unknown> = {}): OverrideEntry => ({ nodeId: "bg", node: bgNode({ assetId: "asset-2", ...c }) as never });

  it("accepts the compact assetId entry and the whole layer with only the assetId changed", () => {
    expect(run([img("bg", "asset-2")])).toEqual({ ok: true });
    expect(run([whole()])).toEqual({ ok: true });
  });
  it("allows a no-op (nothing changed) and unrelated sibling overrides, which normal validation governs", () => {
    expect(run([])).toEqual({ ok: true });
    expect(run([txt("head", "Other"), img("bg", "asset-2")])).toEqual({ ok: true });
  });

  it("refuses a layer the manifest does not open as an image, or that is not there", () => {
    expect(code(run([], [], bgRevision({}, { schemaVersion: 1, fields: [] })))).toBe("LOCKED_NODE");
    expect(code(run([], [], bgRevision({}, { schemaVersion: 1, fields: [{ nodeId: "bg", kind: "text" }] })))).toBe("LOCKED_NODE");
    expect(code(run([], [], bgRevision(), { slide: 1, nodeId: "nope" }))).toBe("UNKNOWN_NODE");
    expect(code(run([], [], bgRevision(), { slide: 1, nodeId: "head" }))).toBe("LOCKED_NODE"); // a text layer
    expect(code(run([], [], bgRevision({ permission: "protected" })))).toBe("LOCKED_NODE");
  });
  it("refuses a base layer that is not a visible, top-level, unrotated, full-artboard image", () => {
    const wrong: Array<[string, Record<string, unknown>]> = [
      ["hidden", { visible: false }], ["nested", { parentId: "head" }], ["x", { x: 1 }], ["y", { y: -1 }], ["width", { width: W - 1 }], ["height", { height: H + 1 }], ["rotation", { rotation: 90 }],
    ];
    for (const [label, change] of wrong) {
      const r = run([img("bg", "asset-2")], [], bgRevision(change));
      expect(r.ok, label).toBe(false);
      expect(code(r), label).toBe("INVALID_LAYER");
      expect(r).toMatchObject({ slide: 1, error: expect.stringMatching(/^slide 1: /) });
    }
  });
  it("a text shape in the manifest as an image is still refused (the type is read from the document)", () => {
    expect(code(run([], [], { document: bgRevision().document, manifest: { schemaVersion: 1, fields: [{ nodeId: "head", kind: "image" }] } }, { slide: 1, nodeId: "head" }))).toBe("LOCKED_NODE");
  });

  it("refuses any change but the assetId, compact reset or whole layer", () => {
    const changes: Array<[string, Record<string, unknown>]> = [
      ["x", { x: 5 }], ["y", { y: 5 }], ["width", { width: 100 }], ["height", { height: 100 }], ["rotation", { rotation: 10 }], ["fit", { fit: "contain" }], ["opacity", { opacity: 0.5 }],
      ["cornerRadius", { cornerRadius: 12 }], ["shadow", { shadow: { x: 1, y: 1, blur: 2, color: "#000000" } }], ["visible", { visible: false }], ["name", { name: "Renamed" }],
      ["permission", { permission: "protected" }], ["parentId", { parentId: "head" }], ["id", { id: "other" }], ["type", { type: "text" }], ["extra key", { extra: 1 }],
    ];
    for (const [label, change] of changes) expect(code(run([whole(change)])), label).toBe("INVALID_LAYER");
    // a stored property edit survives only a whole layer that carries it
    expect(code(run([whole({ fit: "contain" })]))).toBe("INVALID_LAYER");
  });
  it("preserves a prior whole-layer edit: the whole layer with the same edit passes, a compact entry (which resets it) is refused", () => {
    const prior: OverrideEntry[] = [{ nodeId: "bg", node: bgNode({ fit: "contain", opacity: 0.5 }) as never }];
    expect(run([{ nodeId: "bg", node: bgNode({ fit: "contain", opacity: 0.5, assetId: "asset-2" }) as never }], prior)).toEqual({ ok: true });
    expect(code(run([img("bg", "asset-2")], prior))).toBe("INVALID_LAYER");
    expect(code(run([], prior))).toBe("INVALID_LAYER"); // a reset of the edit is not a background apply
    expect(code(run([{ nodeId: "bg", node: bgNode({ fit: "contain", opacity: 0.4, assetId: "asset-2" }) as never }], prior))).toBe("INVALID_LAYER");
  });
  it("a prior assetId-only entry and a compact apply agree", () => {
    expect(run([img("bg", "asset-3")], [img("bg", "asset-2")])).toEqual({ ok: true });
  });

  it("a slide outside the deck is INVALID_BASE and reports the slide the client named", () => {
    const r = run([], [], bgRevision(), { slide: 2, nodeId: "bg" });
    expect(r).toMatchObject({ ok: false, code: "INVALID_BASE", slide: 2 });
  });
  it("does not change the revision or the entries", () => {
    const rev = bgRevision();
    const copy = JSON.stringify(rev);
    run([whole()], [], rev);
    expect(JSON.stringify(rev)).toBe(copy);
  });

  it("a revision that is not what publishing wrote throws RevisionUnreadable", () => {
    const good = bgRevision();
    for (const manifest of [null, {}, { schemaVersion: 2, fields: [] }, { schemaVersion: 1, fields: [{ nodeId: "bg", kind: "audio" }] }]) {
      expect(() => run([], [], { document: good.document, manifest }), JSON.stringify(manifest)).toThrow(RevisionUnreadable);
    }
    for (const document of [null, {}, { nodes: "x" }, { nodes: [null] }, { nodes: [{ id: "bg", type: "image" }] }, { ...BLANK_DOCUMENT, width: "1080", nodes: [bgNode()] }, { ...BLANK_DOCUMENT, height: 0, nodes: [bgNode()] }, { ...BLANK_DOCUMENT, width: Infinity, nodes: [bgNode()] }]) {
      expect(() => run([], [], { document, manifest: good.manifest }), JSON.stringify(document)).toThrow(RevisionUnreadable);
    }
  });

  it("reads a v1 (flat) set promoted to a one-slide deck", () => {
    const next = readInstanceOverrides({ schemaVersion: 1, fields: [{ nodeId: "bg", assetId: "asset-2" }] })!;
    const prior = readInstanceOverrides({ schemaVersion: 1, fields: [] })!;
    expect(validateBackgroundApply({ revision: bgRevision() }, intent, prior, next)).toEqual({ ok: true });
  });

  describe("the two phases", () => {
    const prior: OverrideEntry[] = [{ nodeId: "bg", node: bgNode({ x: 40, opacity: 0.5 }) as never }];
    it("the target depends on the pinned base only, never on what is stored", () => {
      const r = resolveBackgroundTarget({ revision: bgRevision() }, intent, deckOf([[img("bg", "asset-2")]]));
      expect(r).toMatchObject({ ok: true, target: { intent, node: { id: "bg", assetId: "asset-bg" } } });
      expect(resolveBackgroundTarget({ revision: bgRevision({ x: 1 }) }, intent, deckOf([[]]))).toMatchObject({ ok: false, code: "INVALID_LAYER", slide: 1 });
      expect(resolveBackgroundTarget({ revision: bgRevision() }, { slide: 2, nodeId: "bg" }, deckOf([[]]))).toMatchObject({ ok: false, code: "INVALID_BASE", slide: 2 });
      expect(resolveBackgroundTarget({ revision: bgRevision() }, { slide: 1, nodeId: "nope" }, deckOf([[]]))).toMatchObject({ ok: false, code: "UNKNOWN_NODE" });
    });
    it("the delta compares stored with next and rejects any property difference", () => {
      const r = resolveBackgroundTarget({ revision: bgRevision() }, intent, deckOf([[img("bg", "asset-2")]]));
      if (!r.ok) throw new Error("target expected");
      expect(validateBackgroundDelta(r.target, deckOf([[]]), deckOf([[img("bg", "asset-2")]]))).toEqual({ ok: true });
      expect(validateBackgroundDelta(r.target, deckOf([prior]), deckOf([[img("bg", "asset-2")]]))).toMatchObject({ ok: false, code: "INVALID_LAYER", slide: 1 });
      expect(validateBackgroundDelta(r.target, deckOf([[]]), deckOf([[whole({ opacity: 0.5 })]]))).toMatchObject({ ok: false, code: "INVALID_LAYER", slide: 1 });
    });
  });

  describe("a cloned carousel: each slide is checked against its own base", () => {
    const slideDoc = (c: Record<string, unknown>) => ({ ...BLANK_DOCUMENT, nodes: [bgNode(c), headNode()] }) as unknown as CanvasDocument;
    const full = { schemaVersion: 1, fields: [{ nodeId: "bg", kind: "image" }, { nodeId: "head", kind: "text" }] };
    const cloneDeck = (a: Record<string, unknown>, b: Record<string, unknown>) => ({ schemaVersion: 2 as const, format: "carousel" as const, slideIds: ["s1", "s2"], slides: [slideDoc(a), slideDoc(b)] });
    const manifest = { schemaVersion: 2, slideIds: ["s1", "s2"], slides: [full, full] };
    const apply = (slide: number, baseSlideIds: string[], d = cloneDeck({}, { x: 3 })) => {
      const fields: OverrideEntry[][] = baseSlideIds.map((_, i) => (i === slide - 1 ? [img("bg", "asset-2")] : []));
      const next: InstanceOverrides = { ...deckOf(fields), baseSlideIds };
      return validateBackgroundApply({ deck: d, manifest }, { slide, nodeId: "bg" }, { ...deckOf(baseSlideIds.map(() => [])), baseSlideIds }, next);
    };
    it("slide 1 (eligible base) passes, slide 2 (displaced base) is refused", () => {
      expect(apply(1, ["s1", "s2"])).toEqual({ ok: true });
      expect(apply(2, ["s1", "s2"])).toMatchObject({ ok: false, code: "INVALID_LAYER", slide: 2 });
    });
    it("follows baseSlideIds: a reordered or duplicated base decides, not the slide index", () => {
      expect(apply(1, ["s2", "s1"])).toMatchObject({ ok: false, code: "INVALID_LAYER", slide: 1 });
      expect(apply(2, ["s2", "s1"])).toEqual({ ok: true });
      expect(apply(2, ["s1", "s1"])).toEqual({ ok: true });
    });
    it("an unknown base, an out-of-range slide and a deck/manifest mismatch", () => {
      expect(apply(1, ["s1", "nope"], cloneDeck({}, {}))).toEqual({ ok: true });
      expect(apply(2, ["s1", "nope"], cloneDeck({}, {}))).toMatchObject({ ok: false, code: "INVALID_BASE", slide: 2 });
      expect(apply(3, ["s1", "s2"], cloneDeck({}, {}))).toMatchObject({ ok: false, code: "INVALID_BASE", slide: 3 });
      expect(() => validateBackgroundApply({ deck: cloneDeck({}, {}), manifest: { ...manifest, slideIds: ["s1", "x"] } }, { slide: 1, nodeId: "bg" }, deckOf([[], []]), deckOf([[], []]))).toThrow(RevisionUnreadable);
    });
  });
});
