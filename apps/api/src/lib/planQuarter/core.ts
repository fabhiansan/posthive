// Plan the Quarter with AI: the pure rules (quarters in WIB, the settings card, what one plan item may hold). No database here.
import { z } from "zod";
import { CATEGORIES, PILLARS, pillarFor, type Category, type Pillar } from "../contentTypes.js";
import { addDays, isDateKey, quarterOf } from "../dashboardData.js";
import { isQuarterKey, quarterKey, type QuarterKey } from "../quarter.js";

export const FREQUENCY = { min: 1, max: 7 } as const;
export const ITEM_FORMATS = ["single", "carousel"] as const;
export type ItemFormat = (typeof ITEM_FORMATS)[number];
export const SCOPES = ["all_platforms", "per_platform"] as const;
export type Scope = (typeof SCOPES)[number];
/** The language of the plan's CONTENT (titles, key messages, captions, Copywriting). The chat's own language is separate and Bahasa by default. */
export const CONTENT_LANGUAGES = ["en", "id"] as const;
export type ContentLanguage = (typeof CONTENT_LANGUAGES)[number];
export const DEFAULT_CONTENT_LANGUAGE: ContentLanguage = "en";
/** A stored value, or the default for a plan saved before this setting existed (no migration). */
export const contentLanguageOf = (v: unknown): ContentLanguage => (v === "id" || v === "en" ? v : DEFAULT_CONTENT_LANGUAGE);

// "Ask Me Anything" belongs to no pillar and a plan item needs one, so it is not planned (decision: docs in the migration report).
export const PLAN_CATEGORIES = CATEGORIES.filter((c) => pillarFor(c) !== null) as Category[];

/** The fields of an item a person or an AI revision may change. `pillar` follows the category and is never changed on its own by AI. */
export const ITEM_FIELDS = ["plannedDate", "platform", "accountIds", "pillar", "category", "title", "format", "keyMessage", "suggestedTemplateId"] as const;
export type ItemField = (typeof ITEM_FIELDS)[number];
/** What an AI revision may change (platform and accounts are the person's settings; the pillar is derived from the category). */
export const AI_FIELDS = ["plannedDate", "category", "title", "format", "keyMessage", "suggestedTemplateId"] as const;

export const TITLE_MAX = 200;
export const KEY_MESSAGE_MAX = 1000;

export interface Brand { brandDescription: string; targetAudience: string; tone: string; keyMessages: string }
export const EMPTY_BRAND: Brand = { brandDescription: "", targetAudience: "", tone: "", keyMessages: "" };

export interface Settings {
  quarter: string | null;
  platforms: string[];
  accountsByPlatform: Record<string, string[]>;
  postsPerWeek: number | null;
  frequencyScope: Scope | null;
  objective: string | null;
  contentLanguage: ContentLanguage;
  brandContext: Brand;
}
export type StoredDraftSettings = Settings & { suggestedFields: string[] };

export const emptyDraftSettings = (): StoredDraftSettings => ({
  quarter: null, platforms: [], accountsByPlatform: {}, postsPerWeek: null, frequencyScope: null, objective: null, contentLanguage: DEFAULT_CONTENT_LANGUAGE, brandContext: { ...EMPTY_BRAND }, suggestedFields: [],
});

const text = (max: number) => z.string().trim().max(max);
const brandSchema = z.object({ brandDescription: text(1500), targetAudience: text(1500), tone: text(500), keyMessages: text(1500) }).partial().strict();

export const settingsPatchSchema = z.object({
  quarter: z.string().regex(/^\d{4}-Q[1-4]$/).nullable().optional(),
  platforms: z.array(z.string().min(1).max(40)).max(12).optional(),
  accountsByPlatform: z.record(z.string().min(1).max(40), z.array(z.string().min(1).max(40)).max(50)).refine((v) => Object.keys(v).length <= 12).optional(),
  postsPerWeek: z.number().int().min(FREQUENCY.min).max(FREQUENCY.max).nullable().optional(),
  frequencyScope: z.enum(SCOPES).nullable().optional(),
  objective: text(1000).nullable().optional().transform((v) => (v ? v : v === undefined ? undefined : null)),
  contentLanguage: z.enum(CONTENT_LANGUAGES).optional(),
  brandContext: brandSchema.optional(),
}).strict();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

