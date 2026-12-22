// One post from scratch (AI Assistant): the browser only talks to the Posthive API (/one-post). The conversation and the
// uncreated proposal live in the page session; the server owns every rule and persists a draft only when Create draft is clicked.
import { apiFetch } from "@/lib/api";
import type { Category } from "@/lib/contentTypes";
import { errorCode, type ContextTemplate } from "@/lib/planQuarter";

export type OnePostFormat = "single" | "carousel";
export type OnePostField = "title" | "category" | "format" | "caption" | "keyPoints" | "photoSuggestions" | "suggestedTemplateId";
export const ONE_POST_FIELDS: readonly OnePostField[] = ["title", "category", "format", "caption", "keyPoints", "photoSuggestions", "suggestedTemplateId"];

export const ONE_POST_FORMAT_OPTIONS: { value: OnePostFormat; label: string }[] = [
  { value: "single", label: "Single post" },
  { value: "carousel", label: "Carousel" },
];

export interface OnePostAccount {
  id: string;
  platform: string;
  displayName: string;
  avatarUrl?: string | null;
}

export interface OnePostContext {
  canView: boolean;
  canManage: boolean;
  workspace: { id: string; name: string };
  accounts: OnePostAccount[];
  templates: ContextTemplate[];
}

export interface OnePostTemplateSnapshot {
  id: string;
  name: string;
  previewUrl?: string | null;
  format?: string | null;
  platforms?: string[];
  category?: string | null;
}

export interface OnePostProposal {
  title: string;
  pillar: string | null;
  category: Category;
  format: OnePostFormat;
  caption: string;
  keyPoints: string[];
  photoSuggestions: string[];
  suggestedTemplateId: string | null;
  suggestedTemplate: OnePostTemplateSnapshot | null;
}

export interface OnePostProposalInput {
  title: string;
  category: Category;
  format: OnePostFormat;
  caption: string;
  keyPoints: string[];
  photoSuggestions: string[];
  suggestedTemplateId: string | null;
}

export interface OnePostChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface OnePostChatBody {
  messages: OnePostChatMessage[];
  proposal: OnePostProposalInput | null;
  manualFields: OnePostField[];
  accountIds: string[];
}

export interface OnePostChatResponse {
  reply: string;
  status: "need_more_info" | "proposed";
  proposal?: OnePostProposal;
  preserved?: OnePostField[];
}

export interface OnePostDraftBody extends OnePostProposalInput {
  accountIds: string[];
}

export interface OnePostDraftResponse {
  draft: { id: string; editUrl: string };
}

// ── API ─────────────────────────────────────────────────────────────────────

export const getOnePostContext = () => apiFetch<OnePostContext>("/one-post/context");
export const sendOnePostChat = (body: OnePostChatBody) =>
  apiFetch<OnePostChatResponse>("/one-post/chat", { method: "POST", body: JSON.stringify(body) });
export const createOnePostDraft = (body: OnePostDraftBody) =>
  apiFetch<OnePostDraftResponse>("/one-post/drafts", { method: "POST", body: JSON.stringify(body) });

// ── Rules and display helpers (the server checks them again) ────────────────

export const manualFieldLabel = (field: string): string =>
  ({
    title: "Title", category: "Pillar / category", format: "Format", caption: "Caption",
    keyPoints: "Key Points", photoSuggestions: "Photos", suggestedTemplateId: "Suggested template",
  } as Record<string, string>)[field] ?? field;

export function proposalInputOf(p: OnePostProposal): OnePostProposalInput {
  return {
    title: p.title.trim(),
    category: p.category,
    format: p.format,
    caption: p.caption.trim(),
    keyPoints: p.keyPoints.map((k) => k.trim()).filter(Boolean),
    photoSuggestions: p.photoSuggestions.map((s) => s.trim()).filter(Boolean),
    suggestedTemplateId: p.suggestedTemplateId,
  };
}

