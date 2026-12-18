// GET /analytics/posts: who may ask, what is read from the database (and what is not), and that the answer follows the filters.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "member" as string | null,
  jobs: [] as unknown[],
  accounts: [] as unknown[],
  first: null as Date | null,
  calls: [] as Array<{ model: string; fn: string; args: any }>,
}));

vi.mock("../lib/prisma.js", () => {
  const rec = (model: string, fn: string, result: (a: any) => unknown) => vi.fn(async (a: any) => { h.calls.push({ model, fn, args: a }); return result(a); });
  return {
    prisma: {
      postJob: { findMany: rec("postJob", "findMany", () => h.jobs) },
      postJobTarget: { aggregate: rec("postJobTarget", "aggregate", () => ({ _min: { publishedAt: h.first } })) },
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
  }],
}));

import { analyticsPostsRoutes } from "./analyticsPosts.js";

let app: FastifyInstance;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T05:00:00Z")); // 12:00 WIB
  app = Fastify();
  await app.register(analyticsPostsRoutes);
  await app.ready();
});
afterAll(async () => { await app.close(); vi.useRealTimers(); });

const stats = (p: Record<string, number | null> = {}) => ({ likes: 10, reposts: 3, replies: 2, views: 900, reach: 800, saves: 5, clicks: null, profileVisits: 7, follows: 1, ...p });
const job = (id: string, targets: unknown[], content: Record<string, unknown> = {}, designRequest: unknown = null) => ({ id, content: JSON.stringify({ title: id, ...content }), designRequest, targets });
const target = (platform: string, publishedAt: string, s: unknown = stats()) => ({ publishedAt: new Date(publishedAt), account: { platform }, stats: s });
const get = (q = "") => app.inject({ method: "GET", url: `/analytics/posts${q}` });
const modelCalls = (model: string, fn: string) => h.calls.filter((c) => c.model === model && c.fn === fn);

beforeEach(() => { h.role = "member"; h.jobs = []; h.accounts = []; h.first = null; h.calls = []; });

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
  it("only this workspace's real posts that really went out, whose first channel is in the month (a content's later channels are read too, so the first one can be found)", async () => {
    h.accounts = [{ id: "ig-1", platform: "instagram", credentials: "any" }];
    await get("?month=2026-11");
    const q = modelCalls("postJob", "findMany")[0]!.args;
    expect(q.where).toMatchObject({ workspaceId: "ws-1", dryRun: false });
    const some = q.where.targets.some;
    expect(some).toMatchObject({ status: { in: ["post_done", "comment_done", "comment_failed"] }, platformPostId: { not: null }, accountId: { in: ["ig-1"] } });
    expect(some.publishedAt.gte.toISOString()).toBe("2026-10-31T17:00:00.000Z"); // 1 Nov 00:00 WIB
    expect(some.publishedAt.lt.toISOString()).toBe("2026-11-30T17:00:00.000Z");
    expect(q.take).toBeGreaterThan(0); // never unbounded
    expect(q.where.targets.some.publishedAt.gte).toBeInstanceOf(Date);
    expect(modelCalls("account", "findMany")[0]!.args.where).toMatchObject({ workspaceId: "ws-1", platform: { in: ["instagram", "linkedin"] } });
  });

  it("no credential, token or e-mail ever leaves the database for this page, and a designer is read by name only", async () => {
    await get();
    const q = modelCalls("postJob", "findMany")[0]!.args;
    const text = JSON.stringify(q.select);
    expect(text).not.toContain("credentials");
    expect(text).not.toContain("email");
    expect(q.select.designRequest.select).toMatchObject({ status: true, assignee: { select: { name: true } } });
  });

  it("a personal LinkedIn profile is left out: its numbers can never be read", async () => {
    h.accounts = [{ id: "li-page", platform: "linkedin", credentials: "page" }, { id: "li-me", platform: "linkedin", credentials: "me" }, { id: "li-bad", platform: "linkedin", credentials: "broken" }];
    await get();
    expect(modelCalls("postJob", "findMany")[0]!.args.where.targets.some.accountId).toEqual({ in: ["li-page"] });
  });
});

describe("the answer", () => {
  it("lists the contents with their numbers per platform, and a row opens to the platform's own figures", async () => {
    h.accounts = [{ id: "ig-1", platform: "instagram", credentials: "any" }];
    h.first = new Date("2026-10-01T00:00:00Z");
    h.jobs = [job("p1", [target("instagram", "2026-12-02T03:00:00Z"), target("linkedin", "2026-12-02T03:05:00Z", stats({ clicks: 4, saves: null, profileVisits: null, follows: null }))], { format: "carousel", mediaUrls: ["a", "b"] })];
    const body = (await get("?month=2026-12")).json();
    expect(body.contents).toHaveLength(1);
    expect(body.contents[0]).toMatchObject({ id: "p1", date: "2026-12-02", channels: "Both", format: "Carousel · 2 slides", synced: true });
    expect(body.contents[0].platforms.map((p: { platform: string }) => p.platform)).toEqual(["instagram", "linkedin"]);
    expect(body.contents[0].total).toMatchObject({ views: 1800, saves: 5, clicks: 4 });
    expect(body.contents[0].only).toEqual({ saves: "instagram", clicks: "linkedin", profileVisits: "instagram", follows: "instagram" });
    expect(body.months.map((m: { key: string }) => m.key)).toEqual(["2026-12", "2026-11", "2026-10"]);
  });

  it("follows the platform filter", async () => {
    h.jobs = [job("p1", [target("instagram", "2026-12-02T03:00:00Z"), target("linkedin", "2026-12-02T03:05:00Z")])];
    const body = (await get("?month=2026-12&platform=linkedin")).json();
    expect(body.platform).toBe("linkedin");
    expect(body.contents[0].platforms.map((p: { platform: string }) => p.platform)).toEqual(["linkedin"]);
  });

  it("the designer who finished the design is named only when the request is done", async () => {
    h.jobs = [
      job("done", [target("instagram", "2026-12-02T03:00:00Z")], {}, { status: "done", assignee: { name: "Dewi" } }),
      job("sent", [target("instagram", "2026-12-03T03:00:00Z")], {}, { status: "sent", assignee: { name: "Budi" } }),
      job("none", [target("instagram", "2026-12-04T03:00:00Z")], {}, null),
    ];
    const body = (await get("?month=2026-12")).json();
    expect(body.contents.map((c: { id: string; designPic: string | null }) => [c.id, c.designPic])).toEqual([["done", "Dewi"], ["sent", null], ["none", null]]);
  });
});
