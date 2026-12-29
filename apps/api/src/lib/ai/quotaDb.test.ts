// The AI quota against a REAL PostgreSQL: the migration (twice), its constraints, and reserve / settle / release under real concurrency.
// Runs only when TEST_DATABASE_URL is set, and only against a LOCAL database whose name contains "test" (never production); the database must be
// migrated to the head (`prisma migrate deploy`).
//   TEST_DATABASE_URL=postgresql://user:pw@127.0.0.1:55432/posthive_test npx vitest run src/lib/ai/quotaDb.test.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AI_RESERVATION_TTL_MS, getAiUsage, reserveAiRequest } from "./quota.js";

const URL = process.env.TEST_DATABASE_URL;
const parsed = URL ? new globalThis.URL(URL) : null;
if (parsed && (!/test/i.test(parsed.pathname.slice(1)) || !["127.0.0.1", "localhost", "::1"].includes(parsed.hostname))) {
  throw new Error("TEST_DATABASE_URL must be a local database whose name contains 'test'");
}
const db = new PrismaClient({ datasourceUrl: URL ? `${URL}${URL.includes("?") ? "&" : "?"}connection_limit=20&pool_timeout=30` : "postgresql://unused:unused@127.0.0.1:1/unused" });
const WS = "t-aiq-ws";
const OTHER = "t-aiq-other";
const NOW = new Date("2026-12-29T05:00:00Z");
const NEXT_MONTH = new Date("2026-12-31T17:00:00Z"); // 00:00 WIB on 1 January

/** The statements of the migration (a `DO $$ … $$` block is one statement). */
function statements(sql: string): string[] {
  const text = sql.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
  const out: string[] = [];
  let cur = "";
  let inDollar = false;
  for (const line of text.split("\n")) {
    cur += `${line}\n`;
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) inDollar = !inDollar;
    if (!inDollar && line.trimEnd().endsWith(";")) {
      out.push(cur.trim());
      cur = "";
    }
  }
  return out.filter(Boolean);
}

const row = async (ws: string, period: string) => (await db.aiUsage.findUnique({ where: { workspaceId_period: { workspaceId: ws, period } } })) ?? null;

