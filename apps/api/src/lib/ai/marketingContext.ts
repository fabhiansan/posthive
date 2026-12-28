// Marketing-aware AI context (Canvas AI Generate): what the post's "A. Basic Content Information" says, plus an optional text
// selection. Pure: schemas and prompt lines only (whether the context may be used is marketingAccess.ts, never a client flag).
// No provider code lives here: the text and image services only append the lines.
import { z } from "zod";

/** Canvas text layers hold at most this many characters. */
export const SELECTION_TEXT_MAX = 5000;

const str = (max: number) => z.string().max(max);

export const marketingContextSchema = z
  .object({
    instanceId: str(64).min(1),
    postId: str(64).min(1).optional(),
    title: str(200).optional(),
    caption: str(5000).optional(),
    cta: str(500).optional(),
    pillar: str(120).optional(),
    category: str(120).optional(),
    format: z.enum(["single", "carousel"]).optional(),
    platforms: z.array(str(64)).max(20).optional(),
    designCopy: str(500).optional(),
    assetNotes: str(500).optional(),
  })
  .strict();

export type MarketingContext = z.infer<typeof marketingContextSchema>;

/** The selected part of one text layer, as UTF-16 offsets into the layer's full text (what a textarea reports). */
export const selectionSchema = z
  .object({
    layerId: str(64).min(1),
    start: z.number().int().min(0).max(SELECTION_TEXT_MAX),
    end: z.number().int().min(0).max(SELECTION_TEXT_MAX),
    originalText: str(SELECTION_TEXT_MAX),
    selectedText: str(SELECTION_TEXT_MAX),
    beforeText: str(SELECTION_TEXT_MAX),
    afterText: str(SELECTION_TEXT_MAX),
  })
  .strict()
  .refine(
    (s) =>
      s.end > s.start &&
      s.end <= s.originalText.length &&
      s.beforeText === s.originalText.slice(0, s.start) &&
      s.selectedText === s.originalText.slice(s.start, s.end) &&
      s.afterText === s.originalText.slice(s.end),
    { message: "Invalid selection." }, // never echoes a value
  );

export type AiSelection = z.infer<typeof selectionSchema>;

export const MARKETING_FORBIDDEN = {
  error: "AI context from this post isn't available for this design.",
  code: "MARKETING_CONTEXT_FORBIDDEN",
} as const;

const FORMAT_LABEL = { single: "Single image/video", carousel: "Carousel" } as const;

/** The non-empty fields as [label, value] pairs, in prompt order. `tidy` shapes each value (JSON-quote it, or flatten it). */
export function marketingFields(m: MarketingContext, tidy: (v: string) => string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const add = (label: string, raw: string | undefined) => {
    const v = raw?.trim();
    if (v) out.push([label, tidy(v)]);
  };
  add("Post title", m.title);
  add("Post description", m.caption);
  add("Post CTA", m.cta);
  add("Pillar", m.pillar);
  add("Category", m.category);
  add("Format", m.format ? FORMAT_LABEL[m.format] : undefined);
  add("Platforms", m.platforms?.map((p) => p.trim()).filter(Boolean).join(", "));
  add("Design copy / link", m.designCopy);
  add("Asset notes / link", m.assetNotes);
  return out;
}

/** Text prompt lines: each value is one JSON string, so a caption can never pose as another line of the prompt. */
export function marketingTextLines(m: MarketingContext): string[] {
  return marketingFields(m, (v) => JSON.stringify(v)).map(([label, v]) => `${label}: ${v}`);
}

/** The selection as prompt lines (JSON strings: the exact text, newlines and empty edges included). */
export function selectionTextLines(s: AiSelection): string[] {
  return [
    `Selected layer full text: ${JSON.stringify(s.originalText)}`,
    `Selected portion to replace: ${JSON.stringify(s.selectedText)}`,
    `Text before the selected portion: ${JSON.stringify(s.beforeText)}`,
    `Text after the selected portion: ${JSON.stringify(s.afterText)}`,
  ];
}

/**
 * The most characters the post's words add to an image prompt (heading included). The prompt is at most 300 and Cloudflare adds a
 * "Style:" suffix of about 50 to a 2048 limit, so this leaves a wide margin and keeps a long caption from starving the prompt's own meaning.
 */
export const IMAGE_CONTEXT_BUDGET = 600;

/**
 * The explicit prompt first and untouched, then the post's words as supporting background: title, description, CTA, pillar, category,
 * format, platforms. The design-copy and asset-notes fields are links and instructions for people, not for a picture: they stay out
 * (the text prompt keeps them). Only the appended context is ever cut (never the prompt, never half an emoji). No usable context: the
 * prompt exactly as it came.
 */
export function imagePromptWithContext(prompt: string, marketing: MarketingContext | undefined, max = IMAGE_CONTEXT_BUDGET): string {
  if (!marketing) return prompt;
  const fields = marketingFields({ ...marketing, designCopy: undefined, assetNotes: undefined }, (v) => v.replace(/\s+/g, " "));
  if (fields.length === 0) return prompt;
  const head = "\n\nPost context (supporting background only; the description above is the main instruction):\n";
  const room = max - head.length;
  let body = fields.map(([label, v]) => `${label}: ${v}`).join("\n");
  if (body.length > room) {
    const last = body.charCodeAt(room - 1);
    body = body.slice(0, last >= 0xd800 && last <= 0xdbff ? room - 1 : room).trimEnd();
  }
  return body ? prompt + head + body : prompt;
}
