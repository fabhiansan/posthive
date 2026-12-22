// The Analytics "Audience" tab (docs/design/analytics, 8.6): new followers per day, each platform's followers now, and who they are, from
// what the sync stored (AccountDailyStats, AccountAudience). Pure: the route reads, this file decides. No platform is called here.
//
// The followers now and who they are are a snapshot of the last sync, whatever month is picked: the platforms keep no history of them.
// A number the platforms did not give is null, never 0.
import type { AudienceFacet, AudienceSlice, Demographics } from "../adapters/types.js";
import { eachDay } from "./analyticsDays.js";
import { PLATFORM_ORDER, accountBanner, monthList, monthWindow, sum, type AnalyticsPlatform, type BannerAccount, type DailyRow } from "./analyticsOverview.js";

export const LINKEDIN_FACETS = ["industry", "seniority", "function", "companySize", "country"] as const satisfies readonly AudienceFacet[];
export const INSTAGRAM_FACETS = ["city", "age", "gender", "country"] as const satisfies readonly AudienceFacet[];
/** Shown whole, largest first: every group means something on its own. */
const COMPLETE: ReadonlySet<AudienceFacet> = new Set(["age", "gender"]);
/** A card shows this many rows at most: the largest four and "Other" when there are more. */
const ROWS = 5;
const OTHER = "Other";
/** How many codes of each kind a target may hold (LinkedIn gives the top 100 of a facet). */
const MAX_TARGETS = 100;

export interface AudienceTargets {
  industries: string[];
  seniorities: string[];
}

/** One account's stored followers now (AccountAudience). */
export interface AudienceRow {
  platform: AnalyticsPlatform;
  followers: number | null;
  demographics: unknown;
  demographicsAt: Date | null;
}

export interface AudienceInput {
  month: string;
  now: Date;
  /** The readable accounts' days in the month. */
  daily: DailyRow[];
  /** The readable accounts' stored followers. */
  audience: AudienceRow[];
  readable: Record<AnalyticsPlatform, boolean>;
  targets: AudienceTargets | null;
  accounts: BannerAccount[];
  lastSyncedAt: Date | null;
  firstPublishedAt: Date | null;
}

export interface CardRow {
  key: string;
  label: string;
  /** Whole percent of the followers the platform gave this breakdown for. */
  share: number;
  target: boolean;
}

// ── Targets ─────────────────────────────────────────────────────────────────

const CODE = { industries: /^urn:li:industry:\d+$/, seniorities: /^urn:li:seniority:\d+$/ } as const;

function codesOf(value: unknown, pattern: RegExp): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_TARGETS || !value.every((v) => typeof v === "string" && pattern.test(v))) return null;
  return [...new Set(value as string[])];
}

/** What PUT /analytics/audience-targets may save: LinkedIn industry and seniority codes; none of either (or null) clears the target. */
export function parseAudienceTargets(body: unknown): { ok: true; targets: AudienceTargets | null } | { ok: false; body: { error: string; code: "VALIDATION_ERROR" } } {
  const bad = { ok: false as const, body: { error: "The target market is a list of LinkedIn industry codes and a list of seniority codes.", code: "VALIDATION_ERROR" as const } };
  const t = (body as { targets?: unknown } | null)?.targets;
  if (t === null) return { ok: true, targets: null };
  if (typeof t !== "object" || t === undefined || Array.isArray(t)) return bad;
  const industries = codesOf((t as Record<string, unknown>).industries, CODE.industries);
  const seniorities = codesOf((t as Record<string, unknown>).seniorities, CODE.seniorities);
  if (!industries || !seniorities) return bad;
  return { ok: true, targets: industries.length || seniorities.length ? { industries, seniorities } : null };
}

/** The stored target, or null when there is none (or it is not one: an old or hand-edited value never breaks the page). */
export function readAudienceTargets(stored: unknown): AudienceTargets | null {
  const parsed = parseAudienceTargets({ targets: stored ?? null });
  return parsed.ok ? parsed.targets : null;
}

// ── Breakdowns ──────────────────────────────────────────────────────────────

function slicesOf(stored: unknown, facet: AudienceFacet): AudienceSlice[] {
  const list = stored && typeof stored === "object" ? (stored as Demographics)[facet] : undefined;
  return Array.isArray(list) ? list.filter((s) => typeof s?.key === "string" && typeof s.label === "string" && typeof s.count === "number" && s.count >= 0) : [];
}

/** One breakdown of a platform, its accounts added together by code. */
export function addAccounts(rows: AudienceRow[], facet: AudienceFacet): AudienceSlice[] {
  const byKey = new Map<string, AudienceSlice>();
  for (const r of rows) {
    for (const s of slicesOf(r.demographics, facet)) {
      const held = byKey.get(s.key);
      if (held) held.count += s.count;
      else byKey.set(s.key, { ...s });
    }
  }
  return [...byKey.values()];
}

