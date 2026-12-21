// The Analytics "Pillar & format" tab (docs/design/analytics, 8.4): average performance by pillar and by category, and the posting mix against
// a target. Worked out from rows the route already read. Pure: no database, no clock of its own, so every rule is tested on plain data
// (analyticsPillars.test.ts).
//
// The rules are the other tabs' (analyticsOverview.ts): only Instagram and LinkedIn, only published posts, a content is ONE row in the period
// of the channel that went out first, null is "the platform does not give it" and 0 is a real zero. On top of those:
//  - The period is year to date (default), a finished year, or one month: a pillar needs a sample, and one month rarely has one.
//  - A content's numbers are the sum over the platforms on screen. An average is the mean over the contents that HAVE the number; the
//    rate is total engagement over total reach (the platforms that gave no reach add nothing to either side), not a mean of rates.
//  - "Posts" counts every published content, "sample" only those with numbers. A sample under MIN_SAMPLE is flagged.
//  - A content's pillar is its own when that is one of the four (any case), else its category's; none = "no pillar" (Ask Me Anything, an
//    import's free text). The mix is over ALL contents, so the four shares can add up to less than 100.
import { PILLARS, normalizeCategory, pillarFor, type Category, type Pillar } from "./contentTypes.js";
import { FIRST_YEAR, monthOf, wibKey, wibStart } from "./dashboardData.js";
import {
  MONTHS, PLATFORM_ORDER, contentsIn, engagementOf, labelOf, monthList, parseMonth, round1, sum, text,
  type AnalyticsPlatform, type ContentRow, type PlatformFilter,
} from "./analyticsOverview.js";

/** An average from fewer contents than this "should not be used to change the plan" (the design's note). */
export const MIN_SAMPLE = 5;

export type PillarContent = ContentRow;
export type Targets = Record<Pillar, number>;

export interface Period {
  /** "ytd", "2025" or "2026-11". */
  key: string;
  label: string;
  /** The instants the period covers, to exclusive (WIB days). */
  from: Date;
  to: Date;
}

export type PillarQuestion =
  | { ok: true; period: Period; platform: PlatformFilter }
  | { ok: false; body: { error: string; code: "INVALID_MONTH" | "INVALID_PLATFORM" } };

const rangeOf = (fromKey: string, toKey: string) => ({ from: wibStart(monthOf(`${fromKey}-01`).start), to: wibStart(monthOf(`${toKey}-01`).end) });

/** 1 January of the month's year (WIB) to the end of that month, "Jan–Nov 2026"; in January it is just that month. */
export function yearTo(month: string): Omit<Period, "key"> {
  const year = month.slice(0, 4);
  const label = month.endsWith("-01") ? labelOf(month) : `Jan–${MONTHS[Number(month.slice(5)) - 1]} ${year}`;
  return { label, ...rangeOf(`${year}-01`, month) };
}

/** Year to date: 1 January of this year (WIB) to the end of this month. */
const ytdOf = (now: Date): Period => ({ key: "ytd", ...yearTo(wibKey(now).slice(0, 7)) });

/**
 * `?month=` is nothing or "ytd" (year to date), a year ("2025"; this year is year to date) or a month ("2026-11"), and
 * `?platform=all|instagram|linkedin`. A period that has not started is refused.
 */
export function parsePillarQuestion(query: { month?: string; platform?: string }, now: Date): PillarQuestion {
  const thisMonth = wibKey(now).slice(0, 7);
  const thisYear = Number(thisMonth.slice(0, 4));
  const invalid = { ok: false, body: { error: "month must look like 2026-12 or 2026, or be ytd.", code: "INVALID_MONTH" } } as const;

  let period: Period;
  const m = query.month;
  if (m === undefined || m === "ytd") period = ytdOf(now);
  else if (/^\d{4}$/.test(m)) {
    const year = Number(m);
    if (year < FIRST_YEAR || year > thisYear) return invalid;
    period = year === thisYear ? ytdOf(now) : { key: m, label: `Jan–Dec ${m}`, ...rangeOf(`${m}-01`, `${m}-12`) };
  } else {
    const month = parseMonth(m);
    if (!month || month > thisMonth) return invalid;
    period = { key: month, label: labelOf(month), ...rangeOf(month, month) };
  }

  const platform = query.platform ?? "all";
  if (platform !== "all" && !(PLATFORM_ORDER as readonly string[]).includes(platform)) return { ok: false, body: { error: "platform must be all, instagram or linkedin.", code: "INVALID_PLATFORM" } };
  return { ok: true, period, platform: platform as PlatformFilter };
}

