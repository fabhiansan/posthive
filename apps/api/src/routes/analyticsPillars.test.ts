// GET /analytics/pillars and PUT /analytics/pillar-targets: who may ask, what is read (and what is not), that the answer follows the period
// and the platform, and that only an owner or an admin can set the target.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "member" as string | null,
  jobs: [] as unknown[],
  accounts: [] as unknown[],
  first: null as Date | null,
  stored: null as unknown,
  workspaceFound: true,
  calls: [] as Array<{ model: string; fn: string; args: any }>,
}));

vi.mock("@prisma/client", async (orig) => ({ ...(await orig<typeof import("@prisma/client")>()), Prisma: { DbNull: "DB_NULL" } }));
vi.mock("../lib/prisma.js", () => {
  const rec = (model: string, fn: string, result: (a: any) => unknown) => vi.fn(async (a: any) => { h.calls.push({ model, fn, args: a }); return result(a); });
  return {
    prisma: {
      postJob: { findMany: rec("postJob", "findMany", () => h.jobs) },
      postJobTarget: { aggregate: rec("postJobTarget", "aggregate", () => ({ _min: { publishedAt: h.first } })) },
      account: { findMany: rec("account", "findMany", () => h.accounts) },
      workspace: {
        findUnique: rec("workspace", "findUnique", () => (h.workspaceFound ? { pillarTargets: h.stored } : null)),
        update: rec("workspace", "update", () => ({})),
      },
    },
  };
});
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async () => {},
  getUser: () => ({ id: "user-1" }),
  getWorkspaceId: () => "ws-1",
  getWorkspaceRole: async () => h.role,
  isContentRole: (r: string | null) => r === "owner" || r === "admin" || r === "member",
  isManageRole: (r: string | null) => r === "owner" || r === "admin",
  MANAGE_FORBIDDEN_MSG: "Only workspace owners and admins can perform this action.",
}));
vi.mock("../adapters/index.js", () => ({
  adapters: [{
    name: "linkedin",
    canReadAnalytics: (a: { credentials: string }) => { if (a.credentials === "broken") throw new Error("cannot open"); return a.credentials === "page"; },
  }],
}));

import { analyticsPillarsRoutes } from "./analyticsPillars.js";
import { JOB_LIMIT } from "../lib/analyticsQuery.js";

let app: FastifyInstance;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T05:00:00Z")); // 12:00 WIB
  app = Fastify();
  await app.register(analyticsPillarsRoutes);
  await app.ready();
});
afterAll(async () => { await app.close(); vi.useRealTimers(); });

const stats = (p: Record<string, number | null> = {}) => ({ likes: 10, reposts: 3, replies: 2, views: 900, reach: 800, saves: 5, clicks: null, ...p });
const job = (id: string, targets: unknown[], content: Record<string, unknown> = {}) => ({ id, content: JSON.stringify({ title: id, pillar: "Educational", category: "Tips/How To", ...content }), targets });
const target = (platform: string, publishedAt: string, s: unknown = stats()) => ({ publishedAt: new Date(publishedAt), account: { platform }, stats: s });
const get = (q = "") => app.inject({ method: "GET", url: `/analytics/pillars${q}` });
const put = (payload: unknown) => app.inject({ method: "PUT", url: "/analytics/pillar-targets", payload: payload as never });
const modelCalls = (model: string, fn: string) => h.calls.filter((c) => c.model === model && c.fn === fn);
const GOOD = { Educational: 35, Conversational: 25, Promotional: 25, Entertainment: 15 };

beforeEach(() => { h.role = "member"; h.jobs = []; h.accounts = []; h.first = null; h.stored = null; h.workspaceFound = true; h.calls = []; });

