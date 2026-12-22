// The Mirroring tab, with no database: which contents count (mirrored between Instagram and LinkedIn only), the side-by-side numbers and
// their differences, the pattern per category over Jan to the month, and what the page needs to explain an empty table.
import { describe, expect, it } from "vitest";
import { buildMirroring, isMirrored, mirrorsAcross, type MirrorContent } from "./analyticsMirroring.js";
import type { Stat } from "./analyticsOverview.js";

const NOW = new Date("2026-12-18T05:00:00Z"); // 12:00 WIB, 18 Dec 2026

const stat = (patch: Partial<Stat> = {}): Stat => ({ likes: 0, reposts: 0, replies: 0, views: 100, reach: 100, saves: null, clicks: null, ...patch });
const ig = (publishedAt: string, s: Stat | null = stat(), mirrored = false) => ({ platform: "instagram" as const, publishedAt: new Date(publishedAt), stats: s, mirrored });
const li = (publishedAt: string, s: Stat | null = stat(), mirrored = true) => ({ platform: "linkedin" as const, publishedAt: new Date(publishedAt), stats: s, mirrored });
const post = (id: string, targets: MirrorContent["targets"], content: Record<string, unknown> = {}): MirrorContent => ({ id, content: { title: id, category: "Tips/How To", ...content }, targets });
/** A content mirrored from Instagram to LinkedIn on `day`, with these views. */
const pair = (id: string, day: string, igViews: number | null, liViews: number | null, content: Record<string, unknown> = {}) =>
  post(id, [ig(`${day}T03:00:00Z`, stat({ views: igViews })), li(`${day}T03:05:00Z`, stat({ views: liViews }))], content);

const SETUP = { readable: { instagram: true, linkedin: true }, mirroringGroup: true };
const build = (contents: MirrorContent[], over: { month?: string; now?: Date; cap?: number | null; first?: Date | null } = {}) =>
  buildMirroring({ month: over.month ?? "2026-12", now: over.now ?? NOW, contents, firstPublishedAt: over.first ?? null, setup: SETUP, cap: over.cap ?? null, accounts: [], lastSyncedAt: null });

describe("which contents count", () => {
  it("published on Instagram AND LinkedIn with one of the two added by mirroring, in either direction", () => {
    expect(isMirrored(post("a", [ig("2026-12-02T03:00:00Z"), li("2026-12-02T03:00:00Z")]))).toBe(true);
    expect(isMirrored(post("b", [ig("2026-12-02T03:00:00Z", stat(), true), li("2026-12-02T03:00:00Z", stat(), false)]))).toBe(true);
  });

  it("not a content the author sent to both by hand, nor a mirror on one platform only", () => {
    expect(isMirrored(post("manual", [ig("2026-12-02T03:00:00Z"), li("2026-12-02T03:00:00Z", stat(), false)]))).toBe(false);
    expect(isMirrored(post("ig-to-ig", [ig("2026-12-02T03:00:00Z"), ig("2026-12-02T03:00:00Z", stat(), true)]))).toBe(false);
    expect(isMirrored(post("li-only", [li("2026-12-02T03:00:00Z")]))).toBe(false);
  });

  it("only the mirrored contents of the month are rows; the others are left out", () => {
    const body = build([
      pair("dec", "2026-12-03", 100, 200),
      post("manual", [ig("2026-12-04T03:00:00Z"), li("2026-12-04T03:00:00Z", stat(), false)]),
      pair("nov", "2026-11-20", 100, 200),
    ]);
    expect(body.contents.map((c) => c.id)).toEqual(["dec"]);
  });

  it("a content is in the month of its FIRST channel (WIB)", () => {
    // Instagram on 30 Nov 23:00 WIB, the LinkedIn mirror on 2 Dec: a November content
    const edge = post("edge", [ig("2026-11-30T16:00:00Z"), li("2026-12-02T03:00:00Z")]);
    expect(build([edge]).contents).toEqual([]);
    expect(build([edge], { month: "2026-11" }).contents.map((c) => c.id)).toEqual(["edge"]);
  });
});