/** What a person can pick: year to date, each earlier year with a published post (a whole year), then the months (newest first). */
export function periodList(now: Date, firstPublishedAt: Date | null): Array<{ key: string; label: string }> {
  const thisYear = Number(wibKey(now).slice(0, 4));
  const firstYear = firstPublishedAt ? Number(wibKey(firstPublishedAt).slice(0, 4)) : thisYear;
  const years = [];
  for (let y = thisYear - 1; y >= Math.max(firstYear, FIRST_YEAR); y--) years.push({ key: String(y), label: `Jan–Dec ${y}` });
  const { key, label } = ytdOf(now);
  // in January year to date is that month: offer it once
  const months = monthList(now, firstPublishedAt).filter((m) => m.label !== label);
  return [{ key, label }, ...years, ...months];
}

// ── The target ──────────────────────────────────────────────────────────────

/** Four whole numbers 0–100, one per pillar and nothing else, adding up to exactly 100. */
function validTargets(value: unknown): Targets | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).length !== PILLARS.length) return null;
  let total = 0;
  for (const p of PILLARS) {
    const n = v[p];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 100) return null;
    total += n;
  }
  return total === 100 ? (v as Targets) : null;
}

/** What the database holds as a target. Whatever is not a valid target (an old or hand-edited value) is "no target", never a crash. */
export const readTargets = (stored: unknown): Targets | null => validTargets(stored);

export type TargetsBody = { ok: true; targets: Targets | null } | { ok: false; body: { error: string; code: "INVALID_TARGETS" } };

/** `PUT` body: `{ targets: { Educational: 35, … } }` to set, `{ targets: null }` to clear. */
export function parseTargets(body: unknown): TargetsBody {
  const bad = { ok: false, body: { error: "Give a whole number from 0 to 100 for each of the four pillars, adding up to 100 (or targets: null to clear).", code: "INVALID_TARGETS" } } as const;
  if (typeof body !== "object" || body === null || !("targets" in body)) return bad;
  const targets = (body as { targets: unknown }).targets;
  if (targets === null) return { ok: true, targets: null };
  const valid = validTargets(targets);
  return valid ? { ok: true, targets: valid } : bad;
}

// ── The rows ────────────────────────────────────────────────────────────────

interface Averages {
  posts: number;
  /** Contents with numbers: the averages are over these. */
  sample: number;
  /** false = too few to lean on (see MIN_SAMPLE). */
  enough: boolean;
  avgViews: number | null;
  avgReach: number | null;
  /** Percent, one decimal; null when there is no reach. */
  avgRate: number | null;
}
export interface PillarRow extends Averages {
  /** null = no pillar. */
  pillar: Pillar | null;
}
export interface CategoryRow extends Averages {
  /** null = a category the app does not know (an import's free text) or none. */
  category: Category | null;
  /** The category's own pillar (null for Ask Me Anything and for the unknown). */
  pillar: Pillar | null;
}
export interface MixRow {
  pillar: Pillar;
  posts: number;
  /** Share of ALL contents in whole percent; null when the period has none. */
  actual: number | null;
  target: number | null;
  /** actual − target, in points; null when either is missing. */
  diff: number | null;
}

interface Measured {
  pillar: Pillar | null;
  category: Category | null;
  hasNumbers: boolean;
  views: number | null;
  reach: number | null;
  /** Engagement of the channels that gave a reach: the rate's top, over the same channels as its bottom. */
  engagementOfReach: number;
}

function measure(c: PillarContent, platforms: readonly AnalyticsPlatform[]): Measured {
  const category = normalizeCategory(c.content.category);
  const own = text(c.content.pillar).toLowerCase();
  const pillar = PILLARS.find((p) => p.toLowerCase() === own) ?? (category ? pillarFor(category) : null);
  const withStats = c.targets.filter((t) => platforms.includes(t.platform) && t.stats !== null);
  const withReach = withStats.filter((t) => t.stats!.reach !== null);
  return {
    pillar,
    category,
    hasNumbers: withStats.length > 0,
    views: sum(withStats.map((t) => t.stats!.views)),
    reach: sum(withStats.map((t) => t.stats!.reach)),
    engagementOfReach: withReach.reduce((a, t) => a + engagementOf(t.platform, t.stats!), 0),
  };
}

