// Generate Design metadata on a text layer: `marketingBinding` and `maxChars`. The designer's, never Marketing's.
import { describe, expect, it } from "vitest";
import {
  MARKETING_BINDINGS,
  addNode,
  applyOverrides,
  createDocument,
  createImage,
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
  type ImageNode,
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

describe("the Photo binding of an image layer", () => {
  const photoDoc = () => {
    let doc = createDocument();
    doc = addNode(doc, { ...createImage(doc, { id: "a1", width: 10, height: 10 }), id: "p1", name: "One", permission: "image" });
    doc = addNode(doc, { ...createImage(doc, { id: "a2", width: 10, height: 10 }), id: "p2", name: "Two", permission: "image" });
    doc = addNode(doc, { ...createText(doc), id: "head", name: "Head", permission: "text", text: "Original" });
    const manifest: FieldManifest = { schemaVersion: 1, fields: [{ nodeId: "p1", kind: "image" }, { nodeId: "p2", kind: "image" }, { nodeId: "head", kind: "text" }] };
    return { doc, manifest };
  };
  const img = (doc: CanvasDocument, id: string) => nodeById(doc, id) as ImageNode;

  it("limitPatch accepts field_photo on an image only; text variables and junk are dropped; null clears", () => {
    const { doc } = photoDoc();
    expect(limitPatch(img(doc, "p1"), { marketingBinding: "field_photo" })).toEqual({ marketingBinding: "field_photo" });
    for (const bad of ["field_headline", "field_body", "Photo", "", 1, true, {}]) expect(limitPatch(img(doc, "p1"), patch({ marketingBinding: bad })), String(bad)).toEqual({});
    expect(limitPatch(text(doc), patch({ marketingBinding: "field_photo" }))).toEqual({}); // a text layer is never a Photo
    expect(limitPatch(img(doc, "p1"), patch({ marketingBinding: null }))).toEqual({ marketingBinding: undefined });
    expect(limitPatch(img(doc, "p1"), patch({ maxChars: 10 }))).toEqual({});
  });

  it("sets Photo with its access in one patch, clears it, and a repeat is the SAME document", () => {
    const { doc } = photoDoc();
    const set = updateNode(doc, "p1", { marketingBinding: "field_photo", permission: "image" });
    expect(img(set, "p1")).toMatchObject({ marketingBinding: "field_photo", permission: "image" });
    expect(updateNode(set, "p1", { marketingBinding: "field_photo" })).toBe(set);
    const cleared = updateNode(set, "p1", patch({ marketingBinding: null }));
    expect("marketingBinding" in img(cleared, "p1")).toBe(false);
    expect(updateNode(doc, "p1", patch({ marketingBinding: null }))).toBe(doc); // clearing what is not there is a no-op
    expect("marketingBinding" in img(doc, "p1")).toBe(false); // an old document is not touched: it means None
  });

  it("only one image per page can be the Photo: the second is a no-op, and it is free again once the first is cleared", () => {
    const { doc } = photoDoc();
    const first = updateNode(doc, "p1", { marketingBinding: "field_photo" });
    expect(updateNode(first, "p2", { marketingBinding: "field_photo", permission: "image" })).toBe(first);
    expect(updateNode(first, "p1", { marketingBinding: "field_photo" })).toBe(first); // the holder itself may repeat it
    const freed = updateNode(first, "p1", patch({ marketingBinding: null }));
    expect(img(updateNode(freed, "p2", { marketingBinding: "field_photo" }), "p2").marketingBinding).toBe("field_photo");
  });

  it("is kept through other edits, a reorder and undo/redo", () => {
    const { doc } = photoDoc();
    let h = createHistory(updateNode(doc, "p1", { marketingBinding: "field_photo" }));
    h = commit(h, updateNode(h.present, "p1", { x: 40, fit: "contain" }));
    h = commit(h, moveNode(h.present, "p1", "top"));
    expect(img(h.present, "p1")).toMatchObject({ marketingBinding: "field_photo", x: 40 });
    expect(img(undo(undo(h)).present, "p1").marketingBinding).toBe("field_photo");
    const bare = commit(createHistory(doc), updateNode(doc, "p1", { marketingBinding: "field_photo" }));
    expect("marketingBinding" in img(undo(bare).present, "p1")).toBe(false); // setting it is one undo step
  });

  it("a Marketing override can never set, change or remove it, but a plain image swap and a change that keeps it still apply", () => {
    const { doc, manifest } = photoDoc();
    const bound = updateNode(doc, "p1", { marketingBinding: "field_photo" });
    const p1 = img(bound, "p1");
    for (const node of [{ ...p1, marketingBinding: undefined }, { ...p1, marketingBinding: null }] as ImageNode[]) {
      const entry = [{ nodeId: "p1", node: { ...node, x: 99 } as CanvasNode }];
      expect(applyOverrides(bound, manifest, entry)).toBe(bound);
      expect(normalizeOverrides(bound, manifest, entry)).toEqual([]);
    }
    const adds = [{ nodeId: "p2", node: { ...img(bound, "p2"), marketingBinding: "field_photo", x: 99 } as CanvasNode }];
    expect(applyOverrides(bound, manifest, adds)).toBe(bound);
    expect(normalizeOverrides(bound, manifest, adds)).toEqual([]);
    const keeps = [{ nodeId: "p1", node: { ...p1, x: 5 } as CanvasNode }];
    expect(img(applyOverrides(bound, manifest, keeps), "p1")).toMatchObject({ x: 5, marketingBinding: "field_photo" });
    expect(img(applyOverrides(bound, manifest, [{ nodeId: "p1", assetId: "a9" }]), "p1")).toMatchObject({ assetId: "a9", marketingBinding: "field_photo" });
  });

  it("a text layer's variable and limit are unchanged by all of this", () => {
    const { doc } = photoDoc();
    expect(text(updateNode(doc, "head", { marketingBinding: "field_headline", maxChars: 20 }))).toMatchObject({ marketingBinding: "field_headline", maxChars: 20 });
  });
});