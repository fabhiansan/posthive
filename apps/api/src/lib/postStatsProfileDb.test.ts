// The migration that adds profileVisits and follows to PostStats (20261218200000_post_stats_profile) against a REAL PostgreSQL: it can run
// twice and it touches no row (the new columns start empty = "the platform did not say"). Runs only when TEST_DATABASE_URL names a test DB.
//   TEST_DATABASE_URL=postgresql://postgres:***@127.0.0.1:5432/posthive_test npx vitest run src/lib/postStatsProfileDb.test.ts
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const q = <T>(sql: string, ...args: unknown[]) => db.$queryRawUnsafe<T[]>(sql, ...args);
const migration = () => readFileSync(new globalThis.URL("../../prisma/migrations/20261218200000_post_stats_profile/migration.sql", import.meta.url), "utf8");
const statements = () => migration().replace(/^--.*$/gm, "").split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);

const WS = "t-psp-ws";
const USER = "t-psp-user";
const J = (v: unknown) => v as never;

describe.skipIf(!URL)("post stats profile columns on PostgreSQL", () => {
  beforeAll(async () => {
    await db.postJob.deleteMany({ where: { workspaceId: WS } });
    await db.workspace.deleteMany({ where: { id: WS } });
    await db.user.deleteMany({ where: { id: USER } });
    await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Profile columns" } });
    await db.workspace.create({ data: { id: WS, name: "Profile columns" } });
    await db.account.create({ data: { id: "t-psp-ig", platform: "instagram", displayName: "ig", credentials: "x", userId: USER, workspaceId: WS } });
    await db.postJob.create({ data: { id: "t-psp-post", content: J("{}"), userId: USER, workspaceId: WS } });
    await db.postJobTarget.create({ data: { id: "t-psp-t", postJobId: "t-psp-post", accountId: "t-psp-ig", status: "post_done", platformPostId: "1" } });
    await db.postStats.create({ data: { targetId: "t-psp-t", likes: 3, reach: 10, fetchedAt: new Date() } });
  }, 60_000);

  afterAll(async () => {
    await db.postJob.deleteMany({ where: { workspaceId: WS } });
    await db.workspace.deleteMany({ where: { id: WS } });
    await db.user.deleteMany({ where: { id: USER } });
    await db.$disconnect();
  }, 60_000);

  it("runs twice without error, leaves a row's numbers alone, and the new columns start empty", async () => {
    for (const s of statements()) await q(s);
    for (const s of statements()) await q(s);
    const row = await db.postStats.findUniqueOrThrow({ where: { targetId: "t-psp-t" } });
    expect(row).toMatchObject({ likes: 3, reach: 10, profileVisits: null, follows: null });
  });

  it("keeps null apart from a real 0", async () => {
    await db.postStats.update({ where: { targetId: "t-psp-t" }, data: { profileVisits: 0, follows: 4 } });
    const row = await db.postStats.findUniqueOrThrow({ where: { targetId: "t-psp-t" } });
    expect([row.profileVisits, row.follows]).toEqual([0, 4]);
  });
});
