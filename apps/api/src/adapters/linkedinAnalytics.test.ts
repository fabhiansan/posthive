// What LinkedIn analytics asks for and what it does with the answers. LinkedIn is a fake; the rules come from its docs: a post with no
// action is not listed at all, the post is asked for by the kind its id says, time ranges include start and exclude end, followers
// exist only up to two days ago, and a like on sponsored content that was undone can read negative.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/prisma.js", () => ({ prisma: { account: { update: vi.fn() } } }));
beforeAll(() => { process.env.ENCRYPTION_KEY = "0".repeat(64); });

import { linkedinAdapter, readPageDaily, readPostStatistics } from "./linkedin.js";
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
