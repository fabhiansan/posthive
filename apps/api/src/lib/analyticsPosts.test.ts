// The rows of the Analytics Posts tab, with no database: which month a content is in, what a row adds up from its platforms, when a number
// is "not available" (null) instead of 0, which numbers come from one platform only, and what the filter on a platform leaves.
import { describe, expect, it } from "vitest";
import { buildPosts, type PostContentRow, type PostStat } from "./analyticsPosts.js";
import { monthList } from "./analyticsOverview.js";

const NOW = new Date("2026-12-18T05:00:00Z"); // 12:00 WIB, 18 Dec 2026

const stat = (patch: Partial<PostStat> = {}): PostStat => ({ likes: 0, reposts: 0, replies: 0, views: 0, reach: 0, saves: null, clicks: null, profileVisits: null, follows: null, ...patch });
const ig = (publishedAt: string, s: PostStat | null) => ({ platform: "instagram" as const, publishedAt: new Date(publishedAt), stats: s });
const li = (publishedAt: string, s: PostStat | null) => ({ platform: "linkedin" as const, publishedAt: new Date(publishedAt), stats: s });
const post = (id: string, targets: PostContentRow["targets"], content: Record<string, unknown> = {}, designPic: string | null = null): PostContentRow => ({ id, content: { title: id, ...content }, designPic, targets });

// Instagram: likes+comments+shares+saves. LinkedIn: reactions+comments+shares+clicks.
const IG = stat({ likes: 68, replies: 4, reposts: 11, saves: 37, views: 1240, reach: 1105, profileVisits: 20, follows: 3 }); // engagement 120
const LI = stat({ likes: 94, replies: 12, reposts: 21, clicks: 63, views: 2980, reach: 2410 }); // engagement 190

const build = (contents: PostContentRow[], over: Partial<Parameters<typeof buildPosts>[0]> = {}) =>
  buildPosts({ month: "2026-11", platform: "all", now: NOW, contents, firstPublishedAt: null, ...over });

describe("the rows", () => {
  it("one row per content, oldest first, dated by the WIB day its FIRST channel went out", () => {
    const out = build([
      post("b", [ig("2026-11-10T03:00:00Z", IG)]),
      post("a", [ig("2026-11-05T03:00:00Z", IG), li("2026-11-07T03:00:00Z", LI)]),
      post("c", [ig("2026-11-09T17:30:00Z", IG)]), // 10 Nov 00:30 WIB
    ]);
    expect(out.contents.map((c) => [c.id, c.date])).toEqual([["a", "2026-11-05"], ["c", "2026-11-10"], ["b", "2026-11-10"]]); // c went out 7.5 hours before b, the same WIB day
  });

  it("a content belongs to the month of its first channel, whatever platform is asked for", () => {
    const mirrored = post("m", [ig("2026-11-30T10:00:00Z", IG), li("2026-12-02T03:00:00Z", LI)]); // IG 30 Nov, LinkedIn 2 Dec (WIB)
    expect(build([mirrored], { month: "2026-11" }).contents.map((c) => c.id)).toEqual(["m"]);
    expect(build([mirrored], { month: "2026-12" }).contents).toEqual([]);
    expect(build([mirrored], { month: "2026-12", platform: "linkedin" }).contents).toEqual([]); // still counted in November
    expect(build([mirrored], { month: "2026-11", platform: "linkedin" }).contents.map((c) => c.id)).toEqual(["m"]);
  });

  it("the edge of the month is WIB: 00:00 on the 1st is in, one minute before is out", () => {
    const edge = [post("in", [ig("2026-10-31T17:00:00Z", IG)]), post("out", [ig("2026-10-31T16:59:00Z", IG)])];
    expect(build(edge).contents.map((c) => c.id)).toEqual(["in"]);
  });

  it("a content with no channel at all is not a row", () => {
    expect(build([post("empty", [])]).contents).toEqual([]);
  });
});

