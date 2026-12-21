import { describe, expect, it } from "vitest";
import {
  bannerItems, changeBadge, chartRows, currentMonth, dayLabel, formatCount, formatFollowers, formatRate, isEmptyOverview, overviewCsv, overviewCsvName, postsDelta, syncLine,
  type ApiOverview, type OverviewDay,
} from "./analytics-overview";

const day = (d: string, instagram: number | null, linkedin: number | null): OverviewDay => ({ day: d, instagram, linkedin });

describe("numbers", () => {
  it("counts have thousands separators, and null is a dash (not 0)", () => {
    expect(formatCount(33610)).toBe("33,610");
    expect(formatCount(0)).toBe("0");
    expect(formatCount(null)).toBe("–");
  });

  it("a rate has one decimal and a percent sign", () => {
    expect(formatRate(9.8)).toBe("9.8%");
    expect(formatRate(8)).toBe("8.0%");
    expect(formatRate(0)).toBe("0.0%");
    expect(formatRate(null)).toBe("–");
  });

  it("new followers carry a plus; zero is +0 because the platform said so; null is a dash", () => {
    expect(formatFollowers(298)).toBe("+298");
    expect(formatFollowers(0)).toBe("+0");
    expect(formatFollowers(null)).toBe("–");
  });
});

describe("the change badge", () => {
  it("up, down, flat and none", () => {
    expect(changeBadge(12)).toEqual({ tone: "up", text: "12%" });
    expect(changeBadge(-8)).toEqual({ tone: "down", text: "8%" });
    expect(changeBadge(0)).toEqual({ tone: "flat", text: "0%" });
    expect(changeBadge(null)).toEqual({ tone: "none", text: "–" });
  });

  it("posts are compared by number, with the right word", () => {
    expect(postsDelta(1)).toEqual({ tone: "up", text: "1 post" });
    expect(postsDelta(-1)).toEqual({ tone: "down", text: "1 post" });
    expect(postsDelta(-3)).toEqual({ tone: "down", text: "3 posts" });
    expect(postsDelta(0)).toEqual({ tone: "flat", text: "No change" });
  });
});

describe("dates", () => {
  it("a day label is day and month", () => {
    expect(dayLabel("2026-11-05")).toBe("5 Nov");
    expect(dayLabel("2026-12-31")).toBe("31 Dec");
  });

  it("the sync line is in WIB, and says so when nothing was synced yet", () => {
    expect(syncLine("2026-12-14T19:00:00.000Z")).toBe("Last synced 15 Dec 2026, 02:00");
    expect(syncLine(null)).toBe("Not synced yet");
  });
});

describe("the month we are in", () => {
  it("is the WIB month, as the server names it", () => {
    expect(currentMonth(new Date("2026-12-18T05:00:00Z"))).toEqual({ key: "2026-12", label: "Dec 2026" });
    expect(currentMonth(new Date("2026-11-30T17:30:00Z"))).toEqual({ key: "2026-12", label: "Dec 2026" }); // 00:30 WIB on 1 Dec
    expect(currentMonth(new Date("2026-11-30T16:59:00Z"))).toEqual({ key: "2026-11", label: "Nov 2026" });
  });
});

describe("the banner", () => {
  const ok = { platform: "instagram" as const, status: "connected" as const, daysLeft: null, accounts: 1 };

  it("a line per platform, with an action only where the person has to do something", () => {
    const items = bannerItems([ok, { platform: "linkedin", status: "expiring", daysLeft: 6, accounts: 1 }]);
    expect(items).toEqual([
      { platform: "instagram", tone: "ok", text: "Instagram connected", action: null },
      { platform: "linkedin", tone: "warn", text: "LinkedIn · access expires in 6 days", action: "reconnect" },
    ]);
  });

  it("one day left is singular, a lapsed token and a missing account each have their own action", () => {
    expect(bannerItems([{ platform: "linkedin", status: "expiring", daysLeft: 1, accounts: 1 }, ok]).find((i) => i.platform === "linkedin")!.text).toBe("LinkedIn · access expires in 1 day");
    const items = bannerItems([{ platform: "instagram", status: "reconnect", daysLeft: null, accounts: 1 }, { platform: "linkedin", status: "not_connected", daysLeft: null, accounts: 0 }]);
    expect(items[0]).toEqual({ platform: "instagram", tone: "bad", text: "Instagram · reconnect needed", action: "reconnect" });
    expect(items[1]).toEqual({ platform: "linkedin", tone: "off", text: "LinkedIn not connected", action: "connect" });
  });

  it("a personal LinkedIn profile is connected but has no statistics: a warning that asks for a Company Page, not 'not connected'", () => {
    const items = bannerItems([ok, { platform: "linkedin", status: "personal", daysLeft: null, accounts: 0 }]);
    expect(items[1]).toEqual({ platform: "linkedin", tone: "warn", text: "LinkedIn · personal profile, stats need a Company Page", action: "page" });
  });
});

