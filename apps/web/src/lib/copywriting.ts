// A post's structured Copywriting (Generate Design), as the Edit Content page and the Studio read it. MIRRORS the API's
// apps/api/src/lib/copywriting.ts (limits, field names, binding codes). The legacy `designCopy` (a link or a note) is a different
// thing and is never read into this. Pure: no network.
export const COPYWRITING_MAX_SLIDES = 20;
export const COPYWRITING_FIELD_MAX = 5000;
export const DESIGN_DIRECTION_MAX = 500;

export interface CopywritingSlide {
  headline: string;
  body: string;
  description: string;
}
export interface PostCopywriting {
  version: 1;
  slides: CopywritingSlide[];
}

export const COPY_FIELDS = ["headline", "body", "description"] as const;
export type CopyField = (typeof COPY_FIELDS)[number];

/** The binding codes a designer gives a text layer (apps/canvas MARKETING_BINDINGS). */
export const MARKETING_BINDINGS = ["field_headline", "field_body", "field_desc"] as const;
export type MarketingBinding = (typeof MARKETING_BINDINGS)[number];
/** The one binding a designer gives an image layer (apps/canvas PHOTO_BINDINGS). */
export const PHOTO_BINDINGS = ["field_photo"] as const;
export type PhotoBinding = (typeof PHOTO_BINDINGS)[number];
export const PHOTO_BINDING_LABELS: Record<PhotoBinding, string> = { field_photo: "Photo" };

export const FIELD_BINDINGS: Record<CopyField, MarketingBinding> = { headline: "field_headline", body: "field_body", description: "field_desc" };
export const BINDING_LABELS: Record<MarketingBinding, string> = { field_headline: "Headline", field_body: "Body", field_desc: "Description" };
export const FIELD_LABELS: Record<CopyField, string> = { headline: "Headline", body: "Body", description: "Description" };

const emptySlide = (): CopywritingSlide => ({ headline: "", body: "", description: "" });
export const emptyCopywriting = (): PostCopywriting => ({ version: 1, slides: [emptySlide()] });
/** The shared empty value: never mutated (every update makes a new object). */
export const EMPTY_COPYWRITING: PostCopywriting = emptyCopywriting();

const isText = (v: unknown): v is string => typeof v === "string" && v.length <= COPYWRITING_FIELD_MAX;

/**
 * What is stored, or one empty slide when it is absent or damaged (the page never throws on it). A valid value is returned exactly:
 * nothing is trimmed. `damaged` tells the caller the stored value was not the strict shape (a save then replaces it whole).
 */
export function readCopywriting(raw: unknown): { copywriting: PostCopywriting; damaged: boolean } {
  if (raw === undefined || raw === null) return { copywriting: emptyCopywriting(), damaged: false };
  const c = raw as { version?: unknown; slides?: unknown };
  const ok =
    typeof raw === "object" &&
    c.version === 1 &&
    Array.isArray(c.slides) &&
    c.slides.length >= 1 &&
    c.slides.length <= COPYWRITING_MAX_SLIDES &&
    c.slides.every((s) => s && typeof s === "object" && isText((s as CopywritingSlide).headline) && isText((s as CopywritingSlide).body) && isText((s as CopywritingSlide).description));
  if (!ok) return { copywriting: emptyCopywriting(), damaged: true };
  return { copywriting: { version: 1, slides: (c.slides as CopywritingSlide[]).map((s) => ({ headline: s.headline, body: s.body, description: s.description })) }, damaged: false };
}

/** The stored content's Copywriting for display: absent or malformed is one empty slide. */
export const readCopywritingFromContent = (content: { copywriting?: unknown } | null | undefined): PostCopywriting => readCopywriting(content?.copywriting).copywriting;

export function sameCopywriting(a: PostCopywriting, b: PostCopywriting): boolean {
  return a.slides.length === b.slides.length && a.slides.every((s, i) => s.headline === b.slides[i].headline && s.body === b.slides[i].body && s.description === b.slides[i].description);
}

/** A single image uses the first slide; a carousel uses all of them (the API's activeCopySlides). */
export const activeCopySlides = (format: "single" | "carousel", copywriting: PostCopywriting): CopywritingSlide[] => (format === "single" ? copywriting.slides.slice(0, 1) : copywriting.slides);

/** One field of one slide changed; every other slide and field is the same object. */
export function withCopyField(copywriting: PostCopywriting, slide: number, field: CopyField, value: string): PostCopywriting {
  return { ...copywriting, slides: copywriting.slides.map((s, i) => (i === slide ? { ...s, [field]: value } : s)) };
}

/** Appends one empty slide (no change at the 20-slide maximum). */
export function withAddedSlide(copywriting: PostCopywriting): PostCopywriting {
  return copywriting.slides.length >= COPYWRITING_MAX_SLIDES ? copywriting : { ...copywriting, slides: [...copywriting.slides, emptySlide()] };
}
