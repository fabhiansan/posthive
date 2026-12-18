// The Analytics Posts tab (docs/design/analytics, 8.2 and 8.3): the answer of GET /analytics/posts and the small pure rules the page uses
// to filter, sort, page and draw it. Pure, so they are tested without a screen (analytics-posts.test.ts).
//
// "–" means the platform does not give the number; "0" means it does and it is zero. The server decides which; this file never turns one
// into the other.
import { PLATFORM_NAME, type AnalyticsPlatform, type PlatformFilter } from "./analytics-overview";
import { csvLines } from "./csv";

export type ContentKind = "single" | "carousel" | "reels";

export interface Numbers {
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
  profileVisits: number | null;
  follows: number | null;
  engagement: number | null;
  rate: number | null;
}
export interface PlatformNumbers extends Numbers {
  platform: AnalyticsPlatform;
  /** false = the sync has not read this channel yet. */
  synced: boolean;
}
export type OnlyField = "saves" | "clicks" | "profileVisits" | "follows";

export interface PostRow {
  id: string;
  title: string;
  /** The WIB day the first channel went out, YYYY-MM-DD. */
  date: string;
  pillar: string | null;
  category: string | null;
  format: string;
  kind: ContentKind;
  slides: number | null;
  channels: "Both" | "Instagram" | "LinkedIn";
  designPic: string | null;
  designFigmaUrl: string | null;
  synced: boolean;
  total: Numbers;
  platforms: PlatformNumbers[];
  only: Partial<Record<OnlyField, AnalyticsPlatform>>;
}
export interface ApiPosts {
  month: { key: string; label: string; running: boolean };
  platform: PlatformFilter;
  months: Array<{ key: string; label: string }>;
  contents: PostRow[];
}

// ── The columns (the picker of 8.3) ─────────────────────────────────────────

export type ContextColumn = "pillar" | "format" | "platform" | "designPic" | "designFile";
export type MetricColumn = keyof Numbers;
export type ColumnKey = ContextColumn | MetricColumn;

interface ColumnDef {
  key: ColumnKey;
  /** The picker's label. */
  label: string;
  /** The table's heading. */
  head: string;
}
export const COLUMN_GROUPS: ReadonlyArray<{ title: string; columns: readonly ColumnDef[] }> = [
  {
    title: "Content context (from content plan)",
    columns: [
      { key: "pillar", label: "Pillar & category", head: "Content" },
      { key: "format", label: "Format & slide count", head: "Format" },
      { key: "platform", label: "Platform", head: "Platform" },
      { key: "designPic", label: "Design PIC", head: "Design PIC" },
      { key: "designFile", label: "Design file link", head: "Design file" },
    ],
  },
  {
    title: "Metrics (from platforms)",
    columns: [
      { key: "views", label: "Views", head: "Views" },
      { key: "reach", label: "Unique reach", head: "Reach" },
      { key: "likes", label: "Likes / reactions", head: "Likes" },
      { key: "comments", label: "Comments", head: "Comments" },
      { key: "shares", label: "Shares", head: "Shares" },
      { key: "saves", label: "Saves", head: "Saves" },
      { key: "clicks", label: "Clicks", head: "Clicks" },
      { key: "engagement", label: "Eng.", head: "Eng." },
      { key: "rate", label: "Engagement rate", head: "ER" },
      { key: "profileVisits", label: "Profile visits", head: "Profile visits" },
      { key: "follows", label: "Followers from post", head: "Followers" },
    ],
  },
];

const ALL_COLUMNS: readonly ColumnKey[] = COLUMN_GROUPS.flatMap((g) => g.columns.map((c) => c.key));
const CONTEXT: readonly ColumnKey[] = COLUMN_GROUPS[0]!.columns.map((c) => c.key);
export const HEAD: Record<string, string> = Object.fromEntries(COLUMN_GROUPS.flatMap((g) => g.columns.map((c) => [c.key, c.head])));

/** What the design shows before anyone changes it (8.3: Design PIC, Design file link, Profile visits and Followers are off). */
export const DEFAULT_COLUMNS: readonly ColumnKey[] = ["pillar", "format", "platform", "views", "reach", "likes", "comments", "shares", "saves", "clicks", "engagement", "rate"];

export const hasMetric = (columns: readonly ColumnKey[]): boolean => columns.some((c) => !CONTEXT.includes(c));

/**
 * What was stored in the browser, made safe: only real columns, once each, in the picker's order. A choice with no metric (a table of
 * titles only) or anything that is not a list is the default again.
 */
export function sanitizeColumns(stored: unknown): readonly ColumnKey[] {
  if (!Array.isArray(stored)) return DEFAULT_COLUMNS;
  const picked = ALL_COLUMNS.filter((c) => stored.includes(c));
  return hasMetric(picked) ? picked : DEFAULT_COLUMNS;
}

// ── Filters ─────────────────────────────────────────────────────────────────

export interface Filters {
  search: string;
  pillar: string | null;
  category: string | null;
  format: ContentKind | null;
  slides: number | null;
}
export const NO_FILTERS: Filters = { search: "", pillar: null, category: null, format: null, slides: null };

export const isFiltered = (f: Filters): boolean => f.search.trim() !== "" || f.pillar !== null || f.category !== null || f.format !== null || f.slides !== null;