describe("the numbers of a row", () => {
  const mirrored = () => build([post("m", [ig("2026-11-05T03:00:00Z", IG), li("2026-11-05T03:05:00Z", LI)])]).contents[0]!;

  it("each platform has its own numbers, in the platform's order, with the names the app uses", () => {
    const row = mirrored();
    expect(row.platforms.map((p) => p.platform)).toEqual(["instagram", "linkedin"]);
    expect(row.platforms[0]).toMatchObject({ synced: true, views: 1240, reach: 1105, likes: 68, comments: 4, shares: 11, saves: 37, clicks: null, profileVisits: 20, follows: 3, engagement: 120 });
    expect(row.platforms[1]).toMatchObject({ synced: true, views: 2980, reach: 2410, likes: 94, comments: 12, shares: 21, saves: null, clicks: 63, profileVisits: null, follows: null, engagement: 190 });
  });

  it("the row adds its platforms up; a number only one platform gives is that platform's number", () => {
    expect(mirrored().total).toMatchObject({ views: 4220, reach: 3515, likes: 162, comments: 16, shares: 32, saves: 37, clicks: 63, profileVisits: 20, follows: 3, engagement: 310 });
  });

  it("the rate of a row is its engagement over its reach, from the two platforms together (the design's 8.8%)", () => {
    expect(mirrored().total.rate).toBe(8.8); // 310 / 3515
    expect(mirrored().platforms.map((p) => p.rate)).toEqual([10.9, 7.9]); // 120 / 1105, 190 / 2410
  });

  it("a platform that gave no reach adds nothing to either side of the rate", () => {
    const row = build([post("m", [ig("2026-11-05T03:00:00Z", stat({ likes: 100, reach: null, views: 500 })), li("2026-11-05T03:00:00Z", stat({ likes: 10, reach: 100, views: 200 }))])]).contents[0]!;
    expect(row.total.rate).toBe(10); // only LinkedIn: 10 / 100 (not 110 / 100)
    expect(row.platforms[0]!.rate).toBeNull();
    expect(row.total.reach).toBe(100);
  });

  it("a reach of 0 gives no rate, never a division by zero", () => {
    const row = build([post("z", [ig("2026-11-05T03:00:00Z", stat({ likes: 5, reach: 0 }))])]).contents[0]!;
    expect(row.total.rate).toBeNull();
    expect(row.platforms[0]!.rate).toBeNull();
  });

  it("a real 0 stays 0 and what the platform did not give stays null, in the platform and in the row", () => {
    const row = build([post("z", [ig("2026-11-05T03:00:00Z", stat({ views: 0, reach: 0, likes: 0, saves: 0, profileVisits: 0, follows: null }))])]).contents[0]!;
    expect(row.total).toMatchObject({ views: 0, saves: 0, profileVisits: 0, follows: null, clicks: null, engagement: 0 });
  });

  it("a platform that was not read yet is null everywhere and says so; the other one still counts", () => {
    const row = build([post("m", [ig("2026-11-05T03:00:00Z", null), li("2026-11-05T03:00:00Z", LI)])]).contents[0]!;
    expect(row.platforms[0]).toMatchObject({ platform: "instagram", synced: false, views: null, engagement: null, rate: null });
    expect(row.total).toMatchObject({ views: 2980, engagement: 190 });
    expect(row.synced).toBe(true);
  });

  it("a content with no numbers at all is flagged, with every number null", () => {
    const row = build([post("n", [ig("2026-11-05T03:00:00Z", null)])]).contents[0]!;
    expect(row.synced).toBe(false);
    expect(Object.values(row.total).every((v) => v === null)).toBe(true);
  });
});

describe("numbers that come from one platform only", () => {
  const row = (targets: PostContentRow["targets"], platform: "all" | "instagram" | "linkedin" = "all") => build([post("m", targets)], { platform }).contents[0]!;

  it("a mirrored content says which platform gave saves, clicks, profile visits and follows (the others give both views)", () => {
    expect(row([ig("2026-11-05T03:00:00Z", IG), li("2026-11-05T03:00:00Z", LI)]).only).toEqual({ saves: "instagram", clicks: "linkedin", profileVisits: "instagram", follows: "instagram" });
  });

  it("no note when the content went to one platform, or when one platform is picked", () => {
    expect(row([ig("2026-11-05T03:00:00Z", IG)]).only).toEqual({});
    expect(row([ig("2026-11-05T03:00:00Z", IG), li("2026-11-05T03:00:00Z", LI)], "instagram").only).toEqual({});
  });

  it("no note while one of the platforms has not been read yet: its empty cell is \"not read\", not \"not given\"", () => {
    expect(row([ig("2026-11-05T03:00:00Z", IG), li("2026-11-05T03:00:00Z", null)]).only).toEqual({});
  });

  it("no note for a number nobody gave", () => {
    const r = row([ig("2026-11-05T03:00:00Z", stat()), li("2026-11-05T03:00:00Z", stat())]);
    expect(r.only).toEqual({});
  });
});

describe("two accounts of one platform (a mirroring group can have several)", () => {
  const AT = "2026-11-05T03:00:00Z";
  const two = (a: PostStat | null, b: PostStat | null, extra: PostContentRow["targets"] = []) => build([post("g", [ig(AT, a), ig(AT, b), ...extra])]).contents[0]!;

  it("the platform is ONE entry that adds its accounts up, in the row and in the numbers of the row", () => {
    const r = two(stat({ likes: 10, views: 500, reach: 100, saves: 3 }), stat({ likes: 20, views: 300, reach: 200, saves: null }), [li(AT, LI)]);
    expect(r.platforms.map((p) => p.platform)).toEqual(["instagram", "linkedin"]);
    expect(r.platforms[0]).toMatchObject({ synced: true, views: 800, reach: 300, likes: 30, saves: 3, engagement: 33, rate: 11 }); // 33 / 300
    expect(r.total.views).toBe(3780); // 800 + 2980
    expect(r.channels).toBe("Both");
  });

  it("a number only one platform gives is still said to be that platform's, whichever account it came from", () => {
    const r = two(stat({ saves: 3 }), stat({ saves: null }), [li(AT, LI)]);
    expect(r.only.saves).toBe("instagram"); // two entries became one, so "one platform" is read right: only Instagram has saves
    expect(r.only.clicks).toBe("linkedin");
  });

  it("an account not read yet adds nothing; the platform counts as read when any of its accounts was", () => {
    const r = two(stat({ views: 500, reach: 100, likes: 5 }), null);
    expect(r.platforms).toHaveLength(1);
    expect(r.platforms[0]).toMatchObject({ synced: true, views: 500, engagement: 5 });
    expect(two(null, null).platforms[0]).toMatchObject({ synced: false, views: null, engagement: null, rate: null });
  });

  it("the rate keeps the Overview's rule per account: an account with no reach adds nothing to either side", () => {
    const r = two(stat({ likes: 10, reach: 100 }), stat({ likes: 20, reach: null }));
    expect(r.platforms[0]).toMatchObject({ engagement: 30, reach: 100, rate: 10 }); // 10 / 100, not 30 / 100
    expect(r.total.rate).toBe(10);
  });
});

