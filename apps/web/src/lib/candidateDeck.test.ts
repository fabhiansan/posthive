import { describe, expect, it } from "vitest";
import * as engine from "posthive-canvas";
import type { CanvasDocument, CanvasNode, ImageNode, OverrideEntry } from "posthive-canvas";
import { applyCopyToFields, photoEntry } from "./candidateDeck";

const ops = { applyOverrides: engine.applyOverrides, setOverride: engine.setOverride };
const doc0 = engine.createDocument();
const photo = (over: Partial<ImageNode> = {}): ImageNode => ({ ...engine.createImage(doc0, { id: "old", width: 10, height: 10 }), id: "bg", name: "Photo", x: 0, y: 0, width: 400, height: 500, permission: "image", fit: "cover", ...over });
const title = (): CanvasNode => ({ ...engine.createText(doc0), id: "t1", name: "Title", text: "Hello", permission: "text" });
const page = (nodes: CanvasNode[]) => ({
  document: { ...doc0, width: 400, height: 500, nodes } as CanvasDocument,
  manifest: { schemaVersion: 1 as const, fields: nodes.map((n) => ({ nodeId: n.id, kind: n.type === "text" ? ("text" as const) : ("image" as const) })) },
});
const target = { slide: 1, nodeId: "t1", fromText: "Hello", toText: "New" };
const shot = (over: Record<string, unknown> = {}) => ({ slide: 1, nodeId: "bg", fromAssetId: "old", toAssetId: "new", focalPoint: { x: 0.3, y: 0.6 }, fit: "cover" as const, ...over });
const frozen = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

describe("applyCopyToFields", () => {
  it("applies text and photo into new lists without touching the page or the lists it was given", () => {
    const p = page([photo(), title()]);
    const fields: OverrideEntry[][] = [[]];
    const before = { page: frozen(p), fields: frozen(fields) };
    const out = applyCopyToFields([p], fields, { targets: [target], photos: [shot()] }, ops)!;
    expect(out).not.toBe(fields);
    expect({ page: frozen(p), fields: frozen(fields) }).toEqual(before);
    const composed = engine.applyOverrides(p.document, p.manifest, out[0]);
    const bg = composed.nodes.find((n) => n.id === "bg") as ImageNode;
    expect(bg).toMatchObject({ assetId: "new", fit: "cover", focalPoint: { x: 0.3, y: 0.6 }, width: 400, height: 500, permission: "image" });
    expect((composed.nodes.find((n) => n.id === "t1") as { text: string }).text).toBe("New");
  });

  it("contain removes the previous photo's focal point; an image that had none stays without one", () => {
    const withFocal = photoEntry(photo({ focalPoint: { x: 0.9, y: 0.9 } }), shot({ fit: "contain", focalPoint: null }))!;
    expect((withFocal as { node: ImageNode }).node.focalPoint).toBeNull();
    const without = photoEntry(photo(), shot({ fit: "contain", focalPoint: null }))!;
    expect("focalPoint" in (without as { node: ImageNode }).node).toBe(false);
  });

  it("a layer that is missing or not an image refuses the whole candidate; a slide it does not touch keeps its list", () => {
    const p = page([photo(), title()]);
    expect(applyCopyToFields([p], [[]], { targets: [target], photos: [shot({ nodeId: "t1" })] }, ops)).toBeNull();
    expect(applyCopyToFields([p], [[]], { targets: [{ ...target, slide: 2 }] }, ops)).toBeNull();
    const two: OverrideEntry[][] = [[], [{ nodeId: "t1", text: "kept" }]];
    const out = applyCopyToFields([p, p], two, { targets: [target] }, ops)!;
    expect(out[1]).toBe(two[1]);
  });
});
