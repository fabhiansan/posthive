// The Analytics "Pillar & format" tab (docs/design/analytics, 8.4): the answer of GET /analytics/pillars and the small pure rules the page
// uses to draw it. Pure, so they are tested without a screen (analytics-pillars.test.ts).
//
// "–" means there is no number to average; "0" is a real zero. The server decides which; this file never turns one into the other.
import { PILLARS, type Category, type Pillar } from "./contentTypes";
import type { PlatformFilter } from "./analytics-overview";

export { PILLARS, type Category, type Pillar };

export type Targets = Record<Pillar, number>;

interface Averages {
  posts: number;
  /** Contents with numbers: the averages are over these. */
  sample: number;
  /** false = too few to lean on. */
  enough: boolean;
  avgViews: number | null;
  avgReach: number | null;
  avgRate: number | null;
}
export interface PillarRow extends Averages {
  pillar: Pillar | null;
}
export interface CategoryRow extends Averages {
  category: Category | null;
  pillar: Pillar | null;
}
export interface MixRow {
  pillar: Pillar;
  posts: number;
  actual: number | null;
  target: number | null;
  diff: number | null;
}

export interface ApiPillars {
  period: { key: string; label: string };
  platform: PlatformFilter;
  periods: Array<{ key: string; label: string }>;
  /** The most contents the answer reads, when the period was cut at it; null otherwise. */
  cap: number | null;
  targets: Targets | null;
  pillars: PillarRow[];
  mix: { total: number; noPillar: number; hasTarget: boolean; rows: MixRow[] };
  categories: CategoryRow[];
}

// ── The period ──────────────────────────────────────────────────────────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Year to date as the server names it ("Jan–Dec 2026"; in January just "Jan 2026"), for the picker before the first answer. WIB. */
export function ytdPeriod(now: Date): { key: string; label: string } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit" }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "";
  const month = Number(parts.find((p) => p.type === "month")?.value ?? "1");
  return { key: "ytd", label: month === 1 ? `Jan ${year}` : `Jan–${MONTHS[month - 1]} ${year}` };
}

/**
 * What `?month=` may hold. The Pillar tab reads year to date ("ytd"), a year ("2025") or a month; the other tabs know only a month, so
 * a year or year to date is no choice there (null: the month we are in).
 */
export function periodParam(value: string | null, tab: "overview" | "posts" | "pillars" | "mirroring"): string | null {
  if (value === null) return null;
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return value;
  if (tab === "pillars" && (value === "ytd" || /^\d{4}$/.test(value))) return value;
  return null;
}

// ── Bars ────────────────────────────────────────────────────────────────────

/** Width of a bar in percent: the value over the biggest of its table. A real value is never drawn as nothing; no number is an empty bar. */
export function barPercent(value: number | null, max: number | null): number {
  if (value === null || max === null || max <= 0 || value <= 0) return 0;
  return Math.min(100, Math.max(2, (value / max) * 100));
}

/** Where a share or a target sits on a 0–100 bar. */
export const markerPercent = (value: number | null): number => (value === null ? 0 : Math.min(100, Math.max(0, value)));

// ── The target ──────────────────────────────────────────────────────────────

export interface DiffBadge {
  tone: "over" | "on" | "under";
  text: string;
}

/** Actual minus target in points: within 5 either way is on plan (grey), more is over (blue), less is under (red). */
export function diffBadge(diff: number | null): DiffBadge | null {
  if (diff === null) return null;
  const text = `${diff > 0 ? "+" : diff < 0 ? "−" : ""}${Math.abs(diff)} pts`;
  return { tone: diff > 5 ? "over" : diff < -5 ? "under" : "on", text };
}

export const pillarLabel = (pillar: string | null): string => pillar ?? "No pillar";
export const categoryLabel = (category: string | null): string => category ?? "Uncategorized";

export type TargetInput = Record<Pillar, string>;

const wholeOf = (v: string): number | null => (v === "" ? 0 : /^\d+$/.test(v) && Number(v) <= 100 ? Number(v) : null);

/** The sum of the boxes (an empty one is 0). A box that is not a number counts 0, the problem says so. */
export const targetTotal = (input: TargetInput): number => PILLARS.reduce((sum, p) => sum + (wholeOf(input[p]) ?? 0), 0);

/** Why the boxes cannot be saved yet, or null when they can: four whole numbers 0–100 that add up to exactly 100. */
export function targetProblem(input: TargetInput): string | null {
  if (PILLARS.some((p) => wholeOf(input[p]) === null)) return "Use whole numbers from 0 to 100";
  const total = targetTotal(input);
  if (total < 100) return `${100 - total} left to assign`;
  if (total > 100) return `${total - 100} over 100`;
  return null;
}

/** The numbers to save. Only call it when `targetProblem` is null. */
export const targetsFrom = (input: TargetInput): Targets => Object.fromEntries(PILLARS.map((p) => [p, wholeOf(input[p]) ?? 0])) as Targets;
