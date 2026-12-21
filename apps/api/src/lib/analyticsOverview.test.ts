// The numbers of the Analytics Overview, with no database: which month a content counts in, what each card adds up, when a number is
// "not available" (null) instead of 0, how the running month is compared, and who is in the Top and Bottom 5.
import { describe, expect, it } from "vitest";
import {
  accountBanner, buildOverview, changePct, compareWindow, engagementOf, formatLabel, monthWindow, parseMonth, rankContents, splitTopBottom,
  type ContentRow, type OverviewInput, type Stat,
} from "./analyticsOverview.js";

const NOW = new Date("2026-12-18T05:00:00Z"); // 12:00 WIB, 18 Dec 2026

const stat = (patch: Partial<Stat> = {}): Stat => ({ likes: 0, reposts: 0, replies: 0, views: 0, reach: 0, saves: null, clicks: null, ...patch });
const ig = (publishedAt: string, s: Stat | null) => ({ platform: "instagram" as const, publishedAt: new Date(publishedAt), stats: s });
const li = (publishedAt: string, s: Stat | null) => ({ platform: "linkedin" as const, publishedAt: new Date(publishedAt), stats: s });
const post = (id: string, targets: ContentRow["targets"], content: Record<string, unknown> = {}): ContentRow => ({ id, content: { title: id, ...content }, targets });

// Instagram: likes+comments+shares+saves. LinkedIn: reactions+comments+shares+clicks.
const IG_STAT = (v: number) => stat({ likes: 10, replies: 2, reposts: 3, saves: 5, views: v, reach: v - 100 }); // engagement 20
const LI_STAT = (v: number) => stat({ likes: 10, replies: 2, reposts: 3, clicks: 7, views: v, reach: v - 200 }); // engagement 22

const base = (over: Partial<OverviewInput> = {}): OverviewInput => ({
  month: "2026-12", platform: "all", now: NOW, contents: [], daily: [],
  accounts: [], lastSyncedAt: null, firstPublishedAt: null, ...over,
});

describe("the month", () => {
  it("accepts YYYY-MM only", () => {
    expect(parseMonth("2026-12")).toBe("2026-12");
    for (const bad of ["2026-13", "2026-00", "2026-1", "26-12", "2026-12-01", "", "1999-12", "2101-01", undefined, 5]) expect(parseMonth(bad)).toBeNull();
  });

  it("a finished month is whole; the running month stops at today and is flagged", () => {
    const done = monthWindow("2026-11", NOW);
    expect(done).toMatchObject({ key: "2026-11", label: "Nov 2026", running: false, fromDay: "2026-11-01", toDay: "2026-11-30" });
    expect(done.from.toISOString()).toBe("2026-10-31T17:00:00.000Z"); // 1 Nov 00:00 WIB
    expect(done.to.toISOString()).toBe("2026-11-30T17:00:00.000Z");
    const run = monthWindow("2026-12", NOW);
    expect(run).toMatchObject({ running: true, fromDay: "2026-12-01", toDay: "2026-12-18" }); // today in the platforms' (UTC) day
  });

  it("the running month is compared with the same dates last month; a finished month with the whole month before it", () => {
    const run = compareWindow("2026-12", NOW);
    expect(run).toMatchObject({ label: "1–18 Nov", fromDay: "2026-11-01", toDay: "2026-11-18" });
    expect(run.to.toISOString()).toBe("2026-11-18T17:00:00.000Z"); // up to the end of 18 Nov WIB
    const done = compareWindow("2026-11", NOW);
    expect(done).toMatchObject({ label: "Oct 2026", fromDay: "2026-10-01", toDay: "2026-10-31" });
  });

  it("on the 31st the shorter month before is cut at its own last day, and January looks back into last December", () => {
    expect(compareWindow("2026-03", new Date("2026-03-31T05:00:00Z"))).toMatchObject({ label: "1–28 Feb", toDay: "2026-02-28" });
    expect(compareWindow("2027-01", new Date("2027-01-10T05:00:00Z"))).toMatchObject({ label: "1–10 Dec", fromDay: "2026-12-01", toDay: "2026-12-10" });
  });

  it("the late evening of the last UTC day is already tomorrow in WIB: the running month follows WIB for posts", () => {
    const edge = new Date("2026-11-30T18:00:00Z"); // 01:00 WIB on 1 Dec
    expect(monthWindow("2026-12", edge).running).toBe(true);
    expect(monthWindow("2026-11", edge).running).toBe(false);
  });
});

