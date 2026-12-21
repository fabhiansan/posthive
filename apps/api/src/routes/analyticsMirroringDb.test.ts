// GET /analytics/mirroring against a REAL PostgreSQL: the query with its two target conditions runs, only a content an account group
// mirrored between Instagram and LinkedIn is a row (not one sent to both by hand, not a dry run, not another workspace, not a mirror to a
// personal LinkedIn profile), and the account groups are read to explain an empty table.
// Runs only when TEST_DATABASE_URL is set and names a test database.
//   TEST_DATABASE_URL=postgresql://postgres:***@127.0.0.1:5432/posthive_test npx vitest run src/routes/analyticsMirroringDb.test.ts
import Fastify, { type FastifyInstance } from "fastify";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { encrypt } from "../lib/encryption.js";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);
if (URL) process.env.DATABASE_URL = URL; // lib/prisma.js reads this
process.env.ENCRYPTION_KEY ??= "0".repeat(64);

const h = vi.hoisted(() => ({ workspaceId: "t-mr-ws" }));
vi.mock("../lib/auth/withAuth.js", async () => {
  const actual = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return { ...actual, withAuth: async () => {}, getUser: () => ({ id: "t-mr-user" }), getWorkspaceId: () => h.workspaceId, getWorkspaceRole: async () => "member" };
});

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const WS = "t-mr-ws", OTHER = "t-mr-other", USER = "t-mr-user";
const J = (v: unknown) => v as never;
let app: FastifyInstance;

describe.skipIf(!URL)("analytics mirroring on PostgreSQL", () => {
  const cleanup = async () => {
    for (const w of [WS, OTHER]) {
      await db.postJob.deleteMany({ where: { workspaceId: w } });
      await db.accountGroup.deleteMany({ where: { workspaceId: w } });
      await db.account.deleteMany({ where: { workspaceId: w } });
      await db.workspace.deleteMany({ where: { id: w } });
    }
    await db.user.deleteMany({ where: { id: USER } });
  };

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T05:00:00Z"));
    await cleanup();
    await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Mirroring" } });
    for (const w of [WS, OTHER]) await db.workspace.create({ data: { id: w, name: w } });
    await db.workspaceMember.create({ data: { workspaceId: WS, userId: USER, role: "member" } });
    const acct = (id: string, platform: string, workspaceId: string, extra: Record<string, unknown> = {}) => db.account.create({ data: { id, platform, displayName: platform, credentials: encrypt(JSON.stringify({ accessToken: "x", userId: "u", ...extra })), userId: USER, workspaceId } });
    await acct("t-mr-ig", "instagram", WS); await acct("t-mr-li", "linkedin", WS, { organizationUrn: "urn:li:organization:1" });
    await acct("t-mr-li-me", "linkedin", WS, { personUrn: "urn:li:person:9" });
    await acct("t-mr-ig2", "instagram", OTHER); await acct("t-mr-li2", "linkedin", OTHER, { organizationUrn: "urn:li:organization:2" });
    await db.accountGroup.create({ data: { id: "t-mr-group", name: "IG to LI", workspaceId: WS, sourceAccountId: "t-mr-ig", mirroring: true, members: { create: [{ accountId: "t-mr-ig" }, { accountId: "t-mr-li" }] } } });

    // [target id, account, published at, mirrored, views]
    const post = async (id: string, workspaceId: string, targets: Array<[string, string, string, boolean, number]>, extra: Record<string, unknown> = {}) => {
      await db.postJob.create({ data: { id, workspaceId, userId: USER, content: J(JSON.stringify({ title: id, category: "Tips/How To" })), ...extra } });
      for (const [tid, accountId, at, mirrored, views] of targets) {
        await db.postJobTarget.create({ data: { id: tid, postJobId: id, accountId, mirrored, status: "post_done", platformPostId: `P-${tid}`, publishedAt: new Date(at) } });
        await db.postStats.create({ data: { targetId: tid, likes: 10, replies: 2, reposts: 3, views, reach: 800, saves: null, clicks: null, fetchedAt: new Date("2026-12-16T12:00:00Z") } });
      }
    };
    await post("t-mr-mirror", WS, [["t-mr-m1", "t-mr-ig", "2026-12-02T03:00:00Z", false, 1000], ["t-mr-m2", "t-mr-li", "2026-12-02T03:01:00Z", true, 2500]]);
    await post("t-mr-march", WS, [["t-mr-a1", "t-mr-ig", "2026-03-02T03:00:00Z", false, 1000], ["t-mr-a2", "t-mr-li", "2026-03-02T03:01:00Z", true, 1500]]);
    await post("t-mr-manual", WS, [["t-mr-h1", "t-mr-ig", "2026-12-03T03:00:00Z", false, 500], ["t-mr-h2", "t-mr-li", "2026-12-03T03:00:00Z", false, 500]]);
    await post("t-mr-dry", WS, [["t-mr-d1", "t-mr-ig", "2026-12-04T03:00:00Z", false, 500], ["t-mr-d2", "t-mr-li", "2026-12-04T03:00:00Z", true, 500]], { dryRun: true });
    await post("t-mr-profile", WS, [["t-mr-f1", "t-mr-ig", "2026-12-05T03:00:00Z", false, 500], ["t-mr-f2", "t-mr-li-me", "2026-12-05T03:00:00Z", true, 500]]);
    await post("t-mr-foreign", OTHER, [["t-mr-o1", "t-mr-ig2", "2026-12-06T03:00:00Z", false, 500], ["t-mr-o2", "t-mr-li2", "2026-12-06T03:00:00Z", true, 500]]);
    const { analyticsMirroringRoutes } = await import("./analyticsMirroring.js");
    app = Fastify();
    await app.register(analyticsMirroringRoutes);
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    vi.useRealTimers();
    await cleanup();
    await db.$disconnect();
  }, 60_000);

  const get = async (q = "", workspaceId = WS) => {
    h.workspaceId = workspaceId;
    return (await app.inject({ method: "GET", url: `/analytics/mirroring${q}` })).json();
  };

  it("only the content the group mirrored is a row: not the one sent to both by hand, the dry run, the personal profile or another workspace", async () => {
    const body = await get();
    expect(body.contents.map((c: { id: string }) => c.id)).toEqual(["t-mr-mirror"]);
    expect(body.contents[0]).toMatchObject({ instagram: { views: 1000 }, linkedin: { views: 2500 }, viewsDiff: 150, stronger: "linkedin" });
  });

  it("the pattern runs from January: March and December together", async () => {
    const body = await get();
    expect(body.patternPeriod).toEqual({ label: "Jan–Dec 2026" });
    expect(body.categories).toEqual([{ category: "Tips/How To", n: 2, enough: false, instagramViews: 2000, linkedinViews: 4000, diff: 100 }]);
  });

  it("a month before the content has nothing, and the setup says a group mirrors Instagram to LinkedIn", async () => {
    const body = await get("?month=2026-02");
    expect(body.contents).toEqual([]);
    expect(body.categories).toEqual([]);
    expect(body.setup).toEqual({ readable: { instagram: true, linkedin: true }, mirroringGroup: true });
  });

  it("a workspace with no mirroring group says so", async () => {
    expect((await get("", OTHER)).setup.mirroringGroup).toBe(false);
  });
});
