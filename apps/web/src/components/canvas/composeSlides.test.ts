// Marketing's slides as they are drawn: the base revision with the person's changes, and then the layers the person
// added to that slide. The last one is the point of this file: an added layer is on top of the revision, never in it.
import { describe, expect, it } from "vitest";
import { applyOverrides, type CanvasDocument, type CanvasNode } from "posthive-canvas";
import type { InstanceDetail, InstanceOverrides } from "@/lib/canvas";
import { composeSlides } from "./composeSlides";

const doc = (nodes: CanvasNode[]): CanvasDocument => ({ schemaVersion: 1, width: 1080, height: 1080, background: { color: "#FFFFFF" }, nodes });
const text = (id: string, value: string, permission: "protected" | "text" = "protected"): CanvasNode =>
  ({ id, name: id, parentId: null, x: 0, y: 0, width: 100, height: 40, rotation: 0, opacity: 1, visible: true, type: "text", permission, text: value, fontFamily: "Inter", fontSize: 40, fontStyle: "400", align: "left", lineHeight: 1.2, letterSpacing: 0 }) as CanvasNode;
const image = (id: string, assetId: string): CanvasNode =>
  ({ id, name: id, parentId: null, x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, visible: true, type: "image", permission: "protected", assetId, fit: "cover" }) as CanvasNode;
// The engine's applyOverrides, as a minimal stand-in: the deck test is about what happens AFTER it.
const apply = (base: CanvasDocument, _manifest: unknown, entries: readonly { nodeId: string; text?: string }[]) =>
  entries.reduce((d, e) => (e.text === undefined ? d : { ...d, nodes: d.nodes.map((n) => (n.id === e.nodeId ? { ...n, text: e.text! } : n)) }), base);

const instance = (document: CanvasDocument, slides?: InstanceDetail["slides"]): Pick<InstanceDetail, "document" | "manifest" | "slides"> => ({
  document,
  manifest: { schemaVersion: 1, fields: [{ nodeId: "head", kind: "text" }] },
  slides,
});

describe("composeSlides", () => {
  it("applies the changes and appends the layers the person added, on top and after the revision's", () => {
    const deck: InstanceOverrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[{ nodeId: "head", text: "Mine" }]], added: [[text("my-text", "Added"), image("my-image", "asset-9")]] };
    const [slide] = composeSlides(instance(doc([text("head", "Original", "text")])), deck, apply);
    expect(slide.nodes.map((n) => n.id)).toEqual(["head", "my-text", "my-image"]);
    expect(slide.nodes[0].type === "text" && slide.nodes[0].text).toBe("Mine");
  });

  it("without added layers the slide is exactly what applyOverrides returns (single image and carousel unchanged)", () => {
    const base = doc([text("head", "Original", "text")]);
    const single: InstanceOverrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[]] };
    expect(composeSlides(instance(base), single, apply)[0]).toEqual(base);
    const carousel: InstanceOverrides = { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []], baseSlideIds: ["b1", "b2"] };
    const slides = [
      { id: "b1", document: doc([text("one", "One")]), manifest: instance(base).manifest },
      { id: "b2", document: doc([text("two", "Two")]), manifest: instance(base).manifest },
    ];
    expect(composeSlides(instance(base, slides), carousel, apply).map((s) => s.nodes[0].id)).toEqual(["one", "two"]);
  });

  it("each slide's own added layers stay on that slide, and two slides may clone the same base", () => {
    const deck: InstanceOverrides = { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []], added: [[text("mine", "A")], []] };
    const [first, second] = composeSlides(instance(doc([text("head", "Original")])), deck, apply);
    expect(first.nodes.map((n) => n.id)).toEqual(["head", "mine"]);
    expect(second.nodes.map((n) => n.id)).toEqual(["head"]);
  });

  it("a whole layer with changed properties reaches the slide, with the added layers still on top", () => {
    const base = doc([text("head", "Original", "text")]);
    const next = { ...(base.nodes[0] as CanvasNode), fontSize: 84, fill: "#112233" } as CanvasNode;
    const deck: InstanceOverrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[{ nodeId: "head", node: next }]], added: [[text("mine", "A")]] };
    const [slide] = composeSlides(instance(base), deck, applyOverrides);
    expect(slide.nodes.map((n) => n.id)).toEqual(["head", "mine"]);
    expect(slide.nodes[0]).toMatchObject({ id: "head", fontSize: 84, fill: "#112233" });
  });

  it("never changes the base document it was given", () => {
    const base = doc([text("head", "Original", "text")]);
    const copy = JSON.stringify(base);
    const deck: InstanceOverrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[{ nodeId: "head", text: "Mine" }]], added: [[text("mine", "A")]] };
    composeSlides(instance(base), deck, apply);
    expect(JSON.stringify(base)).toBe(copy);
  });
});
