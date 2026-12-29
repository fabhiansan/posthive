// Generate Design, the Canvas side: which text layers a post's Copywriting fills, and how a candidate becomes an override.
// Pure: no database, no network. A layer is bound ONLY by the designer's explicit `marketingBinding` on the revision; nothing is ever
// inferred from a layer's name, its text or its order. Every page of the pinned revision is checked against the SAME stored
// manifest Marketing's saves are checked against, so a protected or hidden layer can never be written through here.
import { canvasDocument, manifestSchema, type CanvasNodeJson, type InstanceOverrides, type OverrideEntry } from "./canvas.js";
import {
  BINDING_LABELS,
  COPYWRITING_FIELD_MAX,
  COPY_FIELDS,
  FIELD_BINDINGS,
  PHOTO_BINDING_LABELS,
  activeCopySlides,
  type CopyField,
  type MarketingBinding,
  type PostCopywriting,
  type PostFormat,
} from "./copywriting.js";

export type CopyProblemCode =
  | "SLIDE_COUNT_MISMATCH"
  | "PAGE_UNREADABLE"
  | "PAGE_NOT_CONFIGURED"
  | "LAYER_NOT_EDITABLE"
  | "FIELD_UNBOUND"
  | "INSTANCE_SLIDES_MISMATCH"
  | "TARGET_UNKNOWN"
  | "TARGET_DUPLICATE"
  | "TARGET_MISSING"
  | "TARGET_STALE"
  | "TEXT_INVALID"
  | "PHOTO_INVALID";

/** One thing wrong, in words a person can act on. `slide` is 1-based. */
export interface CopyProblem {
  code: CopyProblemCode;
  message: string;
  slide?: number;
  field?: CopyField;
  nodeId?: string;
}

/** One page of the pinned revision, as the route reads it, with what the instance has already changed on its slide. */
export interface CopyPage {
  document: unknown;
  manifest: unknown;
  overrides?: readonly OverrideEntry[];
}

export interface CopyLayerRef {
  nodeId: string;
  name: string;
  /** The designer's limit for this layer, or null. */
  maxChars: number | null;
  /** The text the layer shows now (the revision's text with the instance's changes). */
  currentText: string;
}
export interface MappedField {
  field: CopyField;
  binding: MarketingBinding;
  /** The saved Copywriting value (may be empty: an empty bound field clears its layers). */
  value: string;
  /** The strictest `maxChars` of its layers, or null: no limit of the designer's own (the 5000 cap still applies). */
  limit: number | null;
  layers: CopyLayerRef[];
}
/** The page's Photo layer: the one image layer the designer bound to `field_photo` (editable and shown), which AI may fill with one of the post's photos. */
export interface MappedPhoto {
  nodeId: string;
  name: string;
}
export interface MappedSlide {
  /** 1-based. */
  slide: number;
  fields: MappedField[];
  /** Present only when the page has a Photo layer. Not a copy target: `planCopyApply` and `applyCopyEdits` never touch it. */
  photo?: MappedPhoto;
}
export interface CopyMapping {
  format: "single" | "carousel";
  slides: MappedSlide[];
}

const FIELD_LABEL: Record<CopyField, string> = { headline: BINDING_LABELS.field_headline, body: BINDING_LABELS.field_body, description: BINDING_LABELS.field_desc };
const label = (name: string) => `"${name.slice(0, 60)}"`;

