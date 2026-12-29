// Generate Design, the page's own check before it asks the server: can the post's saved Copywriting fill this design? It MIRRORS
// apps/api/src/lib/canvasCopywriting.ts (buildCopyMapping, checkInstanceSlides) and canvasCopyApply.ts (the format rules) so the panel can
// show what is wrong, and what each slide's fields are limited to, BEFORE any AI call. The server stays the authority (it re-checks
// everything); this never writes. A layer is bound ONLY by the designer's explicit `marketingBinding`: never by name, text or order.
import { BINDING_LABELS, COPY_FIELDS, FIELD_BINDINGS, FIELD_LABELS, activeCopySlides, type CopyField, type MarketingBinding, type PostCopywriting } from "./copywriting";

export type PostFormat = "single" | "carousel";

const FORMAT_WORD = { single: "a single image", carousel: "a carousel" } as const;
const quoted = (name: string) => `"${name.slice(0, 60)}"`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Structural, so the engine's documents fit without importing it: only what the check reads. */
export interface MapNode {
  id: string;
  type: string;
  name?: string;
  permission?: string;
  marketingBinding?: string | null;
  maxChars?: number | null;
}
export interface MapPage {
  document: { nodes: readonly MapNode[] };
  manifest: { fields: ReadonlyArray<{ nodeId: string; kind: string }> };
}

/** What the design is made of: the template's pages, the deck's slides and which page each one was cloned from. */
export interface DesignShape {
  format: PostFormat;
  /** The deck's slide count. */
  slides: number;
  baseSlideIds?: readonly string[];
  /** The template's pages in order (a single image, or an old carousel, has one page repeated for every slide). */
  pages: readonly MapPage[];
  /** The template's page ids in order, or null for a single image or a one-document carousel. */
  canonicalIds: readonly string[] | null;
}

export interface MappedLayer {
  nodeId: string;
  name: string;
  maxChars: number | null;
}
export interface MappedFieldView {
  field: CopyField;
  binding: MarketingBinding;
  value: string;
  /** UTF-16 length, as the server counts it. */
  length: number;
  /** The strictest `maxChars` of the field's layers, or null (no limit of the designer's own). */
  limit: number | null;
  over: boolean;
  layers: MappedLayer[];
}
export interface MappedSlideView {
  /** 1-based. */
  slide: number;
  fields: MappedFieldView[];
}
export interface Readiness {
  /** In words a person can act on; empty when the Copywriting can fill the design. */
  problems: string[];
  /** One entry per active slide; empty when there are problems. */
  slides: MappedSlideView[];
}

/** The pages the server maps the Copywriting onto: the template's pages, or the one document once per slide. */
export function pagesOf(instance: { document: MapPage["document"]; manifest: MapPage["manifest"]; slides?: ReadonlyArray<{ id: string; document: MapPage["document"]; manifest: MapPage["manifest"] }> }, deckSlides: number): Pick<DesignShape, "pages" | "canonicalIds"> {
  const clone = instance.slides && instance.slides.length > 0 ? instance.slides : null;
  if (clone) return { pages: clone, canonicalIds: clone.map((s) => s.id) };
  return { pages: Array.from({ length: Math.max(1, deckSlides) }, () => ({ document: instance.document, manifest: instance.manifest })), canonicalIds: null };
}

/** The same rule as the server's checkInstanceSlides: exactly the template's pages, in order. */
function slidesProblem(design: DesignShape): string | null {
  const pageCount = design.canonicalIds ? design.canonicalIds.length : design.slides;
  if (design.slides !== pageCount) {
    return `This design has ${plural(design.slides, "slide", "slides")} but the template has ${plural(pageCount, "page", "pages")}. Add or remove slides so they match, then try again.`;
  }
  if (design.canonicalIds) {
    const bases = design.baseSlideIds ?? design.canonicalIds.slice(0, design.slides);
    if (bases.length !== pageCount || bases.some((id, i) => id !== design.canonicalIds![i])) {
      return "The slides of this design are not the template's pages in order (one was repeated, replaced or moved). Match them to the template, then try again.";
    }
  }
  return null;
}

/**
 * `format` is the POST's persisted format (null: missing or invalid). The Copywriting's active slides are the first only for a single
 * image, all of them for a carousel. Problems are listed all at once (a page's, in slide order), never a guess.
 */