describe("one post's numbers", () => {
  it("engagement is likes + comments + shares + saves on Instagram, and + clicks on LinkedIn; a missing saves or clicks adds 0", () => {
    expect(engagementOf("instagram", stat({ likes: 10, replies: 2, reposts: 3, saves: 5 }))).toBe(20);
    expect(engagementOf("linkedin", stat({ likes: 10, replies: 2, reposts: 3, clicks: 7 }))).toBe(22);
    expect(engagementOf("instagram", stat({ likes: 1, saves: null, clicks: 99 }))).toBe(1); // Instagram never counts clicks
    expect(engagementOf("linkedin", stat({ likes: 1, saves: 99, clicks: null }))).toBe(1); // LinkedIn has no saves
  });

  it("the format line", () => {
    expect(formatLabel({ mediaType: "reel" })).toBe("Reels");
    expect(formatLabel({ format: "carousel", mediaUrls: ["a", "b", "c"] })).toBe("Carousel · 3 slides");
    expect(formatLabel({ format: "carousel", mediaUrls: [] })).toBe("Carousel");
    expect(formatLabel({ format: "single" })).toBe("Single");
    expect(formatLabel({})).toBe("Single");
  });

  it("a change in percent needs a last month with something in it", () => {
    expect(changePct(112, 100)).toBe(12);
    expect(changePct(92, 100)).toBe(-8);
    expect(changePct(100, 100)).toBe(0);
    expect(changePct(10, 0)).toBeNull();
    expect(changePct(10, null)).toBeNull();
    expect(changePct(null, 10)).toBeNull();
  });
});

describe("which month a content counts in", () => {
  it("a mirrored content is one content, in the month of the platform that went out first", () => {
    // Instagram on 30 Nov 23:50 WIB, LinkedIn on 1 Dec: it is a November content
    const mirrored = post("m", [ig("2026-11-30T16:50:00Z", IG_STAT(1000)), li("2026-12-01T03:00:00Z", LI_STAT(2000))]);
    expect(buildOverview(base({ month: "2026-12", contents: [mirrored] })).cards.posts.total).toBe(0);
    expect(buildOverview(base({ month: "2026-11", contents: [mirrored] })).cards.posts.total).toBe(1);
  });

  it("the edge of the month is WIB: 17:00 UTC on the 30th is already the 1st", () => {
    const late = post("late", [ig("2026-11-30T17:00:00Z", IG_STAT(500))]);
    expect(buildOverview(base({ month: "2026-12", contents: [late] })).cards.posts.total).toBe(1);
    expect(buildOverview(base({ month: "2026-11", contents: [late] })).cards.posts.total).toBe(0);
  });
});

