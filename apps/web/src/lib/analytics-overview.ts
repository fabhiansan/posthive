// The Analytics Overview page (docs/design/analytics, 8.1): the answer of GET /analytics/overview and the small pure rules the page uses
// to draw it. Pure, so they are tested without a screen (analytics-overview.test.ts).
//
// "–" means the platform does not give the number; "0" means it does and it is zero. The server decides which; this file never turns
// one into the other.

import { csvLines } from "./csv";

export type AnalyticsPlatform = "instagram" | "linkedin";
export type PlatformFilter = "all" | AnalyticsPlatform;
export const PLATFORMS: readonly AnalyticsPlatform[] = ["instagram", "linkedin"];
export const PLATFORM_NAME: Record<AnalyticsPlatform, string> = { instagram: "Instagram", linkedin: "LinkedIn" };

type ByPlatform = Partial<Record<AnalyticsPlatform, number | null>>;

export interface OverviewDay {
  day: string;
  instagram?: number | null;
  linkedin?: number | null;
}
export interface OverviewContent {
  id: string;
  title: string;
  pillar: string | null;
  category: string | null;
  format: string;
  channels: "Both" | "Instagram" | "LinkedIn";
  engagement: number;
  views: number;
}
/** `personal`: only a personal LinkedIn profile is connected; it has no statistics, so the numbers need a Company Page. */
export type ConnectionStatus = "connected" | "expiring" | "reconnect" | "not_connected" | "personal";
export interface BannerPlatform {
  platform: AnalyticsPlatform;
  status: ConnectionStatus;
  daysLeft: number | null;
  accounts: number;
}
interface Counted {
  total: number | null;
  byPlatform: ByPlatform;
  change: number | null;
}

export interface ApiOverview {
  month: { key: string; label: string; running: boolean };
  platform: PlatformFilter;
  compare: { label: string };
  months: Array<{ key: string; label: string }>;
  sync: { lastSyncedAt: string | null; platforms: BannerPlatform[] };
  cards: {
    views: Counted;
    engagement: Counted;
    engagementRate: { total: number | null; byPlatform: ByPlatform };
    followers: Counted;
    posts: { total: number; both: number | null; one: number | null; byPlatform: Partial<Record<AnalyticsPlatform, number>>; delta: number };
  };
  noDataPosts: number;
  daily: { days: OverviewDay[]; updatingFrom: string | null };
  top: OverviewContent[];
  bottom: OverviewContent[];
}

// ── Numbers ─────────────────────────────────────────────────────────────────

export const formatCount = (n: number | null): string => (n === null ? "–" : n.toLocaleString("en-US"));
export const formatRate = (n: number | null): string => (n === null ? "–" : `${n.toFixed(1)}%`);
export const formatFollowers = (n: number | null): string => (n === null ? "–" : `+${n.toLocaleString("en-US")}`);

export type Trend = "up" | "down" | "flat" | "none";
export interface Badge {
  tone: Trend;
  text: string;
}

/** The change against the compared dates: a percent, or a dash when there is nothing to compare with. */
export function changeBadge(change: number | null): Badge {
  if (change === null) return { tone: "none", text: "–" };
  return { tone: change > 0 ? "up" : change < 0 ? "down" : "flat", text: `${Math.abs(change)}%` };
}

/** Posts are a count, so they are compared as a number of posts. */
export function postsDelta(delta: number): Badge {
  if (delta === 0) return { tone: "flat", text: "No change" };
  const n = Math.abs(delta);
  return { tone: delta > 0 ? "up" : "down", text: `${n} ${n === 1 ? "post" : "posts"}` };
}

// ── Dates (WIB for what the app did, the platform's own day for what the platform counted) ──

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The month we are in, WIB, named the way the server names its months ("Dec 2026"). */
export function currentMonth(now: Date): { key: string; label: string } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit" }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  return { key: `${year}-${month}`, label: `${MONTHS[Number(month) - 1]} ${year}` };
}

/** "5 Nov" for 2026-11-05. */
export function dayLabel(day: string): string {
  return `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;
}

/** "Last synced 15 Dec 2026, 02:00" in WIB. */
export function syncLine(iso: string | null): string {
  if (!iso) return "Not synced yet";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `Last synced ${get("day")} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")}`;
}

// ── The banner ──────────────────────────────────────────────────────────────

export interface BannerItem {
  platform: AnalyticsPlatform;
  tone: "ok" | "warn" | "bad" | "off";
  text: string;
  /** What the person can do about it: the OAuth trip again, the first connection, or a Company Page next to a personal profile. */
  action: "reconnect" | "connect" | "page" | null;
}

