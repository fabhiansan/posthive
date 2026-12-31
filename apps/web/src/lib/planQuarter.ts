import { apiFetch } from "@/lib/api";
import { quarterLabel, quarterSpan } from "@/lib/quarter";
import { keyToDate } from "@/lib/dateKeys";
import { wibDateKey } from "@/lib/datetime";

// Plan the Quarter with AI (AI Assistant): the browser only talks to the Posthive API (/plan-quarter). The server owns the
// plan, the AI calls and every rule; nothing here decides what is allowed, it only shows what the server says.

// ── Types (the shared API contract) ─────────────────────────────────────────

export type FrequencyScope = "all_platforms" | "per_platform";
export type PlanStatus = "collecting" | "confirmed" | "active";
export type ItemFormat = "single" | "carousel";
export type Lifecycle = "planned" | "draft_created" | "draft_creation_failed";

export interface BrandContext {
  brandDescription: string;
  targetAudience: string;
  tone: string;
  keyMessages: string;
}

export interface ContextAccount {
  id: string;
  displayName: string;
  platform: string;
  avatarUrl?: string | null;
}

export interface ContextPlatform {
  platform: string;
  label: string;
  accounts: ContextAccount[];
}

export interface ContextTemplate {
  id: string;
  name: string;
  pillar: string | null;
  category: string | null;
  format: string | null;
  platforms: string[];
  previewUrl?: string | null;
}

/** The language the plan's content (titles, key messages, captions, Copywriting) is written in. The UI and its labels stay English. */
export type ContentLanguage = "en" | "id";
export const CONTENT_LANGUAGE_OPTIONS: { value: ContentLanguage; label: string }[] = [
  { value: "en", label: "English" },
  { value: "id", label: "Bahasa Indonesia" },
];
/** A stored plan from before this setting, or a mock without it, reads as English. */
export const contentLanguageOf = (v: unknown): ContentLanguage => (v === "id" ? "id" : "en");

export interface PlanSettings {
  quarter: string | null;
  platforms: string[];
  accountsByPlatform: Record<string, string[]>;
  postsPerWeek: number | null;
  frequencyScope: FrequencyScope | null;
  objective: string | null;
  contentLanguage: ContentLanguage;
  brandContext: BrandContext;
}

export interface PlanContext {
  canView: boolean;
  canManage: boolean;
  workspace: { id: string; name: string };
  quarter: { current: string; options: string[]; suggested: string | null };
  platforms: ContextPlatform[];
  templates: ContextTemplate[];
  suggestedDefaults: PlanSettings & { quarter: string | null };
  frequency: { min: number; max: number };
}