/** Applies a patch to the stored card. A person's patch confirms what it touches; an AI suggestion marks what it touches as suggested. */
export function mergeSettings(current: StoredDraftSettings, patch: SettingsPatch, source: "person" | "ai"): StoredDraftSettings {
  const next: StoredDraftSettings = { ...current, brandContext: { ...current.brandContext }, suggestedFields: [...current.suggestedFields] };
  const touch = (key: string) => {
    const rest = next.suggestedFields.filter((f) => f !== key);
    next.suggestedFields = source === "ai" ? [...rest, key] : rest;
  };
  for (const key of ["quarter", "platforms", "accountsByPlatform", "postsPerWeek", "frequencyScope", "objective", "contentLanguage"] as const) {
    if (patch[key] === undefined) continue;
    (next as unknown as Record<string, unknown>)[key] = patch[key];
    touch(key);
  }
  if (patch.brandContext) {
    for (const [k, v] of Object.entries(patch.brandContext)) if (v !== undefined) next.brandContext[k as keyof Brand] = v;
    touch("brandContext");
  }
  return next;
}

// ── Quarters (WIB) ──────────────────────────────────────────────────────────

const nextQuarter = (k: QuarterKey): QuarterKey => {
  const y = Number(k.slice(0, 4));
  const q = Number(k.slice(6));
  return (q === 4 ? `${y + 1}-Q1` : `${y}-Q${q + 1}`) as QuarterKey;
};

/** The quarter we are in and the next three; the suggestion is the next one. */
export function quarterOptions(now: Date): { current: QuarterKey; options: QuarterKey[]; suggested: QuarterKey } {
  const current = quarterKey(now);
  const options = [current];
  for (let i = 0; i < 3; i++) options.push(nextQuarter(options[options.length - 1]));
  return { current, options, suggested: options[1] };
}

/** First and last (inclusive) WIB day of a quarter. */
export function quarterPeriod(key: string): { start: string; end: string } {
  const first = `${key.slice(0, 4)}-${String((Number(key.slice(6)) - 1) * 3 + 1).padStart(2, "0")}-01`;
  const q = quarterOf(first);
  return { start: q.start, end: addDays(q.end, -1) };
}

// ── What the platforms and templates offer ──────────────────────────────────

export interface ContextAccount { id: string; displayName: string; platform: string; avatarUrl?: string | null }
export interface ContextPlatform { platform: string; label: string; accounts: ContextAccount[] }
export interface ContextTemplate { id: string; name: string; pillar: string | null; category: string | null; format: string | null; platforms: string[]; previewUrl?: string | null }

/** A template fits an item when it is for the item's category, platform and format. */
export const templateFits = (t: Pick<ContextTemplate, "category" | "format" | "platforms">, item: { platform: string; category: string; format: string }): boolean =>
  t.category === item.category && t.format === item.format && t.platforms.includes(item.platform);

/** A template a plan item could ever use on this platform: a plan category (not Ask Me Anything) and a plan format (single or carousel). */
export const isUsableTemplateForPlatform = (t: Pick<ContextTemplate, "category" | "format" | "platforms">, platform: string): boolean =>
  t.platforms.includes(platform) && isPlanCategory(t.category) && (ITEM_FORMATS as readonly string[]).includes(t.format ?? "");

export type Refusal = { status: number; body: { error: string; code: string } };
export const refusal = (status: number, code: string, error: string): Refusal => ({ status, body: { error, code } });

