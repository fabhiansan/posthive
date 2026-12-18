// The rows of the Analytics Posts tab (docs/design/analytics, 8.2), worked out from rows the route already read. Pure: no database, no clock
// of its own, so every rule here is tested on plain data (analyticsPosts.test.ts).
//
// The rules are the Overview's (analyticsOverview.ts): only Instagram and LinkedIn, only published posts, a content is ONE row and belongs
// to the WIB month of the channel that went out first, null is "the platform does not give it" and 0 is a real zero. On top of those:
//  - A row's numbers are the sum over its platforms. A number only one platform gives (saves, clicks, profile visits, follows) is that
//    platform's number in the row; the page says "IG only" / "LinkedIn only" under it for a mirrored content on "All platforms".
//  - A row's rate is its engagement over its reach, from the platforms together (as the design shows). A platform that gave no reach adds
//    nothing to either side, as in the Overview's month totals.
//  - A platform picked in the filter leaves the contents that went there, with that platform's numbers only.
import { normalizeCategory, pillarFor } from "./contentTypes.js";
import { titleOf, safeLink } from "./contentList.js";
import { wibKey } from "./dashboardData.js";
import {
  PLATFORM_ORDER, contentsIn, engagementOf, firstOut, formatLabel, monthList, monthWindow, round1, sum, text,
  type AnalyticsPlatform, type PlatformFilter, type Stat,
} from "./analyticsOverview.js";

/** One published channel's lifetime numbers; what a platform does not give is null. */
export interface PostStat extends Stat {
  profileVisits: number | null;
  follows: number | null;
}
export interface PostTarget {
  platform: AnalyticsPlatform;
  publishedAt: Date;
  stats: PostStat | null;
}
/** A content (a post job) with the channels that really went out, and the designer who finished its design (null when none did). */
export interface PostContentRow {
  id: string;
  content: Record<string, unknown>;
  designPic: string | null;
  targets: PostTarget[];
}

export interface PostsInput {
  month: string;
  platform: PlatformFilter;
  now: Date;
  contents: PostContentRow[];
  firstPublishedAt: Date | null;
}

/** The numbers of one platform, or of a row. Every field is null when the platform does not give it (or has not been read yet). */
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
  /** Percent with one decimal, or null (no reach to divide by). */
  rate: number | null;
}
export interface PlatformNumbers extends Numbers {
  platform: AnalyticsPlatform;
  /** false = the sync has not read this channel yet: every number is null. */
  synced: boolean;
}

const ONLY_FIELDS = ["saves", "clicks", "profileVisits", "follows"] as const;

function numbersOf(platform: AnalyticsPlatform, s: PostStat | null): PlatformNumbers {
  if (!s) return { platform, synced: false, views: null, reach: null, likes: null, comments: null, shares: null, saves: null, clicks: null, profileVisits: null, follows: null, engagement: null, rate: null };
  const engagement = engagementOf(platform, s);
  return {
    platform, synced: true,
    views: s.views, reach: s.reach, likes: s.likes, comments: s.replies, shares: s.reposts,
    saves: s.saves, clicks: s.clicks, profileVisits: s.profileVisits, follows: s.follows,
    engagement,
    rate: s.reach !== null && s.reach > 0 ? round1((engagement / s.reach) * 100) : null,
  };
}

/** The row's own numbers: each added over the platforms that gave it; the rate over the platforms that gave a reach, on both sides. */
function totalOf(own: PlatformNumbers[]): Numbers {
  const add = (pick: (n: PlatformNumbers) => number | null) => sum(own.map(pick));
  const withReach = own.filter((n) => n.reach !== null);
  const reach = add((n) => n.reach);
  const engagementOfReach = withReach.reduce((a, n) => a + (n.engagement ?? 0), 0);
  return {
    views: add((n) => n.views), reach, likes: add((n) => n.likes), comments: add((n) => n.comments), shares: add((n) => n.shares),
    saves: add((n) => n.saves), clicks: add((n) => n.clicks), profileVisits: add((n) => n.profileVisits), follows: add((n) => n.follows),
    engagement: add((n) => n.engagement),
    rate: reach !== null && reach > 0 ? round1((engagementOfReach / reach) * 100) : null,
  };
}