/** `format` is the POST's format (already checked equal to the design's by the caller): it decides which saved slides are active. */
export function buildCopyMapping(input: { format: PostFormat; copywriting: PostCopywriting; pages: readonly CopyPage[] }): { ok: true; mapping: CopyMapping } | { ok: false; problems: CopyProblem[] } {
  const copy = activeCopySlides(input.format, input.copywriting.slides);
  if (copy.length !== input.pages.length) {
    return {
      ok: false,
      problems: [
        {
          code: "SLIDE_COUNT_MISMATCH",
          message: `The Copywriting has ${copy.length} slide${copy.length === 1 ? "" : "s"} but the design has ${input.pages.length} page${input.pages.length === 1 ? "" : "s"}. Make them the same number, then try again.`,
        },
      ],
    };
  }

  const problems: CopyProblem[] = [];
  const slides: MappedSlide[] = [];
  input.pages.forEach((page, at) => {
    const slide = at + 1;
    const doc = canvasDocument.safeParse(page.document);
    const manifest = manifestSchema.safeParse(page.manifest);
    if (!doc.success || !manifest.success) {
      problems.push({ code: "PAGE_UNREADABLE", slide, message: `Slide ${slide}: the template page cannot be read. Ask the design team to publish it again.` });
      return;
    }
    const editable = new Set(manifest.data.fields.filter((f) => f.kind === "text").map((f) => f.nodeId));
    const photoEditable = new Set(manifest.data.fields.filter((f) => f.kind === "image").map((f) => f.nodeId));
    const changed = new Map((page.overrides ?? []).map((o) => [o.nodeId, o]));
    const targets = new Map<MarketingBinding, CopyLayerRef[]>();
    let bound = 0;
    let photo: MappedPhoto | undefined;
    for (const n of doc.data.nodes) {
      if (n.type === "image" && n.marketingBinding === "field_photo") {
        bound++;
        // Same rule as a text layer: it must be opened to Marketing as an image AND shown (in the manifest). The schema allows one per page.
        if (n.permission !== "image" || !photoEditable.has(n.id)) {
          const why = n.permission !== "image" ? "protected" : "hidden";
          problems.push({
            code: "LAYER_NOT_EDITABLE",
            slide,
            nodeId: n.id,
            message: `Slide ${slide}: the layer ${label(n.name)} is bound to ${PHOTO_BINDING_LABELS.field_photo} but is ${why}. Ask the design team to ${why === "hidden" ? "show it" : "set its Marketing access to Image"}, or remove its binding.`,
          });
        } else photo = { nodeId: n.id, name: n.name };
        continue;
      }
      if (n.type !== "text" || !n.marketingBinding) continue;
      bound++;
      if (n.permission !== "text" || !editable.has(n.id)) {
        // In the manifest only when it is editable AND shown: so "not there" is either protected or hidden.
        const why = n.permission !== "text" ? "protected" : "hidden";
        problems.push({
          code: "LAYER_NOT_EDITABLE",
          slide,
          nodeId: n.id,
          message: `Slide ${slide}: the layer ${label(n.name)} is bound to ${BINDING_LABELS[n.marketingBinding]} but is ${why}. Ask the design team to ${why === "hidden" ? "show it" : "set its Marketing access to Text"}, or remove its binding.`,
        });
        continue;
      }
      const entry = changed.get(n.id);
      const currentText = entry && "text" in entry ? entry.text : entry && "node" in entry && entry.node.type === "text" ? entry.node.text : n.text;
      const list = targets.get(n.marketingBinding) ?? [];
      list.push({ nodeId: n.id, name: n.name, maxChars: n.maxChars ?? null, currentText });
      targets.set(n.marketingBinding, list);
    }
    if (bound === 0) {
      problems.push({ code: "PAGE_NOT_CONFIGURED", slide, message: `Slide ${slide}: this template page has no layer bound to Headline, Body or Description. Ask the design team to bind its text layers.` });
      return;
    }
    const fields: MappedField[] = [];
    for (const field of COPY_FIELDS) {
      const binding = FIELD_BINDINGS[field];
      const value = copy[at][field];
      const layers = targets.get(binding) ?? [];
      if (layers.length === 0) {
        if (value !== "") problems.push({ code: "FIELD_UNBOUND", slide, field, message: `Slide ${slide}: ${FIELD_LABEL[field]} has text but this template page has no layer bound to ${FIELD_LABEL[field]}. Clear the field or ask the design team to bind a layer.` });
        continue; // an empty field with no layer to fill is simply ignored
      }
      const limits = layers.flatMap((l) => (l.maxChars === null ? [] : [l.maxChars]));
      fields.push({ field, binding, value, limit: limits.length ? Math.min(...limits) : null, layers });
    }
    slides.push({ slide, fields, ...(photo ? { photo } : {}) });
  });
  return problems.length ? { ok: false, problems } : { ok: true, mapping: { format: input.format, slides } };
}

/**
 * The instance must have exactly the template's pages, in order: no slide added, removed, repeated or cloned from another page.
 * `canonicalSlideIds` is the revision's deck order (null for a single image or a legacy one-document carousel, where every slide clones the one document).
 */
export function checkInstanceSlides(overrides: Pick<InstanceOverrides, "slides" | "baseSlideIds">, pageCount: number, canonicalSlideIds: readonly string[] | null): CopyProblem[] {
  const wrong = (message: string): CopyProblem[] => [{ code: "INSTANCE_SLIDES_MISMATCH", message }];
  if (overrides.slides !== pageCount) {
    return wrong(`This design has ${overrides.slides} slide${overrides.slides === 1 ? "" : "s"} but the template has ${pageCount} page${pageCount === 1 ? "" : "s"}. Add or remove slides so they match, then try again.`);
  }
  if (canonicalSlideIds) {
    const bases = overrides.baseSlideIds ?? canonicalSlideIds.slice(0, overrides.slides);
    if (bases.length !== pageCount || bases.some((id, i) => id !== canonicalSlideIds[i])) {
      return wrong("The slides of this design are not the template's pages in order (one was repeated, replaced or moved). Match them to the template, then try again.");
    }
  }
  return [];
}

