// GET /analytics/audience and PUT /analytics/audience-targets: who may ask or save, the month, what is read (only readable accounts, the
// month's days), and what is saved.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "member" as string | null,
  accounts: [] as unknown[],
  daily: [] as unknown[],
  audience: [] as unknown[],
  targets: null as unknown,
  first: null as Date | null,
  calls: [] as Array<{ model: string; fn: string; args: any }>,
}));

vi.mock("../lib/prisma.js", () => {
  const rec = (model: string, fn: string, result: (a: any) => unknown) => vi.fn(async (a: any) => { h.calls.push({ model, fn, args: a }); return result(a); });
  return {
    prisma: {
      account: { findMany: rec("account", "findMany", () => h.accounts) },
      accountDailyStats: {
        findMany: rec("accountDailyStats", "findMany", () => h.daily),
        aggregate: rec("accountDailyStats", "aggregate", () => ({ _max: { fetchedAt: null } })),
      },
      accountAudience: { findMany: rec("accountAudience", "findMany", () => h.audience) },
      postJobTarget: { aggregate: rec("postJobTarget", "aggregate", () => ({ _min: { publishedAt: h.first } })) },
      postStats: { aggregate: rec("postStats", "aggregate", () => ({ _max: { fetchedAt: null } })) },
      workspace: {
        findUnique: rec("workspace", "findUnique", () => ({ audienceTargets: h.targets })),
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
  adapters: [{ name: "linkedin", canReadAnalytics: (a: { credentials: string }) => a.credentials === "page" }],
}));

import { analyticsAudienceRoutes } from "./analyticsAudience.js";

let app: FastifyInstance;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T05:00:00Z"));
  app = Fastify();
  await app.register(analyticsAudienceRoutes);
  await app.ready();
});
afterAll(async () => { await app.close(); vi.useRealTimers(); });

const ACCOUNTS = [
  { id: "ig-1", platform: "instagram", expiresAt: null, credentials: "any" },
  { id: "li-page", platform: "linkedin", expiresAt: null, credentials: "page" },
  { id: "li-me", platform: "linkedin", expiresAt: null, credentials: "personal" },
];
const get = (q = "") => app.inject({ method: "GET", url: `/analytics/audience${q}` });
const put = (body: unknown) => app.inject({ method: "PUT", url: "/analytics/audience-targets", payload: body as object });
const callOf = (model: string, fn: string) => h.calls.find((c) => c.model === model && c.fn === fn);

beforeEach(() => { h.role = "member"; h.accounts = ACCOUNTS; h.daily = []; h.audience = []; h.targets = null; h.first = null; h.calls = []; });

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
  it("a month that is not one is refused; none asks for this month", async () => {
    expect((await get("?month=2026-13")).statusCode).toBe(400);
    expect((await get()).json().month).toEqual({ key: "2026-12", label: "Dec 2026", running: true });
  });

  it("only the readable accounts' days of the month (to today), and their stored followers; a personal profile is not read", async () => {
    await get("?month=2026-11");
    const days = callOf("accountDailyStats", "findMany")!.args;
    expect(days.where).toEqual({ accountId: { in: ["ig-1", "li-page"] }, day: { gte: new Date("2026-11-01T00:00:00Z"), lte: new Date("2026-11-30T00:00:00Z") } });
    expect(days.take).toBeGreaterThan(0);
    expect(callOf("accountAudience", "findMany")!.args.where).toEqual({ accountId: { in: ["ig-1", "li-page"] } });
    expect(callOf("workspace", "findUnique")!.args).toEqual({ where: { id: "ws-1" }, select: { audienceTargets: true } });
  });
});

describe("the answer", () => {
  it("days, followers now, breakdowns and the target, from what was stored; no credentials in it", async () => {
    h.daily = [{ day: new Date("2026-12-02T00:00:00Z"), followersGained: 7, account: { platform: "instagram" } }];
    h.audience = [
      { followers: 3532, demographics: { gender: [{ key: "M", label: "Men", count: 3 }, { key: "F", label: "Women", count: 1 }] }, demographicsAt: new Date("2026-12-18T00:00:00Z"), account: { platform: "instagram" } },
      { followers: 3066, demographics: { industry: [{ key: "urn:li:industry:56", label: "Mining", count: 1 }] }, demographicsAt: new Date("2026-12-18T00:00:00Z"), account: { platform: "linkedin" } },
    ];
    h.targets = { industries: ["urn:li:industry:56"], seniorities: [] };
    const res = await get();
    expect(res.statusCode).toBe(200);
    const a = res.json();
    expect(a.daily.days[1]).toEqual({ day: "2026-12-02", instagram: 7, linkedin: null });
    expect(a.followers).toEqual({ instagram: { now: 3532, gained: 7 }, linkedin: { now: 3066, gained: null } });
    expect(a.instagram.facets.gender).toEqual([{ key: "M", label: "Men", share: 75, target: false }, { key: "F", label: "Women", share: 25, target: false }]);
    expect(a.linkedin.targetFit).toEqual({ share: 100, industries: ["Mining"] });
    expect(a.readable).toEqual({ instagram: true, linkedin: true });
    expect(res.body).not.toContain("page");
  });

  it("only a personal LinkedIn profile: LinkedIn cannot be read and the banner says why", async () => {
    h.accounts = [ACCOUNTS[0], ACCOUNTS[2]];
    const a = (await get()).json();
    expect(a.readable).toEqual({ instagram: true, linkedin: false });
    expect(a.sync.platforms.find((p: { platform: string }) => p.platform === "linkedin").status).toBe("personal");
  });

  it("a stored target that is not one reads as none", async () => {
    h.targets = { industries: "nope" };
    expect((await get()).json().targets).toBeNull();
  });
});

describe("saving the target market", () => {
  const T = { industries: ["urn:li:industry:56"], seniorities: ["urn:li:seniority:5"] };

  it.each([["owner"], ["admin"]])("%s saves it for the workspace", async (role) => {
    h.role = role;
    const res = await put({ targets: T });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ targets: T });
    expect(callOf("workspace", "update")!.args).toEqual({ where: { id: "ws-1" }, data: { audienceTargets: T } });
  });

  it("null clears it", async () => {
    h.role = "owner";
    await put({ targets: null });
    expect(String(callOf("workspace", "update")!.args.data.audienceTargets)).toBe("Prisma.DbNull");
  });

  it.each([["member"], ["designer"], [null]])("%s may not, and nothing is written", async (role) => {
    h.role = role;
    const res = await put({ targets: T });
    expect(res.statusCode).toBe(403);
    expect(callOf("workspace", "update")).toBeUndefined();
  });

  it("anything that is not LinkedIn codes is refused and nothing is written", async () => {
    h.role = "owner";
    const res = await put({ targets: { industries: ["Mining"], seniorities: [] } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(callOf("workspace", "update")).toBeUndefined();
  });
});
