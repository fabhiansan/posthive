// The worker's catch: a run that threw after it held the claim is failed (its interrupted targets settled by what is known, the rest of
// its pending targets failed with a plain reason); a run that never claimed, or lost the claim, touches nothing, and the error is
// rethrown so BullMQ's retry still happens.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  processor: null as null | ((job: { data: { postJobId: string } }) => Promise<void>),
  post: null as null | Record<string, unknown>,
  claimCount: 1,
  runThrows: true,
  calls: [] as Array<[string, unknown]>,
  /** what a transaction wrote and committed (a thrown body rolls its writes back: they never get here) */
  committed: [] as Array<[string, unknown]>,
  settleThrows: false,
  inTx: false,
}));

vi.mock("bullmq", () => ({ Worker: class { constructor(_q: string, p: typeof h.processor) { h.processor = p; } on() {} } }));
vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));
vi.mock("./prisma.js", () => ({
  prisma: {
    postJob: {
      findUnique: vi.fn(async () => h.post),
      // outside a transaction these would be written at once: the worker must not do that
      updateMany: vi.fn(async (a: unknown) => (h.calls.push(["job.updateMany", a]), { count: h.claimCount })),
    },
    postJobTarget: { updateMany: vi.fn(async (a: unknown) => (h.calls.push(["target.updateMany", a]), { count: 1 })) },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const buffer: Array<[string, unknown]> = [];
      const tx = {
        tx: true,
        postJob: { updateMany: async (a: unknown) => (buffer.push(["job.updateMany", a]), { count: h.claimCount }) },
        postJobTarget: { updateMany: async (a: unknown) => (buffer.push(["target.updateMany", a]), { count: 1 }) },
        buffer,
      };
      h.inTx = true;
      try {
        const r = await fn(tx);
        h.calls.push(...buffer);
        h.committed.push(...buffer);
        return r;
      } finally {
        h.inTx = false;
      }
    }),
  },
}));
vi.mock("../runner/jobRunner.js", () => ({
  runJob: vi.fn(async () => {
    h.calls.push(["runJob", null]);
    if (h.runThrows) throw new Error("db blip");
  }),
  settleInterrupted: vi.fn(async (db: { tx?: boolean; buffer?: Array<[string, unknown]> }, where: unknown) => {
    if (!db.tx) throw new Error("settleInterrupted must run on the transaction client");
    if (h.settleThrows) throw new Error("settle failed");
    db.buffer!.push(["settle", where]);
  }),
}));

import { startWorker } from "./worker.js";

const run = () => h.processor!({ data: { postJobId: "j1" } });
const names = () => h.calls.map(([n]) => n);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  h.post = { id: "j1", status: "pending", targets: [] };
  h.claimCount = 1;
  h.runThrows = true;
  h.calls = [];
  h.committed = [];
  h.settleThrows = false;
  startWorker();
});

describe("worker", () => {
  it("a run that threw while it held the claim fails the post only if it is still running, settles interrupted targets, fails the pending ones, and rethrows", async () => {
    await expect(run()).rejects.toThrow("db blip");
    expect(h.calls[1]).toEqual(["job.updateMany", { where: { id: "j1", status: "running" }, data: { status: "failed" } }]);
    expect(names()).toEqual(["runJob", "job.updateMany", "settle", "target.updateMany"]);
    expect(names().slice(1)).toEqual(h.committed.map(([n]) => n)); // all three writes were one committed transaction
    expect(h.calls[2]![1]).toEqual({ postJobId: "j1" });
    expect(h.calls[3]![1]).toMatchObject({ where: { postJobId: "j1", status: "pending" }, data: { status: "post_failed", error: expect.stringMatching(/nothing was published/) } });
  });

  it("a run that never claimed or lost the claim (the post is not running) touches no target, and still rethrows for BullMQ's retry", async () => {
    h.claimCount = 0;
    await expect(run()).rejects.toThrow("db blip");
    expect(names()).toEqual(["runJob", "job.updateMany"]);
  });

  it("a failure while settling rolls the whole thing back: the post is NOT left failed with posting/pending targets, and the original error still rethrows", async () => {
    h.settleThrows = true;
    await expect(run()).rejects.toThrow("db blip");
    expect(h.committed).toEqual([]); // the running -> failed write is rolled back with the rest, so the post stays running for the stuck-job cron
    expect(names()).toEqual(["runJob"]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("could not settle PostJob j1"), expect.any(Error));
  });

  it("a post that is gone, or is not pending, is skipped without running", async () => {
    h.post = null;
    await run();
    h.post = { id: "j1", status: "done", targets: [] };
    await run();
    expect(h.calls).toEqual([]);
  });

  it("a normal run changes nothing itself", async () => {
    h.runThrows = false;
    await run();
    expect(names()).toEqual(["runJob"]);
  });
});