export function filterRows(rows: readonly PostRow[], f: Filters): PostRow[] {
  const needle = f.search.trim().toLowerCase();
  return rows.filter((r) =>
    (!needle || r.title.toLowerCase().includes(needle)) &&
    (f.pillar === null || r.pillar === f.pillar) &&
    (f.category === null || r.category === f.category) &&
    (f.format === null || r.kind === f.format) &&
    (f.slides === null || (r.kind === "carousel" && r.slides === f.slides)),
  );
}

/** What the month holds, so a dropdown never offers a choice that matches nothing. */
export function filterOptions(rows: readonly PostRow[]): { pillars: string[]; categories: string[]; slides: number[] } {
  const uniq = <T,>(values: Array<T | null>): T[] => [...new Set(values.filter((v): v is T => v !== null))];
  return {
    pillars: uniq(rows.map((r) => r.pillar)).sort(),
    categories: uniq(rows.map((r) => r.category)).sort(),
    slides: uniq(rows.map((r) => (r.kind === "carousel" ? r.slides : null))).sort((a, b) => a - b),
  };
}

// ── Sort ────────────────────────────────────────────────────────────────────

export type SortKey = "date" | MetricColumn;
export interface Sort {
  key: SortKey;
  dir: "asc" | "desc";
}
export const DEFAULT_SORT: Sort = { key: "date", dir: "asc" };

/** A click on a heading: the same column turns round; a new one starts with what a person looks for (biggest number, oldest date). */
export function nextSort(current: Sort, key: SortKey): Sort {
  if (current.key === key) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  return { key, dir: key === "date" ? "asc" : "desc" };
}

/** A dash is always last, whichever way; equal values keep the date, then id, order so the table does not shuffle. */
export function sortRows(rows: readonly PostRow[], sort: Sort): PostRow[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  const steady = (a: PostRow, b: PostRow) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return [...rows].sort((a, b) => {
    if (sort.key === "date") return sign * a.date.localeCompare(b.date) || steady(a, b);
    const x = a.total[sort.key];
    const y = b.total[sort.key];
    if (x === null || y === null) return x === y ? steady(a, b) : x === null ? 1 : -1;
    return sign * (x - y) || steady(a, b);
  });
}

// ── Pages ───────────────────────────────────────────────────────────────────

export const PAGE_SIZE = 25;

export function pageOf<T>(rows: readonly T[], wanted: number): { rows: T[]; page: number; pages: number; from: number; to: number; total: number } {
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.trunc(wanted) || 1), pages);
  const start = (page - 1) * PAGE_SIZE;
  const shown = rows.slice(start, start + PAGE_SIZE);
  return { rows: shown, page, pages, from: shown.length ? start + 1 : 0, to: start + shown.length, total: rows.length };
}

// ── What a cell says ────────────────────────────────────────────────────────

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "5" and "Thu" for 2026-11-05 (a calendar date: no time zone is involved). */
export function dateParts(date: string): { day: number; weekday: string } {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return { day: d, weekday: WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]! };
}

/** The platforms' own names for the numbers, shown when a row is opened (the design: "views / impressions", "reach / unique impr."). */
export const NATIVE: Record<AnalyticsPlatform, Partial<Record<MetricColumn, string>>> = {
  instagram: { views: "views", reach: "reach", likes: "likes", comments: "comments", shares: "shares", saves: "saved", clicks: "n/a", profileVisits: "profile visits", follows: "follows" },
  linkedin: { views: "impressions", reach: "unique impr.", likes: "reactions", comments: "comments", shares: "shares", saves: "n/a", clicks: "clicks", profileVisits: "n/a", follows: "n/a" },
};

export const onlyLabel = (platform: AnalyticsPlatform): string => (platform === "instagram" ? "IG only" : "LinkedIn only");

// ── The export ──────────────────────────────────────────────────────────────

export const postsCsvName = (o: ApiPosts): string => `lilt-posts-${o.month.key}.csv`;

const CSV_HEAD = [
  "Level", "Date", "Title", "Pillar", "Category", "Format", "Slides", "Channels", "Design PIC", "Design file link",
  "Views", "Unique reach", "Likes / reactions", "Comments", "Shares", "Saves", "Clicks", "Eng.", "Engagement rate (%)", "Profile visits", "Followers from post",
];

/**
 * The contents given (the ones on screen, after the filters and in their order) as CSV: every column, whatever the table shows, so the file
 * does not depend on the person's choice of columns. A content is one combined row ("All") and then one row per platform. A number the
 * platform does not give is an empty cell, never a 0.
 */
export function postsCsv(rows: readonly PostRow[]): string {
  const numbers = (n: Numbers) => [n.views, n.reach, n.likes, n.comments, n.shares, n.saves, n.clicks, n.engagement, n.rate, n.profileVisits, n.follows];
  return csvLines([
    CSV_HEAD,
    ...rows.flatMap((r) => {
      const about = [r.date, r.title, r.pillar, r.category, r.format, r.slides, r.channels, r.designPic, r.designFigmaUrl];
      return [
        ["All", ...about, ...numbers(r.total)],
        ...r.platforms.map((p) => [PLATFORM_NAME[p.platform], ...about, ...numbers(p)]),
      ];
    }),
  ]);
}
