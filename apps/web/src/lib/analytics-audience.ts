// The Analytics "Audience" tab (docs/design/analytics, 8.6): the answer of GET /analytics/audience and the small pure rules the page uses
// to draw it. Pure, so they are tested without a screen (analytics-audience.test.ts).
//
// Who the followers are is a snapshot of the last sync, whatever month is picked; the bars are the month's new followers.
import type { AnalyticsPlatform, BannerPlatform } from "./analytics-overview";
import { csvLines } from "./csv";

export interface CardRow {
  key: string;
  label: string;
  /** Whole percent of the followers the platform gave this breakdown for. */
  share: number;
  target: boolean;
}
export type LinkedinFacet = "industry" | "seniority" | "function" | "companySize" | "country";
export type InstagramFacet = "city" | "age" | "gender" | "country";
export interface AudienceTargets {
  industries: string[];
  seniorities: string[];
}
export interface Choice {
  key: string;
  label: string;
}
export interface AudienceDay {
  day: string;
  instagram: number | null;
  linkedin: number | null;
}

export interface ApiAudience {
  month: { key: string; label: string; running: boolean };
  months: Array<{ key: string; label: string }>;
  sync: { lastSyncedAt: string | null; platforms: BannerPlatform[] };
  readable: Record<AnalyticsPlatform, boolean>;
  daily: { days: AudienceDay[] };
  followers: Record<AnalyticsPlatform, { now: number | null; gained: number | null }>;
  linkedin: {
    asOf: string | null;
    facets: Record<LinkedinFacet, CardRow[]>;
    /** null = no target industries. `share` null = LinkedIn gave no industries yet. */
    targetFit: { share: number | null; industries: string[] } | null;
  };
  instagram: { asOf: string | null; facets: Record<InstagramFacet, CardRow[]> };
  targets: AudienceTargets | null;
  /** What the target dialog offers: every industry and seniority LinkedIn named, largest first. */
  targetChoices: { industries: Choice[]; seniorities: Choice[] };
}

export const LINKEDIN_CARDS: ReadonlyArray<readonly [LinkedinFacet, string]> = [
  ["industry", "Industry"], ["seniority", "Seniority"], ["function", "Job function"], ["companySize", "Company size"], ["country", "Country"],
];
export const INSTAGRAM_CARDS: ReadonlyArray<readonly [InstagramFacet, string]> = [
  ["city", "City"], ["age", "Age group"], ["gender", "Gender"], ["country", "Country"],
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "1 Nov" for 2026-11-01: the chart's axis and tooltip. */
export const dayLabel = (day: string): string => `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;

/** "as of 18 Dec 2026", in WIB: when the breakdowns were read. */
export function asOfText(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", year: "numeric" }).formatToParts(new Date(iso));
  const part = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `as of ${part("day")} ${part("month")} ${part("year")}`;
}

/** "+112 this period"; nothing stored is no chip. */
export const gainedText = (n: number | null): string | null => (n === null ? null : `+${n.toLocaleString("en-US")} this period`);

/** The words beside the target card's number: up to three industries by name, more as a count. */
export function fitSentence(industries: string[], targetCount: number): string {
  if (industries.length === 0 || targetCount > 3) return `of followers work in your ${targetCount === 1 ? "target industry" : `${targetCount} target industries`}`;
  const names = industries.length === 1 ? industries[0]! : `${industries.slice(0, -1).join(", ")} or ${industries.at(-1)}`;
  return `of followers work in ${names}`;
}

/** A code ticked or unticked in the target dialog. */
export const toggle = (list: string[], key: string): string[] => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);

// ── The export ──────────────────────────────────────────────────────────────

export const audienceCsvName = (o: ApiAudience): string => `lilt-audience-${o.month.key}.csv`;

/** Nothing to save: no day, no follower count and no breakdown. */
export function isEmptyAudience(o: ApiAudience): boolean {
  const facets = [...Object.values(o.linkedin.facets), ...Object.values(o.instagram.facets)];
  return o.daily.days.every((d) => d.instagram === null && d.linkedin === null)
    && Object.values(o.followers).every((f) => f.now === null && f.gained === null)
    && facets.every((rows) => rows.length === 0);
}

/**
 * The tab as one CSV: new followers per day, the followers now, then who they are on LinkedIn (with the target market) and on Instagram,
 * each card's rows as on screen. Blocks are told apart by a blank line. A number there is none of is an empty cell, never a 0.
 */
export function audienceCsv(o: ApiAudience): string {
  const breakdown = (title: string, asOf: string | null, cards: ReadonlyArray<readonly [string, string]>, facets: Record<string, CardRow[]>, withTarget: boolean) => [
    [],
    [asOf ? `${title} · ${asOfText(asOf)}` : title],
    ["Breakdown", "Group", "Share (%)", ...(withTarget ? ["Target"] : [])],
    ...cards.flatMap(([facet, name]) => facets[facet]!.map((r) => [name, r.label, r.share, ...(withTarget ? [r.target ? "Yes" : "No"] : [])])),
  ];
  const fit = o.linkedin.targetFit;
  return csvLines([
    ["Period", o.month.label],
    [],
    ["New followers per day"],
    ["Date", "Instagram", "LinkedIn"],
    ...o.daily.days.map((d) => [d.day, d.instagram, d.linkedin]),
    [],
    ["Followers"],
    ["Platform", "Followers now", "New this period"],
    ["Instagram", o.followers.instagram.now, o.followers.instagram.gained],
    ["LinkedIn", o.followers.linkedin.now, o.followers.linkedin.gained],
    ...(fit ? [[], ["Target-market fit · LinkedIn (%)", fit.share]] : []),
    ...breakdown("LinkedIn followers", o.linkedin.asOf, LINKEDIN_CARDS, o.linkedin.facets, true),
    ...breakdown("Instagram followers", o.instagram.asOf, INSTAGRAM_CARDS, o.instagram.facets, false),
  ]);
}
