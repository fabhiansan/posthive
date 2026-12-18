// GET /analytics/overview against a REAL PostgreSQL: the queries run, only this workspace's real (non dry-run) published posts count, the
// month edge is WIB, and the answer follows the stored numbers. Runs only when TEST_DATABASE_URL is set and names a test database.
//   TEST_DATABASE_URL=postgresql://postgres:***@127.0.0.1:5432/posthive_test npx vitest run src/routes/analyticsOverviewDb.test.ts
import Fastify, { type FastifyInstance } from "fastify";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { encrypt } from "../lib/encryption.js";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);
if (URL) process.env.DATABASE_URL = URL; // lib/prisma.js reads this
process.env.ENCRYPTION_KEY ??= "0".repeat(64);

vi.mock("../lib/auth/withAuth.js", async () => {
  const actual = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return { ...actual, withAuth: async () => {}, getUser: () => ({ id: "t-ao-user" }), getWorkspaceId: () => "t-ao-ws" };
});

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const WS = "t-ao-ws", OTHER = "t-ao-other", USER = "t-ao-user";
const J = (v: unknown) => v as never;
let app: FastifyInstance;

describe.skipIf(!URL)("analytics overview on PostgreSQL", () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T05:00:00Z"));
    for (const w of [WS, OTHER]) { await db.postJob.deleteMany({ where: { workspaceId: w } }); await db.workspace.deleteMany({ where: { id: w } }); }
    await db.user.deleteMany({ where: { id: USER } });
    await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Overview" } });
    for (const w of [WS, OTHER]) await db.workspace.create({ data: { id: w, name: w } });
    await db.workspaceMember.create({ data: { workspaceId: WS, userId: USER, role: "member" } });
    const acct = (id: string, platform: string, workspaceId: string, extra: Record<string, unknown> = {}) => db.account.create({ data: { id, platform, displayName: platform, credentials: encrypt(JSON.stringify({ accessToken: "x", userId: "u", ...extra })), userId: USER, workspaceId } });
    await acct("t-ao-ig", "instagram", WS); await acct("t-ao-li", "linkedin", WS, { organizationUrn: "urn:li:organization:1", refreshExpiresAt: Date.parse("2027-11-01T00:00:00Z") });
    await acct("t-ao-ig2", "instagram", OTHER); await acct("t-ao-li-me", "linkedin", WS, { personUrn: "urn:li:person:9" });
    const post = async (id: string, workspaceId: string, targets: Array<[string, string, string]>, extra: Record<string, unknown> = {}) => {
      await db.postJob.create({ data: { id, workspaceId, userId: USER, content: J(JSON.stringify({ title: id, format: "carousel", mediaUrls: ["a", "b"] })), ...extra } });
      for (const [tid, accountId, at] of targets) {
        await db.postJobTarget.create({ data: { id: tid, postJobId: id, accountId, status: "post_done", platformPostId: `P-${tid}`, publishedAt: new Date(at) } });
        await db.postStats.create({ data: { targetId: tid, likes: 10, replies: 2, reposts: 3, views: 900, reach: 800, saves: 5, fetchedAt: new Date("2026-12-16T12:00:00Z") } });
      }
    };
    await post("t-ao-mirror", WS, [["t-ao-m1", "t-ao-ig", "2026-12-02T03:00:00Z"], ["t-ao-m2", "t-ao-li", "2026-12-02T03:05:00Z"]]);
    await post("t-ao-edge", WS, [["t-ao-e1", "t-ao-ig", "2026-11-30T17:00:00Z"]]); // 1 Dec 00:00 WIB
    await post("t-ao-dry", WS, [["t-ao-d1", "t-ao-ig", "2026-12-03T03:00:00Z"]], { dryRun: true });
    await post("t-ao-profile", WS, [["t-ao-p1", "t-ao-li-me", "2026-12-05T03:00:00Z"]]); // a personal LinkedIn profile: no statistics exist for it
    await post("t-ao-foreign", OTHER, [["t-ao-f1", "t-ao-ig2", "2026-12-04T03:00:00Z"]]);
    await db.accountDailyStats.createMany({ data: [
      { accountId: "t-ao-ig", day: new Date("2026-12-01T00:00:00Z"), views: 100, followersGained: 4, fetchedAt: new Date("2026-12-17T12:00:00Z") },
      { accountId: "t-ao-ig2", day: new Date("2026-12-01T00:00:00Z"), views: 777, followersGained: 99, fetchedAt: new Date("2026-12-17T12:00:00Z") },
    ] });
    const { analyticsOverviewRoutes } = await import("./analyticsOverview.js");
    app = Fastify();
    await app.register(analyticsOverviewRoutes);
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    vi.useRealTimers();
    for (const w of [WS, OTHER]) { await db.postJob.deleteMany({ where: { workspaceId: w } }); await db.workspace.deleteMany({ where: { id: w } }); }
    await db.user.deleteMany({ where: { id: USER } });
    await db.$disconnect();
  }, 60_000);

  it("counts this workspace's real posts only: the mirrored content once, the WIB edge in December, never the dry run or another workspace", async () => {
    const res = await app.inject({ method: "GET", url: "/analytics/overview?month=2026-12" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.cards.posts).toMatchObject({ total: 2, both: 1, one: 1 });
    expect(body.cards.views.byPlatform).toEqual({ instagram: 1800, linkedin: 900 }); // mirror (900+900) + edge (900 IG)
    expect(body.top.map((t: { id: string }) => t.id).sort()).toEqual(["t-ao-edge", "t-ao-mirror"]);
    expect(JSON.stringify(body)).not.toContain("t-ao-foreign");
  });

  it("a post to a personal LinkedIn profile is not counted (its numbers can never be read), and its account is not in the banner", async () => {
    const body = (await app.inject({ method: "GET", url: "/analytics/overview?month=2026-12" })).json();
    expect(JSON.stringify(body)).not.toContain("t-ao-profile");
    expect(body.noDataPosts).toBe(0);
    expect(body.sync.platforms.find((p: { platform: string }) => p.platform === "linkedin")).toMatchObject({ status: "connected", accounts: 1 });
  });

  it("November does not get the edge post, and the account days of another workspace never show up", async () => {
    const nov = (await app.inject({ method: "GET", url: "/analytics/overview?month=2026-11" })).json();
    expect(nov.cards.posts.total).toBe(0);
    const dec = (await app.inject({ method: "GET", url: "/analytics/overview?month=2026-12" })).json();
    expect(dec.cards.followers.total).toBe(4); // not 4 + 99
    expect(dec.daily.days[0]).toMatchObject({ day: "2026-12-01", instagram: 100 }); // not 877
  });

  it("the last sync is when the newest numbers were read", async () => {
    const body = (await app.inject({ method: "GET", url: "/analytics/overview" })).json();
    expect(body.sync.lastSyncedAt).toBe("2026-12-17T12:00:00.000Z");
  });
});
