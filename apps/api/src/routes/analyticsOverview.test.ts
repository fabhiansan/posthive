// GET /analytics/overview: who may ask, what is read from the database (and what is not), and that the answer follows the filters.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "member" as string | null,
  jobs: [] as unknown[],
  daily: [] as unknown[],
  accounts: [] as unknown[],
  first: null as Date | null,
  lastDaily: null as Date | null,
  lastPost: null as Date | null,
  calls: [] as Array<{ model: string; fn: string; args: any }>,
}));

vi.mock("../lib/prisma.js", () => {
  const rec = (model: string, fn: string, result: (a: any) => unknown) => vi.fn(async (a: any) => { h.calls.push({ model, fn, args: a }); return result(a); });
  return {
    prisma: {
      postJob: { findMany: rec("postJob", "findMany", () => h.jobs) },
      postJobTarget: { aggregate: rec("postJobTarget", "aggregate", () => ({ _min: { publishedAt: h.first } })) },
      postStats: { aggregate: rec("postStats", "aggregate", () => ({ _max: { fetchedAt: h.lastPost } })) },
      accountDailyStats: {
        findMany: rec("accountDailyStats", "findMany", () => h.daily),
        aggregate: rec("accountDailyStats", "aggregate", () => ({ _max: { fetchedAt: h.lastDaily } })),
      },
      account: { findMany: rec("account", "findMany", () => h.accounts) },
    },
  };
});
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async () => {},
  getUser: () => ({ id: "user-1" }),
  getWorkspaceId: () => "ws-1",
  getWorkspaceRole: async () => h.role,
  isContentRole: (r: string | null) => r === "owner" || r === "admin" || r === "member",
}));
vi.mock("../adapters/index.js", () => ({
  adapters: [{
    name: "linkedin",
    canReadAnalytics: (a: { credentials: string }) => { if (a.credentials === "broken") throw new Error("cannot open"); return a.credentials === "page"; },
    reconnectBy: (a: { refreshBy?: Date }) => a.refreshBy ?? null,
  }],
}));

import { analyticsOverviewRoutes } from "./analyticsOverview.js";

let app: FastifyInstance;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T05:00:00Z")); // 12:00 WIB
  app = Fastify();
  await app.register(analyticsOverviewRoutes);
  await app.ready();
});
afterAll(async () => { await app.close(); vi.useRealTimers(); });

const stats = (p: Record<string, number | null> = {}) => ({ likes: 10, reposts: 3, replies: 2, views: 900, reach: 800, saves: 5, clicks: null, ...p });
const job = (id: string, targets: unknown[], content: Record<string, unknown> = {}) => ({ id, content: JSON.stringify({ title: id, ...content }), targets });
const target = (platform: string, publishedAt: string, s: unknown = stats()) => ({ publishedAt: new Date(publishedAt), account: { platform }, stats: s });
const get = (q = "") => app.inject({ method: "GET", url: `/analytics/overview${q}` });
const modelCalls = (model: string, fn: string) => h.calls.filter((c) => c.model === model && c.fn === fn);

beforeEach(() => {
  h.role = "member"; h.jobs = []; h.daily = []; h.accounts = []; h.first = null; h.lastDaily = null; h.lastPost = null; h.calls = [];
});

describe("who may ask", () => {
  it.each([["owner"], ["admin"], ["member"]])("%s may", async (role) => {
    h.role = role;
    expect((await get()).statusCode).toBe(200);
  });

  it.each([["designer"], [null]])("%s may not, and nothing is read", async (role) => {
    h.role = role;
    const res = await get();
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "FORBIDDEN" });
    expect(h.calls).toHaveLength(0);
  });
});

describe("the question", () => {
  it("defaults to this month (WIB) and all platforms", async () => {
    const body = (await get()).json();
    expect(body.month).toMatchObject({ key: "2026-12", running: true });
    expect(body.platform).toBe("all");
  });

  it.each([["?month=2026-13"], ["?month=nov"], ["?platform=bluesky"], ["?month=2027-01"]])("%s is a 400 and reads nothing", async (q) => {
    const res = await get(q);
    expect(res.statusCode).toBe(400);
    expect(h.calls).toHaveLength(0);
  });
});

