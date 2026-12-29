// Generate Design, Canvas side: the metadata on a text layer, which layers a post's Copywriting fills, and how a candidate becomes an override.
import { describe, expect, it } from "vitest";
import { addNode, createDocument, createImage, createText, updateNode, MARKETING_BINDINGS as ENGINE_BINDINGS, type NodePatch } from "../../../canvas/src/document";
import { buildManifest, canvasDocument, saveInstanceBody, validateInstanceOverrides, validateOverrides, type InstanceOverrides, type OverrideEntry } from "./canvas.js";
import { applyCopyEdits, applyPhotoEdits, buildCopyMapping, checkInstanceSlides, planCopyApply, planPhotoApply, type CopyPage } from "./canvasCopywriting.js";
import { MARKETING_BINDINGS, type PostCopywriting } from "./copywriting.js";

interface Layer {
  id: string;
  binding?: "field_headline" | "field_body" | "field_desc";
  max?: number;
  permission?: "text" | "protected";
  visible?: boolean;
  text?: string;
}
/** One template page: the layers in order, bound by the designer's metadata only. */
function page(layers: Layer[]): CopyPage {
  let doc = createDocument();
  for (const l of layers) {
    doc = addNode(doc, { ...createText(doc), id: l.id, name: `Layer ${l.id}`, permission: l.permission ?? "text", text: l.text ?? `orig-${l.id}` });
    doc = updateNode(doc, l.id, { marketingBinding: l.binding, maxChars: l.max, ...(l.visible === false ? { visible: false } : {}) } as NodePatch);
  }
  const document = JSON.parse(JSON.stringify(doc)) as unknown;
  return { document, manifest: buildManifest(canvasDocument.parse(document)).manifest };
}
const copy = (...slides: Array<Partial<PostCopywriting["slides"][number]>>): PostCopywriting => ({ version: 1, slides: slides.map((s) => ({ headline: "", body: "", description: "", ...s })) });
const HEAD: Layer = { id: "h", binding: "field_headline" };
const BODY: Layer = { id: "b", binding: "field_body" };
const DESC: Layer = { id: "d", binding: "field_desc" };
const map = (pages: CopyPage[], copywriting: PostCopywriting, format: "single" | "carousel" = "single") => buildCopyMapping({ format, copywriting, pages });
const problems = (r: ReturnType<typeof map>) => (r.ok ? [] : r.problems);

describe("the binding codes", () => {
  it("the API's list is the engine's (the API cannot import the engine at runtime)", () => {
    expect([...MARKETING_BINDINGS]).toEqual([...ENGINE_BINDINGS]);
  });
});

/** A page with an optional headline and an image layer bound to Photo (permission / visibility as given). */
function photoPage(opts: { headline?: boolean; permission?: "image" | "protected"; visible?: boolean; binding?: boolean } = {}): CopyPage {
  let doc = createDocument();
  if (opts.headline !== false) {
    doc = addNode(doc, { ...createText(doc), id: "h", name: "Layer h", permission: "text", text: "orig-h" });
    doc = updateNode(doc, "h", { marketingBinding: "field_headline" });
  }
  doc = addNode(doc, { ...createImage(doc, { id: "asset-1", width: 10, height: 10 }), id: "ph", name: "Hero photo" });
  doc = updateNode(doc, "ph", { ...(opts.binding === false ? {} : { marketingBinding: "field_photo" }), permission: opts.permission ?? "image", ...(opts.visible === false ? { visible: false } : {}) } as NodePatch);
  const document = JSON.parse(JSON.stringify(doc)) as unknown;
  return { document, manifest: buildManifest(canvasDocument.parse(document)).manifest };
}