describe("the chart rows", () => {
  const days = [day("2026-12-01", 10, 1), day("2026-12-02", 20, null), day("2026-12-03", null, 3), day("2026-12-04", 40, 4)];

  it("with nothing still updating every point is solid and there is no dashed tail", () => {
    const rows = chartRows(days, null, ["instagram", "linkedin"]);
    expect(rows.map((r) => r.instagram)).toEqual([10, 20, null, 40]);
    expect(rows.every((r) => r.instagramTail === null && r.linkedinTail === null)).toBe(true);
  });

  it("the days still being corrected are dashed, and the dashed part starts at the last solid point so the line stays joined", () => {
    const rows = chartRows(days, "2026-12-03", ["instagram", "linkedin"]);
    expect(rows.map((r) => r.instagram)).toEqual([10, 20, null, null]);
    expect(rows.map((r) => r.instagramTail)).toEqual([null, 20, null, 40]);
    expect(rows.map((r) => r.linkedin)).toEqual([1, null, null, null]);
    expect(rows.map((r) => r.linkedinTail)).toEqual([null, null, 3, 4]);
  });

  it("a month that is all still updating dashes from the first point", () => {
    const rows = chartRows(days, "2026-12-01", ["instagram"]);
    expect(rows.map((r) => r.instagram)).toEqual([null, null, null, null]);
    expect(rows.map((r) => r.instagramTail)).toEqual([10, 20, null, 40]);
  });

  it("a day with a value whose neighbours have none is marked, because a line of one point draws nothing", () => {
    const rows = chartRows([day("2026-12-01", null, 1), day("2026-12-02", 5, 2), day("2026-12-03", null, null), day("2026-12-04", 7, null), day("2026-12-05", 8, null)], null, ["instagram", "linkedin"]);
    expect(rows.map((r) => r.instagramLone)).toEqual([false, true, false, false, false]); // 4 and 5 are joined, 2 stands alone
    expect(rows.map((r) => r.linkedinLone)).toEqual([false, false, false, false, false]); // 1 and 2 are joined
    expect(chartRows([day("2026-12-01", 3, null)], null, ["instagram"])[0]!.instagramLone).toBe(true); // a single day of data
  });

  it("a lone day inside the dashed part is marked too", () => {
    const rows = chartRows([day("2026-12-01", 1, 1), day("2026-12-02", null, 1), day("2026-12-03", 9, 1)], "2026-12-02", ["instagram"]);
    expect(rows.map((r) => r.instagramLone)).toEqual([true, false, true]); // the 3rd is drawn by the dashed line, which needs its dot too
  });

  it("only the picked platforms have a line, and each row says which of its days is still updating", () => {
    const rows = chartRows(days, "2026-12-03", ["linkedin"]);
    expect(rows[0]).not.toHaveProperty("instagram");
    expect(rows.map((r) => r.updating)).toEqual([false, false, true, true]);
    expect(rows[0]!.label).toBe("1 Dec");
  });
});

describe("an empty answer", () => {
  const base = (over: Partial<ApiOverview> = {}): ApiOverview => ({
    month: { key: "2026-12", label: "Dec 2026", running: true }, platform: "all", compare: { label: "1–18 Nov" }, months: [],
    sync: { lastSyncedAt: null, platforms: [] },
    cards: {
      views: { total: null, byPlatform: {}, change: null }, engagement: { total: null, byPlatform: {}, change: null },
      engagementRate: { total: null, byPlatform: {} }, followers: { total: null, byPlatform: {}, change: null },
      posts: { total: 0, both: 0, one: 0, byPlatform: {}, delta: 0 },
    },
    noDataPosts: 0, daily: { days: [day("2026-12-01", null, null)], updatingFrom: null }, top: [], bottom: [], ...over,
  });

  it("no posts, no numbers and no day with a value is empty", () => {
    expect(isEmptyOverview(base())).toBe(true);
  });

  it("a published post, a number, or a day with a value is not empty", () => {
    expect(isEmptyOverview(base({ cards: { ...base().cards, posts: { total: 1, both: 0, one: 1, byPlatform: {}, delta: 1 } } }))).toBe(false);
    expect(isEmptyOverview(base({ daily: { days: [day("2026-12-01", 5, null)], updatingFrom: null } }))).toBe(false);
    expect(isEmptyOverview(base({ cards: { ...base().cards, followers: { total: 0, byPlatform: {}, change: null } } }))).toBe(false);
  });
});