export interface CopyTarget {
  slide: number;
  nodeId: string;
  fromText: string;
  toText: string;
}
export interface CopyEdit {
  slide: number;
  nodeId: string;
  text: string;
}

/**
 * Checks a client's list of text changes against the mapping and returns the edits to make. It must name EVERY bound layer exactly
 * once (none missing, none extra, none twice); each `fromText` must be what the layer shows now; an empty field needs "" and a
 * filled one needs text of at most the layer's strictest limit (and 5000). Nothing else can be written through here.
 */
export function planCopyApply(mapping: CopyMapping, targets: readonly CopyTarget[]): { ok: true; edits: CopyEdit[] } | { ok: false; problems: CopyProblem[] } {
  const problems: CopyProblem[] = [];
  const expected = new Map<string, { slide: number; field: MappedField; layer: CopyLayerRef }>();
  for (const s of mapping.slides) for (const field of s.fields) for (const layer of field.layers) expected.set(`${s.slide}:${layer.nodeId}`, { slide: s.slide, field, layer });

  const seen = new Set<string>();
  const edits: CopyEdit[] = [];
  for (const t of targets) {
    const key = `${t.slide}:${t.nodeId}`;
    const want = expected.get(key);
    if (!want) {
      problems.push({ code: "TARGET_UNKNOWN", slide: t.slide, nodeId: t.nodeId, message: `Slide ${t.slide}: a layer in this request is not one of the design's bound text layers.` });
      continue;
    }
    if (seen.has(key)) {
      problems.push({ code: "TARGET_DUPLICATE", slide: t.slide, nodeId: t.nodeId, message: `Slide ${t.slide}: the layer ${label(want.layer.name)} is in the request twice.` });
      continue;
    }
    seen.add(key);
    if (t.fromText !== want.layer.currentText) {
      problems.push({ code: "TARGET_STALE", slide: t.slide, nodeId: t.nodeId, message: `Slide ${t.slide}: the layer ${label(want.layer.name)} changed since the candidate was made. Generate again.` });
      continue;
    }
    const { field, layer } = want;
    const max = Math.min(COPYWRITING_FIELD_MAX, field.limit ?? COPYWRITING_FIELD_MAX);
    if (field.value === "" ? t.toText !== "" : t.toText === "" || t.toText.length > max) {
      problems.push({
        code: "TEXT_INVALID",
        slide: t.slide,
        field: field.field,
        nodeId: t.nodeId,
        message: field.value === "" ? `Slide ${t.slide}: ${FIELD_LABEL[field.field]} is empty, so ${label(layer.name)} must be cleared.` : `Slide ${t.slide}: the text for ${label(layer.name)} must be 1 to ${max} characters.`,
      });
      continue;
    }
    edits.push({ slide: t.slide, nodeId: t.nodeId, text: t.toText });
  }
  for (const [key, want] of expected) {
    if (!seen.has(key)) problems.push({ code: "TARGET_MISSING", slide: want.slide, nodeId: want.layer.nodeId, message: `Slide ${want.slide}: the layer ${label(want.layer.name)} is missing from the request.` });
  }
  return problems.length ? { ok: false, problems } : { ok: true, edits };
}

/**
 * The stored overrides with only the text of the edited layers changed: a plain `{nodeId, text}` entry, or the text of a whole-layer
 * entry the person already has. Everything else (other entries, added layers, slide ids, bases, format) is kept as it is. The result is
 * not normalized: the caller runs it through the same validation as any save, which drops an entry equal to the revision.
 */
export function applyCopyEdits(overrides: InstanceOverrides, edits: readonly CopyEdit[]): InstanceOverrides {
  const fields = overrides.fields.map((list) => [...list]);
  for (const e of edits) {
    const list = fields[e.slide - 1];
    const at = list.findIndex((o) => o.nodeId === e.nodeId);
    const current = at >= 0 ? list[at] : undefined;
    const next: OverrideEntry = current && "node" in current && current.node.type === "text" ? { nodeId: e.nodeId, node: { ...current.node, text: e.text } } : { nodeId: e.nodeId, text: e.text };
    if (at >= 0) list[at] = next;
    else list.push(next);
  }
  return { ...overrides, fields };
}

export interface PhotoTarget {
  slide: number;
  nodeId: string;
  fromAssetId: string;
  toAssetId: string;
  focalPoint: { x: number; y: number } | null;
  fit: "cover" | "contain";
}
/** The Photo layer as it must be after Keep: the whole layer, from what it is now, with only `assetId`, `fit` and `focalPoint` changed. */
export interface PhotoEdit {
  slide: number;
  nodeId: string;
  node: CanvasNodeJson;
}