describe("a Photo-bound image on the page", () => {
  it("is not a copy target: the text mapping is what it was without it, plus the page's photo layer", () => {
    const plain = page([{ id: "h", binding: "field_headline" }]);
    const withPhoto = map([photoPage()], copy({ headline: "Hi" }));
    const without = map([plain], copy({ headline: "Hi" }));
    if (!withPhoto.ok || !without.ok) throw new Error("mapping failed");
    expect(withPhoto.mapping.slides[0].photo).toEqual({ nodeId: "ph", name: "Hero photo" });
    expect(without.mapping.slides[0]).not.toHaveProperty("photo");
    expect({ ...withPhoto.mapping.slides[0], photo: undefined }).toEqual({ ...without.mapping.slides[0], photo: undefined });
    // and a copy apply still names only the text layers
    expect(planCopyApply(withPhoto.mapping, [{ slide: 1, nodeId: "h", fromText: "orig-h", toText: "Hi" }])).toEqual({ ok: true, edits: [{ slide: 1, nodeId: "h", text: "Hi" }] });
  });

  it("a page with only a Photo layer is configured (fields stay empty), and an unbound image is ignored", () => {
    const only = map([photoPage({ headline: false })], copy({}));
    expect(only.ok && only.mapping.slides[0]).toEqual({ slide: 1, fields: [], photo: { nodeId: "ph", name: "Hero photo" } });
    expect(problems(map([photoPage({ headline: false, binding: false })], copy({})))).toEqual([expect.objectContaining({ code: "PAGE_NOT_CONFIGURED" })]);
    const unbound = map([photoPage({ binding: false })], copy({ headline: "x" }));
    expect(unbound.ok && unbound.mapping.slides[0]).not.toHaveProperty("photo");
  });

  it("a Photo layer that is protected or hidden blocks, naming the layer, like a text layer", () => {
    expect(problems(map([photoPage({ permission: "protected" })], copy({})))).toEqual([expect.objectContaining({ code: "LAYER_NOT_EDITABLE", nodeId: "ph", message: expect.stringContaining("Hero photo") })]);
    expect(problems(map([photoPage({ visible: false })], copy({})))).toEqual([expect.objectContaining({ code: "LAYER_NOT_EDITABLE", nodeId: "ph", message: expect.stringContaining("hidden") })]);
  });

  it("a carousel maps one photo per page", () => {
    const r = map([photoPage(), photoPage({ headline: false })], copy({ headline: "A" }, {}), "carousel");
    expect(r.ok && r.mapping.slides.map((s) => s.photo?.nodeId)).toEqual(["ph", "ph"]);
  });
});

describe("the document schema", () => {
  const doc = () => JSON.parse(JSON.stringify(page([{ ...HEAD, max: 40 }]).document)) as { nodes: Array<Record<string, unknown>> };
  it("accepts a binding and maxChars, null, and an old document with neither", () => {
    expect(canvasDocument.safeParse(doc()).success).toBe(true);
    const d = doc();
    d.nodes[0].marketingBinding = null;
    d.nodes[0].maxChars = null;
    expect(canvasDocument.safeParse(d).success).toBe(true);
    const old = doc();
    delete old.nodes[0].marketingBinding;
    delete old.nodes[0].maxChars;
    expect(canvasDocument.safeParse(old).success).toBe(true);
  });

  it("refuses an unknown binding and a maxChars of 0, 1.5, 5001 or text", () => {
    for (const [key, value] of [["marketingBinding", "field_title"], ["marketingBinding", ""], ["maxChars", 0], ["maxChars", 1.5], ["maxChars", 5001], ["maxChars", "9"]] as const) {
      const d = doc();
      d.nodes[0][key] = value;
      expect(canvasDocument.safeParse(d).success, `${key}=${String(value)}`).toBe(false);
    }
  });

  it("a layer Marketing adds can never carry them", () => {
    const layer = (over: Record<string, unknown>) => ({ ...createText(createDocument()), id: "mine", permission: "protected", text: "Added", ...over });
    const deck = (l: unknown) => ({ version: 1, overrides: { schemaVersion: 2, format: "single", slides: 1, fields: [[]], added: [[l]] } });
    expect(saveInstanceBody.safeParse(deck(layer({}))).success).toBe(true);
    expect(saveInstanceBody.safeParse(deck(layer({ marketingBinding: "field_body" }))).success).toBe(false);
    expect(saveInstanceBody.safeParse(deck(layer({ maxChars: 10 }))).success).toBe(false);
  });

  it("a whole-layer override cannot change, add or remove the binding or the limit; one that keeps them is fine", () => {
    const p = page([{ ...HEAD, max: 30 }]);
    const node = (p.document as { nodes: Array<Record<string, unknown>> }).nodes[0];
    const check = (n: Record<string, unknown>) => validateOverrides({ document: p.document, manifest: p.manifest }, [{ nodeId: "h", node: n } as unknown as OverrideEntry]);
    for (const changed of [{ ...node, x: 9, marketingBinding: "field_body" }, { ...node, x: 9, marketingBinding: null }, { ...node, x: 9, maxChars: 31 }, { ...node, x: 9, maxChars: undefined }]) {
      expect(check(changed), JSON.stringify(changed)).toMatchObject({ ok: false, code: "INVALID_LAYER" });
    }
    expect(check({ ...node, x: 9 }).ok).toBe(true);
  });
});

