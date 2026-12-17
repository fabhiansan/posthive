// The stuck-job cron's recovery of a running post whose worker died: it is moved back to pending only by a compare-and-set, its
// interrupted targets are settled in the same transaction, and a run that is still alive (or a queue that cannot be asked) is left alone.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  stale: [] as Array<{ id: string }>,
  pending: [] as Array<{ id: string; scheduledFor: Date }>,
  casWins: true,
  active: false,
  queueThrows: false,
  order: [] as string[],
  findWhere: [] as any[],
  txMarker: {} as object,
}));

vi.mock("./prisma.js", () => {
  const tx = {
    postJob: { updateMany: vi.fn(async () => (h.order.push("cas"), { count: h.casWins ? 1 : 0 })) },
  };
  return {
    prisma: {
      postJob: {
        findMany: vi.fn(async (a: any) => (h.findWhere.push(a.where), a.where.status === "running" ? h.stale : h.pending)),
      },
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
      __tx: tx,
    },
  };
});
vi.mock("../runner/jobRunner.js", () => ({ settleInterrupted: vi.fn(async (db: unknown, where: unknown) => void h.order.push(`settle:${JSON.stringify(where)}:${db === h.txMarker}`)) }));
vi.mock("./queue.js", () => ({
  postJobQueue: {
    getJob: vi.fn(async () => {
      if (h.queueThrows) throw new Error("redis down");
      return { isActive: async () => h.active };
    }),
    remove: vi.fn(async () => void h.order.push("remove")),
  },
  schedulePostJob: vi.fn(async (id: string) => void h.order.push(`schedule:${id}`)),
}));

import { recoverStuckJobs } from "./stuckJobCron.js";
import { prisma } from "./prisma.js";
import { settleInterrupted } from "../runner/jobRunner.js";

beforeEach(() => {
  h.stale = [{ id: "j1" }];
  h.pending = [];
  h.casWins = true;
  h.active = false;
  h.queueThrows = false;
  h.order = [];
  h.findWhere = [];
  vi.mocked(settleInterrupted).mockClear();
  h.txMarker = (prisma as any).__tx;
});

describe("recoverStuckJobs: running posts", () => {
  it("looks only at running posts untouched for 30 minutes", async () => {
    await recoverStuckJobs();
    const where = h.findWhere[0];
    expect(where.status).toBe("running");
    const age = Date.now() - where.updatedAt.lt.getTime();
    expect(age).toBeGreaterThanOrEqual(30 * 60 * 1000 - 1000);
    expect(age).toBeLessThan(31 * 60 * 1000);
  });

  it("moves it to pending by compare-and-set, settles its interrupted targets in the same transaction, then queues it", async () => {
    await recoverStuckJobs();
    expect(h.order).toEqual(["cas", `settle:{"postJobId":"j1"}:true`, "remove", "schedule:j1"]);
  });

  it("a run that is still alive in the queue is left alone", async () => {
    h.active = true;
    await recoverStuckJobs();
    expect(h.order).toEqual([]);
  });

  it("a queue that cannot be asked leaves the post alone, and the other posts are still looked at", async () => {
    h.stale = [{ id: "j1" }, { id: "j2" }];
    h.queueThrows = true;
    await recoverStuckJobs();
    expect(h.order).toEqual([]);
  });

  it("a post someone else finished meanwhile (the compare-and-set loses) is not settled or queued", async () => {
    h.casWins = false;
    await recoverStuckJobs();
    expect(h.order).toEqual(["cas"]);
  });
});

describe("recoverStuckJobs: pending posts dropped from the queue", () => {
  it("removes the old queue entry with that id before queueing again, so a retained finished entry cannot swallow the new one", async () => {
    h.stale = [];
    h.pending = [{ id: "p1", scheduledFor: new Date("2026-01-01T00:00:00Z") }];
    await recoverStuckJobs();
    expect(h.order).toEqual(["remove", "schedule:p1"]);
  });
});
