// The Analytics Overview (docs/design/analytics, 8.1), worked out from rows the route already read. Pure: no database, no clock of its own,
// so every rule here is tested on plain data (analyticsOverview.test.ts).
//
// The rules, as agreed:
//  - Only Instagram and LinkedIn count. Only published posts count (never a dry run: the route leaves them out).
//  - A content is one row however many channels it went to. It belongs to the WIB month of the channel that went out FIRST.
//  - null means "the platform does not give it" and is shown as "–"; 0 means it gave it and it is zero. A sum of nothing is null.
//  - Engagement: Instagram likes + comments + shares + saves; LinkedIn reactions + comments + shares + clicks.
//    Rate = engagement / reach, from the month's totals, over the posts that gave a reach (both sides of the division).
//  - The running month is compared with the same dates of last month; a finished month with the whole month before it.
//  - New followers are gross gains from the platform's own days (account level), not worked out from posts.
import { normalizeCategory, pillarFor } from "./contentTypes.js";
import { titleOf } from "./contentList.js";
import { addDays, eachDay, utcDay } from "./analyticsDays.js";
import { FIRST_YEAR, LAST_YEAR, contentOf, monthOf, wibKey, wibStart } from "./dashboardData.js";

export type AnalyticsPlatform = "instagram" | "linkedin";
/** The target states that mean the platform took the post (the sync and this page read the same ones). */
export const PUBLISHED_STATUSES = ["post_done", "comment_done", "comment_failed"];
export type PlatformFilter = "all" | AnalyticsPlatform;
export const PLATFORM_ORDER: readonly AnalyticsPlatform[] = ["instagram", "linkedin"];

/** One published channel's lifetime numbers; the fields a platform does not give are null. */
export interface Stat {
  likes: number;
  reposts: number;
  replies: number;
  views: number | null;
  reach: number | null;
  saves: number | null;
  clicks: number | null;
}
export interface TargetRow {
  platform: AnalyticsPlatform;
  publishedAt: Date;
  stats: Stat | null;
}
/** A content (a post job) with the channels that really went out. */
export interface ContentRow {
  id: string;
  content: Record<string, unknown>;
  targets: TargetRow[];
}
export interface DailyRow {
  platform: AnalyticsPlatform;
  /** The platform's own day, YYYY-MM-DD. */
  day: string;
  views: number | null;
  followersGained: number | null;
}
export interface BannerAccount {
  platform: AnalyticsPlatform;
  expiresAt: Date | null;
  /** false for a personal LinkedIn profile: it has no statistics to read. */
  canRead: boolean;
  /** A personal LinkedIn profile (connected, no statistics), told apart from an account whose credentials do not open. */
  personal: boolean;
}

export interface OverviewInput {
  month: string;
  platform: PlatformFilter;
  now: Date;
  /** Contents with a channel published in the month or in the dates compared with (every channel of each, so the first one can be found). */
  contents: ContentRow[];
  /** Account days covering the month and the dates compared with. */
  daily: DailyRow[];
  accounts: BannerAccount[];
  lastSyncedAt: Date | null;
  firstPublishedAt: Date | null;
}

// ── Months ──────────────────────────────────────────────────────────────────

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MAX_MONTHS = 36;

/** "2026-12", or null when it is not a month the calendar covers. */
export function parseMonth(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  const year = Number(value.slice(0, 4));
  return year >= FIRST_YEAR && year <= LAST_YEAR ? value : null;
}