describe("buildCopyMapping", () => {
  it("maps each field to the layers bound to it; an empty bound field is kept as empty, the limit is the strictest", () => {
    const r = map([page([{ ...HEAD, max: 50 }, { id: "h2", binding: "field_headline", max: 20 }, { id: "x", binding: "field_headline" }, BODY])], copy({ headline: "Hello", body: "" }));
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    const [head, body] = r.mapping.slides[0].fields;
    expect(head).toMatchObject({ field: "headline", value: "Hello", limit: 20 });
    expect(head.layers.map((l) => l.nodeId)).toEqual(["h", "h2", "x"]);
    expect(body).toMatchObject({ field: "body", value: "", limit: null });
    expect(r.mapping.slides[0].fields).toHaveLength(2); // description: empty and unbound, ignored
  });

  it("counts the layers' current text, including what the person already changed", () => {
    const p = page([HEAD]);
    const r = map([{ ...p, overrides: [{ nodeId: "h", text: "Mine" }] }], copy({ headline: "x" }));
    expect(r.ok && r.mapping.slides[0].fields[0].layers[0].currentText).toBe("Mine");
  });

  it("a non-empty field with no bound layer is an error naming it; nothing is inferred from a layer's name or order", () => {
    const p = page([{ id: "headline", text: "Title" }, HEAD]); // a layer NAMED headline with no binding is not bound
    const r = map([p], copy({ headline: "A", body: "B" }));
    expect(problems(r)).toEqual([expect.objectContaining({ code: "FIELD_UNBOUND", slide: 1, field: "body" })]);
  });

  it("a page with no bound layer at all is not configured", () => {
    expect(problems(map([page([{ id: "a" }])], copy({})))).toEqual([expect.objectContaining({ code: "PAGE_NOT_CONFIGURED", slide: 1 })]);
  });

  it("a bound layer that is protected or hidden blocks, naming the layer", () => {
    const protectedOne = problems(map([page([HEAD, { ...BODY, permission: "protected" }])], copy({ headline: "A" })));
    expect(protectedOne).toEqual([expect.objectContaining({ code: "LAYER_NOT_EDITABLE", nodeId: "b", message: expect.stringContaining("Layer b") })]);
    const hiddenOne = problems(map([page([HEAD, { ...DESC, visible: false }])], copy({})));
    expect(hiddenOne).toEqual([expect.objectContaining({ code: "LAYER_NOT_EDITABLE", nodeId: "d", message: expect.stringContaining("hidden") })]);
  });

  it("strict 1:1: a single image uses the first Copywriting slide, a carousel needs as many slides as pages", () => {
    const one = page([HEAD]);
    expect(map([one], copy({ headline: "A" }, { headline: "ignored" })).ok).toBe(true);
    expect(problems(map([one, one], copy({ headline: "A" }), "carousel"))).toEqual([expect.objectContaining({ code: "SLIDE_COUNT_MISMATCH" })]);
    expect(problems(map([one], copy({ headline: "A" }, { headline: "B" }), "carousel"))).toEqual([expect.objectContaining({ code: "SLIDE_COUNT_MISMATCH" })]);
    expect(map([one, one], copy({ headline: "A" }, { headline: "B" }), "carousel").ok).toBe(true);
  });

  it("a page that cannot be read fails closed", () => {
    expect(problems(map([{ document: { nope: true }, manifest: {} }], copy({})))).toEqual([expect.objectContaining({ code: "PAGE_UNREADABLE" })]);
  });
});

