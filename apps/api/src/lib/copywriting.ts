// A post's structured Copywriting (Generate Design): the text Marketing wants ON the design, one entry per slide.
// Stored in the post's content JSON under `copywriting`. The legacy `designCopy` (a link or a note) is a different thing and is
// never parsed into this: it stays as it is. Pure: no database, no network.
import { createHash } from "node:crypto";
import { z } from "zod";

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

/** The binding codes a designer gives a text layer. MIRRORS apps/canvas/src/document.ts (canvas.test.ts compares the two). */
export const MARKETING_BINDINGS = ["field_headline", "field_body", "field_desc"] as const;
export type MarketingBinding = (typeof MARKETING_BINDINGS)[number];

/** The one binding a designer gives an image layer (at most one per page). MIRRORS PHOTO_BINDINGS in apps/canvas/src/document.ts. */
export const PHOTO_BINDINGS = ["field_photo"] as const;
export type PhotoBinding = (typeof PHOTO_BINDINGS)[number];
export const PHOTO_BINDING_LABELS: Record<PhotoBinding, string> = { field_photo: "Photo" };

export const FIELD_BINDINGS: Record<CopyField, MarketingBinding> = { headline: "field_headline", body: "field_body", description: "field_desc" };
export const BINDING_LABELS: Record<MarketingBinding, string> = { field_headline: "Headline", field_body: "Body", field_desc: "Description" };

// Empty text is allowed and nothing is trimmed: the person's text is kept exactly. Only what the database cannot store is refused.
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** False for NUL and lone surrogates: text the database refuses. Used by the schema and by everything the AI hands back. */
export const isStorableText = (s: string): boolean => !UNSTORABLE.test(s);
const field = z.string().max(COPYWRITING_FIELD_MAX).refine(isStorableText, "Contains a character that cannot be stored.");

export type PostFormat = "single" | "carousel";
/** The post's persisted `content.format`, or null when it is missing or anything else: callers fail closed, never default. */
export const readPostFormat = (raw: unknown): PostFormat | null => (raw === "single" || raw === "carousel" ? raw : null);
/** The slides a post of this format really uses: a single image only its first, a carousel all of them. The rest stay saved but inactive. */
export const activeCopySlides = (format: PostFormat, slides: readonly CopywritingSlide[]): CopywritingSlide[] => (format === "single" ? slides.slice(0, 1) : [...slides]);
const slide = z.object({ headline: field, body: field, description: field }).strict();

/** The strict shape of `content.copywriting`: version 1, 1 to 20 slides, each field up to 5000 characters (empty allowed). */
export const postCopywritingSchema = z.object({ version: z.literal(1), slides: z.array(slide).min(1).max(COPYWRITING_MAX_SLIDES) }).strict();

const emptySlide = (): CopywritingSlide => ({ headline: "", body: "", description: "" });
export const emptyCopywriting = (): PostCopywriting => ({ version: 1, slides: [emptySlide()] });

/**
 * What is stored, or a refusal. `undefined`/`null` (a post that never had Copywriting) is the one empty slide; anything stored that
 * is not exactly the schema is an error, so a damaged value is never guessed at (Generate and Apply fail closed on it).
 */
export function parseStoredCopywriting(raw: unknown): { ok: true; copywriting: PostCopywriting } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, copywriting: emptyCopywriting() };
  const parsed = postCopywritingSchema.safeParse(raw);
  return parsed.success ? { ok: true, copywriting: parsed.data } : { ok: false, error: "This post's saved Copywriting is damaged. Open the post and save its Copywriting again." };
}

/** For display and for read-only views (the design team's task): a missing or damaged value reads as one empty slide. Never throws. */
export function normalizeCopywriting(raw: unknown): PostCopywriting {
  const read = parseStoredCopywriting(raw);
  return read.ok ? read.copywriting : emptyCopywriting();
}

/** SHA-256 of the canonical JSON `{version, slides}` (fixed key order). A post with none has a fixed default, so the version of "nothing saved" is stable. */
export function copywritingVersion(copywriting: PostCopywriting | null | undefined): string {
  const c = copywriting ?? emptyCopywriting();
  const canonical = { version: 1, slides: c.slides.map((s) => ({ headline: s.headline, body: s.body, description: s.description })) };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
