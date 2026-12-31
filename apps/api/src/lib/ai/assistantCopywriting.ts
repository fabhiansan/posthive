// Copywriting per Slide as the assistants (One Post, Plan the Quarter) produce it: the prompt rules, the strict check of what the model
// returns, and the single/carousel slide count. The stored shape is lib/copywriting.ts's `{ version: 1, slides }`. Pure: no database.
import { z } from "zod";
import { COPYWRITING_FIELD_MAX, COPYWRITING_MAX_SLIDES, isStorableText, type CopywritingSlide, type PostCopywriting, type PostFormat } from "../copywriting.js";
import { AiProviderError } from "./provider.js";

/** Smallest carousel the assistants may write. */
export const CAROUSEL_MIN_SLIDES = 2;

/** The JSON shape to show the model, for the prompt's "reply as" line. */
export const COPYWRITING_JSON_SHAPE = '"copywriting":{"version":1,"slides":[{"headline":"<text>","body":"<text>","description":"<text>"}]}';

/** Prompt lines every assistant that writes Copywriting per Slide shares. `language` names the content language to write in. */
export const copywritingPromptLines = (language: string): string[] => [
  `"copywriting" is the text ON the design, one entry per slide, each with a Headline ("headline"), a Body ("body") and a Description ("description"). Write all three for EVERY slide: none may be empty. Each is at most ${COPYWRITING_FIELD_MAX} characters. Write it in ${language}.`,
  `A "single" post has exactly 1 slide. A "carousel" has ${CAROUSEL_MIN_SLIDES} to ${COPYWRITING_MAX_SLIDES} slides in reading order, each one continuing the story of the one before.`,
];

const text = z.string().trim().min(1).max(COPYWRITING_FIELD_MAX).refine(isStorableText);
/** What a model hands back: version 1 and 1 to 20 slides whose three fields are all non-empty, storable text. */
export const generatedCopywritingSchema = z.object({
  version: z.literal(1),
  slides: z.array(z.object({ headline: text, body: text, description: text })).min(1).max(COPYWRITING_MAX_SLIDES),
});

/** The slides a post of this format keeps, or null when the count does not fit: single keeps its first slide, a carousel needs 2 to 20. */
export function slidesForFormat<T extends CopywritingSlide>(format: PostFormat, slides: readonly T[]): T[] | null {
  if (format === "single") return slides.length >= 1 ? [slides[0]] : null;
  return slides.length >= CAROUSEL_MIN_SLIDES && slides.length <= COPYWRITING_MAX_SLIDES ? [...slides] : null;
}

/** The canonical `{version:1, slides}` for this format, or null. Used for stored or typed copywriting, whose empty fields are allowed. */
export function fitCopywriting(format: PostFormat, copywriting: PostCopywriting): PostCopywriting | null {
  const slides = slidesForFormat(format, copywriting.slides);
  return slides && { version: 1, slides: slides.map((s) => ({ headline: s.headline, body: s.body, description: s.description })) };
}

/** A model's copywriting, checked and fitted to the post's format; anything else is an invalid response, never cut or filled in. */
export function parseGeneratedCopywriting(raw: unknown, format: PostFormat): PostCopywriting {
  const parsed = generatedCopywritingSchema.safeParse(raw);
  const fitted = parsed.success ? fitCopywriting(format, parsed.data) : null;
  if (!fitted) throw new AiProviderError("invalid_response");
  return fitted;
}