describe("checkInstanceSlides", () => {
  const ids = ["a", "b", "c"];
  it("accepts the template's pages in order, with or without baseSlideIds", () => {
    expect(checkInstanceSlides({ slides: 3 }, 3, ids)).toEqual([]);
    expect(checkInstanceSlides({ slides: 3, baseSlideIds: ids }, 3, ids)).toEqual([]);
    expect(checkInstanceSlides({ slides: 1 }, 1, null)).toEqual([]);
  });
  it("refuses an added, removed, repeated, replaced or reordered slide", () => {
    expect(checkInstanceSlides({ slides: 2 }, 3, ids)).toHaveLength(1);
    expect(checkInstanceSlides({ slides: 3, baseSlideIds: ["a", "a", "c"] }, 3, ids)).toHaveLength(1);
    expect(checkInstanceSlides({ slides: 3, baseSlideIds: ["a", "c", "b"] }, 3, ids)).toHaveLength(1);
    expect(checkInstanceSlides({ slides: 3, baseSlideIds: ["a", "b", "z"] }, 3, ids)).toHaveLength(1);
  });
});

describe("planCopyApply and applyCopyEdits", () => {
  const mapping = () => {
    const r = map([page([{ ...HEAD, max: 10 }, { id: "h2", binding: "field_headline" }, BODY])], copy({ headline: "Hello", body: "" }));
    if (!r.ok) throw new Error("mapping");
    return r.mapping;
  };
  const t = (nodeId: string, toText: string, fromText = `orig-${nodeId}`) => ({ slide: 1, nodeId, fromText, toText });
  const codes = (targets: ReturnType<typeof t>[]) => {
    const r = planCopyApply(mapping(), targets);
    return r.ok ? [] : r.problems.map((p) => p.code);
  };

  it("accepts every bound layer once, with the empty field cleared, and returns the edits", () => {
    const r = planCopyApply(mapping(), [t("h", "Hello"), t("h2", "Hello"), t("b", "")]);
    expect(r).toEqual({ ok: true, edits: [{ slide: 1, nodeId: "h", text: "Hello" }, { slide: 1, nodeId: "h2", text: "Hello" }, { slide: 1, nodeId: "b", text: "" }] });
  });

  it("refuses a missing, extra, duplicate or unknown target", () => {
    expect(codes([t("h", "Hello"), t("b", "")])).toEqual(["TARGET_MISSING"]);
    expect(codes([t("h", "Hello"), t("h", "Hello"), t("h2", "Hello"), t("b", "")])).toEqual(["TARGET_DUPLICATE"]);
    expect(codes([t("h", "Hello"), t("h2", "Hello"), t("b", ""), t("zzz", "")])).toEqual(["TARGET_UNKNOWN"]);
    expect(codes([{ ...t("h", "Hello"), slide: 2 }, t("h2", "Hello"), t("b", "")])).toEqual(expect.arrayContaining(["TARGET_UNKNOWN", "TARGET_MISSING"]));
  });

  it("refuses a stale fromText, text over the strictest limit, an empty text for a filled field and text for an empty one", () => {
    expect(codes([t("h", "Hello", "old"), t("h2", "Hello"), t("b", "")])).toEqual(["TARGET_STALE"]);
    expect(codes([t("h", "12345678901"), t("h2", "Hello"), t("b", "")])).toEqual(["TEXT_INVALID"]);
    expect(codes([t("h", "Hello"), t("h2", "12345678901"), t("b", "")])).toEqual(["TEXT_INVALID"]); // the limit of the OTHER layer applies to both
    expect(codes([t("h", ""), t("h2", "Hello"), t("b", "")])).toEqual(["TEXT_INVALID"]);
    expect(codes([t("h", "Hello"), t("h2", "Hello"), t("b", "x")])).toEqual(["TEXT_INVALID"]);
  });

  it("changes only the text of the edited layers and keeps everything else", () => {
    const stored: InstanceOverrides = {
      schemaVersion: 2,
      format: "single",
      slides: 1,
      fields: [[{ nodeId: "keep", text: "K" }, { nodeId: "h", node: { id: "h", type: "text", text: "old", x: 5 } as never }]],
      slideIds: ["s1"],
      added: [[{ id: "mine" } as never]],
    };
    const next = applyCopyEdits(stored, [{ slide: 1, nodeId: "h", text: "New" }, { slide: 1, nodeId: "b", text: "" }]);
    expect(next.fields[0]).toEqual([{ nodeId: "keep", text: "K" }, { nodeId: "h", node: { id: "h", type: "text", text: "New", x: 5 } }, { nodeId: "b", text: "" }]);
    expect(next.added).toBe(stored.added);
    expect(next.slideIds).toEqual(["s1"]);
    expect(stored.fields[0]).toHaveLength(2); // the stored deck itself is not mutated
  });

  it("the result goes through the normal validation: an empty text on a layer that already reads empty is dropped, a protected layer is refused", () => {
    const p = page([{ ...HEAD, text: "" }, { id: "locked", permission: "protected" }]);
    const base: InstanceOverrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[]] };
    const same = validateInstanceOverrides({ document: p.document, manifest: p.manifest }, applyCopyEdits(base, [{ slide: 1, nodeId: "h", text: "" }]));
    expect(same.ok && same.overrides.fields[0]).toEqual([]);
    const bad = validateInstanceOverrides({ document: p.document, manifest: p.manifest }, applyCopyEdits(base, [{ slide: 1, nodeId: "locked", text: "x" }]));
    expect(bad.ok).toBe(false);
  });
});

