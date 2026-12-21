// GET /analytics/pillars and PUT /analytics/pillar-targets against a REAL PostgreSQL: the queries run, the target column exists and holds
// the JSON (and clears to a real null), a mirrored content is one row in the period of its FIRST channel, and the year before is its own period.
// Runs only when TEST_DATABASE_URL is set and names a test database.
//   TEST_DATABASE_URL=postgresql://postgres:***@127.0.0.1:5432/posthive_test npx vitest run src/routes/analyticsPillarsDb.test.ts
import Fastify, { type FastifyInstance } from "fastify";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { encrypt } from "../lib/encryption.js";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);
if (URL) process.env.DATABASE_URL = URL; // lib/prisma.js reads this
process.env.ENCRYPTION_KEY ??= "0".repeat(64);

const h = vi.hoisted(() => ({ role: "owner" }));
vi.mock("../lib/auth/withAuth.js", async () => {
  const actual = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return { ...actual, withAuth: async () => {}, getUser: () => ({ id: "t-pl-user" }), getWorkspaceId: () => "t-pl-ws", getWorkspaceRole: async () => h.role };
});

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const WS = "t-pl-ws", OTHER = "t-pl-other", USER = "t-pl-user";
const J = (v: unknown) => v as never;
const GOOD = { Educational: 35, Conversational: 25, Promotional: 25, Entertainment: 15 };
let app: FastifyInstance;