describe("the cards", () => {
  const nov = [
    post("both", [ig("2026-12-02T03:00:00Z", IG_STAT(1000)), li("2026-12-02T03:05:00Z", LI_STAT(3000))]),
    post("igOnly", [ig("2026-12-04T03:00:00Z", IG_STAT(2000))]),
    post("liOnly", [li("2026-12-09T03:00:00Z", LI_STAT(4000))]),
  ];

  it("all platforms: totals are the two platforms added, with the split shown", () => {
    const { cards } = buildOverview(base({ contents: nov }));
    expect(cards.views).toMatchObject({ total: 1000 + 3000 + 2000 + 4000, byPlatform: { instagram: 3000, linkedin: 7000 } });
    expect(cards.engagement).toMatchObject({ total: 20 + 22 + 20 + 22, byPlatform: { instagram: 40, linkedin: 44 } });
    expect(cards.posts).toMatchObject({ total: 3, both: 1, one: 2, byPlatform: { instagram: 2, linkedin: 2 } });
  });

  it("engagement rate is engagement over reach, per platform, from the month's totals (not an average of each post's rate)", () => {
    const { cards } = buildOverview(base({ contents: nov }));
    // Instagram: engagement 40 / reach (900 + 1900) ; LinkedIn: 44 / (2800 + 3800)
    expect(cards.engagementRate.byPlatform.instagram).toBe(Math.round((40 / 2800) * 1000) / 10);
    expect(cards.engagementRate.byPlatform.linkedin).toBe(Math.round((44 / 6600) * 1000) / 10);
    expect(cards.engagementRate.total).toBeNull(); // with both platforms the card says "per platform"
  });

  it("one platform picked: only its numbers, and the rate is one number", () => {
    const { cards } = buildOverview(base({ platform: "linkedin", contents: nov }));
    expect(cards.views).toMatchObject({ total: 7000, byPlatform: { linkedin: 7000 } });
    expect(cards.views.byPlatform).not.toHaveProperty("instagram");
    expect(cards.posts.total).toBe(2); // the contents that went to LinkedIn
    expect(cards.engagementRate.total).toBe(Math.round((44 / 6600) * 1000) / 10);
  });

  it("a number the platform did not give is null, not 0, and a real 0 stays 0", () => {
    const noReach = post("a", [ig("2026-12-02T03:00:00Z", stat({ likes: 3, views: 0, reach: null }))]);
    const { cards } = buildOverview(base({ contents: [noReach] }));
    expect(cards.views.total).toBe(0); // the platform said 0
    expect(cards.engagementRate.byPlatform.instagram).toBeNull(); // no reach given: no rate
    const empty = buildOverview(base({ contents: [] }));
    expect(empty.cards.views.total).toBeNull();
    expect(empty.cards.engagement.total).toBeNull();
    expect(empty.cards.posts.total).toBe(0);
  });

  it("a rate uses only the posts that gave a reach, on both sides of the division", () => {
    const withReach = post("w", [ig("2026-12-02T03:00:00Z", stat({ likes: 10, views: 100, reach: 100 }))]);
    const noReach = post("n", [ig("2026-12-03T03:00:00Z", stat({ likes: 90, views: 100, reach: null }))]);
    expect(buildOverview(base({ contents: [withReach, noReach] })).cards.engagementRate.byPlatform.instagram).toBe(10);
  });

  it("a post with no numbers yet is counted as published but adds nothing, and is reported", () => {
    const fresh = post("fresh", [ig("2026-12-17T03:00:00Z", null)]);
    const o = buildOverview(base({ contents: [fresh, nov[1]!] }));
    expect(o.cards.posts.total).toBe(2);
    expect(o.cards.views.total).toBe(2000);
    expect(o.noDataPosts).toBe(1);
  });

  it("a mirrored content with only one channel's numbers counts as missing data", () => {
    const half = post("half", [ig("2026-12-02T03:00:00Z", IG_STAT(1000)), li("2026-12-02T03:05:00Z", null)]);
    expect(buildOverview(base({ contents: [half] })).noDataPosts).toBe(1);
  });

  it("new followers are the gross gains of the month's days, from the platform's own day", () => {
    const daily = [
      { platform: "instagram" as const, day: "2026-12-01", views: 10, followersGained: 5 },
      { platform: "instagram" as const, day: "2026-12-02", views: 10, followersGained: 0 },
      { platform: "linkedin" as const, day: "2026-12-02", views: 10, followersGained: 7 },
      { platform: "linkedin" as const, day: "2026-11-30", views: 10, followersGained: 100 }, // last month: not counted
    ];
    const { cards } = buildOverview(base({ daily }));
    expect(cards.followers).toMatchObject({ total: 12, byPlatform: { instagram: 5, linkedin: 7 } });
  });

  it("followers are null when the platform gave none, so the card says '–' and not +0", () => {
    const daily = [{ platform: "instagram" as const, day: "2026-12-01", views: 10, followersGained: null }];
    const { cards } = buildOverview(base({ daily }));
    expect(cards.followers.byPlatform.instagram).toBeNull();
    expect(cards.followers.byPlatform.linkedin).toBeNull();
    expect(cards.followers.total).toBeNull();
  });
});

