// GET /analytics/mirroring: who may ask, the month, what is read (and what is not), the cap, and what the page needs to explain an empty
// table (which platforms can be read, whether a group mirrors between them).
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "member" as string | null,
  jobs: [] as unknown[],
  accounts: [] as unknown[],
  groups: [] as unknown[],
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
      account: { findMany: rec("account", "findMany", () => h.accounts) },
      accountGroup: { findMany: rec("accountGroup", "findMany", () => h.groups) },
      accountDailyStats: { aggregate: rec("accountDailyStats", "aggregate", () => ({ _max: { fetchedAt: h.lastDaily } })) },
      postStats: { aggregate: rec("postStats", "aggregate", () => ({ _max: { fetchedAt: h.lastPost } })) },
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

import { analyticsMirroringRoutes } from "./analyticsMirroring.js";
import { JOB_LIMIT } from "../lib/analyticsQuery.js";

let app: FastifyInstance;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T05:00:00Z")); // 12:00 WIB
  app = Fastify();
  await app.register(analyticsMirroringRoutes);
  await app.ready();
});
afterAll(async () => { await app.close(); vi.useRealTimers(); });

const stats = (p: Record<string, number | null> = {}) => ({ likes: 10, reposts: 3, replies: 2, views: 900, reach: 800, saves: 5, clicks: null, ...p });
const job = (id: string, targets: unknown[], content: Record<string, unknown> = {}) => ({ id, content: JSON.stringify({ title: id, category: "Tips/How To", ...content }), targets });
const target = (platform: string, publishedAt: string, mirrored = false, s: unknown = stats()) => ({ publishedAt: new Date(publishedAt), mirrored, account: { platform }, stats: s });
const mirroredJob = (id: string, day = "2026-12-02") => job(id, [target("instagram", `${day}T03:00:00Z`), target("linkedin", `${day}T03:05:00Z`, true, stats({ views: 1800 }))]);
const get = (q = "") => app.inject({ method: "GET", url: `/analytics/mirroring${q}` });
const modelCalls = (model: string, fn: string) => h.calls.filter((c) => c.model === model && c.fn === fn);
const READABLE = [
  { id: "ig-1", platform: "instagram", expiresAt: null, credentials: "any" },
  { id: "li-page", platform: "linkedin", expiresAt: null, credentials: "page" },
];

beforeEach(() => { h.role = "member"; h.jobs = []; h.accounts = READABLE; h.groups = []; h.first = null; h.lastDaily = null; h.lastPost = null; h.calls = []; });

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
    expect(h.calls).toEqual([]);
  });
});

describe("the question", () => {
  it("defaults to this month (WIB); a platform in the query is ignored, the tab always compares both", async () => {
    const body = (await get("?platform=instagram")).json();
    expect(body.month).toEqual({ key: "2026-12", label: "Dec 2026", running: true });
    expect(body.patternPeriod).toEqual({ label: "Jan–Dec 2026" });
  });

  it.each([["?month=2026-13"], ["?month=nope"], ["?month=2027-01"]])("%s is a 400 and nothing about posts is read", async (q) => {
    const res = await get(q);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "INVALID_MONTH" });
    expect(modelCalls("postJob", "findMany")).toEqual([]);
  });
});

describe("what is read", () => {
  it("this workspace's real posts with a published mirror, whose channel went out between 1 January and the end of the month, never unbounded", async () => {
    await get("?month=2026-11");
    const args = modelCalls("postJob", "findMany")[0]!.args;
    expect(args.where).toMatchObject({ workspaceId: "ws-1", dryRun: false });
    const [mirror, window] = args.where.AND;
    expect(mirror.targets.some).toMatchObject({ mirrored: true, platformPostId: { not: null }, accountId: { in: ["ig-1", "li-page"] } });
    expect(window.targets.some.publishedAt).toEqual({ gte: new Date("2025-12-31T17:00:00Z"), lt: new Date("2026-11-30T17:00:00Z") });
    expect(args.take).toBe(JOB_LIMIT + 1);
    expect(args.select.targets.select).toMatchObject({ mirrored: true });
  });

  it("no credential, token, e-mail or designer is read for the posts", async () => {
    await get();
    const select = JSON.stringify(modelCalls("postJob", "findMany")[0]!.args.select);
    expect(select).not.toMatch(/credentials|email|designRequest|accessToken/);
  });

  it("a personal LinkedIn profile and an account that does not open are left out of every query", async () => {
    h.accounts = [...READABLE, { id: "li-me", platform: "linkedin", credentials: "profile" }, { id: "li-broken", platform: "linkedin", credentials: "broken" }];
    await get();
    expect(modelCalls("postJob", "findMany")[0]!.args.where.AND[0].targets.some.accountId).toEqual({ in: ["ig-1", "li-page"] });
    expect(modelCalls("postJobTarget", "aggregate")[0]!.args.where.accountId).toEqual({ in: ["ig-1", "li-page"] });
  });

  it("the account groups asked are this workspace's mirroring ones", async () => {
    await get();
    expect(modelCalls("accountGroup", "findMany")[0]!.args.where).toEqual({ workspaceId: "ws-1", mirroring: true, sourceAccountId: { not: null } });
  });
});

