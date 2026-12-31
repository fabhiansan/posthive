// Copywriting per slide of a plan import: one post is several file rows (one per slide) sharing a Post Key.
// Pure, and type-only imports from reviewRows, so the parser and the review run the very same rules.
import { COPYWRITING_FIELD_MAX, COPYWRITING_MAX_SLIDES, isStorableText, type PostFormat } from "../copywriting.js";
import type { ImportFieldError, PlanningExtras } from "./reviewRows.js";

export interface ImportSlide {
  slide: number;
  headline: string;
  body: string;
  description: string;
  sourceRow: number;
}

/** "Single Image", "single image/video" and "Single" are one format; "Carousel" the other. null for anything else. */
export function normalizeContentFormat(raw: string): PostFormat | null {
  const value = raw.trim().toLowerCase().replace(/\s*\/\s*/g, "/").replace(/\s+/g, " ");
  if (value === "single" || value === "single image" || value === "single image/video") return "single";
  if (value === "carousel") return "carousel";
  return null;
}

/** A Slide cell as a positive whole number ("2", "2.0"), or null. */
export function parseSlideNumber(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d{1,6}(?:\.0+)?$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 ? n : null;
}

const COPY_LABEL = { headline: "Headline", body: "Body", description: "Desc" } as const;

const rowsOf = (slides: ImportSlide[]) => slides.map((s) => s.sourceRow).join(", ");

/**
 * What is wrong with a grouped post's format, slides and copy text. `known` holds the errors the parser already
 * raised for the same post: a field with an error there is not reported twice.
 */
export function checkGroupedPost(extras: PlanningExtras, known: ImportFieldError[] = []): ImportFieldError[] {
  // "" is a row with no Post Key: the parser already said so, and it has no post to check
  if (extras.postKey === undefined || extras.postKey === "") return [];
  const errors: ImportFieldError[] = [];
  const has = (field: ImportFieldError["field"]) => known.some((e) => e.field === field);
  const key = `Post Key "${extras.postKey}"`;
  const slides = extras.slides ?? [];

  for (const s of slides) {
    for (const f of ["headline", "body", "description"] as const) {
      const text = s[f];
      if (text.length > COPYWRITING_FIELD_MAX) {
        errors.push({ field: "copywriting", message: `${key}, slide ${s.slide} (row ${s.sourceRow}): ${COPY_LABEL[f]} has ${text.length} characters; the limit is ${COPYWRITING_FIELD_MAX}.` });
      } else if (!isStorableText(text)) {
        errors.push({ field: "copywriting", message: `${key}, slide ${s.slide} (row ${s.sourceRow}): ${COPY_LABEL[f]} contains a character that cannot be stored (a NUL or a broken emoji). Remove it.` });
      }
    }
  }

  if (!extras.contentFormat && !has("contentFormat")) {
    errors.push({ field: "contentFormat", message: `${key}: Content Format is required (Single Image or Carousel).` });
  }
  if (has("slide")) return errors;

  if (slides.length === 0) {
    errors.push({ field: "slide", message: `${key}: no slide was read. Fill the Slide column (1 for a single image).` });
    return errors;
  }

  const seen = new Map<number, ImportSlide>();
  for (const s of slides) {
    const first = seen.get(s.slide);
    if (first) errors.push({ field: "slide", message: `${key}: slide ${s.slide} appears on rows ${first.sourceRow} and ${s.sourceRow}. Each slide must appear once.` });
    else seen.set(s.slide, s);
  }
  if (errors.some((e) => e.field === "slide")) return errors;

  const numbers = slides.map((s) => s.slide);
  const format = extras.contentFormat;
  if (format === "single") {
    if (numbers.length !== 1 || numbers[0] !== 1) {
      errors.push({ field: "slide", message: `${key}: a Single Image post has exactly one row, with Slide 1 (found slide ${numbers.join(", ")} on row ${rowsOf(slides)}). Use Carousel for several slides.` });
    }
  } else if (format === "carousel") {
    if (numbers.length > COPYWRITING_MAX_SLIDES || numbers[numbers.length - 1] > COPYWRITING_MAX_SLIDES) {
      errors.push({ field: "slide", message: `${key}: a Carousel has at most ${COPYWRITING_MAX_SLIDES} slides (found slide ${numbers[numbers.length - 1]} on row ${slides[slides.length - 1].sourceRow}).` });
    } else if (numbers.length < 2) {
      errors.push({ field: "slide", message: `${key}: a Carousel needs 2 to ${COPYWRITING_MAX_SLIDES} slides, found ${numbers.length} (row ${rowsOf(slides)}). Use Single Image for one slide.` });
    } else {
      const missing = numbers.findIndex((n, i) => n !== i + 1);
      if (missing >= 0) errors.push({ field: "slide", message: `${key}: Carousel slides must run 1 to ${numbers.length} with no gap; slide ${missing + 1} is missing (found ${numbers.join(", ")}).` });
    }
  }
  return errors;
}