const mean = (values: Array<number | null>): number | null => {
  const given = values.filter((v): v is number => v !== null);
  return given.length ? Math.round(given.reduce((a, b) => a + b, 0) / given.length) : null;
};

function averagesOf(rows: Measured[]): Averages {
  const sampled = rows.filter((r) => r.hasNumbers);
  const reach = sum(sampled.map((r) => r.reach));
  const engagement = sampled.reduce((a, r) => a + r.engagementOfReach, 0); // 0 for a content with no reach: it adds nothing to either side
  return {
    posts: rows.length,
    sample: sampled.length,
    enough: sampled.length >= MIN_SAMPLE,
    avgViews: mean(sampled.map((r) => r.views)),
    avgReach: mean(sampled.map((r) => r.reach)),
    avgRate: reach !== null && reach > 0 ? round1((engagement / reach) * 100) : null,
  };
}

const byName = (a: string | null, b: string | null): number => (a ?? "").localeCompare(b ?? "");

export function groupBy<T, K>(rows: T[], key: (row: T) => K): Array<[K, T[]]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const k = key(row);
    const group = groups.get(k);
    if (group) group.push(row);
    else groups.set(k, [row]);
  }
  return [...groups];
}

export interface PillarsInput {
  period: Period;
  platform: PlatformFilter;
  now: Date;
  contents: PillarContent[];
  firstPublishedAt: Date | null;
  targets: Targets | null;
  /** true = the route read as many contents as it may and there could be more. */
  /** The most contents one answer reads when the period was cut at it (the page says so), else null. */
  cap: number | null;
}

export function buildPillars(input: PillarsInput) {
  const platforms: AnalyticsPlatform[] = input.platform === "all" ? [...PLATFORM_ORDER] : [input.platform];
  const measured = contentsIn(input.contents, input.period, platforms).map((c) => measure(c, platforms));

  const pillars: PillarRow[] = groupBy(measured, (r) => r.pillar)
    .map(([pillar, rows]) => ({ pillar, ...averagesOf(rows) }))
    // most posts first, a tie by name, "no pillar" last
    .sort((a, b) => Number(a.pillar === null) - Number(b.pillar === null) || b.posts - a.posts || byName(a.pillar, b.pillar));

  // the pillar table's order, then the pillars that table does not have, then no pillar
  const order: Array<Pillar | null> = [...pillars.map((p) => p.pillar).filter((p): p is Pillar => p !== null), ...PILLARS.filter((p) => !pillars.some((r) => r.pillar === p)).sort(byName), null];
  const rank = (p: Pillar | null): number => order.indexOf(p);

  const categories: CategoryRow[] = groupBy(measured, (r) => r.category)
    .map(([category, rows]) => ({ category, pillar: category ? pillarFor(category) : null, ...averagesOf(rows) }))
    // grouped by the category's pillar, an unknown category last of all, then most posts first
    .sort((a, b) => Number(a.category === null) - Number(b.category === null) || rank(a.pillar) - rank(b.pillar) || b.posts - a.posts || byName(a.category, b.category));

  const total = measured.length;
  const mix = {
    total,
    noPillar: measured.filter((r) => r.pillar === null).length,
    hasTarget: input.targets !== null,
    rows: PILLARS.map((pillar): MixRow => {
      const posts = measured.filter((r) => r.pillar === pillar).length;
      const actual = total > 0 ? Math.round((posts / total) * 100) : null;
      const target = input.targets ? input.targets[pillar] : null;
      return { pillar, posts, actual, target, diff: actual !== null && target !== null ? actual - target : null };
    }).sort((a, b) => rank(a.pillar) - rank(b.pillar)),
  };

  return {
    period: { key: input.period.key, label: input.period.label },
    platform: input.platform,
    periods: periodList(input.now, input.firstPublishedAt),
    cap: input.cap,
    targets: input.targets,
    pillars,
    mix,
    categories,
  };
}

export type PillarsAnswer = ReturnType<typeof buildPillars>;
