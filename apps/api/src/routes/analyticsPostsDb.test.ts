// GET /analytics/posts against a REAL PostgreSQL: the queries run, only this workspace's real (non dry-run) published posts are rows, a
// mirrored content is one row in the month of its FIRST channel, and the stored numbers (profile visits and follows too) come through.
// Runs only when TEST_DATABASE_URL is set and names a test database.
//   TEST_DATABASE_URL=postgresql://postgres:***@127.0.0.1:5432/posthive_test npx vitest run src/routes/analyticsPostsDb.test.ts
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
  return { ...actual, withAuth: async () => {}, getUser: () => ({ id: "t-ap-user" }), getWorkspaceId: () => "t-ap-ws" };
});

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const WS = "t-ap-ws", OTHER = "t-ap-other", USER = "t-ap-user", DESIGNER = "t-ap-designer";
const J = (v: unknown) => v as never;
let app: FastifyInstance;

describe.skipIf(!URL)("analytics posts on PostgreSQL", () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T05:00:00Z"));
    for (const w of [WS, OTHER]) { await db.postJob.deleteMany({ where: { workspaceId: w } }); await db.workspace.deleteMany({ where: { id: w } }); }
    await db.user.deleteMany({ where: { id: { in: [USER, DESIGNER] } } });
    await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Posts" } });
    await db.user.create({ data: { id: DESIGNER, email: `${DESIGNER}@test.example`, name: "Dewi Designer" } });
    for (const w of [WS, OTHER]) await db.workspace.create({ data: { id: w, name: w } });
    await db.workspaceMember.create({ data: { workspaceId: WS, userId: USER, role: "member" } });
    const acct = (id: string, platform: string, workspaceId: string, extra: Record<string, unknown> = {}) => db.account.create({ data: { id, platform, displayName: platform, credentials: encrypt(JSON.stringify({ accessToken: "x", userId: "u", ...extra })), userId: USER, workspaceId } });
    await acct("t-ap-ig", "instagram", WS); await acct("t-ap-li", "linkedin", WS, { organizationUrn: "urn:li:organization:1" });
    await acct("t-ap-ig2", "instagram", OTHER); await acct("t-ap-li-me", "linkedin", WS, { personUrn: "urn:li:person:9" });
    const post = async (id: string, workspaceId: string, targets: Array<[string, string, string]>, extra: Record<string, unknown> = {}) => {
      await db.postJob.create({ data: { id, workspaceId, userId: USER, content: J(JSON.stringify({ title: id, format: "carousel", mediaUrls: ["a", "b", "c"], designFigmaUrl: "https://figma.com/f/1" })), ...extra } });
      for (const [tid, accountId, at] of targets) {
        await db.postJobTarget.create({ data: { id: tid, postJobId: id, accountId, status: "post_done", platformPostId: `P-${tid}`, publishedAt: new Date(at) } });
        await db.postStats.create({ data: { targetId: tid, likes: 10, replies: 2, reposts: 3, views: 900, reach: 800, saves: accountId === "t-ap-ig" ? 5 : null, clicks: accountId === "t-ap-li" ? 6 : null, profileVisits: accountId === "t-ap-ig" ? 0 : null, follows: accountId === "t-ap-ig" ? 2 : null, fetchedAt: new Date("2026-12-16T12:00:00Z") } });
      }
    };
    await post("t-ap-mirror", WS, [["t-ap-m1", "t-ap-ig", "2026-11-30T10:00:00Z"], ["t-ap-m2", "t-ap-li", "2026-12-02T03:00:00Z"]]); // IG 30 Nov, LinkedIn 2 Dec (WIB)
    await post("t-ap-dec", WS, [["t-ap-d1", "t-ap-ig", "2026-12-05T03:00:00Z"]]);
    await post("t-ap-dry", WS, [["t-ap-y1", "t-ap-ig", "2026-12-03T03:00:00Z"]], { dryRun: true });
    await post("t-ap-profile", WS, [["t-ap-p1", "t-ap-li-me", "2026-12-06T03:00:00Z"]]);
    await post("t-ap-foreign", OTHER, [["t-ap-f1", "t-ap-ig2", "2026-12-04T03:00:00Z"]]);
    await db.designRequest.create({ data: { workspaceId: WS, postJobId: "t-ap-dec", assigneeId: DESIGNER, brief: "x", status: "done", doneAt: new Date("2026-12-01T00:00:00Z") } });
    const { analyticsPostsRoutes } = await import("./analyticsPosts.js");
    app = Fastify();
    await app.register(analyticsPostsRoutes);
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    vi.useRealTimers();
    for (const w of [WS, OTHER]) { await db.postJob.deleteMany({ where: { workspaceId: w } }); await db.workspace.deleteMany({ where: { id: w } }); }
    await db.user.deleteMany({ where: { id: { in: [USER, DESIGNER] } } });
    await db.$disconnect();
  }, 60_000);

  const get = async (q: string) => (await app.inject({ method: "GET", url: `/analytics/posts${q}` })).json();

  it("a mirrored content is ONE row, in November (its first channel), with both platforms' numbers even though LinkedIn went out in December", async () => {
    const nov = await get("?month=2026-11");
    expect(nov.contents.map((c: { id: string }) => c.id)).toEqual(["t-ap-mirror"]);
    expect(nov.contents[0].platforms.map((p: { platform: string }) => p.platform)).toEqual(["instagram", "linkedin"]);
    expect(nov.contents[0]).toMatchObject({ date: "2026-11-30", channels: "Both", slides: 3, format: "Carousel · 3 slides", designFigmaUrl: "https://figma.com/f/1" });
    const dec = await get("?month=2026-12");
    expect(dec.contents.map((c: { id: string }) => c.id)).toEqual(["t-ap-dec"]); // not the mirror again
  });

  it("never the dry run, a personal LinkedIn profile or another workspace", async () => {
    const dec = await get("?month=2026-12");
    expect(JSON.stringify(dec)).not.toMatch(/t-ap-dry|t-ap-profile|t-ap-foreign/);
  });

  it("the stored numbers come through: saves and follows from Instagram, clicks from LinkedIn, a real 0 of profile visits stays 0", async () => {
    const nov = await get("?month=2026-11");
    const row = nov.contents[0];
    expect(row.total).toMatchObject({ views: 1800, saves: 5, clicks: 6, profileVisits: 0, follows: 2 });
    expect(row.only).toEqual({ saves: "instagram", clicks: "linkedin", profileVisits: "instagram", follows: "instagram" });
    expect(row.platforms[1]).toMatchObject({ platform: "linkedin", saves: null, profileVisits: null });
  });

  it("the designer's name comes from the done request, and nothing else about them", async () => {
    const dec = await get("?month=2026-12");
    expect(dec.contents[0].designPic).toBe("Dewi Designer");
    expect(JSON.stringify(dec)).not.toContain("test.example"); // no e-mail
  });

  it("a platform filter leaves that platform's numbers", async () => {
    const li = await get("?month=2026-11&platform=linkedin");
    expect(li.contents[0].platforms.map((p: { platform: string }) => p.platform)).toEqual(["linkedin"]);
    expect(li.contents[0].total).toMatchObject({ views: 900, saves: null, clicks: 6 });
  });
});