export type ContentKind = "single" | "carousel" | "reels";

export interface PostRow {
  id: string;
  title: string;
  /** WIB day the first channel went out, YYYY-MM-DD. */
  date: string;
  pillar: string | null;
  category: string | null;
  /** "Carousel · 4 slides", "Reels", "Single". */
  format: string;
  kind: ContentKind;
  /** Slide count of a carousel; null for anything else (the Slides filter is for carousels). */
  slides: number | null;
  /** Where the content went, whatever the platform filter says. */
  channels: "Both" | "Instagram" | "LinkedIn";
  designPic: string | null;
  designFigmaUrl: string | null;
  /** false = no channel of the content has numbers yet. */
  synced: boolean;
  total: Numbers;
  platforms: PlatformNumbers[];
  /** For a mirrored content on "All platforms": which platform a number only one of them gives came from. Empty otherwise. */
  only: Partial<Record<(typeof ONLY_FIELDS)[number], AnalyticsPlatform>>;
}

function kindOf(content: Record<string, unknown>): ContentKind {
  if (content.mediaType === "reel") return "reels";
  return content.format === "carousel" ? "carousel" : "single";
}

export function buildPosts(input: PostsInput) {
  const { now } = input;
  const platforms: AnalyticsPlatform[] = input.platform === "all" ? [...PLATFORM_ORDER] : [input.platform];
  const win = monthWindow(input.month, now);

  const rows: PostRow[] = contentsIn(input.contents, win, platforms)
    .map((c) => ({ c, at: firstOut(c) }))
    .sort((a, b) => a.at - b.at || (a.c.id < b.c.id ? -1 : 1))
    .map(({ c, at }) => {
      const category = normalizeCategory(c.content.category);
      const where = new Set(c.targets.map((t) => t.platform));
      // One entry per PLATFORM: a content can go to several accounts of one platform (a mirroring group), and the page shows platforms
      const perTarget = PLATFORM_ORDER.filter((p) => platforms.includes(p))
        .flatMap((p) => c.targets.filter((t) => t.platform === p))
        .map((t) => numbersOf(t.platform, t.stats));
      const own: PlatformNumbers[] = platforms.flatMap((p) => {
        const mine = perTarget.filter((n) => n.platform === p);
        return mine.length ? [{ platform: p, synced: mine.some((n) => n.synced), ...totalOf(mine) }] : [];
      });
      const kind = kindOf(c.content);
      const slides = kind === "carousel" && Array.isArray(c.content.mediaUrls) ? c.content.mediaUrls.length : null;

      // a number only one platform gave is "x only" when two platforms are on screen and both were read: an unread platform is not "not given"
      const only: PostRow["only"] = {};
      if (own.length === 2 && own.every((n) => n.synced)) {
        for (const field of ONLY_FIELDS) {
          const given = own.filter((n) => n[field] !== null);
          if (given.length === 1) only[field] = given[0]!.platform;
        }
      }

      return {
        id: c.id,
        title: titleOf(c.content),
        date: wibKey(new Date(at)),
        pillar: text(c.content.pillar) || (category ? pillarFor(category) : null),
        category: category ?? (text(c.content.category).slice(0, 60) || null),
        format: formatLabel(c.content),
        kind,
        slides: slides !== null && slides > 1 ? slides : null,
        channels: where.size === 2 ? "Both" : where.has("instagram") ? "Instagram" : "LinkedIn",
        designPic: c.designPic,
        designFigmaUrl: safeLink(c.content.designFigmaUrl),
        synced: own.some((n) => n.synced),
        // from the accounts, not from the platform entries: the rate's "no reach adds nothing" rule is about each account
        total: totalOf(perTarget),
        platforms: own,
        only,
      } satisfies PostRow;
    });

  return {
    month: { key: win.key, label: win.label, running: win.running },
    platform: input.platform,
    months: monthList(now, input.firstPublishedAt),
    contents: rows,
  };
}

export type PostsAnswer = ReturnType<typeof buildPosts>;