describe("planPhotoApply / applyPhotoEdits (Keep's photo changes)", () => {
  const pg = () => photoPage();
  const mapOf = (p: CopyPage) => {
    const r = map([p], copy({ headline: "Hi" }));
    if (!r.ok) throw new Error("mapping failed");
    return r.mapping;
  };
  const target = (over: Record<string, unknown> = {}) => ({ slide: 1, nodeId: "ph", fromAssetId: "asset-1", toAssetId: "asset-2", focalPoint: { x: 0.25, y: 0.75 }, fit: "cover" as const, ...over });
  const plan = (targets: unknown[], p: CopyPage = pg(), overrides?: OverrideEntry[]) => planPhotoApply(mapOf(p), [overrides ? { ...p, overrides } : p], targets as never);
  const codes = (r: ReturnType<typeof plan>) => (r.ok ? [] : r.problems.map((x) => x.code));

  it("changes only assetId, fit and focalPoint of the layer: every other property is the layer's own", () => {
    const p = pg();
    const r = plan([target()]);
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    const base = (p.document as { nodes: Array<Record<string, unknown>> }).nodes.find((n) => n.id === "ph")!;
    expect(r.edits).toHaveLength(1);
    const { assetId, fit, focalPoint, ...rest } = r.edits[0].node as Record<string, unknown>;
    const { assetId: _a, fit: _f, focalPoint: _p, ...baseRest } = base;
    expect([assetId, fit, focalPoint]).toEqual(["asset-2", "cover", { x: 0.25, y: 0.75 }]);
    expect(rest).toEqual(baseRest);
  });

  it("contain has no focal point and leaves an absent one absent; a stored focal point is cleared with null", () => {
    const r = plan([target({ fit: "contain", focalPoint: null })]);
    expect(r.ok && r.edits[0].node).not.toHaveProperty("focalPoint");
    const p = pg();
    const own = { ...(p.document as { nodes: Array<Record<string, unknown>> }).nodes.find((n) => n.id === "ph")!, focalPoint: { x: 0.1, y: 0.1 } };
    const cleared = plan([target({ fromAssetId: "asset-1", fit: "contain", focalPoint: null })], p, [{ nodeId: "ph", node: own as never }]);
    expect(cleared.ok && (cleared.edits[0].node as Record<string, unknown>).focalPoint).toBeNull();
  });

  it("starts from the layer as the instance has it now: an assetId entry or a whole-layer entry", () => {
    const p = pg();
    const own = { ...(p.document as { nodes: Array<Record<string, unknown>> }).nodes.find((n) => n.id === "ph")!, assetId: "mine", opacity: 0.5 };
    const viaWhole = plan([target({ fromAssetId: "mine" })], p, [{ nodeId: "ph", node: own as never }]);
    expect(viaWhole.ok && (viaWhole.edits[0].node as Record<string, unknown>).opacity).toBe(0.5); // the person's own opacity is kept
    const viaAsset = plan([target({ fromAssetId: "mine" })], p, [{ nodeId: "ph", assetId: "mine" }]);
    expect(viaAsset.ok).toBe(true);
    expect(codes(plan([target({ fromAssetId: "asset-1" })], p, [{ nodeId: "ph", assetId: "mine" }]))).toEqual(["TARGET_STALE"]);
  });

  it("refuses an unknown, text, repeated, missing or stale target, and a crop that is not cover+focal or contain without one", () => {
    expect(codes(plan([target({ nodeId: "h" })]))).toEqual(["TARGET_UNKNOWN", "TARGET_MISSING"]);
    expect(codes(plan([target({ nodeId: "nope" })]))).toEqual(["TARGET_UNKNOWN", "TARGET_MISSING"]);
    expect(codes(plan([target({ slide: 2 })]))).toEqual(["TARGET_UNKNOWN", "TARGET_MISSING"]);
    expect(codes(plan([target(), target()]))).toEqual(["TARGET_DUPLICATE"]);
    expect(codes(plan([]))).toEqual(["TARGET_MISSING"]);
    expect(codes(plan([target({ fromAssetId: "other" })]))).toEqual(["TARGET_STALE"]);
    expect(codes(plan([target({ focalPoint: null })]))).toEqual(["PHOTO_INVALID"]);
    expect(codes(plan([target({ fit: "contain" })]))).toEqual(["PHOTO_INVALID"]);
  });

  it("a carousel needs every page's Photo layer once", () => {
    const pages = [photoPage(), photoPage({ headline: false })];
    const r = map(pages, copy({ headline: "A" }, {}), "carousel");
    if (!r.ok) throw new Error("mapping failed");
    expect(codes(planPhotoApply(r.mapping, pages, [target()]) as never)).toEqual(["TARGET_MISSING"]);
    const both = planPhotoApply(r.mapping, pages, [target(), target({ slide: 2, toAssetId: "asset-3" })]);
    expect(both.ok && both.edits.map((e) => [e.slide, (e.node as { assetId: string }).assetId])).toEqual([[1, "asset-2"], [2, "asset-3"]]);
  });

  it("applyPhotoEdits puts a whole-layer entry (replacing the layer's own) and leaves the other entries; the result passes the save validation", () => {
    const p = pg();
    const r = plan([target()], p, [{ nodeId: "ph", assetId: "asset-1" }]);
    if (!r.ok) throw new Error("plan failed");
    const stored: InstanceOverrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[{ nodeId: "h", text: "Mine" }, { nodeId: "ph", assetId: "asset-1" }]] };
    const next = applyPhotoEdits(stored, r.edits);
    expect(next.fields[0].map((e) => [e.nodeId, "node" in e ? "node" : "text" in e ? "text" : "assetId"])).toEqual([["h", "text"], ["ph", "node"]]);
    expect(stored.fields[0][1]).toEqual({ nodeId: "ph", assetId: "asset-1" }); // never mutated
    const checked = validateInstanceOverrides({ document: p.document, manifest: p.manifest }, next);
    expect(checked.ok).toBe(true);
  });
});

