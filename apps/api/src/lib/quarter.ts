// The calendar quarter of a post, in WIB (the app schedules in WIB). A quarter that is over locks its posts: Marketing can read
// them (Plan Quartal) but not change them.
import type { Prisma } from "@prisma/client";
import { FIRST_YEAR, LAST_YEAR, realDate, wibKey, wibStart } from "./dashboardData.js";

/** "2026-Q1": the year and the quarter. */
export type QuarterKey = `${number}-Q${1 | 2 | 3 | 4}`;

export function isQuarterKey(value: unknown): value is QuarterKey {
  if (typeof value !== "string" || !/^\d{4}-Q[1-4]$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= FIRST_YEAR && year <= LAST_YEAR;
}

/** The quarter a WIB day is in. */
export function quarterOfDay(key: string): QuarterKey {
  const [y, m] = key.split("-").map(Number);
  return `${y}-Q${Math.floor((m - 1) / 3) + 1}` as QuarterKey;
}

/** The quarter of an instant. */
export const quarterKey = (d: Date): QuarterKey => quarterOfDay(wibKey(d));

/** "Q1 2026" */
export const quarterLabel = (key: QuarterKey): string => `${key.slice(5)} ${key.slice(0, 4)}`;

/** The quarter's first instant and the first instant AFTER it. */
export function quarterRange(key: QuarterKey): { from: Date; to: Date } {
  const year = Number(key.slice(0, 4));
  const q = Number(key.slice(6));
  const first = (y: number, month: number) => wibStart(`${y}-${String(month).padStart(2, "0")}-01`);
  return { from: first(year, (q - 1) * 3 + 1), to: q === 4 ? first(year + 1, 1) : first(year, q * 3 + 1) };
}

/** A post dated in a quarter that is over. A post with no date (or the epoch) is never locked. */
export function isPastQuarter(scheduledFor: Date | null | undefined, now: Date = new Date()): boolean {
  const date = realDate(scheduledFor);
  return date !== null && quarterKey(date) < quarterKey(now);
}

/** What a write answers for a locked post. */
export function pastQuarterMessage(scheduledFor: Date): string {
  return `This post is from ${quarterLabel(quarterKey(scheduledFor))}, a quarter that is over. It can be read but no longer changed.`;
}
export const PAST_QUARTER = "PAST_QUARTER";

/** The longest a plan's name may be. */
export const PLAN_NAME_MAX = 120;

/** "Q1 2026 Content Plan": named after the quarter most of the dates fall in (the earlier one on a tie); no date, no name. */
export function defaultPlanName(dates: (Date | null | undefined)[]): string | null {
  const tally = new Map<QuarterKey, number>();
  for (const d of dates) {
    const date = realDate(d);
    if (date) tally.set(quarterKey(date), (tally.get(quarterKey(date)) ?? 0) + 1);
  }
  const best = [...tally.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  return best ? `${quarterLabel(best[0])} Content Plan` : null;
}

/**
 * The posts of one quarter. A post with no date (or the epoch the API saves for "no date") is read as belonging to the quarter
 * we are in: it has to be somewhere, and "to do" is now.
 */
export function quarterWhere(key: QuarterKey, now: Date = new Date()): Prisma.PostJobWhereInput {
  const { from, to } = quarterRange(key);
  const dated: Prisma.PostJobWhereInput = { scheduledFor: { gte: from, lt: to } };
  if (key !== quarterKey(now)) return dated;
  return { OR: [dated, { scheduledFor: null }, { scheduledFor: { lte: new Date(0) } }] };
}

export interface QuarterCount {
  key: QuarterKey;
  count: number;
}

/** The quarters that have posts, newest first, with their counts; the current quarter is always there, even empty. */
export function quarterCounts(dates: (Date | null)[], now: Date = new Date()): QuarterCount[] {
  const current = quarterKey(now);
  const tally = new Map<QuarterKey, number>([[current, 0]]);
  for (const d of dates) {
    const key = realDate(d) ? quarterKey(d as Date) : current;
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  return [...tally.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => (a.key < b.key ? 1 : -1));
}