describe("GET: who may ask", () => {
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

describe("GET: the question", () => {
  it("defaults to year to date and all platforms", async () => {
    const body = (await get()).json();
    expect(body.period).toEqual({ key: "ytd", label: "Jan–Dec 2026" });
    expect(body.platform).toBe("all");
  });

  it.each([["?month=2027"], ["?month=2026-13"], ["?month=nov"], ["?platform=bluesky"], ["?month=2027-01"]])("%s is a 400 and reads nothing", async (q) => {
    const res = await get(q);
    expect(res.statusCode).toBe(400);
    expect(h.calls).toHaveLength(0);
  });
});

describe("GET: what is read", () => {
  it("only this workspace's real posts that really went out, whose first channel is in the period, never unbounded", async () => {
    h.accounts = [{ id: "ig-1", platform: "instagram", credentials: "any" }];
    await get("?month=2025");
    const q = modelCalls("postJob", "findMany")[0]!.args;
    expect(q.where).toMatchObject({ workspaceId: "ws-1", dryRun: false });
    const some = q.where.targets.some;
    expect(some).toMatchObject({ status: { in: ["post_done", "comment_done", "comment_failed"] }, platformPostId: { not: null }, accountId: { in: ["ig-1"] } });
    expect(some.publishedAt.gte.toISOString()).toBe("2024-12-31T17:00:00.000Z"); // 1 Jan 2025 00:00 WIB
    expect(some.publishedAt.lt.toISOString()).toBe("2025-12-31T17:00:00.000Z");
    expect(q.take).toBe(JOB_LIMIT + 1);
    expect(modelCalls("account", "findMany")[0]!.args.where).toMatchObject({ workspaceId: "ws-1", platform: { in: ["instagram", "linkedin"] } });
    expect(modelCalls("workspace", "findUnique")[0]!.args.where).toEqual({ id: "ws-1" });
  });

  it("no credential, token, e-mail or designer is read for this page", async () => {
    await get();
    const text = JSON.stringify(modelCalls("postJob", "findMany")[0]!.args.select);
    for (const word of ["credentials", "email", "designRequest", "assignee"]) expect(text).not.toContain(word);
  });

  it("a personal LinkedIn profile is left out: its numbers can never be read", async () => {
    h.accounts = [{ id: "li-page", platform: "linkedin", credentials: "page" }, { id: "li-me", platform: "linkedin", credentials: "me" }, { id: "li-bad", platform: "linkedin", credentials: "broken" }];
    await get();
    expect(modelCalls("postJob", "findMany")[0]!.args.where.targets.some.accountId).toEqual({ in: ["li-page"] });
  });
});

describe("GET: the answer", () => {
  it("the pillar and category rows, the mix, and the periods to pick from", async () => {
    h.first = new Date("2025-06-01T00:00:00Z");
    h.jobs = [job("p1", [target("instagram", "2026-12-02T03:00:00Z")]), job("p2", [target("linkedin", "2026-03-02T03:00:00Z", stats({ clicks: 4 }))])];
    const body = (await get()).json();
    expect(body.pillars).toMatchObject([{ pillar: "Educational", posts: 2, sample: 2, enough: false }]);
    expect(body.categories).toMatchObject([{ category: "Tips/How To", pillar: "Educational", posts: 2 }]);
    expect(body.mix.rows.find((r: { pillar: string }) => r.pillar === "Educational")).toMatchObject({ posts: 2, actual: 100 });
    expect(body.periods.map((p: { key: string }) => p.key).slice(0, 2)).toEqual(["ytd", "2025"]);
  });

  it("follows the platform filter", async () => {
    h.jobs = [job("p1", [target("instagram", "2026-12-02T03:00:00Z", stats({ views: 100 })), target("linkedin", "2026-12-02T03:05:00Z", stats({ views: 300 }))])];
    expect((await get("?platform=linkedin")).json().pillars[0]).toMatchObject({ avgViews: 300 });
  });

  it("carries the stored target, and a stored value that is no valid target is no target", async () => {
    h.stored = GOOD;
    const ok = (await get()).json();
    expect(ok.targets).toEqual(GOOD);
    expect(ok.mix.hasTarget).toBe(true);
    h.stored = { Educational: 99 };
    const bad = (await get()).json();
    expect(bad.targets).toBeNull();
    expect(bad.mix.hasTarget).toBe(false);
  });

  it("not capped under the limit, capped past it (and the extra content is dropped)", async () => {
    h.jobs = [job("p1", [target("instagram", "2026-12-02T03:00:00Z")])];
    expect((await get()).json().cap).toBeNull();
    h.jobs = Array.from({ length: JOB_LIMIT }, (_, i) => job(`p${i}`, [target("instagram", "2026-12-02T03:00:00Z")]));
    expect((await get()).json().cap).toBeNull(); // exactly the limit is not cut: nothing was left out
    h.jobs = Array.from({ length: JOB_LIMIT + 1 }, (_, i) => job(`p${i}`, [target("instagram", "2026-12-02T03:00:00Z")]));
    const body = (await get()).json();
    expect(body.cap).toBe(JOB_LIMIT);
    expect(body.pillars[0].posts).toBe(JOB_LIMIT);
  });

  it("the answer holds no credential or private link", async () => {
    h.accounts = [{ id: "ig-1", platform: "instagram", credentials: "SECRET-TOKEN" }];
    h.jobs = [job("p1", [target("instagram", "2026-12-02T03:00:00Z")], { designFigmaUrl: "https://figma.com/private" })];
    const text = (await get()).payload;
    expect(text).not.toContain("SECRET-TOKEN");
    expect(text).not.toContain("figma");
  });
});

describe("PUT: who may set the target", () => {
  it.each([["owner"], ["admin"]])("%s may", async (role) => {
    h.role = role;
    const res = await put({ targets: GOOD });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ targets: GOOD });
  });

  it.each([["member"], ["designer"], [null]])("%s may not, and nothing is written", async (role) => {
    h.role = role;
    const res = await put({ targets: GOOD });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "FORBIDDEN" });
    expect(h.calls).toHaveLength(0);
  });
});

describe("PUT: what is written", () => {
  it("the target, on this workspace only", async () => {
    h.role = "owner";
    await put({ targets: GOOD });
    const [call] = modelCalls("workspace", "update");
    expect(call!.args).toEqual({ where: { id: "ws-1" }, data: { pillarTargets: GOOD } });
  });

  it("null clears it (a database null, not the JSON text null)", async () => {
    h.role = "admin";
    const res = await put({ targets: null });
    expect(res.json()).toEqual({ targets: null });
    expect(modelCalls("workspace", "update")[0]!.args.data).toEqual({ pillarTargets: "DB_NULL" });
  });

  it.each([
    [{ targets: { ...GOOD, Educational: 36 } }],
    [{ targets: { Educational: 100 } }],
    [{ targets: { ...GOOD, Educational: 35.5, Promotional: 24.5 } }],
    [{}],
    [{ targets: "x" }],
  ])("%j is a 400 INVALID_TARGETS and writes nothing", async (body) => {
    h.role = "owner";
    const res = await put(body);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "INVALID_TARGETS" });
    expect(modelCalls("workspace", "update")).toHaveLength(0);
  });

  it("an empty request body is a 400, not a crash", async () => {
    h.role = "owner";
    const res = await app.inject({ method: "PUT", url: "/analytics/pillar-targets" });
    expect(res.statusCode).toBe(400);
  });
});
