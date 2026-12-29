import { describe, expect, it } from "vitest";
import { copyReadiness, emptyMappedFields, pagesOf, type DesignShape, type MapNode, type MapPage } from "./copyMapping";
import type { PostCopywriting } from "./copywriting";

const text = (id: string, binding: string | null, over: Partial<MapNode> = {}): MapNode => ({ id, type: "text", name: id, permission: "text", marketingBinding: binding, maxChars: null, ...over });
const page = (nodes: MapNode[], hidden: string[] = []): MapPage => ({ document: { nodes }, manifest: { fields: nodes.filter((n) => n.permission === "text" && !hidden.includes(n.id)).map((n) => ({ nodeId: n.id, kind: "text" })) } });
const full = (): MapPage => page([text("h", "field_headline", { maxChars: 10 }), text("b", "field_body"), text("d", "field_desc", { maxChars: 20 })]);
const copy = (...slides: Array<Partial<PostCopywriting["slides"][number]>>): PostCopywriting => ({ version: 1, slides: slides.map((s) => ({ headline: "", body: "", description: "", ...s })) });
const design = (over: Partial<DesignShape> = {}): DesignShape => ({ format: "single", slides: 1, pages: [full()], canonicalIds: null, ...over });

describe("copyReadiness: what the page checks before it asks the server", () => {
  it("fills a single image from the first Copywriting slide only (the others are saved but not used) and counts against the strictest limit", () => {
    const r = copyReadiness({ postFormat: "single", copywriting: copy({ headline: "Hello world!!", body: "x" }, { headline: "unused" }), design: design() });
    expect(r.problems).toEqual([]);
    expect(r.slides).toHaveLength(1);
    const h = r.slides[0].fields.find((f) => f.field === "headline")!;
    expect(h).toMatchObject({ length: 13, limit: 10, over: true, binding: "field_headline" });
    expect(r.slides[0].fields.find((f) => f.field === "body")).toMatchObject({ limit: null, over: false });
  });

  it("the strictest of several layers' limits wins; counts are UTF-16 lengths", () => {
    const two = page([text("h1", "field_headline", { maxChars: 30 }), text("h2", "field_headline", { maxChars: 5 })]);
    const r = copyReadiness({ postFormat: "single", copywriting: copy({ headline: "😀😀" }), design: design({ pages: [two] }) });
    expect(r.slides[0].fields[0]).toMatchObject({ length: 4, limit: 5, over: false });
  });

  it("a missing or invalid post format, and a format that is not the design's, are named", () => {
    expect(copyReadiness({ postFormat: null, copywriting: copy({}), design: design() }).problems[0]).toContain("Choose this post's format");
    const p = copyReadiness({ postFormat: "carousel", copywriting: copy({}), design: design() }).problems[0];
    expect(p).toContain("a carousel but the design is built from a single image");
  });

  it("the slide counts must match, and the words say what can actually be done", () => {
    const d = design({ format: "carousel", slides: 2, pages: [full(), full()], canonicalIds: ["a", "b"], baseSlideIds: ["a", "b"] });
    expect(copyReadiness({ postFormat: "carousel", copywriting: copy({}), design: d }).problems[0]).toContain("add Copywriting slides until it has 2");
    const three = copyReadiness({ postFormat: "carousel", copywriting: copy({}, {}, {}), design: d }).problems[0];
    expect(three).toContain("can't be removed yet");
    expect(three).toContain("a template with 3 pages");
  });

  it("a design whose slides are not the template's pages in order is refused like the server does", () => {
    const d = design({ format: "carousel", slides: 2, pages: [full(), full()], canonicalIds: ["a", "b"], baseSlideIds: ["a", "a"] });
    expect(copyReadiness({ postFormat: "carousel", copywriting: copy({}, {}), design: d }).problems[0]).toContain("not the template's pages in order");
    expect(copyReadiness({ postFormat: "carousel", copywriting: copy({}, {}), design: { ...d, slides: 3 } }).problems[0]).toContain("3 slides but the template has 2 pages");
  });

  it("a bound layer that is protected or hidden is named; a page with no bound layer, and text with no layer, are problems; empty unbound fields are fine", () => {
    const protectedLayer = page([text("h", "field_headline", { permission: "protected", name: "Title" })]);
    expect(copyReadiness({ postFormat: "single", copywriting: copy({}), design: design({ pages: [protectedLayer] }) }).problems[0]).toContain('"Title" is bound to Headline but is protected');
    const hidden = page([text("h", "field_headline", { name: "Title" })], ["h"]);
    expect(copyReadiness({ postFormat: "single", copywriting: copy({}), design: design({ pages: [hidden] }) }).problems[0]).toContain("is hidden");
    const none = page([text("x", null)]);
    expect(copyReadiness({ postFormat: "single", copywriting: copy({}), design: design({ pages: [none] }) }).problems[0]).toContain("no layer bound to Headline, Body or Description");
    const onlyHeadline = page([text("h", "field_headline")]);
    expect(copyReadiness({ postFormat: "single", copywriting: copy({ headline: "Hi", body: "Words" }), design: design({ pages: [onlyHeadline] }) }).problems[0]).toContain("Body has text but this template page has no layer bound to Body");
    const ok = copyReadiness({ postFormat: "single", copywriting: copy({ headline: "Hi" }), design: design({ pages: [onlyHeadline] }) });
    expect(ok.problems).toEqual([]);
    expect(ok.slides[0].fields.filter((f) => f.layers.length > 0).map((f) => f.field)).toEqual(["headline"]);
    expect(ok.slides[0].fields.map((f) => f.layers.length)).toEqual([1, 0, 0]); // the other two are still listed, with no layer
  });

  it("keeps the table (saved counts, limits, no-layer fields) beside the problems instead of dropping it", () => {
    const noFormat = copyReadiness({ postFormat: null, copywriting: copy({ headline: "Hello world!!", body: "Hi" }), design: design() });
    expect(noFormat.problems).toHaveLength(1);
    expect(noFormat.slides[0].fields.map((f) => [f.field, f.length, f.limit, f.over])).toEqual([["headline", 13, 10, true], ["body", 2, null, false], ["description", 0, 20, false]]);

    const d = design({ format: "carousel", slides: 2, pages: [full(), full()], canonicalIds: ["a", "b"], baseSlideIds: ["a", "b"] });
    const fewer = copyReadiness({ postFormat: "carousel", copywriting: copy({ headline: "One" }), design: d });
    expect(fewer.problems[0]).toContain("add Copywriting slides");
    expect(fewer.slides.map((s) => s.slide)).toEqual([1]); // slide 2 has no Copywriting to show
    const more = copyReadiness({ postFormat: "carousel", copywriting: copy({}, {}, {}), design: d });
    expect(more.slides.map((s) => s.slide)).toEqual([1, 2]);

    const unbound = copyReadiness({ postFormat: "single", copywriting: copy({ headline: "Hi" }), design: design({ pages: [page([text("x", null)])] }) });
    expect(unbound.problems).toHaveLength(1);
    expect(unbound.slides[0].fields.map((f) => f.layers.length)).toEqual([0, 0, 0]);
  });
});