/** The distinct platforms of the selected accounts. */
export function platformsForAccounts(accounts: readonly OnePostAccount[], accountIds: readonly string[]): string[] {
  const selected = new Set(accountIds);
  return [...new Set(accounts.filter((a) => selected.has(a.id)).map((a) => a.platform))];
}

/** Templates that fit the category, the format and EVERY selected account's platform (any before one is selected). */
export function compatibleOnePostTemplates(
  templates: readonly ContextTemplate[],
  platforms: readonly string[],
  category: string,
  format: string,
): ContextTemplate[] {
  if (!category || !format) return [];
  const wanted = [...new Set(platforms)];
  return templates.filter((t) => t.category === category && t.format === format && wanted.every((p) => t.platforms.includes(p)));
}

const snapshotOf = (t: ContextTemplate): OnePostTemplateSnapshot => ({
  id: t.id,
  name: t.name,
  previewUrl: t.previewUrl ?? null,
  format: t.format,
  platforms: t.platforms,
  category: t.category,
});

/**
 * The template field after a person's edit or an account change: a manually chosen template (or No template) stays when it
 * still fits; otherwise the first compatible template is suggested, or no template (Path B) when none fits.
 */
export function chooseTemplate(
  templates: readonly ContextTemplate[],
  platforms: readonly string[],
  category: string,
  format: string,
  preferredId: string | null,
  manual: boolean,
): { suggestedTemplateId: string | null; suggestedTemplate: OnePostTemplateSnapshot | null } {
  const compatible = compatibleOnePostTemplates(templates, platforms, category, format);
  const matched = preferredId ? compatible.find((t) => t.id === preferredId) ?? null : null;
  const chosen = manual ? matched : matched ?? compatible[0] ?? null;
  return { suggestedTemplateId: chosen?.id ?? null, suggestedTemplate: chosen ? snapshotOf(chosen) : null };
}

// ── Errors ──────────────────────────────────────────────────────────────────

const MESSAGES: Record<string, string> = {
  AI_DISABLED: "AI drafting is switched off for now.",
  AI_NOT_CONFIGURED: "AI drafting isn't set up yet. Ask an admin to finish the setup.",
  AI_TIMEOUT: "The AI service didn't respond in time. Try again in a moment.",
  AI_RATE_LIMITED: "You've sent a lot of requests. Wait a moment, then try again.",
  AI_PROVIDER_UNAVAILABLE: "The AI service isn't available right now. Try again in a few minutes.",
  AI_INVALID_RESPONSE: "The AI service sent back something we couldn't use. Try again.",
  AI_EMPTY_RESULT: "The AI service didn't return a usable answer. Try again or reword your request.",
  AI_GENERATION_FAILED: "Something went wrong while the AI was working. Try again.",
  ACCOUNT_NOT_ALLOWED: "You can't post to one of these accounts.",
  TEMPLATE_UNAVAILABLE: "The suggested template is no longer available for these accounts. Choose another template or none.",
  INVALID_ACCOUNTS: "One or more selected accounts are not available in this workspace.",
  FORBIDDEN: "One post from scratch is managed by Marketing in Team Mode.",
};
const GENERIC = "Something went wrong. Try again.";

/** A short sentence safe to show for any failure: never a stack, a status line or a provider's words. */
export function onePostErrorMessage(err: unknown, fallback = GENERIC): string {
  const e = err as { status?: unknown; data?: { error?: unknown } } | null;
  const code = errorCode(err);
  if (code && MESSAGES[code]) return MESSAGES[code];
  const status = typeof e?.status === "number" ? e.status : null;
  if (status === null) return "Couldn't reach the server. Check your connection and try again.";
  if (status === 401) return "Your session has ended. Sign in again to continue.";
  if (status === 403) return MESSAGES.FORBIDDEN;
  if (status === 429) return MESSAGES.AI_RATE_LIMITED;
  // An unknown code: the server's own sentence when it is a short one, else the fallback.
  const safe = e?.data?.error;
  return typeof safe === "string" && safe.trim() && safe.length <= 200 ? safe.trim() : fallback;
}
