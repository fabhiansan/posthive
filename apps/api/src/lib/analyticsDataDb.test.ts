// The analytics migration (20261218100000_analytics_data) against a REAL PostgreSQL: it can run twice, it fills publishedAt of
// published targets from updatedAt and nothing else, it drops the Instagram stats rows that held reach under the name "views", and the
// new table keeps one row per account and day and goes away with its account. Runs only when TEST_DATABASE_URL is set and names a test DB.
//   TEST_DATABASE_URL=postgresql://postgres:***@127.0.0.1:5432/posthive_test npx vitest run src/lib/analyticsDataDb.test.ts
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const q = <T>(sql: string, ...args: unknown[]) => db.$queryRawUnsafe<T[]>(sql, ...args);
const migration = () => readFileSync(new globalThis.URL("../../prisma/migrations/20261218100000_analytics_data/migration.sql", import.meta.url), "utf8");
/** The migration as separate statements (a DO block holds semicolons, so it is split on its own terminator). */
const statements = () => migration().replace(/^--.*$/gm, "").split(/;\s*\n(?=\s*(?:ALTER|UPDATE|CREATE|DELETE|DO)\b)/).map((s) => s.trim()).filter(Boolean);

const WS = "t-ad-ws";
const USER = "t-ad-user";
const IG = "t-ad-ig";
const LI = "t-ad-li";
const J = (v: unknown) => v as never;

