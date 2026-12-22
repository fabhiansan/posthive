// What LinkedIn analytics asks for and what it does with the answers. LinkedIn is a fake; the rules come from its docs: a post with no
// action is not listed at all, the post is asked for by the kind its id says, time ranges include start and exclude end, followers
// exist only up to two days ago, and a like on sponsored content that was undone can read negative.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/prisma.js", () => ({ prisma: { account: { update: vi.fn() } } }));
beforeAll(() => { process.env.ENCRYPTION_KEY = "0".repeat(64); });

import { forgetLinkedInNames, linkedinAdapter, readAudience, readPageDaily, readPostStatistics } from "./linkedin.js";
import { encrypt } from "../lib/encryption.js";

const ORG = "urn:li:organization:555";
let urls: string[];
let headers: Array<Record<string, string>>;
let answer: (url: string) => { status?: number; body: unknown };

const creds = (extra: Record<string, unknown>) => encrypt(JSON.stringify({ accessToken: "li-secret-9999", refreshToken: "r", personUrn: "", expiresAt: Date.now() + 3_600_000, refreshExpiresAt: Date.now() + 3_600_000, ...extra }));
const page = () => ({ id: "p1", platform: "linkedin", credentials: creds({ organizationUrn: ORG }) }) as never;
const profile = () => ({ id: "p2", platform: "linkedin", credentials: creds({ personUrn: "urn:li:person:9" }) }) as never;
const dec = (u: string) => decodeURIComponent(u);