describe("a row", () => {
  it("the design's first row: views and engagement per side, the differences LinkedIn vs Instagram, the rate per side, stronger on LinkedIn", () => {
    const c = post("eudr", [
      ig("2026-12-02T03:00:00Z", stat({ views: 1240, reach: 1100, likes: 100, replies: 10, reposts: 5, saves: 5 })),
      li("2026-12-02T03:05:00Z", stat({ views: 2980, reach: 2400, likes: 150, replies: 20, reposts: 10, clicks: 10 })),
    ], { title: "Apa yang berubah setelah EUDR berlaku", category: "Geospatial Insight/Expertise" });
    const [row] = build([c]).contents;
    expect(row).toEqual({
      id: "eudr",
      title: "Apa yang berubah setelah EUDR berlaku",
      date: "2026-12-02",
      category: "Geospatial Insight/Expertise",
      instagram: { views: 1240, engagement: 120, rate: 10.9 },
      linkedin: { views: 2980, engagement: 190, rate: 7.9 },
      viewsDiff: 140,
      engagementDiff: 58,
      stronger: "linkedin",
    });
  });

  it("stronger on follows the views, not the engagement (the design's Hari Pahlawan: views +24%, engagement −29%)", () => {
    const c = post("hp", [ig("2026-12-02T03:00:00Z", stat({ views: 1510, likes: 133 })), li("2026-12-02T03:00:00Z", stat({ views: 1870, likes: 95 }))]);
    expect(build([c]).contents[0]).toMatchObject({ viewsDiff: 24, engagementDiff: -29, stronger: "linkedin" });
  });

  it("fewer views on LinkedIn is stronger on Instagram, the same is even", () => {
    expect(build([pair("a", "2026-12-02", 2630, 1960)]).contents[0]).toMatchObject({ viewsDiff: -25, stronger: "instagram" });
    expect(build([pair("a", "2026-12-02", 500, 500)]).contents[0]).toMatchObject({ viewsDiff: 0, stronger: "even" });
  });

  it("two Instagram accounts of one content are added up", () => {
    const c = post("two", [ig("2026-12-02T03:00:00Z", stat({ views: 300 })), ig("2026-12-02T03:00:00Z", stat({ views: 200 })), li("2026-12-02T03:05:00Z", stat({ views: 1000 }))]);
    expect(build([c]).contents[0]).toMatchObject({ instagram: { views: 500 }, viewsDiff: 100 });
  });

  it("a side with no numbers yet, or Instagram at 0, has no difference and no stronger side", () => {
    const unsynced = post("u", [ig("2026-12-02T03:00:00Z", null), li("2026-12-02T03:05:00Z", stat({ views: 900 }))]);
    expect(build([unsynced]).contents[0]).toMatchObject({ instagram: { views: null, engagement: null, rate: null }, viewsDiff: null, engagementDiff: null, stronger: null });
    expect(build([pair("zero", "2026-12-02", 0, 900)]).contents[0]).toMatchObject({ viewsDiff: null, stronger: null });
  });

  it("no reach is no rate", () => {
    const c = post("r", [ig("2026-12-02T03:00:00Z", stat({ reach: null, likes: 5 })), li("2026-12-02T03:05:00Z", stat({ reach: 0, likes: 5 }))]);
    expect(build([c]).contents[0]).toMatchObject({ instagram: { rate: null }, linkedin: { rate: null } });
  });

  it("newest first, a category the app does not know is no category", () => {
    const body = build([pair("old", "2026-12-01", 1, 2), pair("new", "2026-12-09", 1, 2, { category: "something an import made up" })]);
    expect(body.contents.map((c) => [c.id, c.category])).toEqual([["new", null], ["old", "Tips/How To"]]);
  });
});