describe("against last month", () => {
  const cur = [post("c", [ig("2026-12-02T03:00:00Z", IG_STAT(1120)), li("2026-12-02T03:05:00Z", LI_STAT(1120))])];
  const prev = [
    post("p1", [ig("2026-11-02T03:00:00Z", IG_STAT(1000)), li("2026-11-02T03:05:00Z", LI_STAT(1000))]),
    post("p2", [ig("2026-11-05T03:00:00Z", IG_STAT(1000))]),
  ];

  it("views are a percent, posts a difference in number, and the label says which dates were compared", () => {
    const o = buildOverview(base({ contents: [...cur, ...prev] }));
    expect(o.compare.label).toBe("1–18 Nov");
    expect(o.cards.views.change).toBe(Math.round(((2240 - 3000) / 3000) * 100)); // 1120+1120 vs 1000+1000+1000
    expect(o.cards.posts.delta).toBe(1 - 2);
  });

  it("no change is shown for a figure whose last month had nothing", () => {
    const o = buildOverview(base({ contents: cur }));
    expect(o.cards.views.change).toBeNull();
    expect(o.cards.engagement.change).toBeNull();
    expect(o.cards.posts.delta).toBe(1); // an exact count can be compared with nothing
  });

  it("followers show a change only once last month has its own numbers", () => {
    const thisMonth = [{ platform: "instagram" as const, day: "2026-12-03", views: 1, followersGained: 30 }];
    expect(buildOverview(base({ daily: thisMonth })).cards.followers.change).toBeNull();
    const both = [...thisMonth, { platform: "instagram" as const, day: "2026-11-03", views: 1, followersGained: 20 }];
    expect(buildOverview(base({ daily: both })).cards.followers.change).toBe(50);
    const tooLate = [...thisMonth, { platform: "instagram" as const, day: "2026-11-25", views: 1, followersGained: 20 }]; // after the 18th: not in the compared dates
    expect(buildOverview(base({ daily: tooLate })).cards.followers.change).toBeNull();
  });
});

describe("Top and Bottom 5", () => {
  const make = (n: number): ContentRow[] => Array.from({ length: n }, (_, i) => post(`p${i + 1}`, [ig("2026-12-02T03:00:00Z", stat({ likes: (i + 1) * 10, views: 1000 + i, reach: 500 }))]));

  it("highest engagement first; the same engagement goes by views, then id", () => {
    const rows = rankContents([
      post("b", [ig("2026-12-02T03:00:00Z", stat({ likes: 10, views: 50 }))]),
      post("a", [ig("2026-12-02T03:00:00Z", stat({ likes: 10, views: 50 }))]),
      post("c", [ig("2026-12-02T03:00:00Z", stat({ likes: 10, views: 90 }))]),
      post("d", [ig("2026-12-02T03:00:00Z", stat({ likes: 99, views: 1 }))]),
    ], ["instagram"]);
    expect(rows.map((r) => r.id)).toEqual(["d", "c", "a", "b"]);
  });

  it("a mirrored content is one row with both platforms added; with one platform picked only that platform's numbers count", () => {
    const m = post("m", [ig("2026-12-02T03:00:00Z", IG_STAT(1000)), li("2026-12-02T03:05:00Z", LI_STAT(3000))]);
    expect(rankContents([m], ["instagram", "linkedin"])[0]).toMatchObject({ engagement: 42, views: 4000, channels: "Both" });
    expect(rankContents([m], ["linkedin"])[0]).toMatchObject({ engagement: 22, views: 3000, channels: "Both" }); // the tag tells where it went, the numbers are the picked platform's
  });

  it("a content with no numbers is not ranked", () => {
    expect(rankContents([post("x", [ig("2026-12-02T03:00:00Z", null)])], ["instagram"])).toEqual([]);
  });

  it("10 or more contents: the best 5 and the weakest 5, weakest first", () => {
    const { top, bottom } = splitTopBottom(rankContents(make(12), ["instagram"]));
    expect(top.map((r) => r.id)).toEqual(["p12", "p11", "p10", "p9", "p8"]);
    expect(bottom.map((r) => r.id)).toEqual(["p1", "p2", "p3", "p4", "p5"]);
  });

  it("6 to 9 contents: the Bottom never repeats the Top", () => {
    const { top, bottom } = splitTopBottom(rankContents(make(8), ["instagram"]));
    expect(top).toHaveLength(5);
    expect(bottom.map((r) => r.id)).toEqual(["p1", "p2", "p3"]);
    expect(bottom.some((b) => top.some((t) => t.id === b.id))).toBe(false);
  });

  it("5 or fewer contents: only the Top, no Bottom", () => {
    const five = splitTopBottom(rankContents(make(5), ["instagram"]));
    expect(five.top).toHaveLength(5);
    expect(five.bottom).toEqual([]);
    expect(splitTopBottom(rankContents(make(0), ["instagram"]))).toEqual({ top: [], bottom: [] });
  });

  it("a row has what the list shows", () => {
    const row = rankContents([post("t", [ig("2026-12-02T03:00:00Z", IG_STAT(900))], { title: "Isi tas tim survei", category: "Behind the Scene", pillar: "Entertainment", mediaType: "reel" })], ["instagram"])[0]!;
    expect(row).toMatchObject({ id: "t", title: "Isi tas tim survei", category: "Behind the Scene", pillar: "Entertainment", format: "Reels", channels: "Instagram", engagement: 20, views: 900 });
  });
});