/** The image layer as the page shows it now (the revision's layer with the instance's change), or null when it is not an image layer of the page. */
function imageNow(page: CopyPage, nodeId: string): Record<string, unknown> | null {
  const nodes = (page.document as { nodes?: unknown } | null)?.nodes;
  const base = Array.isArray(nodes) ? (nodes.find((n) => typeof n === "object" && n !== null && (n as { id?: unknown }).id === nodeId) as Record<string, unknown> | undefined) : undefined;
  if (!base || base.type !== "image") return null;
  const entry = page.overrides?.find((o) => o.nodeId === nodeId);
  if (entry && "assetId" in entry) return { ...base, assetId: entry.assetId };
  if (entry && "node" in entry && entry.node.type === "image") return entry.node as Record<string, unknown>;
  return base;
}

/**
 * Checks a client's photo changes against the mapping and returns the edits to make. Like the text: it must name EVERY mapped Photo
 * layer exactly once (none missing, none extra, none twice), and each `fromAssetId` must be the image the layer shows now. The crop is
 * the candidate's: `cover` needs a focal point (0..1), `contain` has none. The asset's workspace is checked by the caller (a query).
 */
export function planPhotoApply(mapping: CopyMapping, pages: readonly CopyPage[], targets: readonly PhotoTarget[]): { ok: true; edits: PhotoEdit[] } | { ok: false; problems: CopyProblem[] } {
  const problems: CopyProblem[] = [];
  const expected = new Map<string, { slide: number; photo: MappedPhoto }>();
  for (const s of mapping.slides) if (s.photo) expected.set(`${s.slide}:${s.photo.nodeId}`, { slide: s.slide, photo: s.photo });

  const seen = new Set<string>();
  const edits: PhotoEdit[] = [];
  for (const t of targets) {
    const key = `${t.slide}:${t.nodeId}`;
    const want = expected.get(key);
    const now = want ? imageNow(pages[t.slide - 1], t.nodeId) : null;
    if (!want || !now) {
      problems.push({ code: "TARGET_UNKNOWN", slide: t.slide, nodeId: t.nodeId, message: `Slide ${t.slide}: a layer in this request is not one of the design's Photo layers.` });
      continue;
    }
    if (seen.has(key)) {
      problems.push({ code: "TARGET_DUPLICATE", slide: t.slide, nodeId: t.nodeId, message: `Slide ${t.slide}: the Photo layer ${label(want.photo.name)} is in the request twice.` });
      continue;
    }
    seen.add(key);
    if (t.fromAssetId !== now.assetId) {
      problems.push({ code: "TARGET_STALE", slide: t.slide, nodeId: t.nodeId, message: `Slide ${t.slide}: the photo of ${label(want.photo.name)} changed since the candidate was made. Generate again.` });
      continue;
    }
    if ((t.fit === "cover") !== (t.focalPoint !== null)) {
      problems.push({ code: "PHOTO_INVALID", slide: t.slide, nodeId: t.nodeId, message: `Slide ${t.slide}: a photo is cropped to fill (cover) only around a focal point, and fits whole (contain) without one.` });
      continue;
    }
    const next: Record<string, unknown> = { ...now, assetId: t.toAssetId, fit: t.fit };
    // null and absent are the same to the engine: keep the layer's own spelling unless a focal point is set or must be cleared.
    if (t.focalPoint !== null) next.focalPoint = { x: t.focalPoint.x, y: t.focalPoint.y };
    else if (now.focalPoint != null) next.focalPoint = null;
    edits.push({ slide: t.slide, nodeId: t.nodeId, node: next as CanvasNodeJson });
  }
  for (const [key, want] of expected) {
    if (!seen.has(key)) problems.push({ code: "TARGET_MISSING", slide: want.slide, nodeId: want.photo.nodeId, message: `Slide ${want.slide}: the Photo layer ${label(want.photo.name)} is missing from the request.` });
  }
  return problems.length ? { ok: false, problems } : { ok: true, edits };
}

/** The overrides with each edited Photo layer as a whole-layer entry (replacing the layer's own entry, if any). Nothing else changes; the caller validates the result. */
export function applyPhotoEdits(overrides: InstanceOverrides, edits: readonly PhotoEdit[]): InstanceOverrides {
  const fields = overrides.fields.map((list) => [...list]);
  for (const e of edits) {
    const list = fields[e.slide - 1];
    const at = list.findIndex((o) => o.nodeId === e.nodeId);
    const next: OverrideEntry = { nodeId: e.nodeId, node: e.node };
    if (at >= 0) list[at] = next;
    else list.push(next);
  }
  return { ...overrides, fields };
}
