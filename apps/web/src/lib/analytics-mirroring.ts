// The Analytics "Mirroring" tab (docs/design/analytics, 8.5): the answer of GET /analytics/mirroring and the small pure rules the page uses
// to draw it. Pure, so they are tested without a screen (analytics-mirroring.test.ts).
//
// A difference is always LinkedIn against Instagram. "–" means there is nothing to compare; the server decides when, this file never
// turns it into a number.
import type { AnalyticsPlatform, BannerPlatform } from "./analytics-overview";
import { categoryLabel, type Category } from "./analytics-pillars";
import { csvLines } from "./csv";

export interface Side {
  views: number | null;
  engagement: number | null;
  rate: number | null;
}
export type Stronger = AnalyticsPlatform | "even" | null;

export interface MirrorRow {
  id: string;
  title: string;
  date: string;
  category: Category | null;
  instagram: Side;
  linkedin: Side;
  viewsDiff: number | null;
  engagementDiff: number | null;
  stronger: Stronger;
}

export interface PatternRow {
  category: Category | null;
  /** Contents with views on both sides. */
  n: number;
  enough: boolean;
  instagramViews: number;
  linkedinViews: number;
  diff: number | null;
}

export interface Setup {
  readable: Record<AnalyticsPlatform, boolean>;
  mirroringGroup: boolean;
}

export interface ApiMirroring {
  month: { key: string; label: string; running: boolean };
  months: Array<{ key: string; label: string }>;
  /** January to the month: what the pattern per category covers. */
  patternPeriod: { label: string };
  cap: number | null;
  setup: Setup;
  sync: { lastSyncedAt: string | null; platforms: BannerPlatform[] };
  contents: MirrorRow[];
  categories: PatternRow[];
}

/** The fewest contents a category needs before the page may name it (the server's MIN_SAMPLE). */
const MIN_SAMPLE = 5;

export const diffText = (diff: number | null): string => (diff === null ? "–" : diff > 0 ? `+${diff}%` : diff < 0 ? `−${-diff}%` : "0%");

const STRONGER: Record<Exclude<Stronger, null>, string> = { linkedin: "LinkedIn", instagram: "Instagram", even: "Even" };
export const strongerText = (s: Stronger): string => (s === null ? "–" : STRONGER[s]);

/**
 * How far a category's bar reaches on its own half of the chart, in percent: its difference over the biggest one either way. A real
 * difference is never drawn as nothing; none is an empty half.
 */
export function patternBar(diff: number | null, rows: PatternRow[]): number {
  if (diff === null || diff === 0) return 0;
  const max = Math.max(...rows.map((r) => Math.abs(r.diff ?? 0)));
  return Math.min(100, Math.max(2, Math.round((Math.abs(diff) / max) * 100)));
}

const times = (a: number, b: number): string => `${Math.round((a / b) * 10) / 10}×`;
const list = (names: string[]): string => (names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** The thin categories on a side that has no category with enough posts: "too few to decide" rather than a winner. */
function thinSentence(rows: PatternRow[], platform: string): string | null {
  if (!rows.length) return null;
  if (rows.length === 1) return `${categoryLabel(rows[0]!.category)} is the only category stronger on ${platform}, but with n = ${rows[0]!.n} it is not enough to decide yet.`;
  return `${list(rows.map((r) => categoryLabel(r.category)))} are stronger on ${platform}, but with fewer than ${MIN_SAMPLE} posts each that is not enough to decide yet.`;
}

/**
 * The sentence under the chart: the category with enough posts that is strongest on LinkedIn ("about 3.4× stronger"), the same for
 * Instagram, and on a side with no such category the thin ones, said to be too few. Only a category with enough posts is ever the
 * strongest; with none on either side there is no sentence.
 */
export function patternSummary(rows: PatternRow[]): string | null {
  const onLinkedin = rows.filter((r) => r.diff !== null && r.diff > 0).sort((a, b) => b.diff! - a.diff!);
  // LinkedIn at 0 is −100%: true, but "about Infinity× stronger" is not a sentence, so such a category is left out of it.
  const onInstagram = rows.filter((r) => r.diff !== null && r.diff < 0 && r.linkedinViews > 0).sort((a, b) => a.diff! - b.diff!);
  const leadLinkedin = onLinkedin.find((r) => r.enough);
  const leadInstagram = onInstagram.find((r) => r.enough);
  if (!leadLinkedin && !leadInstagram) return null;
  return [
    leadLinkedin ? `${categoryLabel(leadLinkedin.category)} run about ${times(leadLinkedin.linkedinViews, leadLinkedin.instagramViews)} stronger on LinkedIn than on Instagram.` : thinSentence(onLinkedin, "LinkedIn"),
    leadInstagram ? `${categoryLabel(leadInstagram.category)} run about ${times(leadInstagram.instagramViews, leadInstagram.linkedinViews)} stronger on Instagram than on LinkedIn.` : thinSentence(onInstagram, "Instagram"),
  ].filter(Boolean).join(" ");
}

/** Why the table has no rows: a platform cannot be read, nothing is set up to mirror, or this period simply has none. */
export function emptyReason(setup: Setup): "unreadable" | "no-group" | "none" {
  if (!setup.readable.instagram || !setup.readable.linkedin) return "unreadable";
  return setup.mirroringGroup ? "none" : "no-group";
}

/** What to connect before the two can be compared. */
export function missingAccounts(readable: Setup["readable"]): string {
  const missing = [!readable.instagram && "an Instagram account", !readable.linkedin && "a LinkedIn Company Page"].filter((m): m is string => Boolean(m));
  return missing.join(" and ");
}

// ── The export ──────────────────────────────────────────────────────────────

export const mirroringCsvName = (o: ApiMirroring): string => `lilt-mirroring-${o.month.key}.csv`;

/**
 * The two cards as one CSV: the mirrored contents side by side (newest first, as on screen), then the pattern per category since January
 * (in the chart's order). Blocks are told apart by a blank line. A number the platform does not give, or a difference that cannot be
 * worked out, is an empty cell, never a 0.
 */
export function mirroringCsv(o: ApiMirroring): string {
  return csvLines([
    ["Period", o.month.label],
    ["Difference", "LinkedIn vs Instagram"],
    ...(o.cap === null ? [] : [["Note", `Based on the first ${o.cap.toLocaleString("en-US")} posts of ${o.patternPeriod.label}`]]),
    [],
    ["Mirrored contents · side by side"],
    ["Date", "Title", "Category", "Views IG", "Views LI", "Views diff (%)", "Eng. IG", "Eng. LI", "Eng. diff (%)", "ER IG (%)", "ER LI (%)", "Stronger on"],
    ...o.contents.map((r) => [
      r.date, r.title, categoryLabel(r.category),
      r.instagram.views, r.linkedin.views, r.viewsDiff,
      r.instagram.engagement, r.linkedin.engagement, r.engagementDiff,
      r.instagram.rate, r.linkedin.rate,
      r.stronger === null ? null : strongerText(r.stronger),
    ]),
    [],
    [`Pattern per category · ${o.patternPeriod.label}`],
    ["Category", "Contents (n)", "Instagram views", "LinkedIn views", "Diff LinkedIn vs Instagram (%)", "Enough data"],
    ...o.categories.map((c) => [categoryLabel(c.category), c.n, c.instagramViews, c.linkedinViews, c.diff, c.enough ? "Yes" : "No"]),
  ]);
}