describe("the chart", () => {
  it("one point per day of the month so far, per platform; a day with no row is null (a gap), never 0", () => {
    const daily = [
      { platform: "instagram" as const, day: "2026-12-01", views: 100, followersGained: null },
      { platform: "linkedin" as const, day: "2026-12-01", views: 40, followersGained: null },
      { platform: "linkedin" as const, day: "2026-12-03", views: 0, followersGained: null },
    ];
    const { daily: chart } = buildOverview(base({ daily }));
    expect(chart.days).toHaveLength(18); // 1 to 18 Dec
    expect(chart.days[0]).toEqual({ day: "2026-12-01", instagram: 100, linkedin: 40 });
    expect(chart.days[1]).toEqual({ day: "2026-12-02", instagram: null, linkedin: null });
    expect(chart.days[2]).toEqual({ day: "2026-12-03", instagram: null, linkedin: 0 });
  });

  it("two accounts of one platform on the same day are added", () => {
    const daily = [
      { platform: "linkedin" as const, day: "2026-12-01", views: 40, followersGained: null },
      { platform: "linkedin" as const, day: "2026-12-01", views: 2, followersGained: null },
    ];
    expect(buildOverview(base({ daily })).daily.days[0]!.linkedin).toBe(42);
  });

  it("one platform picked: only that line", () => {
    const o = buildOverview(base({ platform: "instagram", daily: [{ platform: "instagram" as const, day: "2026-12-01", views: 5, followersGained: null }] }));
    expect(o.daily.days[0]).toEqual({ day: "2026-12-01", instagram: 5 });
  });

  it("the last two whole days are marked as still being corrected by the platform; a month long over has none", () => {
    expect(buildOverview(base()).daily.updatingFrom).toBe("2026-12-16");
    expect(buildOverview(base({ month: "2026-10" })).daily.updatingFrom).toBeNull();
  });

  it("in the first hours of a WIB month no day is over yet, so there is no day to call still-updating", () => {
    const o = buildOverview(base({ now: new Date("2026-11-30T20:00:00Z") })); // 03:00 WIB on 1 Dec, still 30 Nov in UTC
    expect(o.daily.days).toEqual([]);
    expect(o.daily.updatingFrom).toBeNull();
  });

  it("the month just over is still being corrected on the first days of the next one", () => {
    const o = buildOverview(base({ month: "2026-11", now: new Date("2026-12-01T05:00:00Z") }));
    expect(o.daily.updatingFrom).toBe("2026-11-29");
  });
});

