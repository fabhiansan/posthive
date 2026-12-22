// The Analytics "Mirroring" tab (docs/design/analytics, 8.5): the contents an account group mirrored between Instagram and LinkedIn, side by
// side, and per category whether LinkedIn or Instagram brings more views. Worked out from rows the route already read. Pure: no database, no
// clock of its own (analyticsMirroring.test.ts).
//
// The rules are the other tabs' (analyticsOverview.ts): only published posts on accounts whose numbers can be read, a content is ONE row in
// the month of the channel that went out first (WIB), null is "the platform does not give it" and 0 is a real zero. On top of those:
//  - A content counts only when it went out on Instagram AND LinkedIn and at least one of those channels was added by mirroring
//    (`PostJobTarget.mirrored`), either way round. One the author sent to both by hand is not a mirror.
//    shortcut: an Instagram mirror of an Instagram source plus a LinkedIn picked by hand also counts; telling it apart needs the group the
//    mirror came from, which is not stored.
//  - Each side is the sum over that platform's channels. A difference is LinkedIn against Instagram in whole percent, none when a side has
//    no number or Instagram is 0. "Stronger on" follows the views.
//  - The pattern per category runs from January to the month asked, over the contents with views on both sides, and compares the TOTALS,
//    so one tiny Instagram number cannot pull a category. Fewer than MIN_SAMPLE contents is flagged.
import { normalizeCategory, type Category } from "./contentTypes.js";
import { wibKey } from "./dashboardData.js";
import { titleOf } from "./contentList.js";
import {
  PLATFORM_ORDER, accountBanner, changePct, contentsIn, firstOut, monthList, monthWindow, totalsOf,
  type AnalyticsPlatform, type BannerAccount, type ContentRow, type TargetRow,
} from "./analyticsOverview.js";
import { MIN_SAMPLE, groupBy, yearTo } from "./analyticsPillars.js";

export interface MirrorTarget extends TargetRow {
  /** Added by an account group's mirroring when the post went out. */
  mirrored: boolean;
}
export interface MirrorContent extends ContentRow {
  targets: MirrorTarget[];
}

export const isMirrored = (c: MirrorContent): boolean =>
  PLATFORM_ORDER.every((p) => c.targets.some((t) => t.platform === p)) && c.targets.some((t) => t.mirrored);

/** An account group (as the route read it) that mirrors from Instagram to LinkedIn or the other way: the empty table's explanation. */
export interface GroupLink {
  sourcePlatform: string | null;
  memberPlatforms: string[];
}
const isOurs = (p: string | null): p is AnalyticsPlatform => (PLATFORM_ORDER as readonly (string | null)[]).includes(p);
export const mirrorsAcross = (groups: GroupLink[]): boolean =>
  groups.some((g) => isOurs(g.sourcePlatform) && g.memberPlatforms.some((p) => isOurs(p) && p !== g.sourcePlatform));

export interface Side {
  views: number | null;
  engagement: number | null;
  /** Engagement over reach in percent, one decimal; null with no reach. */
  rate: number | null;
}
export type Stronger = AnalyticsPlatform | "even" | null;

export interface MirrorRow {
  id: string;
  title: string;
  /** The WIB day the first channel went out. */
  date: string;
  /** null = none, or one the app does not know ("Uncategorized"). */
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
  /** (LinkedIn − Instagram) ÷ Instagram of the totals, whole percent; null when Instagram's total is 0. */
  diff: number | null;
}

export interface Setup {
  /** Whether an account of the platform can be read at all (a personal LinkedIn profile cannot). */
  readable: Record<AnalyticsPlatform, boolean>;
  /** Whether an account group is mirroring between the two (see mirrorsAcross). */
  mirroringGroup: boolean;
}

const sideOf = (c: MirrorContent, platform: AnalyticsPlatform): Side => {
  const { views, engagement, rate } = totalsOf([c], platform);
  return { views, engagement, rate };
};
const strongerOf = (diff: number | null): Stronger => (diff === null ? null : diff > 0 ? "linkedin" : diff < 0 ? "instagram" : "even");

export interface MirroringInput {
  month: string;
  now: Date;
  /** Contents read for January to the month (the pattern's period); the month's rows are taken from them. */
  contents: MirrorContent[];
  firstPublishedAt: Date | null;
  setup: Setup;
  /** The most contents one answer reads when the period was cut at it, else null. */
  cap: number | null;
  /** For the sync banner, as on the Overview. */
  accounts: BannerAccount[];
  lastSyncedAt: Date | null;
}

export function buildMirroring(input: MirroringInput) {
  const win = monthWindow(input.month, input.now);
  const pattern = yearTo(input.month);
  const both = [...PLATFORM_ORDER];
  const mirrored = input.contents.filter(isMirrored);

  const contents: MirrorRow[] = contentsIn(mirrored, win, both)
    .map((c) => ({ c, at: firstOut(c) }))
    .sort((a, b) => b.at - a.at || (a.c.id < b.c.id ? -1 : 1))
    .map(({ c, at }) => {
      const instagram = sideOf(c, "instagram");
      const linkedin = sideOf(c, "linkedin");
      const viewsDiff = changePct(linkedin.views, instagram.views);
      return {
        id: c.id,
        title: titleOf(c.content),
        date: wibKey(new Date(at)),
        category: normalizeCategory(c.content.category),
        instagram,
        linkedin,
        viewsDiff,
        engagementDiff: changePct(linkedin.engagement, instagram.engagement),
        stronger: strongerOf(viewsDiff),
      };
    });

  const compared = contentsIn(mirrored, pattern, both).flatMap((c) => {
    const ig = sideOf(c, "instagram").views;
    const li = sideOf(c, "linkedin").views;
    return ig !== null && li !== null ? [{ category: normalizeCategory(c.content.category), ig, li }] : [];
  });
  const categories: PatternRow[] = groupBy(compared, (r) => r.category)
    .map(([category, rows]) => {
      const instagramViews = rows.reduce((a, r) => a + r.ig, 0);
      const linkedinViews = rows.reduce((a, r) => a + r.li, 0);
      return { category, n: rows.length, enough: rows.length >= MIN_SAMPLE, instagramViews, linkedinViews, diff: changePct(linkedinViews, instagramViews) };
    })
    // strongest on LinkedIn first, strongest on Instagram last, then the ones with no difference
    .sort((a, b) => Number(a.diff === null) - Number(b.diff === null) || (b.diff ?? 0) - (a.diff ?? 0) || (a.category ?? "").localeCompare(b.category ?? ""));

  return {
    month: { key: win.key, label: win.label, running: win.running },
    months: monthList(input.now, input.firstPublishedAt),
    patternPeriod: { label: pattern.label },
    cap: input.cap,
    setup: input.setup,
    sync: { lastSyncedAt: input.lastSyncedAt ? input.lastSyncedAt.toISOString() : null, platforms: accountBanner(input.accounts, input.now) },
    contents,
    categories,
  };
}

export type MirroringAnswer = ReturnType<typeof buildMirroring>;