export interface PlanSummary {
  id: string;
  quarter: string | null;
  status: PlanStatus;
  objective: string | null;
  itemCount: number;
  draftCreatedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PlanMessage {
  id: string;
  role: "assistant" | "user";
  content: string;
  createdAt: string;
  kind?: string;
}

export interface PlanItem {
  id: string;
  plannedDate: string;
  platform: string;
  accountIds: string[];
  pillar: string;
  category: string;
  title: string;
  format: ItemFormat;
  keyMessage: string;
  suggestedTemplateId: string | null;
  suggestedTemplate: { id: string; name: string; previewUrl?: string | null; format?: string | null; platforms?: string[]; category?: string | null } | null;
  lifecycleStatus: Lifecycle;
  draftPostJobId: string | null;
  draftError: { code: string; message: string } | null;
  manualFields: string[];
  orderIndex: number;
  createdAt: string;
  updatedAt: string;
}

export interface RevisionAddition {
  tempId: string;
  plannedDate: string;
  platform: string;
  accountIds: string[];
  pillar: string;
  category: string;
  title: string;
  format: ItemFormat;
  keyMessage: string;
  suggestedTemplateId: string | null;
}

export interface RevisionConflict {
  key: string;
  itemId: string;
  itemTitle: string;
  field: string;
  kind: "field" | "remove";
  currentValue: unknown;
  proposedValue: unknown;
  /** The server's code: a person edited the field by hand, or it changed after the proposal was made. */
  reason: "manual_edit" | "changed_since_proposal";
}

export const conflictReason = (c: Pick<RevisionConflict, "reason" | "kind">): string =>
  c.reason === "changed_since_proposal" ? "changed after this proposal was made" : c.kind === "remove" ? "the item has fields you edited" : "you edited this field";

export interface RevisionView {
  id: string;
  planId: string;
  status: string;
  instruction: string;
  basePlanVersion: number;
  summary: {
    additions: RevisionAddition[];
    updates: Array<{ itemId: string; title: string; changes: Array<{ field: string; from: unknown; to: unknown }> }>;
    removals: Array<{ itemId: string; title: string }>;
  };
  conflicts: RevisionConflict[];
  createdAt: string;
  appliedAt?: string | null;
  rejectedAt?: string | null;
}

export interface PlanDetail {
  id: string;
  quarter: string | null;
  period: { start: string; end: string } | null;
  status: PlanStatus;
  draftSettings: PlanSettings & { suggestedFields: string[] };
  confirmedSettings: (Omit<PlanSettings, "quarter"> & { quarter: string | null; periodStart: string | null; periodEnd: string | null }) | null;
  brandContext: BrandContext | null;
  messages: PlanMessage[];
  distributionExplanation: string | null;
  version: number;
  items: PlanItem[];
  pendingRevision: RevisionView | null;
  revisions: Array<{ id: string; status: string; instruction: string; createdAt: string; appliedAt?: string | null; rejectedAt?: string | null }>;
  createdAt: string;
  updatedAt: string;
}

export interface DraftCreationResult {
  itemId: string;
  status: "draft_created" | "failed" | "already_created";
  draft?: { id: string; editUrl: string };
  error?: { code: string; message: string };
}

export type SettingsPatch = Partial<PlanSettings>;
export type ItemPatch = Partial<Pick<PlanItem, "plannedDate" | "platform" | "accountIds" | "pillar" | "category" | "title" | "format" | "keyMessage" | "suggestedTemplateId">>;
export type Resolution = { itemId: string; field: string; resolution: "keep" | "accept_ai" };

// ── API ─────────────────────────────────────────────────────────────────────

const BASE = "/plan-quarter";
const json = (body: unknown) => JSON.stringify(body);

/** A plan whose `items` is missing or not a list (an older server, a bad answer) reads as having no items, so no screen has to guard it. */
export const planOf = (plan: PlanDetail): PlanDetail => ({
  ...plan,
  items: Array.isArray(plan?.items) ? plan.items : [],
  ...(plan?.draftSettings ? { draftSettings: { ...plan.draftSettings, contentLanguage: contentLanguageOf(plan.draftSettings.contentLanguage) } } : {}),
  ...(plan?.confirmedSettings ? { confirmedSettings: { ...plan.confirmedSettings, contentLanguage: contentLanguageOf(plan.confirmedSettings.contentLanguage) } } : {}),
});
const withPlan = <T extends { plan: PlanDetail }>(r: T): T => ({ ...r, plan: planOf(r.plan) });

export const getContext = () =>
  apiFetch<PlanContext>(`${BASE}/context`).then((c) => (c?.suggestedDefaults ? { ...c, suggestedDefaults: { ...c.suggestedDefaults, contentLanguage: contentLanguageOf(c.suggestedDefaults.contentLanguage) } } : c));
export const listPlans = () => apiFetch<{ plans: PlanSummary[] }>(`${BASE}/plans`).then((r) => r.plans);
export const createPlan = () => apiFetch<{ plan: PlanDetail }>(`${BASE}/plans`, { method: "POST" }).then((r) => planOf(r.plan));
export const getPlan = (id: string) => apiFetch<{ plan: PlanDetail }>(`${BASE}/plans/${id}`).then((r) => planOf(r.plan));
export const patchSettings = (id: string, patch: SettingsPatch) =>
  apiFetch<{ plan: PlanDetail }>(`${BASE}/plans/${id}/settings`, { method: "PATCH", body: json(patch) }).then((r) => planOf(r.plan));
export const sendChat = (id: string, message: string) =>
  apiFetch<{ plan: PlanDetail }>(`${BASE}/plans/${id}/chat`, { method: "POST", body: json({ message }) }).then((r) => planOf(r.plan));
export const confirmPlan = (id: string, settings?: SettingsPatch) =>
  apiFetch<{ plan: PlanDetail }>(`${BASE}/plans/${id}/confirm`, { method: "POST", body: json(settings ? { settings } : {}) }).then((r) => planOf(r.plan));
export const generatePlan = (id: string) => apiFetch<{ plan: PlanDetail }>(`${BASE}/plans/${id}/generate`, { method: "POST" }).then((r) => planOf(r.plan));
export const patchItem = (id: string, itemId: string, patch: ItemPatch) =>
  apiFetch<{ plan: PlanDetail }>(`${BASE}/plans/${id}/items/${itemId}`, { method: "PATCH", body: json(patch) }).then((r) => planOf(r.plan));
export const requestRevision = (id: string, instruction: string) =>
  apiFetch<{ plan: PlanDetail; revision: RevisionView | null }>(`${BASE}/plans/${id}/revisions`, { method: "POST", body: json({ instruction }) }).then(withPlan);
export const applyRevision = (id: string, revisionId: string, resolutions: Resolution[]) =>
  apiFetch<{ plan: PlanDetail; revision: RevisionView }>(`${BASE}/plans/${id}/revisions/${revisionId}/apply`, { method: "POST", body: json({ resolutions }) }).then(withPlan);
export const rejectRevision = (id: string, revisionId: string) =>
  apiFetch<{ plan: PlanDetail; revision: RevisionView }>(`${BASE}/plans/${id}/revisions/${revisionId}/reject`, { method: "POST" }).then(withPlan);
/** The most items one drafts call may carry (the server refuses more). */
export const DRAFT_BATCH_SIZE = 50;
export const createDrafts = (id: string, itemIds: string[]) =>
  apiFetch<{ plan: PlanDetail; results: DraftCreationResult[] }>(`${BASE}/plans/${id}/drafts`, { method: "POST", body: json({ itemIds }) }).then(withPlan);

// ── Errors ──────────────────────────────────────────────────────────────────

const MESSAGES: Record<string, string> = {
  AI_DISABLED: "AI planning is switched off for now.",
  AI_NOT_CONFIGURED: "AI planning isn't set up yet. Ask an admin to finish the setup.",
  AI_TIMEOUT: "The AI service didn't respond in time. Try again in a moment.",
  AI_RATE_LIMITED: "You've sent a lot of requests. Wait a moment, then try again.",
  AI_PROVIDER_UNAVAILABLE: "The AI service isn't available right now. Try again in a few minutes.",
  AI_INVALID_RESPONSE: "The AI returned an incomplete or unusable plan answer. Try again, or lower posts per week or choose fewer platforms.",
  AI_RESPONSE_TRUNCATED: "The AI's answer was cut off because the plan was too long. Lower posts per week or try fewer platforms, then try again.",
  PLAN_TOO_LARGE: "This plan has too many posts to generate at once. Lower posts per week or choose fewer platforms, then try again.",
  AI_EMPTY_RESULT: "The AI service didn't return a usable answer. Try again or reword your request.",
  AI_GENERATION_FAILED: "Something went wrong while the AI was working. Try again.",
  ITEM_DRAFT_CREATED: "A draft was already created from this item, so its plan fields can no longer be edited.",
  REVISION_PENDING: "A proposed change is still waiting. Apply or discard it first.",
  REVISION_ALREADY_DECIDED: "This proposal was already applied or discarded.",
  REVISION_CONFLICTS: "The plan changed since this proposal was made. The conflicts were checked again; review them and apply once more.",
  ACCOUNT_NOT_ALLOWED: "You can't post to one of these accounts.",
  PAST_QUARTER: "That quarter is over, so it can't be planned any more.",
  FORBIDDEN: "You can view this plan, but only Marketing can change it in Team Mode.",
};
const GENERIC = "Something went wrong. Try again.";

/** The server's `{ error, code }` of a failed call. */
export function errorCode(err: unknown): string | null {
  const e = err as { data?: { code?: unknown }; code?: unknown } | null;
  return typeof e?.data?.code === "string" ? e.data.code : typeof e?.code === "string" ? e.code : null;
}

/** A short sentence safe to show for any failure: never a stack, a status line or a provider's words. */
export function planQuarterErrorMessage(err: unknown, fallback = GENERIC): string {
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

/** The refreshed conflicts a 409 REVISION_CONFLICTS carries (`data.conflicts` or `data.revision.conflicts`), else null. */
export function conflictsFromError(err: unknown): RevisionConflict[] | null {
  const d = (err as { data?: { conflicts?: unknown; revision?: { conflicts?: unknown } } } | null)?.data;
  const list = Array.isArray(d?.conflicts) ? d.conflicts : Array.isArray(d?.revision?.conflicts) ? d.revision.conflicts : null;
  return list as RevisionConflict[] | null;
}

// ── Display helpers ─────────────────────────────────────────────────────────

/** "2027-Q1" → "Q1 2027 · Jan - Mar 2027" (quarters are WIB calendar quarters); anything else as it is. */
export function quarterText(key: string | null | undefined): string {
  if (!key) return "Not chosen yet";
  return /^\d{4}-Q[1-4]$/.test(key) ? `${quarterLabel(key)} · ${quarterSpan(key)}` : key;
}

/** A plan date as a WIB "YYYY-MM-DD" ("" when it is not a date). A plan date carries no publishing time. */
export function dayKey(value: string | null | undefined): string {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? "" : wibDateKey(at);
}

export function formatPlanDate(value: string | null | undefined, withWeekday = true): string {
  const d = keyToDate(dayKey(value));
  if (!d) return "No date";
  return d.toLocaleDateString("en-US", { ...(withWeekday ? { weekday: "short" } : {}), day: "numeric", month: "short", year: "numeric" });
}

export function monthHeading(key: string): string {
  const d = keyToDate(`${key}-01`);
  return d ? d.toLocaleDateString("en-US", { month: "long", year: "numeric" }) : "No date";
}

export const platformLabel = (context: PlanContext | null, platform: string): string =>
  context?.platforms.find((p) => p.platform === platform)?.label ?? platform.charAt(0).toUpperCase() + platform.slice(1);

export function accountNames(context: PlanContext | null, platform: string, ids: readonly string[]): string[] {
  const accounts = context?.platforms.find((p) => p.platform === platform)?.accounts ?? [];
  return ids.map((id) => accounts.find((a) => a.id === id)?.displayName ?? "Unavailable account");
}

export const FIELD_LABEL: Record<string, string> = {
  plannedDate: "Planned date",
  platform: "Platform",
  accountIds: "Accounts",
  pillar: "Pillar",
  category: "Category",
  title: "Title",
  format: "Format",
  keyMessage: "Key message",
  suggestedTemplateId: "Suggested template",
};
export const fieldLabel = (field: string): string => FIELD_LABEL[field] ?? field;

export const FORMAT_LABEL: Record<string, string> = { single: "Single post", carousel: "Carousel" };

/** An item field's value as a person reads it (platform and account names, the template's name, a date). */
export function formatFieldValue(field: string, value: unknown, context: PlanContext | null, platform?: string): string {
  if (value === null || value === undefined || value === "") return field === "suggestedTemplateId" ? "No template" : "Empty";
  if (field === "plannedDate") return formatPlanDate(String(value));
  if (field === "platform") return platformLabel(context, String(value));
  if (field === "format") return FORMAT_LABEL[String(value)] ?? String(value);
  if (field === "accountIds" && Array.isArray(value)) {
    // Never a raw id: with no platform, look the id up across every platform's accounts.
    const names = platform
      ? accountNames(context, platform, value.map(String))
      : value.map((id) => {
          const all = context?.platforms.flatMap((p) => p.accounts) ?? [];
          return all.find((a) => a.id === String(id))?.displayName?.trim() || "Unavailable account";
        });
    return names.length ? names.join(", ") : "No accounts";
  }
  if (field === "suggestedTemplateId") return context?.templates.find((t) => t.id === value)?.name ?? "A template";
  return Array.isArray(value) ? value.join(", ") : String(value);
}

/** Items in date order (then the server's order), grouped by WIB month. */
export function groupByMonth(items: readonly PlanItem[]): Array<{ key: string; label: string; items: PlanItem[] }> {
  const sorted = [...items].sort((a, b) => dayKey(a.plannedDate).localeCompare(dayKey(b.plannedDate)) || a.orderIndex - b.orderIndex);
  const groups = new Map<string, PlanItem[]>();
  for (const item of sorted) {
    const key = dayKey(item.plannedDate).slice(0, 7);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups].map(([key, list]) => ({ key, label: key ? monthHeading(key) : "No date", items: list }));
}

export function lifecycleCounts(items: readonly PlanItem[]): Record<Lifecycle, number> {
  const out: Record<Lifecycle, number> = { planned: 0, draft_created: 0, draft_creation_failed: 0 };
  for (const i of items) out[i.lifecycleStatus] += 1;
  return out;
}

export const LIFECYCLE_LABEL: Record<Lifecycle, string> = {
  planned: "Planned",
  draft_created: "Draft created",
  draft_creation_failed: "Draft failed",
};

/** Every required answer of the confirmation card is there (the server checks again and may still say no). */
export function missingSettings(s: PlanSettings, frequency: { min: number; max: number }): string[] {
  const missing: string[] = [];
  if (!s.quarter) missing.push("planning quarter");
  if (s.platforms.length === 0) missing.push("at least one platform");
  else if (s.platforms.some((p) => (s.accountsByPlatform[p] ?? []).length === 0)) missing.push("at least one account per platform");
  if (s.postsPerWeek === null || s.postsPerWeek < frequency.min || s.postsPerWeek > frequency.max) missing.push("posting frequency");
  if (!s.frequencyScope) missing.push("frequency scope");
  if (!s.objective?.trim()) missing.push("primary objective");
  return missing;
}

/** What `/confirm` is sent: the values on the card, so what is confirmed is exactly what the person saw. */
export function settingsOf(draft: PlanDetail["draftSettings"]): SettingsPatch {
  const { quarter, platforms, accountsByPlatform, postsPerWeek, frequencyScope, objective, contentLanguage, brandContext } = draft;
  return { quarter: quarter ?? undefined, platforms, accountsByPlatform, postsPerWeek, frequencyScope, objective, contentLanguage: contentLanguageOf(contentLanguage), brandContext };
}