describe.skipIf(!URL)("AI quota on PostgreSQL", () => {
  beforeEach(async () => {
    await db.workspace.deleteMany({ where: { id: { in: [WS, OTHER] } } });
    await db.workspace.create({ data: { id: WS, name: "AI quota" } });
    await db.workspace.create({ data: { id: OTHER, name: "AI quota other" } });
  });
  afterAll(async () => {
    await db.workspace.deleteMany({ where: { id: { in: [WS, OTHER] } } });
    await db.$disconnect();
  });

  it("the migrations are safe to run again, and leave the column, the checks, the indexes and RLS in place", async () => {
    for (const dir of ["20261229120000_ai_usage_quota", "20261229130000_ai_reservation_recovery", "20261229140000_design_asset_source_upload"]) {
      const sql = readFileSync(path.resolve(__dirname, `../../../prisma/migrations/${dir}/migration.sql`), "utf8");
      for (let i = 0; i < 2; i++) for (const s of statements(sql)) await db.$executeRawUnsafe(s);
    }
    const reservationRls = await db.$queryRaw<{ relrowsecurity: boolean }[]>`SELECT relrowsecurity FROM pg_class WHERE relname = 'AiReservation'`;
    expect(reservationRls[0]?.relrowsecurity).toBe(true);
    const indexes = await db.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE tablename = 'AiReservation'`;
    expect(indexes.map((i) => i.indexname).sort()).toEqual(["AiReservation_expiresAt_idx", "AiReservation_pkey", "AiReservation_workspaceId_period_expiresAt_idx"]);
    const soon = new Date(NOW.getTime() + 1000);
    await expect(db.aiReservation.create({ data: { id: "t-aiq-r0", workspaceId: WS, period: "2026-13", expiresAt: soon } })).rejects.toThrow();
    await expect(db.aiReservation.create({ data: { id: "t-aiq-r0", workspaceId: "t-aiq-nobody", period: "2026-12", expiresAt: soon } })).rejects.toThrow();
    await db.aiReservation.create({ data: { id: "t-aiq-r1", workspaceId: WS, period: "2026-12", expiresAt: soon } });
    await expect(db.aiReservation.create({ data: { id: "t-aiq-r1", workspaceId: WS, period: "2026-12", expiresAt: soon } })).rejects.toThrow(); // the id is the identity
    await db.workspace.delete({ where: { id: WS } });
    expect(await db.aiReservation.count({ where: { workspaceId: WS } })).toBe(0); // cascades
    await db.workspace.create({ data: { id: WS, name: "AI quota" } });
    const ws = await db.workspace.findUniqueOrThrow({ where: { id: WS } });
    expect(ws.aiMonthlyRequestLimit).toBe(200);
    const rls = await db.$queryRaw<{ relrowsecurity: boolean }[]>`SELECT relrowsecurity FROM pg_class WHERE relname = 'AiUsage'`;
    expect(rls[0]?.relrowsecurity).toBe(true);
    await expect(db.workspace.update({ where: { id: WS }, data: { aiMonthlyRequestLimit: 0 } })).rejects.toThrow();
    await expect(db.aiUsage.create({ data: { workspaceId: WS, period: "2026-13" } })).rejects.toThrow();
    await expect(db.aiUsage.create({ data: { workspaceId: WS, period: "2026-12", used: -1 } })).rejects.toThrow();
    await db.aiUsage.create({ data: { workspaceId: WS, period: "2026-12" } });
    await expect(db.aiUsage.create({ data: { workspaceId: WS, period: "2026-12" } })).rejects.toThrow(); // one row per workspace and month
    await db.workspace.delete({ where: { id: WS } });
    expect(await db.aiUsage.count({ where: { workspaceId: WS } })).toBe(0); // cascades
  });

  it("reads 0 with the default limit and creates no row", async () => {
    expect(await getAiUsage(WS, NOW, db)).toMatchObject({ used: 0, limit: 200, period: "2026-12" });
    expect(await db.aiUsage.count({ where: { workspaceId: WS } })).toBe(0);
  });

  it("20 parallel requests when ONE place is left: exactly one gets it", async () => {
    await db.workspace.update({ where: { id: WS }, data: { aiMonthlyRequestLimit: 10 } });
    await db.aiUsage.create({ data: { workspaceId: WS, period: "2026-12", used: 9 } });
    const results = await Promise.all(Array.from({ length: 20 }, () => reserveAiRequest(WS, NOW, db)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await row(WS, "2026-12")).toMatchObject({ used: 9, reserved: 1 });
  });

  it("20 parallel requests on a fresh month (no row yet) take exactly the limit", async () => {
    await db.workspace.update({ where: { id: WS }, data: { aiMonthlyRequestLimit: 7 } });
    const results = await Promise.all(Array.from({ length: 20 }, () => reserveAiRequest(WS, NOW, db)));
    expect(results.filter((r) => r.ok)).toHaveLength(7);
    expect(await db.aiUsage.count({ where: { workspaceId: WS } })).toBe(1);
    expect(await row(WS, "2026-12")).toMatchObject({ used: 0, reserved: 7 });
  });

  it("settle counts, release does not; repeated calls do nothing; the totals add up", async () => {
    await db.workspace.update({ where: { id: WS }, data: { aiMonthlyRequestLimit: 10 } });
    const taken = (await Promise.all(Array.from({ length: 8 }, () => reserveAiRequest(WS, NOW, db)))).flatMap((r) => (r.ok ? [r.reservation] : []));
    expect(taken).toHaveLength(8);
    await Promise.all(taken.slice(0, 5).flatMap((r) => [r.settle(), r.settle()]));
    await Promise.all(taken.slice(5).flatMap((r) => [r.release(), r.release()]));
    expect(await row(WS, "2026-12")).toMatchObject({ used: 5, reserved: 0 });
    expect(await getAiUsage(WS, NOW, db)).toMatchObject({ used: 5, limit: 10 });
  });

  it("is the workspace's, not the person's, and one workspace does not touch another", async () => {
    await db.workspace.update({ where: { id: WS }, data: { aiMonthlyRequestLimit: 2 } });
    // two people of the same workspace use the same counter (the person is not part of the key)
    const a = await reserveAiRequest(WS, NOW, db);
    const b = await reserveAiRequest(WS, NOW, db);
    expect([a.ok, b.ok]).toEqual([true, true]);
    expect((await reserveAiRequest(WS, NOW, db)).ok).toBe(false);
    expect((await reserveAiRequest(OTHER, NOW, db)).ok).toBe(true);
  });

  it("a new WIB month starts again from zero, and a request that crosses midnight is charged to the month it began in", async () => {
    await db.workspace.update({ where: { id: WS }, data: { aiMonthlyRequestLimit: 1 } });
    const last = await reserveAiRequest(WS, new Date("2026-12-31T16:59:00Z"), db);
    expect(last.ok).toBe(true);
    expect((await reserveAiRequest(WS, new Date("2026-12-31T16:59:30Z"), db)).ok).toBe(false);
    const first = await reserveAiRequest(WS, NEXT_MONTH, db);
    expect(first.ok).toBe(true);
    if (last.ok) await last.reservation.settle();
    expect(await row(WS, "2026-12")).toMatchObject({ used: 1, reserved: 0 });
    expect(await row(WS, "2027-01")).toMatchObject({ used: 0, reserved: 1 });
    await expectCounted(WS, "2026-12");
    await expectCounted(WS, "2027-01");
  });

  describe("reservation rows: expiry, recovery and idempotence", () => {
    const at = (ms: number) => new Date(NOW.getTime() + ms);
    const limit = (n: number) => db.workspace.update({ where: { id: WS }, data: { aiMonthlyRequestLimit: n } });
    const rowsOf = (ws: string, period: string) => db.aiReservation.findMany({ where: { workspaceId: ws, period } });
    const reserve = async (now: Date, ttl?: number, ws = WS) => {
      const r = await reserveAiRequest(ws, now, db, ttl);
      if (!r.ok) throw new Error("expected a reservation");
      return r.reservation;
    };

    it("a reserve writes the row with expiresAt = now + ttl, settle and release delete it", async () => {
      await limit(5);
      const a = await reserve(NOW, 1000);
      const b = await reserve(NOW);
      expect(await rowsOf(WS, "2026-12")).toHaveLength(2);
      expect((await db.aiReservation.findUniqueOrThrow({ where: { id: a.id } })).expiresAt).toEqual(at(1000));
      expect((await db.aiReservation.findUniqueOrThrow({ where: { id: b.id } })).expiresAt).toEqual(at(AI_RESERVATION_TTL_MS));
      await a.settle();
      await b.release();
      expect(await rowsOf(WS, "2026-12")).toHaveLength(0);
      expect(await row(WS, "2026-12")).toMatchObject({ used: 1, reserved: 0 });
    });

    it("an abandoned reservation expires: 20 parallel reserves reclaim it once and take exactly the freed place", async () => {
      await limit(1);
      const dead = await reserve(NOW, 1000); // the process dies here
      const results = await Promise.all(Array.from({ length: 20 }, () => reserveAiRequest(WS, at(1000), db)));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const held = await rowsOf(WS, "2026-12");
      expect(held).toHaveLength(1);
      expect(held[0]!.id).not.toBe(dead.id);
      expect(await row(WS, "2026-12")).toMatchObject({ used: 0, reserved: 1 });
    });

    it("an active reservation is never reclaimed before its expiresAt, however many reserves ask", async () => {
      await limit(1);
      const live = await reserve(NOW, 1000);
      const results = await Promise.all(Array.from({ length: 20 }, () => reserveAiRequest(WS, at(999), db)));
      expect(results.filter((r) => r.ok)).toHaveLength(0);
      expect((await rowsOf(WS, "2026-12")).map((r) => r.id)).toEqual([live.id]);
      expect(await row(WS, "2026-12")).toMatchObject({ used: 0, reserved: 1 });
      expect((await live.settle()).used).toBe(1); // it was alive: it counts
      expect(await row(WS, "2026-12")).toMatchObject({ used: 1, reserved: 0 });
    });

    it("settle or release after the recovery deleted the row do nothing", async () => {
      await limit(2);
      const lateSettle = await reserve(NOW, 1000);
      const lateRelease = await reserve(NOW, 1000);
      const fresh = await reserve(at(1000));
      expect(await row(WS, "2026-12")).toMatchObject({ used: 0, reserved: 1 });
      await Promise.all([lateSettle.settle(), lateSettle.settle(), lateRelease.release(), lateRelease.release()]);
      expect(await row(WS, "2026-12")).toMatchObject({ used: 0, reserved: 1 });
      await fresh.settle();
      expect(await row(WS, "2026-12")).toMatchObject({ used: 1, reserved: 0 });
    });

    it("a settle racing the recovery of its own row: counted once or not at all, never negative, never over the limit", async () => {
      await limit(1);
      const slow = await reserve(NOW, 1000);
      const [, results] = await Promise.all([slow.settle(), Promise.all(Array.from({ length: 10 }, () => reserveAiRequest(WS, at(1000), db)))]);
      const r = (await row(WS, "2026-12"))!;
      expect(r.used).toBeLessThanOrEqual(1);
      expect(r.used + r.reserved).toBeLessThanOrEqual(1);
      expect(results.filter((x) => x.ok)).toHaveLength(1 - r.used);
      await expectCounted(WS, "2026-12");
    });

    it("20 parallel settle/release calls over 10 reservations (every one called twice) add up", async () => {
      await limit(10);
      const taken = await Promise.all(Array.from({ length: 10 }, () => reserve(NOW)));
      await Promise.all(taken.flatMap((r, i) => (i % 2 ? [r.settle(), r.release()] : [r.release(), r.settle()])));
      const r = (await row(WS, "2026-12"))!;
      expect(r.reserved).toBe(0);
      expect(r.used).toBe(5); // the first call of each pair wins: odd indexes settle, even release
      expect(await rowsOf(WS, "2026-12")).toHaveLength(0);
    });

    it("a stale reserved count with no reservation rows (the version before) heals on the next reserve", async () => {
      await limit(3);
      await db.aiUsage.create({ data: { workspaceId: WS, period: "2026-12", used: 1, reserved: 2 } });
      const results = await Promise.all(Array.from({ length: 5 }, () => reserveAiRequest(WS, NOW, db)));
      expect(results.filter((r) => r.ok)).toHaveLength(2); // limit 3, used 1; the 2 phantom reservations count for nothing
      expect(await row(WS, "2026-12")).toMatchObject({ used: 1, reserved: 2 });
      await expectCounted(WS, "2026-12");
    });

    it("recovery is per workspace and month: another workspace's or month's expired rows stay", async () => {
      await limit(1);
      await db.workspace.update({ where: { id: OTHER }, data: { aiMonthlyRequestLimit: 1 } });
      const otherWs = await reserve(NOW, 1000, OTHER);
      const december = await reserve(NOW, 1000);
      const january = await reserve(NEXT_MONTH);
      const later = new Date(NEXT_MONTH.getTime() + 60_000);
      expect((await reserveAiRequest(WS, later, db)).ok).toBe(false); // January: its row is not expired yet
      expect((await rowsOf(WS, "2026-12")).map((r) => r.id)).toEqual([december.id]);
      expect((await rowsOf(OTHER, "2026-12")).map((r) => r.id)).toEqual([otherWs.id]);
      expect((await rowsOf(WS, "2027-01")).map((r) => r.id)).toEqual([january.id]);
      await january.settle(); // a request that began in January settles to January whatever the clock says
      expect(await row(WS, "2027-01")).toMatchObject({ used: 1, reserved: 0 });
    });
  });
});

/** AiUsage.reserved always equals the reservation rows of the month. */
async function expectCounted(ws: string, period: string) {
  expect((await row(ws, period))?.reserved ?? 0).toBe(await db.aiReservation.count({ where: { workspaceId: ws, period } }));
}