describe("the platform filter", () => {
  const mirrored = post("m", [ig("2026-11-05T03:00:00Z", IG), li("2026-11-05T03:00:00Z", LI)]);
  const igOnly = post("i", [ig("2026-11-06T03:00:00Z", IG)]);
  const liOnly = post("l", [li("2026-11-07T03:00:00Z", LI)]);

  it("keeps the contents that went to that platform, with that platform's numbers only, and still calls a mirrored one Both", () => {
    const out = build([mirrored, igOnly, liOnly], { platform: "instagram" });
    expect(out.platform).toBe("instagram");
    expect(out.contents.map((c) => [c.id, c.channels])).toEqual([["m", "Both"], ["i", "Instagram"]]);
    const m = out.contents[0]!;
    expect(m.platforms.map((p) => p.platform)).toEqual(["instagram"]);
    expect(m.total).toMatchObject({ views: 1240, engagement: 120, rate: 10.9, clicks: null });
  });

  it("all platforms keeps every content once", () => {
    expect(build([mirrored, igOnly, liOnly]).contents.map((c) => c.id)).toEqual(["m", "i", "l"]);
  });
});

describe("what a row says about the content", () => {
  it("title, pillar (from the category when the plan left it out), category, and the date", () => {
    const r = build([post("p", [ig("2026-11-05T03:00:00Z", IG)], { title: "Apa yang berubah", category: "Tips/How To" })]).contents[0]!;
    expect(r).toMatchObject({ title: "Apa yang berubah", category: "Tips/How To", pillar: "Educational" });
    const own = build([post("p", [ig("2026-11-05T03:00:00Z", IG)], { pillar: "Promotional", category: "Product Features" })]).contents[0]!;
    expect(own).toMatchObject({ pillar: "Promotional", category: "Product Features" });
  });

  it("format: a carousel with its slide count, a reel, a single picture", () => {
    const f = (content: Record<string, unknown>) => build([post("f", [ig("2026-11-05T03:00:00Z", IG)], content)]).contents[0]!;
    expect(f({ format: "carousel", mediaUrls: ["a", "b", "c", "d"] })).toMatchObject({ format: "Carousel · 4 slides", kind: "carousel", slides: 4 });
    expect(f({ mediaType: "reel", mediaUrls: ["v"] })).toMatchObject({ format: "Reels", kind: "reels", slides: null });
    expect(f({ format: "single", mediaUrls: ["a"] })).toMatchObject({ format: "Single", kind: "single", slides: null });
    expect(f({})).toMatchObject({ kind: "single", slides: null });
  });

  it("channels: Both, Instagram only or LinkedIn only", () => {
    expect(build([post("a", [ig("2026-11-05T03:00:00Z", IG)])]).contents[0]!.channels).toBe("Instagram");
    expect(build([post("a", [li("2026-11-05T03:00:00Z", LI)])]).contents[0]!.channels).toBe("LinkedIn");
  });

  it("the designer who finished the design, and the design file link (only a web address)", () => {
    const r = build([post("d", [ig("2026-11-05T03:00:00Z", IG)], { designFigmaUrl: "https://figma.com/file/abc" }, "Dewi")]).contents[0]!;
    expect(r).toMatchObject({ designPic: "Dewi", designFigmaUrl: "https://figma.com/file/abc" });
    const bad = build([post("d", [ig("2026-11-05T03:00:00Z", IG)], { designFigmaUrl: "javascript:alert(1)" })]).contents[0]!;
    expect(bad).toMatchObject({ designPic: null, designFigmaUrl: null });
  });
});

describe("the months to pick from", () => {
  it("the answer carries the same list as the Overview: this month back to the first one with a post", () => {
    const first = new Date("2026-10-15T03:00:00Z");
    const out = build([], { firstPublishedAt: first });
    expect(out.months.map((m) => m.key)).toEqual(["2026-12", "2026-11", "2026-10"]);
    expect(out.months).toEqual(monthList(NOW, first));
    expect(out.month).toEqual({ key: "2026-11", label: "Nov 2026", running: false });
  });

  it("with no post yet it is only this month", () => {
    expect(monthList(NOW, null).map((m) => m.key)).toEqual(["2026-12"]);
  });
});