describe("the sync banner", () => {
  const day = 86_400_000;
  const acct = (platform: "instagram" | "linkedin", expiresAt: Date | null, canRead = true, personal = false) => ({ platform, expiresAt, canRead, personal });

  it("connected, expiring within a week (with the days left), needing a reconnect, or not connected at all", () => {
    expect(accountBanner([acct("instagram", new Date(NOW.getTime() + 40 * day))], NOW).find((p) => p.platform === "instagram")).toMatchObject({ status: "connected", daysLeft: null });
    expect(accountBanner([acct("linkedin", new Date(NOW.getTime() + 5.2 * day))], NOW).find((p) => p.platform === "linkedin")).toMatchObject({ status: "expiring", daysLeft: 6 });
    expect(accountBanner([acct("linkedin", new Date(NOW.getTime() - 1000))], NOW).find((p) => p.platform === "linkedin")).toMatchObject({ status: "reconnect" });
    expect(accountBanner([], NOW).map((p) => p.status)).toEqual(["not_connected", "not_connected"]);
  });

  it("the worst account decides, and a personal LinkedIn profile does not count as a Page", () => {
    const rows = accountBanner([acct("linkedin", new Date(NOW.getTime() + 90 * day)), acct("linkedin", new Date(NOW.getTime() - 1))], NOW);
    expect(rows.find((p) => p.platform === "linkedin")).toMatchObject({ status: "reconnect", accounts: 2 });
    const broken = accountBanner([acct("linkedin", null, false)], NOW);
    expect(broken.find((p) => p.platform === "linkedin")).toMatchObject({ status: "not_connected", accounts: 0 });
  });

  it("a workspace whose only LinkedIn is a personal profile is told so, not 'not connected'; a Page next to it wins", () => {
    const profileOnly = accountBanner([acct("linkedin", null, false, true)], NOW);
    expect(profileOnly.find((p) => p.platform === "linkedin")).toMatchObject({ status: "personal", daysLeft: null, accounts: 0 });
    const withPage = accountBanner([acct("linkedin", null, false, true), acct("linkedin", null)], NOW);
    expect(withPage.find((p) => p.platform === "linkedin")).toMatchObject({ status: "connected", accounts: 1 });
    expect(accountBanner([acct("linkedin", null, false, true)], NOW).find((p) => p.platform === "instagram")?.status).toBe("not_connected");
  });

  it("a token that runs out exactly now needs a reconnect; Instagram is only a problem once it ran out (its cron renews it), LinkedIn a week before", () => {
    expect(accountBanner([acct("linkedin", new Date(NOW.getTime()))], NOW).find((p) => p.platform === "linkedin")?.status).toBe("reconnect");
    expect(accountBanner([acct("instagram", new Date(NOW.getTime() + 3 * day))], NOW).find((p) => p.platform === "instagram")).toMatchObject({ status: "connected", daysLeft: null });
    expect(accountBanner([acct("instagram", new Date(NOW.getTime() - 1))], NOW).find((p) => p.platform === "instagram")?.status).toBe("reconnect");
  });

  it("a token with no expiry date is connected", () => {
    expect(accountBanner([acct("instagram", null)], NOW)[0]).toMatchObject({ status: "connected" });
  });
});

describe("the whole answer", () => {
  it("lists the months that can be picked: from the first post to this month, newest first, this month always there", () => {
    const o = buildOverview(base({ firstPublishedAt: new Date("2026-10-15T00:00:00Z") }));
    expect(o.months.map((m) => m.key)).toEqual(["2026-12", "2026-11", "2026-10"]);
    expect(o.months[0]).toEqual({ key: "2026-12", label: "Dec 2026" });
    expect(buildOverview(base()).months.map((m) => m.key)).toEqual(["2026-12"]);
  });

  it("carries the time of the last sync as it is", () => {
    expect(buildOverview(base({ lastSyncedAt: new Date("2026-12-15T02:00:00Z") })).sync.lastSyncedAt).toBe("2026-12-15T02:00:00.000Z");
    expect(buildOverview(base()).sync.lastSyncedAt).toBeNull();
  });
});
