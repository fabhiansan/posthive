// Plan the Quarter: WHERE the items fall. The server decides the slots (date, platform, accounts); the AI only fills the content.
// Even distribution over the WIB days left in the quarter, shifted away from days already taken. Pure.
//
// NOT Analytics-backed on purpose (spec 7.3 / 17): the stored post statistics are cumulative snapshots, not a per-weekday series,
// and no sufficiency policy is approved, so every platform group uses the even-distribution fallback and the explanation says so.
import { addDays } from "../dashboardData.js";
import type { Scope } from "./core.js";

/** platform -> the WIB days already taken: `hard` by a scheduled or published post, `soft` by a draft that has a future date. */
export interface Occupancy { hard: Map<string, Set<string>>; soft: Map<string, Set<string>> }

export interface Slot { plannedDate: string; platform: string; accountIds: string[]; orderIndex: number }
export interface ScheduleResult {
  slots: Slot[];
  shifted: number;
  /** A slot that could only go on a day a dated draft already has (still shown to the person). */
  softOverlaps: Array<{ platform: string; date: string }>;
  /** A slot that had no other day (the platform's every day is taken by a scheduled post). */
  hardOverlaps: Array<{ platform: string; date: string }>;
  dropped: number;
}

export interface ScheduleInput {
  /** First and last (inclusive) WIB day that can hold an item. */
  from: string;
  to: string;
  platforms: Array<{ platform: string; accountIds: string[] }>;
  postsPerWeek: number;
  scope: Scope;
  occupancy: Occupancy;
}

export const dayCount = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
/** The i-th of n evenly spaced offsets over `days` days. */
const even = (i: number, n: number, days: number) => Math.floor(((i + 0.5) * days) / n);

export function computeSlots(input: ScheduleInput): ScheduleResult {
  const days = dayCount(input.from, input.to);
  const result: ScheduleResult = { slots: [], shifted: 0, softOverlaps: [], hardOverlaps: [], dropped: 0 };
  if (days < 1 || input.platforms.length === 0) return result;

  const total = Math.round((input.postsPerWeek * days) / 7);
  // the (platform, ideal offset) of every wanted item, in order
  const wanted: Array<{ p: number; offset: number }> = [];
  if (input.scope === "per_platform") {
    const n = clamp(total, 1, days);
    input.platforms.forEach((_, p) => { for (let i = 0; i < n; i++) wanted.push({ p, offset: even(i, n, days) }); });
  } else {
    const n = clamp(total, 1, days);
    for (let i = 0; i < n; i++) wanted.push({ p: i % input.platforms.length, offset: even(i, n, days) });
  }

  const used = input.platforms.map(() => new Set<number>());
  const keyAt = (offset: number) => addDays(input.from, offset);
  for (const { p, offset } of wanted) {
    const { platform, accountIds } = input.platforms[p];
    const hard = input.occupancy.hard.get(platform) ?? new Set<string>();
    const soft = input.occupancy.soft.get(platform) ?? new Set<string>();
    // nearest day first (earlier on a tie), three passes: free, only a dated draft there, any unused day
    const order = Array.from({ length: days }, (_, d) => d).filter((d) => !used[p].has(d)).sort((a, b) => Math.abs(a - offset) - Math.abs(b - offset) || a - b);
    const pick = order.find((d) => !hard.has(keyAt(d)) && !soft.has(keyAt(d))) ?? order.find((d) => !hard.has(keyAt(d))) ?? order[0];
    if (pick === undefined) { result.dropped += 1; continue; }
    used[p].add(pick);
    const date = keyAt(pick);
    if (pick !== offset) result.shifted += 1;
    if (hard.has(date)) result.hardOverlaps.push({ platform, date });
    else if (soft.has(date)) result.softOverlaps.push({ platform, date });
    result.slots.push({ plannedDate: date, platform, accountIds, orderIndex: 0 });
  }

  const rank = new Map(input.platforms.map((x, i) => [x.platform, i]));
  result.slots.sort((a, b) => a.plannedDate.localeCompare(b.plannedDate) || (rank.get(a.platform) ?? 0) - (rank.get(b.platform) ?? 0));
  result.slots.forEach((s, i) => { s.orderIndex = i; });
  return result;
}

/** What the person is told about the distribution: plain, honest about Analytics, and about every day that was avoided. */
export function explainDistribution(i: {
  quarterLabel: string; from: string; to: string; postsPerWeek: number; scope: Scope; platforms: Array<{ platform: string; label: string }>; result: ScheduleResult;
  existing: { hard: number; soft: number };
}): string {
  const { result: r } = i;
  const labels = i.platforms.map((p) => p.label);
  const scope = i.scope === "all_platforms" ? `${i.postsPerWeek} per week across ${labels.join(", ")}` : `${i.postsPerWeek} per week on each of ${labels.join(", ")}`;
  const lines = [
    `${r.slots.length} items for ${i.quarterLabel} (${i.from} to ${i.to}, WIB), ${scope}, spread evenly across the days that are left.`,
    `These dates are not based on Analytics: PostHive does not yet store each post's performance measured at a fixed time after publishing, which a fair weekday comparison needs, so ${labels.join(", ")} each get an even spread. Planned dates are editorial dates, not publishing times.`,
  ];
  const unplanned = i.platforms.filter((p) => !r.slots.some((s) => s.platform === p.platform)).map((p) => p.label);
  if (unplanned.length > 0) {
    lines.push(`No item was planned for ${unplanned.join(", ")}${i.scope === "all_platforms" ? `: ${i.postsPerWeek} per week shared across all platforms gives fewer items than platforms, and they are given out in turn. Raise the frequency or count it per platform to include ${unplanned.length > 1 ? "them" : "it"}.` : "."}`);
  }
  if (i.existing.hard > 0) lines.push(`${i.existing.hard} already scheduled post(s) in this period were left untouched and their days were avoided where possible.`);
  if (i.existing.soft > 0) lines.push(`${i.existing.soft} draft(s) with a future date in this period were left untouched; days they use were avoided where possible.`);
  if (r.shifted > 0) lines.push(`${r.shifted} item(s) moved a few days from their even spot to avoid those days.`);
  if (r.softOverlaps.length > 0) lines.push(`Overlap with a dated draft: ${r.softOverlaps.map((o) => `${o.platform} ${o.date}`).join(", ")}.`);
  if (r.hardOverlaps.length > 0) lines.push(`Overlap with a scheduled post (no other day was free): ${r.hardOverlaps.map((o) => `${o.platform} ${o.date}`).join(", ")}.`);
  if (r.dropped > 0) lines.push(`${r.dropped} item(s) did not fit in the days left and were not planned.`);
  return lines.join(" ");
}
