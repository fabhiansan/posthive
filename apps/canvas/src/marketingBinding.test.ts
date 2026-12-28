// Generate Design metadata on a text layer: `marketingBinding` and `maxChars`. The designer's, never Marketing's.
import { describe, expect, it } from "vitest";
import {
  MARKETING_BINDINGS,
  addNode,
  applyOverrides,
  createDocument,
  createShape,
  createText,
  limitPatch,
  moveNode,
  nodeById,
  normalizeOverrides,
  updateNode,
  type CanvasDocument,
  type CanvasNode,
  type FieldManifest,
  type NodePatch,
  type TextNode,
} from "./document";
import { commit, createHistory, undo } from "./history";
import { LIMITS } from "./limits";

const build = (): { doc: CanvasDocument; manifest: FieldManifest } => {
  let doc = createDocument();
  doc = addNode(doc, { ...createText(doc), id: "head", name: "Head", permission: "text", text: "Original" });
  doc = addNode(doc, { ...createShape(doc, "rect"), id: "box" });
  return { doc, manifest: { schemaVersion: 1, fields: [{ nodeId: "head", kind: "text" }] } };
};
const text = (doc: CanvasDocument, id = "head") => nodeById(doc, id) as TextNode;
const patch = (p: Record<string, unknown>) => p as NodePatch;

describe("limitPatch: marketingBinding", () => {
  it("accepts each allowlisted binding on a text layer", () => {
    const { doc } = build();
    for (const b of MARKETING_BINDINGS) expect(limitPatch(text(doc), { marketingBinding: b })).toEqual({ marketingBinding: b });
  });

  it("rejects anything else, and never applies to a non-text layer", () => {
    const { doc } = build();
    for (const bad of ["field_title", "", "Headline", 1, true, {}, [], "field_headline "]) expect(limitPatch(text(doc), patch({ marketingBinding: bad }))).toEqual({});
    expect(limitPatch(nodeById(doc, "box")!, { marketingBinding: "field_body" } as NodePatch)).toEqual({});
    expect(limitPatch(nodeById(doc, "box")!, patch({ maxChars: 10 }))).toEqual({});
  });

  it("null and undefined clear it", () => {
    const { doc } = build();
    expect(limitPatch(text(doc), patch({ marketingBinding: null }))).toEqual({ marketingBinding: undefined });
    expect(limitPatch(text(doc), { marketingBinding: undefined })).toEqual({ marketingBinding: undefined });
  });
});

describe("limitPatch: maxChars", () => {
  it("accepts a whole number from 1 to the text limit", () => {
    const { doc } = build();
    for (const n of [1, 80, LIMITS.text.length]) expect(limitPatch(text(doc), { maxChars: n })).toEqual({ maxChars: n });
  });

  it("rejects zero, negatives, decimals, too large, NaN, strings; null and undefined clear", () => {
    const { doc } = build();
    for (const bad of [0, -1, 1.5, LIMITS.text.length + 1, Number.NaN, Infinity, "10", true]) expect(limitPatch(text(doc), patch({ maxChars: bad })), String(bad)).toEqual({});
    expect(limitPatch(text(doc), patch({ maxChars: null }))).toEqual({ maxChars: undefined });
  });
});

describe("updateNode with the metadata", () => {
  it("sets, clears and removes the key; a repeat is the SAME document (never an undo step)", () => {
    const { doc } = build();
    const set = updateNode(doc, "head", { marketingBinding: "field_headline", maxChars: 40 });
    expect(text(set)).toMatchObject({ marketingBinding: "field_headline", maxChars: 40 });
    expect(updateNode(set, "head", { marketingBinding: "field_headline", maxChars: 40 })).toBe(set);
    const cleared = updateNode(set, "head", patch({ marketingBinding: null, maxChars: null }));
    expect("marketingBinding" in text(cleared)).toBe(false);
    expect("maxChars" in text(cleared)).toBe(false);
    expect(updateNode(doc, "head", patch({ marketingBinding: null }))).toBe(doc); // clearing what is not there is a no-op
    expect(updateNode(doc, "head", patch({ marketingBinding: "nope" }))).toBe(doc);
  });

  it("one patch can carry the binding and the permission together", () => {
    const { doc } = build();
    const locked = updateNode(doc, "head", { permission: "protected" });
    expect(text(updateNode(locked, "head", { marketingBinding: "field_body", permission: "text" }))).toMatchObject({ marketingBinding: "field_body", permission: "text" });
  });

  it("is kept through other edits, a reorder and undo/redo, and an old document without it stays valid", () => {
    const { doc } = build();
    let h = createHistory(updateNode(doc, "head", { marketingBinding: "field_desc", maxChars: 12 }));
    h = commit(h, updateNode(h.present, "head", { fontSize: 33, text: "Changed" }));
    h = commit(h, moveNode(h.present, "head", "top"));
    expect(text(h.present)).toMatchObject({ marketingBinding: "field_desc", maxChars: 12, fontSize: 33 });
    expect(text(undo(undo(h)).present)).toMatchObject({ marketingBinding: "field_desc", maxChars: 12 });
    expect("marketingBinding" in text(doc)).toBe(false); // nothing is added to a document that never had it
  });

  it("does not shorten the text: maxChars is metadata, the 5000 limit still applies", () => {
    const { doc } = build();
    const set = updateNode(doc, "head", { maxChars: 5, text: "much longer than five" });
    expect(text(set).text).toBe("much longer than five");
    expect(text(updateNode(doc, "head", { text: "x".repeat(LIMITS.text.length + 10) })).text).toHaveLength(LIMITS.text.length);
  });
});

describe("a Marketing override can never change the binding or the limit", () => {
  const bound = () => {
    const { doc, manifest } = build();
    return { doc: updateNode(doc, "head", { marketingBinding: "field_headline", maxChars: 30 }), manifest };
  };

  it("a whole-layer override that changes, adds or removes them is ignored by apply and dropped by normalize", () => {
    const { doc, manifest } = bound();
    const head = text(doc);
    const variants: TextNode[] = [
      { ...head, marketingBinding: "field_body" },
      { ...head, marketingBinding: null },
      { ...head, maxChars: 31 },
      { ...head, maxChars: undefined },
      { ...head, marketingBinding: undefined, maxChars: undefined },
    ];
    for (const node of variants) {
      const entry = [{ nodeId: "head", node: { ...node, x: 99 } as CanvasNode }];
      expect(applyOverrides(doc, manifest, entry)).toBe(doc);
      expect(normalizeOverrides(doc, manifest, entry)).toEqual([]);
    }
  });

  it("a whole-layer override that keeps them (and changes something else) still applies; null equals absent", () => {
    const { doc, manifest } = build();
    const entry = [{ nodeId: "head", node: { ...text(doc), marketingBinding: null, x: 99 } as CanvasNode }];
    expect(text(applyOverrides(doc, manifest, entry)).x).toBe(99);
    const bound = updateNode(doc, "head", { marketingBinding: "field_body", maxChars: 9 });
    const keeps = [{ nodeId: "head", node: { ...text(bound), x: 5 } as CanvasNode }];
    expect(text(applyOverrides(bound, manifest, keeps)).x).toBe(5);
    expect(normalizeOverrides(bound, manifest, keeps)).toEqual(keeps);
  });

  it("a plain text override leaves the metadata alone", () => {
    const { doc, manifest } = bound();
    expect(text(applyOverrides(doc, manifest, [{ nodeId: "head", text: "New" }]))).toMatchObject({ text: "New", marketingBinding: "field_headline", maxChars: 30 });
  });
});