/**
 * A card's rows, largest first, in whole percent of everyone the platform gave the breakdown for. The largest four and "Other" when
 * there are more than five; a code the platform could not name always goes in "Other". Age and gender are shown whole.
 */
export function cardRows(slices: AudienceSlice[], facet: AudienceFacet, targets: ReadonlySet<string>): CardRow[] {
  const total = slices.reduce((n, s) => n + s.count, 0);
  if (total === 0) return [];
  const pct = (count: number) => Math.round((count / total) * 100);
  const named = slices.filter((s) => s.label !== OTHER).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  let unnamed = total - named.reduce((n, s) => n + s.count, 0);
  let shown = named;
  if (!COMPLETE.has(facet) && named.length + (unnamed > 0 ? 1 : 0) > ROWS) {
    shown = named.slice(0, ROWS - 1);
    unnamed += named.slice(ROWS - 1).reduce((n, s) => n + s.count, 0);
  }
  const rows = shown.map((s) => ({ key: s.key, label: s.label, share: pct(s.count), target: targets.has(s.key) }));
  return unnamed > 0 ? [...rows, { key: "other", label: OTHER, share: pct(unnamed), target: false }] : rows;
}

/** When the breakdowns were read: the oldest of the accounts that have them, so "as of" is never newer than any number shown. */
function asOf(rows: AudienceRow[]): string | null {
  const has = (d: unknown) => d !== null && typeof d === "object" && Object.values(d).some((v) => Array.isArray(v) && v.length > 0);
  const dates = rows.flatMap((r) => (r.demographicsAt && has(r.demographics) ? [r.demographicsAt.getTime()] : []));
  return dates.length ? new Date(Math.min(...dates)).toISOString() : null;
}

/** The share of LinkedIn followers in the target industries, over everyone LinkedIn gave an industry for (not only the top four). */
function targetFit(industries: AudienceSlice[], targets: AudienceTargets | null): { share: number | null; industries: string[] } | null {
  if (!targets?.industries.length) return null;
  const total = industries.reduce((n, s) => n + s.count, 0);
  const inTarget = industries.filter((s) => targets.industries.includes(s.key)).sort((a, b) => b.count - a.count);
  return {
    share: total > 0 ? Math.round((inTarget.reduce((n, s) => n + s.count, 0) / total) * 100) : null,
    industries: inTarget.filter((s) => s.label !== OTHER).map((s) => s.label),
  };
}

/** The target dialog's choices: every industry and seniority LinkedIn named for the followers, largest first. */
const choicesOf = (slices: AudienceSlice[]) => slices.filter((s) => s.label !== OTHER).sort((a, b) => b.count - a.count).map(({ key, label }) => ({ key, label }));

// ── The answer ──────────────────────────────────────────────────────────────

export function buildAudience(input: AudienceInput) {
  const { now } = input;
  const win = monthWindow(input.month, now);
  const of = (p: AnalyticsPlatform) => input.audience.filter((r) => r.platform === p);
  const targetKeys = new Set([...(input.targets?.industries ?? []), ...(input.targets?.seniorities ?? [])]);

  // a point per day so far; a day the platform gave nothing for is null (no bar), never 0
  const days = eachDay(win.fromDay, win.toDay).map((day) => {
    const point: { day: string; instagram: number | null; linkedin: number | null } = { day, instagram: null, linkedin: null };
    for (const p of PLATFORM_ORDER) point[p] = sum(input.daily.filter((d) => d.platform === p && d.day === day).map((d) => d.followersGained));
    return point;
  });
  const followers = Object.fromEntries(PLATFORM_ORDER.map((p) => [p, {
    now: sum(of(p).map((r) => r.followers)),
    gained: sum(days.map((d) => d[p])),
  }])) as Record<AnalyticsPlatform, { now: number | null; gained: number | null }>;

  const facets = <F extends AudienceFacet>(p: AnalyticsPlatform, list: readonly F[]) =>
    Object.fromEntries(list.map((f) => [f, cardRows(addAccounts(of(p), f), f, targetKeys)])) as Record<F, CardRow[]>;
  const industries = addAccounts(of("linkedin"), "industry");

  return {
    month: { key: win.key, label: win.label, running: win.running },
    months: monthList(now, input.firstPublishedAt),
    sync: { lastSyncedAt: input.lastSyncedAt ? input.lastSyncedAt.toISOString() : null, platforms: accountBanner(input.accounts, now) },
    readable: input.readable,
    daily: { days },
    followers,
    linkedin: {
      asOf: asOf(of("linkedin")),
      facets: facets("linkedin", LINKEDIN_FACETS),
      targetFit: targetFit(industries, input.targets),
    },
    instagram: {
      asOf: asOf(of("instagram")),
      facets: facets("instagram", INSTAGRAM_FACETS),
    },
    targets: input.targets,
    targetChoices: { industries: choicesOf(industries), seniorities: choicesOf(addAccounts(of("linkedin"), "seniority")) },
  };
}

export type AudienceAnswer = ReturnType<typeof buildAudience>;