describe("the pattern per category", () => {
  it("covers January to the month asked, not the year before nor a later month", () => {
    const body = build([pair("jan", "2026-01-05", 100, 200), pair("last-year", "2025-12-20", 100, 900)], { month: "2026-11" });
    expect(body.patternPeriod).toEqual({ label: "Jan–Nov 2026" });
    expect(body.categories).toEqual([{ category: "Tips/How To", n: 1, enough: false, instagramViews: 100, linkedinViews: 200, diff: 100 }]);
    expect(build([pair("dec", "2026-12-05", 100, 200)], { month: "2026-11" }).categories).toEqual([]);
  });

  it("in January it is just that month", () => {
    expect(build([], { month: "2026-01" }).patternPeriod).toEqual({ label: "Jan 2026" });
  });

  it("the difference is of the totals, so one tiny Instagram number cannot pull it (10 → 500 and 1000 → 1000 is +49%, not +2450%)", () => {
    const body = build([pair("tiny", "2026-12-02", 10, 500), pair("flat", "2026-12-03", 1000, 1000)]);
    expect(body.categories[0]).toMatchObject({ n: 2, instagramViews: 1010, linkedinViews: 1500, diff: 49 });
  });

  it("only contents with views on both sides count, and n is those", () => {
    const body = build([pair("both", "2026-12-02", 100, 300), pair("no-ig", "2026-12-03", null, 900), post("unsynced", [ig("2026-12-04T03:00:00Z", null), li("2026-12-04T03:00:00Z")])]);
    expect(body.categories).toEqual([{ category: "Tips/How To", n: 1, enough: false, instagramViews: 100, linkedinViews: 300, diff: 200 }]);
  });

  it("five contents are enough, four are not", () => {
    const of = (n: number) => build(Array.from({ length: n }, (_, i) => pair(`p${i}`, "2026-12-02", 100, 200))).categories[0]!;
    expect(of(4)).toMatchObject({ n: 4, enough: false });
    expect(of(5)).toMatchObject({ n: 5, enough: true });
  });

  it("strongest on LinkedIn first down to strongest on Instagram; no difference (Instagram at 0) last; no category is its own row", () => {
    const body = build([
      pair("a", "2026-12-02", 100, 135, { category: "Internal Event" }),
      pair("b", "2026-12-02", 100, 340, { category: "Product Features" }),
      pair("c", "2026-12-02", 100, 69, { category: "Behind the Scene" }),
      pair("d", "2026-12-02", 0, 50, { category: "Commemorative Content" }),
      pair("e", "2026-12-02", 100, 110, { category: "" }),
    ]);
    expect(body.categories.map((c) => [c.category, c.diff])).toEqual([["Product Features", 240], ["Internal Event", 35], [null, 10], ["Behind the Scene", -31], ["Commemorative Content", null]]);
  });
});

describe("the answer", () => {
  it("the month, the months to pick, the cap and what the page needs to explain an empty table", () => {
    const body = buildMirroring({
      month: "2026-12", now: NOW, contents: [], firstPublishedAt: new Date("2026-10-05T03:00:00Z"), setup: { readable: { instagram: true, linkedin: false }, mirroringGroup: false }, cap: 2000,
      accounts: [{ platform: "instagram", expiresAt: null, canRead: true, personal: false }, { platform: "linkedin", expiresAt: null, canRead: false, personal: true }],
      lastSyncedAt: new Date("2026-12-17T12:00:00Z"),
    });
    expect(body.month).toEqual({ key: "2026-12", label: "Dec 2026", running: true });
    expect(body.months.map((m) => m.key)).toEqual(["2026-12", "2026-11", "2026-10"]);
    expect(body.cap).toBe(2000);
    expect(body.setup).toEqual({ readable: { instagram: true, linkedin: false }, mirroringGroup: false });
    expect(body.contents).toEqual([]);
    expect(body.categories).toEqual([]);
    // the same sync banner as the Overview
    expect(body.sync).toEqual({
      lastSyncedAt: "2026-12-17T12:00:00.000Z",
      platforms: [{ platform: "instagram", status: "connected", daysLeft: null, accounts: 1 }, { platform: "linkedin", status: "personal", daysLeft: null, accounts: 0 }],
    });
    expect(build([]).sync.lastSyncedAt).toBeNull();
  });
});

describe("a group that mirrors across", () => {
  it("a mirroring group whose source is on one of the two platforms and that has an account on the other", () => {
    expect(mirrorsAcross([{ sourcePlatform: "instagram", memberPlatforms: ["instagram", "linkedin"] }])).toBe(true);
    expect(mirrorsAcross([{ sourcePlatform: "linkedin", memberPlatforms: ["linkedin", "instagram"] }])).toBe(true);
  });

  it("not one that stays on one platform, goes to another platform, or has no source", () => {
    expect(mirrorsAcross([{ sourcePlatform: "instagram", memberPlatforms: ["instagram", "instagram"] }])).toBe(false);
    expect(mirrorsAcross([{ sourcePlatform: "instagram", memberPlatforms: ["instagram", "threads"] }])).toBe(false);
    expect(mirrorsAcross([{ sourcePlatform: "threads", memberPlatforms: ["threads", "linkedin"] }])).toBe(false);
    expect(mirrorsAcross([{ sourcePlatform: null, memberPlatforms: ["instagram", "linkedin"] }])).toBe(false);
    expect(mirrorsAcross([])).toBe(false);
  });
});