describe("what is read", () => {
  it("only this workspace's real posts that really went out on Instagram or LinkedIn, in the month and the dates compared with", async () => {
    h.accounts = [{ id: "ig-1", platform: "instagram", expiresAt: null, credentials: "any" }];
    await get("?month=2026-12");
    const q = modelCalls("postJob", "findMany")[0]!.args;
    expect(q.where).toMatchObject({ workspaceId: "ws-1", dryRun: false });
    const some = q.where.targets.some;
    expect(some).toMatchObject({ status: { in: ["post_done", "comment_done", "comment_failed"] }, platformPostId: { not: null }, accountId: { in: ["ig-1"] } });
    expect(modelCalls("account", "findMany")[0]!.args.where).toMatchObject({ workspaceId: "ws-1", platform: { in: ["instagram", "linkedin"] } });
    expect(some.publishedAt.gte.toISOString()).toBe("2026-10-31T17:00:00.000Z"); // 1 Nov 00:00 WIB: the compared dates start there
    expect(some.publishedAt.lt.toISOString()).toBe("2026-12-31T17:00:00.000Z"); // end of December WIB
    expect(q.take).toBeGreaterThan(0); // never unbounded
    expect(q.select.content).toBe(true);
    expect(JSON.stringify(q.select)).not.toContain("credentials"); // no secret ever leaves the database for this page
  });

  it("the account days of this workspace's accounts for both months", async () => {
    await get("?month=2026-12");
    const q = modelCalls("accountDailyStats", "findMany")[0]!.args;
    expect(q.where.account).toMatchObject({ workspaceId: "ws-1", platform: { in: ["instagram", "linkedin"] } });
    expect(q.where.day.gte.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(q.where.day.lte.toISOString()).toBe("2026-12-18T00:00:00.000Z"); // today, in the platforms' day
    expect(q.take).toBeGreaterThan(0);
  });

  it("an older month asks for its own dates", async () => {
    await get("?month=2026-10");
    const q = modelCalls("accountDailyStats", "findMany")[0]!.args;
    expect(q.where.day.gte.toISOString()).toBe("2026-09-01T00:00:00.000Z");
    expect(q.where.day.lte.toISOString()).toBe("2026-10-31T00:00:00.000Z");
  });

  it("the banner reads the accounts without their credentials leaving the route, and a broken account is not connected rather than a 500", async () => {
    h.accounts = [
      { id: "li-page", platform: "linkedin", expiresAt: new Date("2027-03-01T00:00:00Z"), credentials: "page" },
      { id: "li-broken", platform: "linkedin", expiresAt: null, credentials: "broken" },
      { id: "ig-1", platform: "instagram", expiresAt: new Date("2027-01-20T00:00:00Z"), credentials: "any" },
    ];
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json().sync.platforms).toEqual([
      { platform: "instagram", status: "connected", daysLeft: null, accounts: 1 },
      { platform: "linkedin", status: "connected", daysLeft: null, accounts: 1 },
    ]);
    expect(res.body).not.toContain("broken");
    expect(res.body).not.toContain("credentials");
  });

  it("a LinkedIn Page is judged by its REFRESH token (a year), not its access token (60 days) that renews itself", async () => {
    h.accounts = [{ id: "li-page", platform: "linkedin", expiresAt: new Date("2026-12-21T00:00:00Z"), refreshBy: new Date("2027-11-01T00:00:00Z"), credentials: "page" }];
    expect((await get()).json().sync.platforms.find((p: { platform: string }) => p.platform === "linkedin")).toMatchObject({ status: "connected", daysLeft: null });
    h.accounts = [{ id: "li-page", platform: "linkedin", expiresAt: new Date("2027-02-01T00:00:00Z"), refreshBy: new Date("2026-12-22T00:00:00Z"), credentials: "page" }];
    expect((await get()).json().sync.platforms.find((p: { platform: string }) => p.platform === "linkedin")).toMatchObject({ status: "expiring", daysLeft: 4 });
  });

  it("an account the adapter gives no reconnect date for (Instagram) is judged by its own expiry date", async () => {
    h.accounts = [{ id: "ig-1", platform: "instagram", expiresAt: new Date("2026-12-17T00:00:00Z"), credentials: "any" }];
    expect((await get()).json().sync.platforms.find((p: { platform: string }) => p.platform === "instagram")).toMatchObject({ status: "reconnect" });
  });

  it("a personal LinkedIn profile alone is 'personal' in the banner; an account that does not open stays 'not connected'", async () => {
    h.accounts = [{ id: "li-me", platform: "linkedin", expiresAt: null, credentials: "profile" }];
    expect((await get()).json().sync.platforms.find((p: { platform: string }) => p.platform === "linkedin")).toMatchObject({ status: "personal", accounts: 0 });
    h.accounts = [{ id: "li-broken", platform: "linkedin", expiresAt: null, credentials: "broken" }];
    expect((await get()).json().sync.platforms.find((p: { platform: string }) => p.platform === "linkedin")).toMatchObject({ status: "not_connected", accounts: 0 });
  });

  it("only accounts whose numbers can be read are counted: a personal LinkedIn profile, an unreadable account and other platforms are left out of every query", async () => {
    h.accounts = [
      { id: "ig-1", platform: "instagram", expiresAt: null, credentials: "any" },
      { id: "li-page", platform: "linkedin", expiresAt: null, credentials: "page" },
      { id: "li-me", platform: "linkedin", expiresAt: null, credentials: "profile" },
      { id: "li-broken", platform: "linkedin", expiresAt: null, credentials: "broken" },
    ];
    await get();
    const jobs = modelCalls("postJob", "findMany")[0]!.args.where.targets.some;
    expect(jobs.accountId).toEqual({ in: ["ig-1", "li-page"] });
    expect(modelCalls("postJobTarget", "aggregate")[0]!.args.where.accountId).toEqual({ in: ["ig-1", "li-page"] });
    expect(modelCalls("postStats", "aggregate")[0]!.args.where.target.accountId).toEqual({ in: ["ig-1", "li-page"] });
  });

  it("the last sync is the newest of the posts' and the accounts' sync times, and the first post sets the months to pick", async () => {
    h.lastPost = new Date("2026-12-15T02:00:00Z");
    h.lastDaily = new Date("2026-12-16T12:00:00Z");
    h.first = new Date("2026-10-05T03:00:00Z");
    const body = (await get()).json();
    expect(body.sync.lastSyncedAt).toBe("2026-12-16T12:00:00.000Z");
    expect(body.months.map((m: { key: string }) => m.key)).toEqual(["2026-12", "2026-11", "2026-10"]);
  });
});