export function bannerItems(platforms: BannerPlatform[]): BannerItem[] {
  const items: BannerItem[] = [];
  for (const platform of PLATFORMS) {
    const p = platforms.find((x) => x.platform === platform);
    if (!p) continue;
    const name = PLATFORM_NAME[platform];
    if (p.status === "connected") items.push({ platform, tone: "ok", text: `${name} connected`, action: null });
    else if (p.status === "expiring") {
      const n = p.daysLeft ?? 0;
      items.push({ platform, tone: "warn", text: `${name} · access expires in ${n} ${n === 1 ? "day" : "days"}`, action: "reconnect" });
    } else if (p.status === "reconnect") items.push({ platform, tone: "bad", text: `${name} · reconnect needed`, action: "reconnect" });
    else if (p.status === "personal") items.push({ platform, tone: "warn", text: `${name} · personal profile, stats need a Company Page`, action: "page" });
    else items.push({ platform, tone: "off", text: `${name} not connected`, action: "connect" });
  }
  return items;
}

// ── The chart ───────────────────────────────────────────────────────────────

/**
 * One chart row: a solid value per platform up to the days the platforms are still correcting, and a dashed "tail" series for the rest.
 * The tail starts one day early so the two lines meet.
 */
export interface ChartRow {
  day: string;
  label: string;
  updating: boolean;
  instagram?: number | null;
  instagramTail?: number | null;
  linkedin?: number | null;
  linkedinTail?: number | null;
  /** The day has a value and so do neither of its neighbours: a line of one point draws nothing, so the chart gives it a dot. */
  instagramLone?: boolean;
  linkedinLone?: boolean;
}

export function chartRows(days: OverviewDay[], updatingFrom: string | null, platforms: readonly AnalyticsPlatform[]): ChartRow[] {
  const boundary = updatingFrom === null ? -1 : days.findIndex((d) => d.day >= updatingFrom);
  return days.map((d, i) => {
    const row: ChartRow = { day: d.day, label: dayLabel(d.day), updating: boundary !== -1 && i >= boundary };
    for (const p of platforms) {
      const v = d[p] ?? null;
      row[`${p}Lone`] = v !== null && (days[i - 1]?.[p] ?? null) === null && (days[i + 1]?.[p] ?? null) === null;
      row[p] = boundary === -1 || i < boundary ? v : null;
      row[`${p}Tail`] = boundary !== -1 && i >= boundary - 1 ? v : null;
    }
    return row;
  });
}

/** Nothing published, no number and no day with a value: the page says so instead of drawing zeroes. */
export function isEmptyOverview(o: ApiOverview): boolean {
  const c = o.cards;
  const hasNumber = [c.views.total, c.engagement.total, c.followers.total].some((n) => n !== null);
  const hasDay = o.daily.days.some((d) => PLATFORMS.some((p) => (d[p] ?? null) !== null));
  return c.posts.total === 0 && !hasNumber && !hasDay;
}

// ── The export ──────────────────────────────────────────────────────────────

export const overviewCsvName = (o: ApiOverview): string => `lilt-analytics-${o.month.key}.csv`;

/**
 * What is on the screen, as one CSV: the period, the summary per platform, the views of each day, and the Top and Bottom lists.
 * Blocks are told apart by a blank line. A number the platform does not give is an empty cell, never a 0.
 */
export function overviewCsv(o: ApiOverview): string {
  const shown: readonly AnalyticsPlatform[] = o.platform === "all" ? PLATFORMS : [o.platform];
  const perPlatform = (by: ByPlatform) => shown.map((p) => by[p] ?? null);
  const c = o.cards;

  const summary = (label: string, counted: { total: number | null; byPlatform: ByPlatform }, change: number | null = null) =>
    [label, ...perPlatform(counted.byPlatform), counted.total, change];

  const dayRows = o.daily.days.map((d) => [d.day, ...shown.map((p) => d[p] ?? null), o.daily.updatingFrom !== null && d.day >= o.daily.updatingFrom ? "Yes" : "No"]);
  const list = (title: string, items: OverviewContent[]) =>
    items.length === 0 ? [] : [
      [],
      [title],
      ["Rank", "Title", "Pillar", "Category", "Format", "Channels", "Engagement", "Views"],
      ...items.map((x, i) => [i + 1, x.title, x.pillar, x.category, x.format, x.channels, x.engagement, x.views]),
    ];

  return csvLines([
    ["Period", o.month.label],
    ["Platform", o.platform === "all" ? "All platforms" : PLATFORM_NAME[o.platform]],
    ["Compared with", o.compare.label],
    [],
    ["Summary"],
    ["Metric", ...shown.map((p) => PLATFORM_NAME[p]), "Total", `Change vs ${o.compare.label} (%)`],
    summary("Views", c.views, c.views.change),
    summary("Engagement", c.engagement, c.engagement.change),
    summary("Engagement rate (%)", c.engagementRate),
    summary("New followers", c.followers, c.followers.change),
    summary("Posts published", { total: c.posts.total, byPlatform: c.posts.byPlatform }),
    ["Posts published, change vs " + o.compare.label + " (posts)", ...shown.map(() => null), c.posts.delta, null],
    [],
    ["Views per day"],
    ["Date", ...shown.map((p) => (p === "instagram" ? "Instagram views" : "LinkedIn impressions")), "Still updating"],
    ...dayRows,
    ...list("Top 5 contents", o.top),
    ...list("Bottom 5 contents", o.bottom),
  ]);
}