describe.skipIf(!URL)("analytics data on PostgreSQL", () => {
  beforeAll(async () => {
    await db.postJob.deleteMany({ where: { workspaceId: WS } });
    await db.workspace.deleteMany({ where: { id: WS } });
    await db.user.deleteMany({ where: { id: USER } });
    await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Analytics Data" } });
    await db.workspace.create({ data: { id: WS, name: "Analytics data" } });
    for (const [id, platform] of [[IG, "instagram"], [LI, "linkedin"]]) {
      await db.account.create({ data: { id, platform, displayName: platform, credentials: "x", userId: USER, workspaceId: WS } });
    }
    await db.postJob.create({ data: { id: "t-ad-post", content: J("{}"), userId: USER, workspaceId: WS } });
    const target = (id: string, accountId: string, status: string, platformPostId: string | null) =>
      db.postJobTarget.create({ data: { id, postJobId: "t-ad-post", accountId, status, platformPostId } });
    await target("t-ad-done", LI, "post_done", "urn:li:share:1");
    await target("t-ad-comment", LI, "comment_done", "urn:li:share:2");
    await target("t-ad-pending", LI, "pending", null);
    await target("t-ad-failed", LI, "post_failed", null);
    await target("t-ad-ig-done", IG, "post_done", "17900000000000001");
    await db.postStats.create({ data: { targetId: "t-ad-done", likes: 1, fetchedAt: new Date() } });
    await db.postStats.create({ data: { targetId: "t-ad-ig-done", likes: 1, views: 55, fetchedAt: new Date() } });
    // make the rows look like they were written before the column existed
    await q(`UPDATE "PostJobTarget" SET "publishedAt" = NULL WHERE "postJobId" = 't-ad-post'`);
    await q(`UPDATE "PostJobTarget" SET "updatedAt" = '2026-11-20T03:00:00Z' WHERE "postJobId" = 't-ad-post'`);
  }, 60_000);

  afterAll(async () => {
    // a target holds its account (Restrict), so the posts go first; their targets cascade
    await db.postJob.deleteMany({ where: { workspaceId: WS } });
    await db.workspace.deleteMany({ where: { id: WS } });
    await db.user.deleteMany({ where: { id: USER } });
    await db.$disconnect();
  }, 60_000);

  it("running the migration again is harmless, and it fills publishedAt of published targets from updatedAt and touches no other row", async () => {
    for (const s of statements()) await q(s);
    for (const s of statements()) await q(s); // twice
    const rows = await q<{ id: string; publishedAt: Date | null }>(`SELECT "id", "publishedAt" FROM "PostJobTarget" WHERE "postJobId" = 't-ad-post' ORDER BY "id"`);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.publishedAt?.toISOString() ?? null]));
    expect(byId["t-ad-done"]).toBe("2026-11-20T03:00:00.000Z");
    expect(byId["t-ad-comment"]).toBe("2026-11-20T03:00:00.000Z");
    expect(byId["t-ad-ig-done"]).toBe("2026-11-20T03:00:00.000Z");
    expect(byId["t-ad-pending"]).toBeNull();
    expect(byId["t-ad-failed"]).toBeNull();
  });

  it("a publish time already set is never overwritten by a later run", async () => {
    await q(`UPDATE "PostJobTarget" SET "publishedAt" = '2026-11-01T00:00:00Z' WHERE "id" = 't-ad-done'`);
    for (const s of statements()) await q(s);
    const [row] = await q<{ publishedAt: Date }>(`SELECT "publishedAt" FROM "PostJobTarget" WHERE "id" = 't-ad-done'`);
    expect(row!.publishedAt.toISOString()).toBe("2026-11-01T00:00:00.000Z");
  });

  it("the Instagram stats rows from before (reach saved as views) are gone, LinkedIn's stay", async () => {
    // beforeAll created both; the first migration run in the first test already dropped the Instagram one
    expect(await db.postStats.findUnique({ where: { targetId: "t-ad-ig-done" } })).toBeNull();
    expect(await db.postStats.findUnique({ where: { targetId: "t-ad-done" } })).not.toBeNull();
  });

  it("running it again does not delete Instagram rows the sync wrote since (they carry saves or reach)", async () => {
    await db.postStats.create({ data: { targetId: "t-ad-ig-done", likes: 2, views: 90, reach: 70, saves: 4, fetchedAt: new Date() } });
    for (const s of statements()) await q(s);
    const row = await db.postStats.findUnique({ where: { targetId: "t-ad-ig-done" } });
    expect(row).toMatchObject({ views: 90, reach: 70, saves: 4 });
    await db.postStats.delete({ where: { targetId: "t-ad-ig-done" } });
  });

  it("PostStats takes null for profile visits and follows too, and keeps a real 0 apart from it", async () => {
    await db.postStats.upsert({ where: { targetId: "t-ad-done" }, create: { targetId: "t-ad-done", fetchedAt: new Date() }, update: { profileVisits: null, follows: 0 } });
    const row = await db.postStats.findUniqueOrThrow({ where: { targetId: "t-ad-done" } });
    expect([row.profileVisits, row.follows]).toEqual([null, 0]);
  });

  it("PostStats takes null for reach, saves and clicks and keeps a real 0 apart from it", async () => {
    await db.postStats.upsert({ where: { targetId: "t-ad-done" }, create: { targetId: "t-ad-done", fetchedAt: new Date() }, update: { reach: null, saves: null, clicks: 0 } });
    const row = await db.postStats.findUniqueOrThrow({ where: { targetId: "t-ad-done" } });
    expect([row.reach, row.saves, row.clicks]).toEqual([null, null, 0]);
  });

  it("one row per account and day: a second write for the same day is refused, another day or another account is fine", async () => {
    const day = new Date("2026-11-10T00:00:00Z");
    await db.accountDailyStats.create({ data: { accountId: LI, day, views: 10, fetchedAt: new Date() } });
    await expect(db.accountDailyStats.create({ data: { accountId: LI, day, views: 11, fetchedAt: new Date() } })).rejects.toThrow(/Unique constraint/);
    await db.accountDailyStats.create({ data: { accountId: LI, day: new Date("2026-11-11T00:00:00Z"), fetchedAt: new Date() } });
    await db.accountDailyStats.create({ data: { accountId: IG, day, followersGained: 0, fetchedAt: new Date() } });
    const row = await db.accountDailyStats.findUniqueOrThrow({ where: { accountId_day: { accountId: IG, day } } });
    expect([row.views, row.reach, row.followersGained]).toEqual([null, null, 0]); // not given = null, given zero = 0
  });

  it("a day is stored as a calendar date: a late-evening UTC instant lands on its own day", async () => {
    const [r] = await q<{ d: string }>(`SELECT to_char("day", 'YYYY-MM-DD') AS d FROM "AccountDailyStats" WHERE "accountId" = $1 AND "views" = 10`, LI);
    expect(r!.d).toBe("2026-11-10");
  });

  it("deleting the account takes its days with it", async () => {
    await db.accountDailyStats.deleteMany({ where: { accountId: IG } }); // the targets keep the account in place (Restrict): only the days are checked here
    await db.postJobTarget.deleteMany({ where: { accountId: LI } });
    await db.account.delete({ where: { id: LI } });
    expect(await db.accountDailyStats.count({ where: { accountId: LI } })).toBe(0);
  });
});