describe("the answer", () => {
  it("the mirrored contents of the month side by side, and the pattern since January", async () => {
    h.jobs = [mirroredJob("dec"), mirroredJob("nov", "2026-11-10"), job("manual", [target("instagram", "2026-12-03T03:00:00Z"), target("linkedin", "2026-12-03T03:00:00Z")])];
    h.first = new Date("2026-10-05T03:00:00Z");
    const body = (await get()).json();
    expect(body.contents.map((c: { id: string }) => c.id)).toEqual(["dec"]);
    expect(body.contents[0]).toMatchObject({ instagram: { views: 900 }, linkedin: { views: 1800 }, viewsDiff: 100, stronger: "linkedin" });
    expect(body.categories).toEqual([{ category: "Tips/How To", n: 2, enough: false, instagramViews: 1800, linkedinViews: 3600, diff: 100 }]);
    expect(body.months.map((m: { key: string }) => m.key)).toEqual(["2026-12", "2026-11", "2026-10"]);
  });

  it("which platforms can be read and whether a group mirrors between them", async () => {
    h.accounts = [READABLE[0], { id: "li-me", platform: "linkedin", credentials: "profile" }];
    h.groups = [{ sourceAccountId: "ig-1", members: [{ accountId: "ig-1", account: { platform: "instagram" } }, { accountId: "li-me", account: { platform: "linkedin" } }] }];
    expect((await get()).json().setup).toEqual({ readable: { instagram: true, linkedin: false }, mirroringGroup: true });
    h.groups = [{ sourceAccountId: "ig-1", members: [{ accountId: "ig-1", account: { platform: "instagram" } }, { accountId: "ig-2", account: { platform: "instagram" } }] }];
    expect((await get()).json().setup.mirroringGroup).toBe(false);
    // the source is the group's own source account: a Threads source that also holds Instagram and LinkedIn mirrors to both, not across them
    h.groups = [{ sourceAccountId: "th-1", members: [{ accountId: "th-1", account: { platform: "threads" } }, { accountId: "ig-1", account: { platform: "instagram" } }, { accountId: "li-page", account: { platform: "linkedin" } }] }];
    expect((await get()).json().setup.mirroringGroup).toBe(false);
  });

  it("the sync banner of the Overview: the newest sync of the posts and the account days, and where each platform stands", async () => {
    h.accounts = [READABLE[0], { id: "li-me", platform: "linkedin", expiresAt: null, credentials: "profile" }];
    h.lastPost = new Date("2026-12-15T02:00:00Z");
    h.lastDaily = new Date("2026-12-16T12:00:00Z");
    const { sync } = (await get()).json();
    expect(sync.lastSyncedAt).toBe("2026-12-16T12:00:00.000Z");
    expect(sync.platforms.map((p: { status: string }) => p.status)).toEqual(["connected", "personal"]);
    expect(modelCalls("postStats", "aggregate")[0]!.args.where.target).toMatchObject({ accountId: { in: ["ig-1"] }, postJob: { workspaceId: "ws-1", dryRun: false } });
    expect(modelCalls("accountDailyStats", "aggregate")[0]!.args.where).toEqual({ account: { workspaceId: "ws-1", platform: { in: ["instagram", "linkedin"] } } });
  });

  it("an account's own expiry is read for the banner, never its credentials in the answer", async () => {
    h.accounts = [{ id: "ig-1", platform: "instagram", expiresAt: new Date("2026-12-01T00:00:00Z"), credentials: "any" }, READABLE[1]];
    expect((await get()).json().sync.platforms[0]).toMatchObject({ platform: "instagram", status: "reconnect" });
    expect(modelCalls("account", "findMany")[0]!.args.select).toMatchObject({ expiresAt: true });
  });

  it("not capped at exactly the limit, capped past it (and the extra content is dropped)", async () => {
    h.jobs = Array.from({ length: JOB_LIMIT }, (_, i) => mirroredJob(`p${i}`));
    expect((await get()).json().cap).toBeNull();
    h.jobs = Array.from({ length: JOB_LIMIT + 1 }, (_, i) => mirroredJob(`p${i}`));
    const body = (await get()).json();
    expect(body.cap).toBe(JOB_LIMIT);
    expect(body.contents).toHaveLength(JOB_LIMIT);
  });

  it("the answer holds no credential or private link", async () => {
    h.accounts = [{ id: "ig-1", platform: "instagram", credentials: "SECRET-CRED" }, { id: "li-page", platform: "linkedin", credentials: "page" }];
    h.jobs = [job("p1", [target("instagram", "2026-12-02T03:00:00Z"), target("linkedin", "2026-12-02T03:00:00Z", true)], { designFigmaUrl: "https://figma.com/private", designCopy: "secret brief" })];
    const raw = (await get()).body;
    expect(raw).not.toContain("SECRET-CRED");
    expect(raw).not.toContain("figma.com/private");
    expect(raw).not.toContain("secret brief");
  });
});