describe("pagesOf", () => {
  it("a cloned carousel uses the template's pages; a single image repeats its one page for every slide", () => {
    const p = full();
    expect(pagesOf({ ...p, slides: [{ id: "a", ...p }, { id: "b", ...p }] }, 2).canonicalIds).toEqual(["a", "b"]);
    const one = pagesOf(p, 3);
    expect(one.canonicalIds).toBeNull();
    expect(one.pages).toHaveLength(3);
  });
});

describe("emptyMappedFields: the bound text fields still empty on the design", () => {
  const two = (): DesignShape => design({ format: "carousel", slides: 2, pages: [full(), full()], canonicalIds: ["a", "b"], baseSlideIds: ["a", "b"] });
  const ready = (d: DesignShape, c: PostCopywriting, format: "single" | "carousel" = "carousel") => copyReadiness({ postFormat: format, copywriting: c, design: d });

  it("lists the empty layers slide by slide, Headline then Body then Description, from every slide of a carousel", () => {
    const r = ready(two(), copy({}, {}));
    const shown = new Map<string, string>([["1:h", "Set"], ["1:b", ""], ["1:d", "Set"], ["2:h", ""], ["2:b", "Set"], ["2:d", ""]]);
    expect(emptyMappedFields(r, (s, id) => shown.get(`${s}:${id}`))).toEqual([
      { slide: 1, nodeId: "b", field: "body" },
      { slide: 2, nodeId: "h", field: "headline" },
      { slide: 2, nodeId: "d", field: "description" },
    ]);
  });

  it("a layer with only spaces or line breaks is empty; any other text is not", () => {
    const r = ready(design(), copy({}), "single");
    const shown: Record<string, string> = { h: " \n\t ", b: "0", d: "x" };
    expect(emptyMappedFields(r, (_s, id) => shown[id]).map((e) => e.nodeId)).toEqual(["h"]);
  });

  it("skips a layer that is not on the slide (undefined), an unbound layer, a photo and an unreadable design", () => {
    const withUnbound = design({ pages: [page([text("h", "field_headline"), text("free", null), { id: "img", type: "image", permission: "image", marketingBinding: "field_photo" }])] });
    const r = ready(withUnbound, copy({}), "single");
    const all = emptyMappedFields(r, () => "");
    expect(all.map((e) => e.nodeId)).toEqual(["h"]); // free (unbound text) and img (photo) are never listed
    expect(emptyMappedFields(r, () => undefined)).toEqual([]);
    expect(emptyMappedFields(null, () => "")).toEqual([]);
    expect(emptyMappedFields(undefined, () => "")).toEqual([]);
  });

  it("lists a layer bound to two fields' slot once (slide:node is the key), reporting the first field", () => {
    const r = ready(design(), copy({}), "single");
    const dup = { ...r, slides: [{ ...r.slides[0], fields: r.slides[0].fields.map((f) => ({ ...f, layers: [{ nodeId: "same", name: "same", maxChars: null }] })) }] };
    expect(emptyMappedFields(dup, () => "")).toEqual([{ slide: 1, nodeId: "same", field: "headline" }]);
  });

  it("one empty layer reads as one field (the banner says '1 field is empty')", () => {
    const r = ready(design(), copy({}), "single");
    expect(emptyMappedFields(r, (_s, id) => (id === "b" ? "" : "x"))).toHaveLength(1);
  });
});