describe("the export", () => {
  const content = (id: string, patch = {}) => ({ id, title: `Content ${id}`, pillar: "Educational", category: "Tips / How To", format: "Carousel · 4 slides", channels: "Both" as const, engagement: 400, views: 5000, ...patch });
  const full = (patch: Partial<ApiOverview> = {}): ApiOverview => ({
    month: { key: "2026-12", label: "Dec 2026", running: true }, platform: "all", compare: { label: "1–18 Nov" }, months: [],
    sync: { lastSyncedAt: null, platforms: [] },
    cards: {
      views: { total: 33610, byPlatform: { instagram: 14520, linkedin: 19090 }, change: 12 },
      engagement: { total: 2616, byPlatform: { instagram: 1256, linkedin: 1360 }, change: -8 },
      engagementRate: { total: null, byPlatform: { instagram: 9.8, linkedin: 8.5 } },
      followers: { total: 298, byPlatform: { instagram: 112, linkedin: 186 }, change: null },
      posts: { total: 8, both: 6, one: 2, byPlatform: { instagram: 7, linkedin: 7 }, delta: -1 },
    },
    noDataPosts: 0,
    daily: { days: [day("2026-12-01", 100, 50), day("2026-12-02", null, 0), day("2026-12-03", 7, 8)], updatingFrom: "2026-12-03" },
    top: [content("a"), content("b", { title: '=SUM(1,2) "x"', channels: "LinkedIn" })], bottom: [content("z")], ...patch,
  });
  const rows = (csv: string) => csv.split("\r\n").map((l) => l.split(","));

  it("the file is named after the month", () => {
    expect(overviewCsvName(full())).toBe("lilt-analytics-2026-12.csv");
  });

  it("has three blocks apart by a blank line: the summary, the days, then the lists", () => {
    const csv = overviewCsv(full());
    const blocks = csv.trimEnd().split("\r\n\r\n");
    expect(blocks).toHaveLength(5); // title, summary, daily, top, bottom
    expect(blocks[0]).toContain("Dec 2026");
    expect(blocks[0]).toContain("All platforms");
    expect(blocks[1]).toContain('"Views",14520,19090,33610,12');
    expect(blocks[1]).toContain('"Engagement",1256,1360,2616,-8');
    expect(blocks[2]!.split("\r\n")[0]).toBe('"Views per day"');
    expect(blocks[3]).toContain('"Top 5 contents"');
    expect(blocks[4]).toContain('"Bottom 5 contents"');
  });

  it("the rate is per platform with no combined number; a number the platform does not give is an empty cell, a zero stays 0", () => {
    const csv = overviewCsv(full());
    expect(csv).toContain('"Engagement rate (%)",9.8,8.5,,');
    expect(csv).toContain('"2026-12-02",,0,');
    expect(csv).toContain('"New followers",112,186,298,');
    expect(csv).toContain('"Posts published",7,7,8,');
  });

  it("each day says whether the platforms are still updating it", () => {
    const lines = overviewCsv(full()).split("\r\n");
    expect(lines).toContain('"2026-12-01",100,50,"No"');
    expect(lines).toContain('"2026-12-03",7,8,"Yes"');
  });

  it("with one platform picked only that platform has a column", () => {
    const csv = overviewCsv(full({
      platform: "linkedin",
      cards: { ...full().cards, views: { total: 19090, byPlatform: { linkedin: 19090 }, change: 3 } },
    }));
    expect(csv).toContain('"Metric","LinkedIn","Total"');
    expect(csv).not.toContain("Instagram");
    expect(csv).toContain('"Views",19090,19090,3');
    expect(csv).toContain('"Date","LinkedIn impressions","Still updating"');
  });

  it("lists are ranked, a title that looks like a formula is made safe, and a list that is empty is left out", () => {
    const csv = overviewCsv(full());
    const lines = csv.split("\r\n");
    expect(lines).toContain('1,"Content a","Educational","Tips / How To","Carousel · 4 slides","Both",400,5000');
    expect(csv).toContain('2,"\'=SUM(1,2) ""x""","Educational"');
    expect(overviewCsv(full({ bottom: [] }))).not.toContain("Bottom 5");
    expect(rows(overviewCsv(full({ bottom: [] }))).length).toBeGreaterThan(5);
  });

  it("a content with no pillar or category has empty cells", () => {
    const csv = overviewCsv(full({ top: [content("a", { pillar: null, category: null })], bottom: [] }));
    expect(csv).toContain('1,"Content a",,,"Carousel · 4 slides"');
  });
});