describe("copyApply schema: photos", () => {
  const photo = { slide: 1, nodeId: "ph", fromAssetId: "a1", toAssetId: "a2", focalPoint: { x: 0.5, y: 0.5 }, fit: "cover" };
  const body = (apply: Record<string, unknown>) => saveInstanceBody.safeParse({ version: 1, overrides: [], copyApply: { postId: "p", copywritingVersion: "v", targets: [{ slide: 1, nodeId: "h", fromText: "a", toText: "b" }], ...apply } });
  it("accepts text only (as before), photos with their version, and photos alone", () => {
    expect(body({}).success).toBe(true);
    expect(body({ photos: [photo], supportingAssetsVersion: "s" }).success).toBe(true);
    expect(body({ targets: [], photos: [{ ...photo, fit: "contain", focalPoint: null }], supportingAssetsVersion: "s" }).success).toBe(true);
  });
  it("refuses photos without the version (and the reverse), no targets at all, and a malformed photo", () => {
    expect(body({ photos: [photo] }).success).toBe(false);
    expect(body({ supportingAssetsVersion: "s" }).success).toBe(false);
    expect(body({ targets: [] }).success).toBe(false);
    for (const bad of [{ fit: "fill" }, { focalPoint: { x: 1.1, y: 0 } }, { focalPoint: { x: -0.1, y: 0 } }, { focalPoint: { x: Number.NaN, y: 0 } }, { focalPoint: { x: 0.5 } }, { focalPoint: undefined }, { toAssetId: "" }, { slide: 0 }, { extra: 1 }]) {
      expect(body({ photos: [{ ...photo, ...bad }], supportingAssetsVersion: "s" }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(body({ photos: [], supportingAssetsVersion: "s" }).success).toBe(false);
    expect(body({ photos: Array(21).fill(photo), supportingAssetsVersion: "s" }).success).toBe(false);
  });
});
