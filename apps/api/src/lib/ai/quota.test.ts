// The quota's rules against an in-memory database (quotaFake.ts); the SQL itself and its concurrency run in quotaDb.test.ts.
import { describe, expect, it } from "vitest";
import { AI_RESERVATION_TTL_MS, getAiUsage, reserveAiRequest } from "./quota.js";
import { createQuotaFake } from "./quotaFake.js";

const NOW = new Date("2026-12-29T05:00:00Z");
const WS = "ws-1";

async function reserve(fake: ReturnType<typeof createQuotaFake>, now = NOW) {
  const r = await reserveAiRequest(WS, now, fake.db);
  if (!r.ok) throw new Error("expected a reservation");
  return r.reservation;
}

describe("getAiUsage", () => {
  it("reads only: no row is 0 of the default limit with the WIB month's bounds, and no row is created", async () => {
    const fake = createQuotaFake();
    expect(await getAiUsage(WS, NOW, fake.db)).toEqual({ used: 0, limit: 200, period: "2026-12", periodStart: "2026-11-30T17:00:00.000Z", periodEnd: "2026-12-31T17:00:00.000Z" });
    expect(fake.state.rows.size).toBe(0);
    expect(fake.state.statements).toEqual([]);
  });

  it("follows the workspace's own limit", async () => {
    expect((await getAiUsage(WS, NOW, createQuotaFake(5).db)).limit).toBe(5);
  });
});

describe("reserve / settle / release", () => {
  it("settle counts once, whatever the number of calls", async () => {
    const fake = createQuotaFake();
    const r = await reserve(fake);
    expect(fake.row(WS, "2026-12")).toEqual({ used: 0, reserved: 1 });
    expect((await r.settle()).used).toBe(1);
    await r.settle();
    await r.release(); // after a settle: nothing
    expect(fake.row(WS, "2026-12")).toEqual({ used: 1, reserved: 0 });
  });

  it("release gives it back without counting it, once", async () => {
    const fake = createQuotaFake();
    const r = await reserve(fake);
    await r.release();
    await r.release();
    await r.settle(); // after a release: still not counted
    expect(fake.row(WS, "2026-12")).toEqual({ used: 0, reserved: 0 });
  });

  it("refuses a new request once used + reserved reaches the limit, answering the real numbers; in-flight ones still finish", async () => {
    const fake = createQuotaFake(2);
    const a = await reserve(fake);
    const b = await reserve(fake);
    const refused = await reserveAiRequest(WS, NOW, fake.db);
    expect(refused).toEqual({ ok: false, usage: expect.objectContaining({ used: 0, limit: 2, period: "2026-12" }) });
    await a.settle();
    await b.settle();
    const again = await reserveAiRequest(WS, NOW, fake.db);
    expect(again.ok).toBe(false);
    expect(again.ok ? 0 : again.usage.used).toBe(2);
  });

  it("parallel requests never take more than the limit", async () => {
    const fake = createQuotaFake(3);
    const results = await Promise.all(Array.from({ length: 10 }, () => reserveAiRequest(WS, NOW, fake.db)));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(fake.row(WS, "2026-12")).toEqual({ used: 0, reserved: 3 });
  });

  it("a released request frees its place", async () => {
    const fake = createQuotaFake(1);
    const a = await reserve(fake);
    expect((await reserveAiRequest(WS, NOW, fake.db)).ok).toBe(false);
    await a.release();
    expect((await reserveAiRequest(WS, NOW, fake.db)).ok).toBe(true);
  });

  it("each month starts at zero; a request is charged to the month it started in", async () => {
    const fake = createQuotaFake(1);
    const lastMinute = new Date("2026-12-31T16:59:00Z");
    const a = await reserve(fake, lastMinute);
    expect((await reserveAiRequest(WS, new Date("2026-12-31T17:00:00Z"), fake.db)).ok).toBe(true); // January: a fresh month
    await a.settle(); // finishes after midnight
    expect(fake.row(WS, "2026-12")).toEqual({ used: 1, reserved: 0 });
    expect(fake.row(WS, "2027-01")).toEqual({ used: 0, reserved: 1 });
  });

  it("never lets reserved go negative", async () => {
    const fake = createQuotaFake();
    const r = await reserve(fake);
    fake.row(WS, "2026-12")!.reserved = 0; // an operator reset it meanwhile
    await r.release();
    expect(fake.row(WS, "2026-12")).toEqual({ used: 0, reserved: 0 });
  });
});

