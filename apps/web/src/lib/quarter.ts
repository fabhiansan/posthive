// The calendar quarter of a post, in WIB. A quarter that is over locks its posts (the API says the same: PAST_QUARTER).
import { wibDateKey } from "./datetime";
import { quarterMonths } from "./dashboard-format";

/** "2026-Q1" */
export type QuarterKey = string;

/** The quarter of a "YYYY-MM-DD" WIB day. */
export function quarterOfDay(key: string): QuarterKey {
  const [y, m] = key.split("-").map(Number);
  return `${y}-Q${Math.floor((m - 1) / 3) + 1}`;
}

/** "2026-Q1" → "Q1 2026" */
export const quarterLabel = (key: QuarterKey): string => (/^\d{4}-Q[1-4]$/.test(key) ? `${key.slice(5)} ${key.slice(0, 4)}` : key);

/** "2026-Q1" → "Jan – Mar 2026" */
export const quarterSpan = (key: QuarterKey): string => `${quarterMonths(quarterLabel(key))} ${key.slice(0, 4)}`;

/** A quarter key that is before the one we are in. */
export const quarterIsOver = (key: QuarterKey, now: Date = new Date()): boolean => key < quarterOfDay(wibDateKey(now));

/** A post dated in a quarter that is over. No date, or a date that is not one, is never locked. */
export function isPastQuarter(scheduledFor: string | null | undefined, now: Date = new Date()): boolean {
  if (!scheduledFor) return false;
  const at = new Date(scheduledFor);
  if (Number.isNaN(at.getTime()) || at.getTime() <= 0) return false;
  return quarterOfDay(wibDateKey(at)) < quarterOfDay(wibDateKey(now));
}

/** Why a post of a past quarter can only be read. */
export function pastQuarterReason(scheduledFor: string): string {
  return `This post is from ${quarterLabel(quarterOfDay(wibDateKey(new Date(scheduledFor))))}, a quarter that is over. It can be read but no longer changed.`;
}