export function copyReadiness(input: { postFormat: PostFormat | null; copywriting: PostCopywriting; design: DesignShape }): Readiness {
  const { postFormat, copywriting, design } = input;
  // The table is drawn from whatever can be paired (slide by slide) even when something stops the Generate, so the person sees the saved
  // counts next to the problems. Without a valid post format the design's own format says which Copywriting slides are shown.
  const copy = activeCopySlides(postFormat ?? design.format, copywriting);
  const pages = design.pages;
  const problems: string[] = [];
  const slides: MappedSlideView[] = [];
  const fail = (...stop: string[]): Readiness => ({ problems: stop, slides });
  pages.slice(0, copy.length).forEach((page, at) => {
    const slide = at + 1;
    const editable = new Set(page.manifest.fields.filter((f) => f.kind === "text").map((f) => f.nodeId));
    const targets = new Map<MarketingBinding, MappedLayer[]>();
    let bound = 0;
    for (const n of page.document.nodes) {
      if (n.type !== "text" || !n.marketingBinding) continue;
      const binding = n.marketingBinding as MarketingBinding;
      if (!(binding in BINDING_LABELS)) continue;
      bound++;
      if (n.permission !== "text" || !editable.has(n.id)) {
        const why = n.permission !== "text" ? "protected" : "hidden";
        problems.push(`Slide ${slide}: the layer ${quoted(n.name ?? "Text")} is bound to ${BINDING_LABELS[binding]} but is ${why}. Ask the design team to ${why === "hidden" ? "show it" : "set its Marketing access to Text"}, or remove its binding.`);
        continue;
      }
      const list = targets.get(binding) ?? [];
      list.push({ nodeId: n.id, name: n.name ?? "Text", maxChars: n.maxChars ?? null });
      targets.set(binding, list);
    }
    if (bound === 0) problems.push(`Slide ${slide}: this template page has no layer bound to Headline, Body or Description. Ask the design team to bind its text layers.`);
    // Every field is listed; one with no usable layer has `layers: []` (the panel says "No layer" beside its saved count).
    const fields: MappedFieldView[] = COPY_FIELDS.map((field) => {
      const binding = FIELD_BINDINGS[field];
      const value = copy[at][field];
      const layers = targets.get(binding) ?? [];
      if (layers.length === 0 && value !== "" && bound > 0) problems.push(`Slide ${slide}: ${FIELD_LABELS[field]} has text but this template page has no layer bound to ${FIELD_LABELS[field]}. Clear the field or ask the design team to bind a layer.`);
      const limits = layers.flatMap((l) => (l.maxChars === null ? [] : [l.maxChars]));
      const limit = limits.length ? Math.min(...limits) : null;
      return { field, binding, value, length: value.length, limit, over: limit !== null && value.length > limit, layers };
    });
    slides.push({ slide, fields });
  });

  // What stops everything comes first and alone (the page problems would only repeat its cause); then the pages', in slide order.
  if (!postFormat) return fail("Choose this post's format (single image or carousel) and save the post, then try again.");
  if (postFormat !== design.format) {
    return fail(`This post is ${FORMAT_WORD[postFormat]} but the design is built from ${FORMAT_WORD[design.format]} template. Change the post's format or start a design from a matching template.`);
  }
  const shape = slidesProblem(design);
  if (shape) return fail(shape);
  if (copy.length !== pages.length) {
    const more = copy.length < pages.length;
    return fail(
      `The Copywriting has ${plural(copy.length, "slide", "slides")} but the design has ${plural(pages.length, "page", "pages")}. ` +
        (more ? `In Edit Content, add Copywriting slides until it has ${pages.length}, then try again.` : `Copywriting slides can't be removed yet: start a design from a template with ${plural(copy.length, "page", "pages")}, or change the post's format.`),
    );
  }
  return { problems, slides };
}

export interface EmptyMappedField {
  /** 1-based. */
  slide: number;
  nodeId: string;
  field: CopyField;
}

/**
 * The bound text layers the design team opened to Marketing that show nothing (or only spaces) right now, slide by slide and field by
 * field (Headline, Body, Description), each layer once. `textOf` is the text a layer shows on a slide, or undefined when it is not
 * there (such a layer is skipped). Photo fields are never listed: a picture has no text to be empty.
 */
export function emptyMappedFields(readiness: Readiness | null | undefined, textOf: (slide: number, nodeId: string) => string | undefined): EmptyMappedField[] {
  const out: EmptyMappedField[] = [];
  const seen = new Set<string>();
  for (const s of readiness?.slides ?? []) {
    for (const f of s.fields) {
      for (const layer of f.layers) {
        const key = `${s.slide}:${layer.nodeId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const shown = textOf(s.slide, layer.nodeId);
        if (shown !== undefined && shown.trim() === "") out.push({ slide: s.slide, nodeId: layer.nodeId, field: f.field });
      }
    }
  }
  return out;
}
