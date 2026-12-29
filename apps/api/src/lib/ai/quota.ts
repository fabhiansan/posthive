import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { aiUsagePeriod } from "./usagePeriod.js";

/**
 * The workspace's monthly AI request quota, shared by everyone in it and counted per WIB calendar month (`Workspace.aiMonthlyRequestLimit`,
 * default 200). Every AI feature uses the same steps:
 *   const r = await reserveAiRequest(workspaceId, new Date(), prisma);  // before the provider is called
 *   if (!r.ok) -> refuse with AI_QUOTA_EXCEEDED (r.usage has the numbers)
 *   ... call the provider ...
 *   await r.reservation.settle()   // it worked: the request counts once
 *   await r.reservation.release()  // it failed or was cancelled: not counted
 * A reservation obtained before the limit was reached may finish; only NEW requests are refused.
 *
 * Every reservation is a row (`AiReservation`) with an expiry. A process that dies before settle/release leaves its row; the next reserve
 * of that workspace and month deletes the rows whose `expiresAt` has passed, so nothing stays reserved until the month ends. A row is never
 * deleted before `expiresAt`, and the TTL is far longer than the provider's 20 s timeout. Reserve, settle and release all take the same lock
 * (the workspace's `AiUsage` row, FOR UPDATE, always first) and recount `AiUsage.reserved` from the rows, so they cannot race or deadlock,
 * and settle/release act only if their row still exists: a repeated call, a call from another process or a call after the recovery is a no-op.
 * (The "ai-quota:" SQL comments name the statements for the fake database of the tests.)
 */
export type AiUsage = { used: number; limit: number; period: string; periodStart: string; periodEnd: string };
export type AiReservation = {
  /** The reservation row's id. */
  id: string;
  /** Counts the request (used + 1, the row is gone) and answers the usage now. Only the first settle/release does anything. */
  settle(): Promise<AiUsage>;
  /** Gives the reservation back without counting it. Only the first settle/release does anything. */
  release(): Promise<void>;
};
export type AiReserveResult = { ok: true; reservation: AiReservation } | { ok: false; usage: AiUsage };

type QuotaTx = Pick<PrismaClient, "$executeRaw" | "$queryRaw">;
export type QuotaDb = Pick<PrismaClient, "workspace" | "$executeRaw" | "$queryRaw" | "$transaction">;

/** How long a reservation holds its place if its request never settles or releases (the provider times out after 20 s). */
export const AI_RESERVATION_TTL_MS = 10 * 60 * 1000;
const TX = { maxWait: 10_000, timeout: 10_000 };

/** What the workspace has used in the month of `now`. Reads only: a month with no request yet has no row and is 0. */
export async function getAiUsage(workspaceId: string, now: Date, db: Pick<QuotaDb, "workspace">): Promise<AiUsage> {
  const p = aiUsagePeriod(now);
  const ws = await db.workspace.findUnique({
    where: { id: workspaceId },
    select: { aiMonthlyRequestLimit: true, aiUsage: { where: { period: p.period }, select: { used: true } } },
  });
  if (!ws) throw new Error(`Workspace ${workspaceId} not found.`);
  return { used: ws.aiUsage[0]?.used ?? 0, limit: ws.aiMonthlyRequestLimit, period: p.period, periodStart: p.periodStart.toISOString(), periodEnd: p.periodEnd.toISOString() };
}

/** Takes the workspace + month lock; false when the month has no row (nothing to settle or release). */
async function lock(tx: QuotaTx, workspaceId: string, period: string): Promise<boolean> {
  const rows = await tx.$queryRaw<unknown[]>`/* ai-quota:lock */ SELECT "id" FROM "AiUsage" WHERE "workspaceId" = ${workspaceId} AND "period" = ${period} FOR UPDATE`;
  return rows.length > 0;
}

/**
 * Takes one request of the month of `now` if the workspace has one left. Under the lock: expired reservations of the month are deleted,
 * `reserved` is recounted from the rows left (this also heals a stale value from before the rows existed), and only then is
 * `used + reserved < limit` checked, so concurrent requests can never go over the limit. `ttlMs` is for tests.
 */