/** The card as confirmed, or why it cannot be. Everything is checked against what is eligible NOW; nothing suggested is trusted. */
export function validateConfirmable(
  s: Settings,
  platforms: readonly ContextPlatform[],
  now: Date,
): { ok: true; settings: Settings & { quarter: string; postsPerWeek: number; frequencyScope: Scope; objective: string } } | { ok: false; refusal: Refusal } {
  const bad = (error: string, code = "INVALID_REQUEST", status = 400) => ({ ok: false as const, refusal: refusal(status, code, error) });
  const { options, current } = quarterOptions(now);
  if (!s.quarter || !isQuarterKey(s.quarter)) return bad("Choose the quarter to plan.");
  if (s.quarter < current) return bad("That quarter is over, so it can't be planned any more.", "PAST_QUARTER");
  if (!options.includes(s.quarter)) return bad("Choose one of the quarters offered.");
  if (s.platforms.length === 0 || new Set(s.platforms).size !== s.platforms.length) return bad("Choose at least one platform.");
  const accountsByPlatform: Record<string, string[]> = {};
  for (const p of s.platforms) {
    const offered = platforms.find((x) => x.platform === p);
    if (!offered) return bad(`${p} is not available for planning.`);
    const picked = [...new Set(s.accountsByPlatform[p] ?? [])];
    if (picked.length === 0) return bad(`Choose at least one ${offered.label} account.`);
    if (picked.some((id) => !offered.accounts.some((a) => a.id === id))) return bad(`One of the ${offered.label} accounts is not available for planning.`);
    accountsByPlatform[p] = picked;
  }
  if (s.postsPerWeek === null || s.postsPerWeek < FREQUENCY.min || s.postsPerWeek > FREQUENCY.max) return bad(`Posts per week must be ${FREQUENCY.min} to ${FREQUENCY.max}.`);
  if (!s.frequencyScope) return bad("Choose how the frequency counts: across all platforms or per platform.");
  if (!s.objective?.trim()) return bad("Add the primary objective of this quarter.");
  return { ok: true, settings: { ...s, quarter: s.quarter, accountsByPlatform, postsPerWeek: s.postsPerWeek, frequencyScope: s.frequencyScope, objective: s.objective.trim(), contentLanguage: contentLanguageOf(s.contentLanguage) } };
}

/** An AI suggestion cut down to what is eligible: anything else is dropped, never kept as a "suggestion". */
export function sanitizeSuggestion(patch: SettingsPatch, platforms: readonly ContextPlatform[], now: Date): SettingsPatch {
  const out: SettingsPatch = { ...patch };
  const { options } = quarterOptions(now);
  if (out.quarter !== undefined && !(out.quarter && (options as string[]).includes(out.quarter))) delete out.quarter;
  if (out.platforms) out.platforms = [...new Set(out.platforms)].filter((p) => platforms.some((x) => x.platform === p));
  if (out.accountsByPlatform) {
    const clean: Record<string, string[]> = {};
    for (const [p, ids] of Object.entries(out.accountsByPlatform)) {
      const offered = platforms.find((x) => x.platform === p);
      if (offered) clean[p] = ids.filter((id) => offered.accounts.some((a) => a.id === id));
    }
    out.accountsByPlatform = clean;
  }
  return out;
}

// ── One plan item ───────────────────────────────────────────────────────────

export interface ItemValues {
  plannedDate: string;
  platform: string;
  accountIds: string[];
  pillar: string;
  category: string;
  title: string;
  format: string;
  keyMessage: string;
  suggestedTemplateId: string | null;
}

export const itemPatchSchema = z.object({
  plannedDate: z.string().refine(isDateKey, "Use a date like 2027-01-15.").optional(),
  platform: z.string().min(1).max(40).optional(),
  accountIds: z.array(z.string().min(1).max(40)).min(1).max(50).optional(),
  pillar: z.enum(PILLARS).optional(),
  category: z.enum(PLAN_CATEGORIES as unknown as [string, ...string[]]).optional(),
  title: text(TITLE_MAX).min(1).optional(),
  format: z.enum(ITEM_FORMATS).optional(),
  keyMessage: text(KEY_MESSAGE_MAX).min(1).optional(),
  suggestedTemplateId: z.string().min(1).max(40).nullable().optional(),
}).strict().refine((v) => Object.keys(v).length > 0, "Nothing to change.");
export type ItemPatch = z.infer<typeof itemPatchSchema>;

/** Same value (arrays compared in order). */
export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export const isPlanCategory = (c: unknown): c is Category => typeof c === "string" && (PLAN_CATEGORIES as string[]).includes(c);
export const pillarOfCategory = (c: Category): Pillar => pillarFor(c) as Pillar;

/** The values of an item row (the fields a person and an AI revision talk about). */
export const valuesOf = (i: ItemValues): ItemValues => ({
  plannedDate: i.plannedDate, platform: i.platform, accountIds: i.accountIds, pillar: i.pillar, category: i.category,
  title: i.title, format: i.format, keyMessage: i.keyMessage, suggestedTemplateId: i.suggestedTemplateId,
});