describe("reservation rows, expiry and recovery", () => {
  const at = (ms: number) => new Date(NOW.getTime() + ms);

  it("a reservation is a row that expires ttl after the instant it was asked at", async () => {
    const fake = createQuotaFake();
    const r = await reserve(fake);
    expect(fake.held(WS, "2026-12")).toEqual([[r.id, { workspaceId: WS, period: "2026-12", expiresAt: at(AI_RESERVATION_TTL_MS) }]]);
    expect(AI_RESERVATION_TTL_MS).toBeGreaterThanOrEqual(5 * 60 * 1000); // far above the provider's 20 s timeout
    await r.settle();
    expect(fake.held(WS, "2026-12")).toEqual([]);
  });

  it("an abandoned reservation is reclaimed by the next reserve once expired, and frees its place", async () => {
    const fake = createQuotaFake(1);
    const dead = await reserve(fake); // its process dies here: no settle, no release
    expect((await reserveAiRequest(WS, at(AI_RESERVATION_TTL_MS - 1), fake.db)).ok).toBe(false); // before expiresAt: not reclaimed
    expect(fake.held(WS, "2026-12")).toHaveLength(1);
    const next = await reserveAiRequest(WS, at(AI_RESERVATION_TTL_MS), fake.db); // expiresAt <= now
    expect(next.ok).toBe(true);
    expect(fake.held(WS, "2026-12").map(([id]) => id)).not.toContain(dead.id);
    expect(fake.row(WS, "2026-12")).toEqual({ used: 0, reserved: 1 });
  });

  it("a short ttl is honoured, and a reservation settles whenever it still exists, however late", async () => {
    const fake = createQuotaFake(1);
    const r1 = await reserveAiRequest(WS, NOW, fake.db, 1000);
    if (!r1.ok) throw new Error("expected a reservation");
    expect((await reserveAiRequest(WS, at(999), fake.db, 1000)).ok).toBe(false);
    await r1.reservation.settle(); // not reclaimed yet (nobody reserved after expiry): counts
    expect(fake.row(WS, "2026-12")).toEqual({ used: 1, reserved: 0 });
  });

  it("settle or release after the recovery reclaimed the row do nothing: no double charge, no negative, nothing resurrected", async () => {
    const fake = createQuotaFake(2);
    const late = await reserve(fake);
    const lateRelease = await reserve(fake);
    const fresh = await reserveAiRequest(WS, at(AI_RESERVATION_TTL_MS), fake.db); // reclaims both, takes one place
    expect(fresh.ok).toBe(true);
    expect(fake.row(WS, "2026-12")).toEqual({ used: 0, reserved: 1 });
    await late.settle();
    await lateRelease.release();
    expect(fake.row(WS, "2026-12")).toEqual({ used: 0, reserved: 1 });
    if (fresh.ok) await fresh.reservation.settle();
    expect(fake.row(WS, "2026-12")).toEqual({ used: 1, reserved: 0 });
  });

  it("repeated, mixed and concurrent settle/release act once", async () => {
    const fake = createQuotaFake(5);
    const a = await reserve(fake);
    const b = await reserve(fake);
    await Promise.all([a.settle(), a.settle(), a.release(), b.release(), b.settle(), b.release()]);
    expect(fake.row(WS, "2026-12")).toEqual({ used: 1, reserved: 0 });
    expect(fake.held(WS, "2026-12")).toEqual([]);
  });

  it("a stale reserved count with no reservation rows (before this change) does not block", async () => {
    const fake = createQuotaFake(2);
    fake.state.rows.set("ws-1|2026-12", { used: 1, reserved: 5 });
    const r = await reserve(fake);
    expect(fake.row(WS, "2026-12")).toEqual({ used: 1, reserved: 1 });
    await r.settle();
    expect(fake.row(WS, "2026-12")).toEqual({ used: 2, reserved: 0 });
  });

  it("only the same workspace and month are reclaimed", async () => {
    const fake = createQuotaFake(1);
    const other = await reserveAiRequest("ws-2", NOW, fake.db);
    const dec = await reserve(fake);
    const jan = new Date("2027-01-01T00:00:00Z");
    expect((await reserveAiRequest(WS, new Date(jan.getTime() + AI_RESERVATION_TTL_MS), fake.db)).ok).toBe(true); // January's own row
    expect(fake.held(WS, "2026-12").map(([id]) => id)).toEqual([dec.id]); // December's row is another month's: untouched
    expect(fake.held("ws-2", "2026-12")).toHaveLength(other.ok ? 1 : 0);
  });

  it("a failed write inside the lock leaves nothing behind", async () => {
    const fake = createQuotaFake(1);
    fake.state.failOn = "hold";
    await expect(reserveAiRequest(WS, NOW, fake.db)).rejects.toThrow("fake hold failure");
    fake.state.failOn = null;
    expect(fake.row(WS, "2026-12")).toBeUndefined(); // rolled back with everything else
    expect(fake.held(WS, "2026-12")).toEqual([]);
    expect((await reserveAiRequest(WS, NOW, fake.db)).ok).toBe(true);
  });

  it("a failed settle may be tried again by release", async () => {
    const fake = createQuotaFake(1);
    const r = await reserve(fake);
    fake.state.failOn = "settle";
    await expect(r.settle()).rejects.toThrow();
    fake.state.failOn = null;
    await r.release();
    expect(fake.row(WS, "2026-12")).toEqual({ used: 0, reserved: 0 });
  });
});