export async function reserveAiRequest(workspaceId: string, now: Date, db: QuotaDb, ttlMs = AI_RESERVATION_TTL_MS): Promise<AiReserveResult> {
  const { period } = aiUsagePeriod(now);
  const id = randomUUID();
  const expiresAt = new Date(now.getTime() + ttlMs);
  const taken = await db.$transaction(async (tx) => {
    const stamp = new Date();
    await tx.$executeRaw`/* ai-quota:ensure */ INSERT INTO "AiUsage" ("id", "workspaceId", "period", "used", "reserved", "createdAt", "updatedAt")
      VALUES (${randomUUID()}, ${workspaceId}, ${period}, 0, 0, ${stamp}, ${stamp}) ON CONFLICT ("workspaceId", "period") DO NOTHING`;
    await lock(tx, workspaceId, period);
    await tx.$executeRaw`/* ai-quota:reclaim */ DELETE FROM "AiReservation" WHERE "workspaceId" = ${workspaceId} AND "period" = ${period} AND "expiresAt" <= ${now}`;
    await tx.$executeRaw`/* ai-quota:sync */ UPDATE "AiUsage" SET "reserved" = (SELECT COUNT(*)::int FROM "AiReservation" WHERE "workspaceId" = ${workspaceId} AND "period" = ${period}),
      "updatedAt" = ${stamp} WHERE "workspaceId" = ${workspaceId} AND "period" = ${period}`;
    const reserved = await tx.$executeRaw`/* ai-quota:reserve */ UPDATE "AiUsage" SET "reserved" = "reserved" + 1, "updatedAt" = ${stamp}
      WHERE "workspaceId" = ${workspaceId} AND "period" = ${period}
        AND "used" + "reserved" < (SELECT "aiMonthlyRequestLimit" FROM "Workspace" WHERE "id" = ${workspaceId})`;
    if (reserved === 0) return false;
    await tx.$executeRaw`/* ai-quota:hold */ INSERT INTO "AiReservation" ("id", "workspaceId", "period", "expiresAt", "createdAt")
      VALUES (${id}, ${workspaceId}, ${period}, ${expiresAt}, ${stamp})`;
    return true;
  }, TX);
  if (!taken) return { ok: false, usage: await getAiUsage(workspaceId, now, db) };

  // The month is the one the request STARTED in: a request that runs past the month's last midnight is still charged to that month.
  let done: Promise<AiUsage | undefined> | null = null;
  const once = (run: () => Promise<AiUsage | undefined>) =>
    (done ??= run().catch((err) => {
      done = null; // a failed write may be tried again (the DB delete keeps it idempotent)
      throw err;
    }));
  return {
    ok: true,
    reservation: {
      id,
      settle: async () =>
        (await once(async () => {
          await db.$transaction(async (tx) => {
            if (!(await lock(tx, workspaceId, period))) return;
            const mine = await tx.$executeRaw`/* ai-quota:settle */ DELETE FROM "AiReservation" WHERE "id" = ${id} AND "workspaceId" = ${workspaceId} AND "period" = ${period}`;
            if (mine === 0) return; // already settled or released, or the recovery reclaimed it
            await tx.$executeRaw`/* ai-quota:charge */ UPDATE "AiUsage" SET "used" = "used" + 1,
              "reserved" = (SELECT COUNT(*)::int FROM "AiReservation" WHERE "workspaceId" = ${workspaceId} AND "period" = ${period}),
              "updatedAt" = ${new Date()} WHERE "workspaceId" = ${workspaceId} AND "period" = ${period}`;
          }, TX);
          return getAiUsage(workspaceId, new Date(), db);
        })) ?? getAiUsage(workspaceId, new Date(), db),
      release: async () => {
        await once(async () => {
          await db.$transaction(async (tx) => {
            if (!(await lock(tx, workspaceId, period))) return;
            const mine = await tx.$executeRaw`/* ai-quota:release */ DELETE FROM "AiReservation" WHERE "id" = ${id} AND "workspaceId" = ${workspaceId} AND "period" = ${period}`;
            if (mine === 0) return;
            await tx.$executeRaw`/* ai-quota:recount */ UPDATE "AiUsage" SET
              "reserved" = (SELECT COUNT(*)::int FROM "AiReservation" WHERE "workspaceId" = ${workspaceId} AND "period" = ${period}),
              "updatedAt" = ${new Date()} WHERE "workspaceId" = ${workspaceId} AND "period" = ${period}`;
          }, TX);
          return undefined;
        });
      },
    },
  };
}