describe.skipIf(!URL)("analytics pillars on PostgreSQL", () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T05:00:00Z"));
    for (const w of [WS, OTHER]) { await db.postJob.deleteMany({ where: { workspaceId: w } }); await db.workspace.deleteMany({ where: { id: w } }); }
    await db.user.deleteMany({ where: { id: USER } });
    await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Pillars" } });
    for (const w of [WS, OTHER]) await db.workspace.create({ data: { id: w, name: w } });
    await db.workspaceMember.create({ data: { workspaceId: WS, userId: USER, role: "owner" } });
    const acct = (id: string, platform: string, workspaceId: string, extra: Record<string, unknown> = {}) => db.account.create({ data: { id, platform, displayName: platform, credentials: encrypt(JSON.stringify({ accessToken: "x", userId: "u", ...extra })), userId: USER, workspaceId } });
    await acct("t-pl-ig", "instagram", WS); await acct("t-pl-li", "linkedin", WS, { organizationUrn: "urn:li:organization:1" });
    await acct("t-pl-ig2", "instagram", OTHER); await acct("t-pl-li-me", "linkedin", WS, { personUrn: "urn:li:person:9" });
    const post = async (id: string, workspaceId: string, targets: Array<[string, string, string]>, content: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
      await db.postJob.create({ data: { id, workspaceId, userId: USER, content: J(JSON.stringify({ title: id, ...content })), ...extra } });
      for (const [tid, accountId, at] of targets) {
        await db.postJobTarget.create({ data: { id: tid, postJobId: id, accountId, status: "post_done", platformPostId: `P-${tid}`, publishedAt: new Date(at) } });
        await db.postStats.create({ data: { targetId: tid, likes: 10, replies: 2, reposts: 3, views: 900, reach: 800, saves: accountId === "t-pl-ig" ? 5 : null, clicks: accountId === "t-pl-li" ? 6 : null, fetchedAt: new Date("2026-12-16T12:00:00Z") } });
      }
    };
    const edu = { pillar: "Educational", category: "Tips/How To" };
    await post("t-pl-mirror", WS, [["t-pl-m1", "t-pl-ig", "2026-11-30T10:00:00Z"], ["t-pl-m2", "t-pl-li", "2026-12-02T03:00:00Z"]], edu);
    await post("t-pl-promo", WS, [["t-pl-p1", "t-pl-ig", "2026-03-05T03:00:00Z"]], { pillar: "Promotional", category: "Case Study" });
    await post("t-pl-last-year", WS, [["t-pl-y1", "t-pl-ig", "2025-06-05T03:00:00Z"]], edu);
    await post("t-pl-dry", WS, [["t-pl-d1", "t-pl-ig", "2026-12-03T03:00:00Z"]], edu, { dryRun: true });
    await post("t-pl-profile", WS, [["t-pl-f1", "t-pl-li-me", "2026-12-06T03:00:00Z"]], edu);
    await post("t-pl-foreign", OTHER, [["t-pl-o1", "t-pl-ig2", "2026-12-04T03:00:00Z"]], edu);
    const { analyticsPillarsRoutes } = await import("./analyticsPillars.js");
    app = Fastify();
    await app.register(analyticsPillarsRoutes);
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    vi.useRealTimers();
    for (const w of [WS, OTHER]) { await db.postJob.deleteMany({ where: { workspaceId: w } }); await db.workspace.deleteMany({ where: { id: w } }); }
    await db.user.deleteMany({ where: { id: USER } });
    await db.$disconnect();
  }, 60_000);

  const get = async (q = "") => (await app.inject({ method: "GET", url: `/analytics/pillars${q}` })).json();
  const put = (payload: unknown) => app.inject({ method: "PUT", url: "/analytics/pillar-targets", payload: payload as never });

  it("year to date: the mirrored content is ONE post (Educational) and last year, the dry run, the personal profile and another workspace are not there", async () => {
    const ytd = await get();
    expect(ytd.period).toEqual({ key: "ytd", label: "Jan–Dec 2026" });
    expect(ytd.pillars.map((p: { pillar: string; posts: number }) => [p.pillar, p.posts])).toEqual([["Educational", 1], ["Promotional", 1]]);
    expect(ytd.categories.map((c: { category: string }) => c.category)).toEqual(["Tips/How To", "Case Study"]); // Educational first (tie by name), then Promotional
    expect(JSON.stringify(ytd)).not.toMatch(/t-pl-dry|t-pl-profile|t-pl-foreign/);
  });

  it("the numbers of a mirrored content are its platforms added up, and the sample is too small to lean on", async () => {
    const edu = (await get()).pillars[0];
    expect(edu).toMatchObject({ pillar: "Educational", sample: 1, enough: false, avgViews: 1800, avgReach: 1600 });
  });

  it("a finished year and a month are their own periods", async () => {
    expect((await get("?month=2025")).pillars.map((p: { posts: number }) => p.posts)).toEqual([1]);
    expect((await get("?month=2026-11")).pillars.map((p: { pillar: string }) => p.pillar)).toEqual(["Educational"]);
    expect((await get("?month=2026-12")).pillars).toEqual([]); // the mirror is in November, its first channel
    const list = (await get()).periods.map((p: { key: string }) => p.key);
    expect(list.slice(0, 3)).toEqual(["ytd", "2025", "2026-12"]);
  });

  it("a platform filter leaves that platform's numbers", async () => {
    expect((await get("?platform=linkedin")).pillars[0]).toMatchObject({ posts: 1, avgViews: 900 });
    expect((await get("?platform=instagram")).pillars.map((p: { posts: number }) => p.posts)).toEqual([1, 1]);
  });

  it("the target is saved as JSON, read back with the mix, and cleared to a real null", async () => {
    expect((await get()).targets).toBeNull();
    expect((await put({ targets: GOOD })).statusCode).toBe(200);
    const withTarget = await get();
    expect(withTarget.targets).toEqual(GOOD);
    expect(withTarget.mix.rows.find((r: { pillar: string }) => r.pillar === "Educational")).toMatchObject({ posts: 1, actual: 50, target: 35, diff: 15 });
    expect((await db.workspace.findUniqueOrThrow({ where: { id: OTHER } })).pillarTargets).toBeNull(); // another workspace untouched
    expect((await put({ targets: null })).statusCode).toBe(200);
    expect((await db.workspace.findUniqueOrThrow({ where: { id: WS } })).pillarTargets).toBeNull();
    expect((await get()).targets).toBeNull();
  });

  it("only an owner or an admin writes it; the database keeps what was there", async () => {
    await put({ targets: GOOD });
    h.role = "member";
    expect((await put({ targets: { ...GOOD, Educational: 0, Promotional: 60 } })).statusCode).toBe(403);
    expect((await get()).targets).toEqual(GOOD); // Marketing still reads it
    h.role = "owner";
    expect((await put({ targets: { ...GOOD, Educational: 36 } })).statusCode).toBe(400);
    expect((await get()).targets).toEqual(GOOD);
    await put({ targets: null });
  });
});
