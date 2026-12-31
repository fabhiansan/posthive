// One post from scratch: the pure rules shared by the AI parser, the service and the client contract. No database here.
// Categories and pillars follow lib/contentTypes.ts. A template is only ever suggested when it matches the category, the
// format and every selected account's platform.
import { z } from "zod";
import { CATEGORIES } from "../contentTypes.js";
import { postCopywritingSchema } from "../copywriting.js";
import type { ContextTemplate } from "../planQuarter/core.js";

export const ONE_POST_FORMATS = ["single", "carousel"] as const;
export type OnePostFormat = (typeof ONE_POST_FORMATS)[number];

/** The fields of a proposal a person may edit, and an AI revision must not overwrite by hand. */
export const ONE_POST_FIELDS = ["title", "category", "format", "caption", "keyPoints", "photoSuggestions", "copywriting", "suggestedTemplateId"] as const;
export type OnePostField = (typeof ONE_POST_FIELDS)[number];

export const TITLE_MAX = 200;
export const CAPTION_MAX = 5000;
export const LIST_ITEM_MAX = 500;
export const LIST_MAX = 20;
export const ID_MAX = 64;

const listOfText = z.array(z.string().trim().min(1).max(LIST_ITEM_MAX)).max(LIST_MAX);
const templateId = z.string().trim().min(1).max(ID_MAX);

export const onePostProposalInputSchema = z
  .object({
    title: z.string().trim().min(1).max(TITLE_MAX),
    category: z.enum(CATEGORIES),
    format: z.enum(ONE_POST_FORMATS),
    caption: z.string().trim().min(1).max(CAPTION_MAX),
    keyPoints: listOfText,
    photoSuggestions: listOfText,
    // Valid shape only (empty fields are the person's to fill); the slide count for the format is fitted by the service.
    copywriting: postCopywritingSchema,
    suggestedTemplateId: templateId.nullable().optional().default(null),
  });
export type OnePostProposalInput = z.infer<typeof onePostProposalInputSchema>;

export const onePostChatSchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(4000) }))
    .min(1)
    .max(40),
  proposal: onePostProposalInputSchema.nullish(),
  manualFields: z.array(z.enum(ONE_POST_FIELDS)).max(ONE_POST_FIELDS.length).default([]),
  accountIds: z.array(z.string().trim().min(1).max(ID_MAX)).max(50).default([]),
});
export type OnePostChatInput = z.infer<typeof onePostChatSchema>;

export const onePostDraftBodySchema = z.object({
  title: z.string().trim().min(1).max(TITLE_MAX),
  category: z.enum(CATEGORIES),
  format: z.enum(ONE_POST_FORMATS),
  caption: z.string().trim().min(1).max(CAPTION_MAX),
  keyPoints: listOfText.default([]),
  photoSuggestions: listOfText.default([]),
  copywriting: postCopywritingSchema,
  suggestedTemplateId: templateId.nullable().optional().default(null),
  accountIds: z.array(z.string().trim().min(1).max(ID_MAX)).min(1).max(50),
});
export type OnePostDraftBody = z.infer<typeof onePostDraftBodySchema>;

export interface OnePostFailure {
  status: number;
  body: Record<string, unknown>;
}
export const refusal = (status: number, code: string, error: string): OnePostFailure => ({ status, body: { error, code } });

export interface TemplateSnapshot {
  id: string;
  name: string;
  previewUrl: string | null;
  format: string | null;
  platforms: string[];
  category: string | null;
}

export const snapshotTemplate = (t: ContextTemplate): TemplateSnapshot => ({
  id: t.id,
  name: t.name,
  previewUrl: t.previewUrl ?? null,
  format: t.format,
  platforms: t.platforms,
  category: t.category,
});

/** Templates the person may use, for this category and format, on EVERY selected account's platform (any before one is picked). */
export function compatibleTemplates(
  templates: readonly ContextTemplate[],
  platforms: readonly string[],
  category: string,
  format: string,
): ContextTemplate[] {
  const wanted = [...new Set(platforms)];
  return templates.filter((t) => t.category === category && t.format === format && wanted.every((p) => t.platforms.includes(p)));
}