describe("the answer", () => {
  it("a mirrored content is one row in Top, the cards follow, and the post is linked by its id", async () => {
    h.jobs = [job("p1", [target("instagram", "2026-12-02T03:00:00Z"), target("linkedin", "2026-12-02T03:05:00Z", stats({ saves: null, clicks: 7, views: 2000 }))], { category: "Behind the Scene", pillar: "Entertainment" })];
    const body = (await get()).json();
    expect(body.cards.posts).toMatchObject({ total: 1, both: 1 });
    expect(body.top).toHaveLength(1);
    expect(body.top[0]).toMatchObject({ id: "p1", channels: "Both", views: 2900 });
    expect(body.bottom).toEqual([]);
  });

  it("platform=linkedin narrows every figure to LinkedIn", async () => {
    h.jobs = [job("p1", [target("instagram", "2026-12-02T03:00:00Z"), target("linkedin", "2026-12-02T03:05:00Z", stats({ views: 2000, saves: null, clicks: 7 }))])];
    const body = (await get("?platform=linkedin")).json();
    expect(body.cards.views.total).toBe(2000);
    expect(body.cards.views.byPlatform).toEqual({ linkedin: 2000 });
  });

  it("a post with no numbers yet is counted as published and reported", async () => {
    h.jobs = [job("p1", [target("instagram", "2026-12-17T03:00:00Z", null)])];
    const body = (await get()).json();
    expect(body.cards.posts.total).toBe(1);
    expect(body.noDataPosts).toBe(1);
    expect(body.cards.views.total).toBeNull();
  });

  it("content that is not valid JSON does not break the page", async () => {
    h.jobs = [{ id: "bad", content: "{not json", targets: [target("instagram", "2026-12-02T03:00:00Z")] }];
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json().top[0]).toMatchObject({ id: "bad", title: "Untitled" });
  });

  it("the answer holds no stored secret or e-mail, only what the page shows", async () => {
    h.jobs = [job("p1", [target("instagram", "2026-12-02T03:00:00Z")])];
    const keys = Object.keys((await get()).json()).sort();
    expect(keys).toEqual(["bottom", "cards", "compare", "daily", "month", "months", "noDataPosts", "platform", "sync", "top"]);
  });
});