export const labelOf = (key: string): string => `${MONTHS[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}`;
const previousMonth = (key: string): string => {
  const [y, m] = key.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

/** The months a person can pick: this one back to the first one with a published post (newest first, at most three years). */
export function monthList(now: Date, firstPublishedAt: Date | null): Array<{ key: string; label: string }> {
  const firstKey = firstPublishedAt ? wibKey(firstPublishedAt).slice(0, 7) : null;
  const months: Array<{ key: string; label: string }> = [];
  for (let key = wibKey(now).slice(0, 7); months.length < MAX_MONTHS; key = previousMonth(key)) {
    months.push({ key, label: labelOf(key) });
    if (!firstKey || key <= firstKey) break;
  }
  return months;
}

export interface Window {
  key: string;
  label: string;
  running: boolean;
  /** Posts: the instants (WIB days) the window covers, to exclusive. */
  from: Date;
  to: Date;
  /** Account days (the platforms' own), both included. */
  fromDay: string;
  toDay: string;
}

/** The month asked for. The running month stops at today for the account days (nothing is read for a day that is not over). */
export function monthWindow(key: string, now: Date): Window {
  const { start, end } = monthOf(`${key}-01`);
  const running = wibKey(now).slice(0, 7) === key;
  const last = addDays(end, -1);
  const today = utcDay(now);
  return { key, label: labelOf(key), running, from: wibStart(start), to: wibStart(end), fromDay: start, toDay: running && today < last ? today : last };
}

/** What the month is compared with: the same dates of the month before while it is still running, else the whole month before. */
export function compareWindow(key: string, now: Date): Window {
  const prev = previousMonth(key);
  const { start, end } = monthOf(`${prev}-01`);
  const last = addDays(end, -1);
  if (wibKey(now).slice(0, 7) !== key) {
    return { key: prev, label: labelOf(prev), running: false, from: wibStart(start), to: wibStart(end), fromDay: start, toDay: last };
  }
  const endDay = Math.min(Number(wibKey(now).slice(8)), Number(last.slice(8)));
  const toDay = `${prev}-${String(endDay).padStart(2, "0")}`;
  return { key: prev, label: `1–${endDay} ${MONTHS[Number(prev.slice(5)) - 1]}`, running: false, from: wibStart(start), to: wibStart(addDays(toDay, 1)), fromDay: start, toDay };
}

// ── One post ────────────────────────────────────────────────────────────────

export function engagementOf(platform: AnalyticsPlatform, s: Stat): number {
  return s.likes + s.replies + s.reposts + (platform === "instagram" ? s.saves ?? 0 : s.clicks ?? 0);
}

export function formatLabel(content: Record<string, unknown>): string {
  if (content.mediaType === "reel") return "Reels";
  if (content.format !== "carousel") return "Single";
  const slides = Array.isArray(content.mediaUrls) ? content.mediaUrls.length : 0;
  return slides > 1 ? `Carousel · ${slides} slides` : "Carousel";
}

/** The change in percent; null when there is nothing to compare with (a figure can not grow "from nothing"). */
export function changePct(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

export const sum = (values: Array<number | null>): number | null => {
  const given = values.filter((v): v is number => v !== null);
  return given.length ? given.reduce((a, b) => a + b, 0) : null;
};
export const round1 = (n: number): number => Math.round(n * 10) / 10;
export const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

// ── Contents of a window ────────────────────────────────────────────────────

export const firstOut = (c: ContentRow): number => Math.min(...c.targets.map((t) => t.publishedAt.getTime()));

/** The contents whose FIRST channel went out inside the window (a month, or a longer period of the Pillar tab), narrowed to the platforms asked for. */
export function contentsIn<T extends ContentRow>(rows: T[], win: Pick<Window, "from" | "to">, platforms: readonly AnalyticsPlatform[]): T[] {
  return rows
    .filter((c) => c.targets.length > 0 && firstOut(c) >= win.from.getTime() && firstOut(c) < win.to.getTime())
    .filter((c) => c.targets.some((t) => platforms.includes(t.platform)));
}

const targetsOf = (rows: ContentRow[], platform: AnalyticsPlatform): TargetRow[] => rows.flatMap((c) => c.targets.filter((t) => t.platform === platform));

export interface PlatformTotals {
  views: number | null;
  engagement: number | null;
  rate: number | null;
  posts: number;
}

/** One platform's numbers over some contents (the Mirroring tab asks it for one content at a time). */
export function totalsOf(rows: ContentRow[], platform: AnalyticsPlatform): PlatformTotals {
  const withStats = targetsOf(rows, platform).filter((t): t is TargetRow & { stats: Stat } => t.stats !== null);
  const withReach = withStats.filter((t) => t.stats.reach !== null);
  const reach = sum(withStats.map((t) => t.stats.reach)); // a null reach adds nothing
  const engagementOfReach = withReach.reduce((a, t) => a + engagementOf(platform, t.stats), 0);
  return {
    views: sum(withStats.map((t) => t.stats.views)),
    engagement: withStats.length ? withStats.reduce((a, t) => a + engagementOf(platform, t.stats), 0) : null,
    rate: reach && reach > 0 ? round1((engagementOfReach / reach) * 100) : null,
    posts: rows.filter((c) => c.targets.some((t) => t.platform === platform)).length,
  };
}

// ── Top and Bottom ──────────────────────────────────────────────────────────

export interface RankedContent {
  id: string;
  title: string;
  pillar: string | null;
  category: string | null;
  format: string;
  channels: "Both" | "Instagram" | "LinkedIn";
  engagement: number;
  views: number;
}

/** Contents with numbers, best first (engagement, then views, then id so the order never shuffles). Only the picked platforms' numbers count. */
export function rankContents(rows: ContentRow[], platforms: readonly AnalyticsPlatform[]): RankedContent[] {
  const ranked: RankedContent[] = [];
  for (const c of rows) {
    const own = c.targets.filter((t): t is TargetRow & { stats: Stat } => platforms.includes(t.platform) && t.stats !== null);
    if (own.length === 0) continue;
    const category = normalizeCategory(c.content.category);
    const where = new Set(c.targets.map((t) => t.platform));
    ranked.push({
      id: c.id,
      title: titleOf(c.content),
      pillar: text(c.content.pillar) || (category ? pillarFor(category) : null),
      category: category ?? (text(c.content.category).slice(0, 60) || null),
      format: formatLabel(c.content),
      channels: where.size === 2 ? "Both" : where.has("instagram") ? "Instagram" : "LinkedIn",
      engagement: own.reduce((a, t) => a + engagementOf(t.platform, t.stats), 0),
      views: own.reduce((a, t) => a + (t.stats.views ?? 0), 0),
    });
  }
  return ranked.sort((a, b) => b.engagement - a.engagement || b.views - a.views || (a.id < b.id ? -1 : 1));
}

const TOP = 5;

/** The best five and the weakest five (weakest first). The Bottom never repeats the Top, and with five or fewer contents there is none. */
export function splitTopBottom(ranked: RankedContent[]): { top: RankedContent[]; bottom: RankedContent[] } {
  const top = ranked.slice(0, TOP);
  const bottom = ranked.slice(TOP).slice(-TOP).reverse(); // after the Top, so never a repeat; empty with five or fewer
  return { top, bottom };
}

// ── The banner ──────────────────────────────────────────────────────────────

/** `personal`: no account of the platform can be read, but a personal LinkedIn profile is connected (it needs a Company Page). */
export type ConnectionStatus = "connected" | "expiring" | "reconnect" | "not_connected" | "personal";
export interface BannerPlatform {
  platform: AnalyticsPlatform;
  status: ConnectionStatus;
  daysLeft: number | null;
  accounts: number;
}
const EXPIRY_WARN_MS = 7 * 86_400_000;
const RANK: Record<Exclude<ConnectionStatus, "personal">, number> = { not_connected: 0, connected: 1, expiring: 2, reconnect: 3 };

/**
 * Where each platform stands. The worst account decides. Instagram's token is renewed by the refresh cron, so it is only a problem once it
 * ran out; a LinkedIn token is the person's business a week before it does.
 */
export function accountBanner(accounts: BannerAccount[], now: Date): BannerPlatform[] {
  return PLATFORM_ORDER.map((platform) => {
    const own = accounts.filter((a) => a.platform === platform && a.canRead);
    if (!own.length && accounts.some((a) => a.platform === platform && a.personal)) return { platform, status: "personal" as const, daysLeft: null, accounts: 0 };
    let status: Exclude<ConnectionStatus, "personal"> = own.length ? "connected" : "not_connected";
    let daysLeft: number | null = null;
    for (const a of own) {
      const left = a.expiresAt ? a.expiresAt.getTime() - now.getTime() : null;
      const next: Exclude<ConnectionStatus, "personal"> = left !== null && left <= 0 ? "reconnect" : platform === "linkedin" && left !== null && left < EXPIRY_WARN_MS ? "expiring" : "connected";
      if (RANK[next] > RANK[status]) status = next;
      if (next === "expiring") daysLeft = Math.min(daysLeft ?? Infinity, Math.ceil((left as number) / 86_400_000));
    }
    return { platform, status, daysLeft: status === "expiring" ? daysLeft : null, accounts: own.length };
  });
}

// ── The answer ──────────────────────────────────────────────────────────────

interface Split<T> {
  total: T | null;
  byPlatform: Partial<Record<AnalyticsPlatform, T | null>>;
}

export function buildOverview(input: OverviewInput) {
  const { now } = input;
  const platforms: AnalyticsPlatform[] = input.platform === "all" ? [...PLATFORM_ORDER] : [input.platform];
  const win = monthWindow(input.month, now);
  const cmp = compareWindow(input.month, now);
  const current = contentsIn(input.contents, win, platforms);
  const previous = contentsIn(input.contents, cmp, platforms);

  const split = (pick: (t: PlatformTotals) => number | null, from: ContentRow[]): Split<number> => {
    const byPlatform: Split<number>["byPlatform"] = {};
    for (const p of platforms) byPlatform[p] = pick(totalsOf(from, p));
    return { total: sum(platforms.map((p) => byPlatform[p] ?? null)), byPlatform };
  };
  const views = split((t) => t.views, current);
  const engagement = split((t) => t.engagement, current);

  const gains = (from: string, to: string): Split<number> => {
    const byPlatform: Split<number>["byPlatform"] = {};
    for (const p of platforms) byPlatform[p] = sum(input.daily.filter((d) => d.platform === p && d.day >= from && d.day <= to).map((d) => d.followersGained));
    return { total: sum(platforms.map((p) => byPlatform[p] ?? null)), byPlatform };
  };
  const followers = gains(win.fromDay, win.toDay);

  const rate: Partial<Record<AnalyticsPlatform, number | null>> = {};
  for (const p of platforms) rate[p] = totalsOf(current, p).rate;

  const both = current.filter((c) => new Set(c.targets.map((t) => t.platform)).size === 2).length;
  const postsByPlatform: Partial<Record<AnalyticsPlatform, number>> = {};
  for (const p of platforms) postsByPlatform[p] = totalsOf(current, p).posts;

  // a daily point per day so far; a day the platform gave nothing for is null (a gap in the line), never 0
  const days = eachDay(win.fromDay, win.toDay).map((day) => {
    const point: { day: string; instagram?: number | null; linkedin?: number | null } = { day };
    for (const p of platforms) point[p] = sum(input.daily.filter((d) => d.platform === p && d.day === day).map((d) => d.views));
    return point;
  });
  const updating = addDays(utcDay(now), -2); // the last two whole days are still corrected by the platforms (up to 48 hours)

  const ranked = rankContents(current, platforms);

  return {
    month: { key: win.key, label: win.label, running: win.running },
    platform: input.platform,
    compare: { label: cmp.label },
    months: monthList(now, input.firstPublishedAt),
    sync: { lastSyncedAt: input.lastSyncedAt ? input.lastSyncedAt.toISOString() : null, platforms: accountBanner(input.accounts, now) },
    cards: {
      views: { ...views, change: changePct(views.total, split((t) => t.views, previous).total) },
      engagement: { ...engagement, change: changePct(engagement.total, split((t) => t.engagement, previous).total) },
      engagementRate: { byPlatform: rate, total: platforms.length === 1 ? rate[platforms[0]!] ?? null : null },
      followers: { ...followers, change: changePct(followers.total, gains(cmp.fromDay, cmp.toDay).total) },
      posts: {
        total: current.length,
        both: input.platform === "all" ? both : null,
        one: input.platform === "all" ? current.length - both : null,
        byPlatform: postsByPlatform,
        delta: current.length - previous.length,
      },
    },
    /** Contents published in the month that have no numbers yet (or only some of their channels do). */
    noDataPosts: current.filter((c) => c.targets.some((t) => platforms.includes(t.platform) && t.stats === null)).length,
    daily: { days, updatingFrom: days.length > 0 && updating <= win.toDay ? (updating < win.fromDay ? win.fromDay : updating) : null },
    ...splitTopBottom(ranked),
  };
}

export type Overview = ReturnType<typeof buildOverview>;