beforeEach(() => {
  urls = [];
  headers = [];
  answer = () => ({ body: { elements: [] } });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
    urls.push(url);
    headers.push(init.headers);
    const { status = 200, body } = answer(url);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("a post's numbers", () => {
  it("a share is asked as shares=List(urn), a ugcPost as ugcPosts=List(urn), for the Page, with the version header", async () => {
    await readPostStatistics("tok", ORG, "urn:li:share:123");
    await readPostStatistics("tok", ORG, "urn:li:ugcPost:456");
    expect(dec(urls[0]!)).toContain("organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=urn:li:organization:555&shares=List(urn:li:share:123)");
    expect(dec(urls[1]!)).toContain("&ugcPosts=List(urn:li:ugcPost:456)");
    expect(urls[1]).not.toContain("shares=");
    expect(headers[0]!["LinkedIn-Version"]).toMatch(/^\d{6}$/);
    expect(headers[0]!.Authorization).toBe("Bearer tok");
  });

  it("maps impressions, unique impressions, reactions, comments, shares and clicks; saves stay undefined (LinkedIn has none)", async () => {
    answer = () => ({ body: { elements: [{ totalShareStatistics: { impressionCount: 3000, uniqueImpressionsCount: 2400, likeCount: 94, commentCount: 12, shareCount: 21, clickCount: 63 } }] } });
    const r = await readPostStatistics("tok", ORG, "urn:li:share:1");
    expect(r).toMatchObject({ views: 3000, reach: 2400, likes: 94, replies: 12, reposts: 21, clicks: 63 });
    expect(r.saves).toBeUndefined();
  });

  it("reads the unique-impressions field under the spelling the docs also use", async () => {
    answer = () => ({ body: { elements: [{ totalShareStatistics: { impressionCount: 10, uniqueImpressionsCounts: 7 } }] } });
    expect((await readPostStatistics("tok", ORG, "urn:li:share:1")).reach).toBe(7);
  });

  it("a post LinkedIn does not list (no action yet) is zeros, not a failure", async () => {
    answer = () => ({ body: { elements: [] } });
    const r = await readPostStatistics("tok", ORG, "urn:li:share:1");
    expect(r).toMatchObject({ views: 0, reach: 0, likes: 0, replies: 0, reposts: 0, clicks: 0 });
  });

  it("a negative like count (undone like on sponsored content) is read as 0", async () => {
    answer = () => ({ body: { elements: [{ totalShareStatistics: { likeCount: -2, impressionCount: 5 } }] } });
    expect((await readPostStatistics("tok", ORG, "urn:li:share:1")).likes).toBe(0);
  });

  it("an id that is neither a share nor a ugcPost is refused before LinkedIn is called", async () => {
    for (const bad of ["urn:li:activity:1", "123", "urn:li:share:abc", "urn:li:share:1&x=y"]) {
      await expect(readPostStatistics("tok", ORG, bad)).rejects.toThrow(/cannot be asked/);
    }
    expect(urls).toHaveLength(0);
  });

  it("a refusal says the status and a short piece of the answer, with links and the token left out", async () => {
    answer = () => ({ status: 403, body: "ACCESS_DENIED not enough permissions https://example.com/secret?token=li-secret-9999" });
    const e = await readPostStatistics("tok", ORG, "urn:li:share:1").then(() => null, (x: Error) => x);
    expect(e!.message).toMatch(/\(403\)/);
    expect(e!.message).toContain("ACCESS_DENIED");
    expect(e!.message).not.toContain("example.com");
  });

  it("a personal profile has no statistics: it cannot be read and getAnalytics refuses without a request", async () => {
    expect(linkedinAdapter.canReadAnalytics!(profile())).toBe(false);
    expect(linkedinAdapter.canReadAnalytics!(page())).toBe(true);
    await expect(linkedinAdapter.getAnalytics!(profile(), "urn:li:share:1")).rejects.toThrow(/Company Page/);
    expect(urls).toHaveLength(0);
  });

  it("through the adapter, a Page's token and its own organization are used", async () => {
    answer = () => ({ body: { elements: [{ totalShareStatistics: { impressionCount: 4 } }] } });
    const r = await linkedinAdapter.getAnalytics!(page(), "urn:li:share:77");
    expect(r.views).toBe(4);
    expect(headers[0]!.Authorization).toBe("Bearer li-secret-9999");
    expect(dec(urls[0]!)).toContain("organizationalEntity=urn:li:organization:555");
  });
});

describe("when a Page needs to be reconnected", () => {
  it("is when its refresh token ends (a year), not the access token (60 days), which renews itself; a profile or old credentials have none", () => {
    const at = Date.parse("2027-11-01T00:00:00Z");
    const withRefresh = { id: "p", platform: "linkedin", credentials: creds({ organizationUrn: ORG, expiresAt: Date.now() + 3 * 86_400_000, refreshExpiresAt: at }) } as never;
    expect(linkedinAdapter.reconnectBy!(withRefresh)).toEqual(new Date(at));
    const old = { id: "p", platform: "linkedin", credentials: creds({ organizationUrn: ORG, refreshExpiresAt: undefined }) } as never;
    expect(linkedinAdapter.reconnectBy!(old)).toBeNull();
    expect(linkedinAdapter.reconnectBy!(profile())).toBeNull();
  });
});

describe("a Page's days", () => {
  const NOW = Date.parse("2026-12-18T10:00:00Z");
  const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);

  it("asks day by day, start included and end excluded; impressions up to the end of the last whole day (never today), followers up to two days ago", async () => {
    await readPageDaily("tok", ORG, "2026-12-01", "2026-12-18", NOW);
    const shares = dec(urls.find((u) => u.includes("organizationalEntityShareStatistics"))!);
    const followers = dec(urls.find((u) => u.includes("organizationalEntityFollowerStatistics"))!);
    expect(shares).toContain(`timeRange:(start:${ms("2026-12-01")},end:${ms("2026-12-18")}),timeGranularityType:DAY`);
    expect(followers).toContain(`timeRange:(start:${ms("2026-12-01")},end:${ms("2026-12-16")}),timeGranularityType:DAY`);
  });

  it("puts each element on the UTC day its range starts, with impressions, unique impressions and organic follower gain", async () => {
    answer = (url) => url.includes("ShareStatistics")
      ? { body: { elements: [{ timeRange: { start: ms("2026-12-10") }, totalShareStatistics: { impressionCount: 500, uniqueImpressionsCount: 400 } }, { timeRange: { start: ms("2026-12-11") }, totalShareStatistics: { impressionCount: 0 } }] } }
      : { body: { elements: [{ timeRange: { start: ms("2026-12-10") }, followerGains: { organicFollowerGain: 3, paidFollowerGain: 9 } }] } };
    const { days, notes } = await readPageDaily("tok", ORG, "2026-12-10", "2026-12-11", NOW);
    expect(notes).toEqual([]);
    expect(days).toEqual([
      { day: "2026-12-10", views: 500, reach: 400, followersGained: 3 }, // paid gains are not counted
      { day: "2026-12-11", views: 0, reach: 0 },
    ]);
  });

  it("never reaches further back than 12 months, whatever the caller asks", async () => {
    await readPageDaily("tok", ORG, "2020-01-01", "2026-12-18", NOW);
    const shares = dec(urls.find((u) => u.includes("ShareStatistics"))!);
    const start = Number(/start:(\d+)/.exec(shares)![1]);
    expect(start).toBeGreaterThanOrEqual(NOW - 360 * 86_400_000 - 86_400_000);
  });

  it("followers are not asked at all when the whole range is newer than two days ago", async () => {
    await readPageDaily("tok", ORG, "2026-12-17", "2026-12-18", NOW);
    expect(urls.some((u) => u.includes("FollowerStatistics"))).toBe(false);
  });

  it("a failing part leaves its days out and says why, the other part still comes", async () => {
    answer = (url) => url.includes("FollowerStatistics")
      ? { status: 403, body: "ACCESS_DENIED follower scope" }
      : { body: { elements: [{ timeRange: { start: ms("2026-12-10") }, totalShareStatistics: { impressionCount: 8 } }] } };
    const { days, notes } = await readPageDaily("tok", ORG, "2026-12-10", "2026-12-11", NOW);
    expect(days).toEqual([{ day: "2026-12-10", views: 8, reach: 0 }]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/follower statistics failed \(403\)/);
  });

  it("a personal profile gives no days and says why, without any request", async () => {
    const r = await linkedinAdapter.getAccountDaily!(profile(), "2026-12-01", "2026-12-18");
    expect(r.days).toEqual([]);
    expect(r.notes[0]).toMatch(/Company Page/);
    expect(urls).toHaveLength(0);
  });
});

describe("a Page's followers and who they are", () => {
  const row = (field: string, key: string, organic: unknown, paid = 999) => ({ [field]: key, followerCounts: { organicFollowerCount: organic, paidFollowerCount: paid } });
  const STATS = {
    elements: [{
      followerCountsByIndustry: [row("industry", "urn:li:industry:56", 280), row("industry", "urn:li:industry:4", 90), row("industry", "urn:li:industry:77777", 5)],
      followerCountsBySeniority: [row("seniority", "urn:li:seniority:5", 240), row("seniority", "urn:li:seniority:3", 210), row("seniority", "urn:li:seniority:99", 1)],
      followerCountsByFunction: [row("function", "urn:li:function:18", 260), row("function", "urn:li:function:8", "x")],
      followerCountsByStaffCountRange: [row("staffCountRange", "SIZE_2_TO_10", 220), row("staffCountRange", "SIZE_10001_OR_MORE", 40)],
      followerCountsByGeoCountry: [row("geo", "urn:li:geo:102478259", 880), row("geo", "urn:li:geo:102454443", 30)],
    }],
  };
  const named = (pairs: Array<[number, string]>) => ({ elements: pairs.map(([id, name]) => ({ id, name: { localized: { en_US: name } } })) });
  const li = (url: string): { status?: number; body: unknown } => {
    const u = dec(url);
    if (u.includes("/rest/networkSizes/")) return { body: { firstDegreeSize: 3066 } };
    if (u.includes("organizationalEntityFollowerStatistics")) return { body: STATS };
    if (u.includes("/v2/functions")) return { body: named([[18, "Operations"], [8, "Engineering"]]) };
    if (u.includes("/v2/industryTaxonomyVersions/DEFAULT/industries")) return { body: named([[56, "Mining"], [4, "Computer Software"]]) };
    if (u.includes("/v2/geo")) return { body: { results: { "102478259": { defaultLocalizedName: { value: "Indonesia" } }, "102454443": { defaultLocalizedName: { value: "Singapore" } } } } };
    return { status: 404, body: "no" };
  };
  beforeEach(() => forgetLinkedInNames());

  it("the total from networkSizes (COMPANY_FOLLOWED_BY_MEMBER, the versioned call); without demographics nothing else is asked", async () => {
    answer = li;
    expect(await readAudience("tok", ORG, false)).toEqual({ followers: 3066, notes: [] });
    expect(urls).toHaveLength(1);
    expect(dec(urls[0]!)).toContain("/rest/networkSizes/urn:li:organization:555?edgeType=COMPANY_FOLLOWED_BY_MEMBER");
    expect(headers[0]!["LinkedIn-Version"]).toBeTruthy();
  });

  it("the lifetime follower statistics (no time range), each count is organicFollowerCount alone (LinkedIn already rolls paid into it)", async () => {
    answer = li;
    const { demographics } = await readAudience("tok", ORG, true);
    const stats = urls.map(dec).find((u) => u.includes("organizationalEntityFollowerStatistics"))!;
    expect(stats).toContain("q=organizationalEntity&organizationalEntity=urn:li:organization:555");
    expect(stats).not.toContain("timeIntervals");
    expect(demographics!.industry![0]).toEqual({ key: "urn:li:industry:56", label: "Mining", count: 280 });
  });

  it("names every code: seniority and company size from LinkedIn's fixed tables, function and industry from its lists, country from geo; an unknown code is Other; a count that is not a number is left out", async () => {
    answer = li;
    const { demographics } = await readAudience("tok", ORG, true);
    expect(demographics).toEqual({
      industry: [{ key: "urn:li:industry:56", label: "Mining", count: 280 }, { key: "urn:li:industry:4", label: "Computer Software", count: 90 }, { key: "urn:li:industry:77777", label: "Other", count: 5 }],
      seniority: [{ key: "urn:li:seniority:5", label: "Manager", count: 240 }, { key: "urn:li:seniority:3", label: "Entry-level", count: 210 }, { key: "urn:li:seniority:99", label: "Other", count: 1 }],
      function: [{ key: "urn:li:function:18", label: "Operations", count: 260 }],
      companySize: [{ key: "SIZE_2_TO_10", label: "2–10", count: 220 }, { key: "SIZE_10001_OR_MORE", label: "10,001+", count: 40 }],
      country: [{ key: "urn:li:geo:102478259", label: "Indonesia", count: 880 }, { key: "urn:li:geo:102454443", label: "Singapore", count: 30 }],
    });
  });

  it("the name lists are /v2 calls without the version header, and geo is asked once for all the countries", async () => {
    answer = li;
    await readAudience("tok", ORG, true);
    const at = (part: string) => urls.map(dec).findIndex((u) => u.includes(part));
    for (const part of ["/v2/functions", "/v2/industryTaxonomyVersions/DEFAULT/industries", "/v2/geo"]) {
      expect(at(part)).toBeGreaterThanOrEqual(0);
      expect(headers[at(part)]!["LinkedIn-Version"]).toBeUndefined();
    }
    expect(dec(urls[at("/v2/geo")]!)).toContain("ids=List(102478259,102454443)");
    expect(urls.filter((u) => dec(u).includes("/v2/geo"))).toHaveLength(1);
  });

  it("the lists are kept: a second account (or run) does not ask for them again", async () => {
    answer = li;
    await readAudience("tok", ORG, true);
    await readAudience("tok", ORG, true);
    expect(urls.filter((u) => dec(u).includes("/v2/functions"))).toHaveLength(1);
    expect(urls.filter((u) => dec(u).includes("/v2/industryTaxonomyVersions"))).toHaveLength(1);
    expect(urls.filter((u) => dec(u).includes("/v2/geo"))).toHaveLength(1);
  });

  it("a list read page by page until a short page", async () => {
    const full = Array.from({ length: 100 }, (_, i) => [i + 1000, `Industry ${i}`] as [number, string]);
    answer = (url) => {
      const u = dec(url);
      if (u.includes("/v2/industryTaxonomyVersions")) return { body: named(u.includes("start=0") ? full : [[56, "Mining"]]) };
      return li(url);
    };
    const { demographics } = await readAudience("tok", ORG, true);
    expect(urls.filter((u) => dec(u).includes("/v2/industryTaxonomyVersions")).map((u) => /start=(\d+)/.exec(dec(u))![1])).toEqual(["0", "100"]);
    expect(demographics!.industry![0]!.label).toBe("Mining");
  });

  it("a name list that fails leaves its codes as Other, says why, is asked again next time; the counts are still kept", async () => {
    answer = (url) => (dec(url).includes("/v2/functions") ? { status: 403, body: "denied" } : li(url));
    const got = await readAudience("tok", ORG, true);
    expect(got.demographics!.function).toEqual([{ key: "urn:li:function:18", label: "Other", count: 260 }]);
    expect(got.notes.some((n) => n.includes("function names") && n.includes("403"))).toBe(true);
    answer = li;
    expect((await readAudience("tok", ORG, true)).demographics!.function![0]!.label).toBe("Operations");
  });

  it("follower statistics that fail give no breakdowns and say why; the total is still kept", async () => {
    answer = (url) => (dec(url).includes("organizationalEntityFollowerStatistics") ? { status: 403, body: "nope li-secret-9999 https://x.y" } : li(url));
    const got = await readAudience("li-secret-9999", ORG, true);
    expect(got.followers).toBe(3066);
    expect(got.demographics).toEqual({});
    expect(got.notes.join(" ")).toContain("follower statistics");
    expect(got.notes.join(" ")).not.toContain("https://x.y");
  });

  it("a total LinkedIn does not give stays undefined and says why", async () => {
    answer = (url) => (dec(url).includes("networkSizes") ? { status: 500, body: "down" } : li(url));
    const got = await readAudience("tok", ORG, false);
    expect(got.followers).toBeUndefined();
    expect(got.notes[0]).toContain("follower count");
  });

  it("a total that is not a number is no total; a breakdown LinkedIn did not send is left out, not written empty", async () => {
    answer = (url) => {
      const u = dec(url);
      if (u.includes("networkSizes")) return { body: { firstDegreeSize: "3066" } };
      if (u.includes("organizationalEntityFollowerStatistics")) return { body: { elements: [{ followerCountsBySeniority: STATS.elements[0]!.followerCountsBySeniority }] } };
      return li(url);
    };
    const got = await readAudience("tok", ORG, true);
    expect(got.followers).toBeUndefined();
    expect(Object.keys(got.demographics!)).toEqual(["seniority"]);
  });

  it("a personal profile has no followers to read here: nothing is asked", async () => {
    expect(await linkedinAdapter.getAudience!(profile(), true)).toEqual({ notes: ["LinkedIn gives follower statistics for a Company Page only."] });
    expect(urls).toHaveLength(0);
    answer = li;
    expect((await linkedinAdapter.getAudience!(page(), false)).followers).toBe(3066);
    expect(headers[0]!.Authorization).toBe("Bearer li-secret-9999");
  });
});
