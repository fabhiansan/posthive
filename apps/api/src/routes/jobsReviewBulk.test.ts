// POST /jobs/review-bulk: the approver answers many posts at once. Each post is answered on its own with the rules of the
// single routes; one that cannot be approved is reported, never pushed through. Same fake database as jobsDesignRequest.test.ts.
import { fakeActivity } from "../lib/fakeActivity.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "admin" as string | null,
  rows: new Map<string, Record<string, unknown>>(),
  calls: [] as Array<{ fn: string; args: unknown }>,
  notified: [] as unknown[],
  scheduled: [] as unknown[],
  planBlocked: false,
  stale: false,
  broken: false,
}));

vi.mock("../lib/prisma.js", () => {
  const record = (fn: string, result: (args: unknown) => unknown) =>
    vi.fn(async (args: unknown) => {
      h.calls.push({ fn, args });
      return result(args);
    });
  const tx = {
    postJob: {
      update: record("update", (args) => {
        // the write's WHERE no longer matches: someone answered the post a moment ago (Prisma's P2025)
        if (h.broken) throw new Error("connection reset");
        if (h.stale) throw Object.assign(new Error("No record was found for an update."), { code: "P2025" });
        return { ...(args as { data: object }).data, id: (args as { where: { id: string } }).where.id };
      }),
    },
    contentSubmission: { updateMany: record("contentSubmission.updateMany", () => ({ count: 1 })) },
  };
  return {
    prisma: {
    postActivity: fakeActivity.table,
      postJob: {
        // the bulk route's one read of every id, then each post's own read
        findMany: record("findMany", (args) => {
          const ids = (args as { where: { id: { in: string[] } } }).where.id.in;
          return ids.flatMap((id) => (h.rows.has(id) ? [h.rows.get(id)] : []));
        }),
        findFirst: record("findFirst", (args) => h.rows.get((args as { where: { id: string } }).where.id) ?? null),
      },
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: "dian" }),
    getWorkspaceId: () => "ws-1",
    getWorkspaceRole: async () => h.role,
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: true }),
    requireManageRole: async () => (real.isManageRole(h.role) ? null : { error: real.MANAGE_FORBIDDEN_MSG, code: "FORBIDDEN" }),
  };
});
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(async (...a: unknown[]) => void h.scheduled.push(a)), postJobQueue: { remove: vi.fn(async () => {}) } }));
vi.mock("../lib/notifications.js", () => ({
  notify: vi.fn(async (rows: unknown[]) => void h.notified.push(...rows)),
  notifyAdmins: vi.fn(async () => {}),
}));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => (h.planBlocked ? { error: "Plan limit", code: "PLAN_LIMIT", upgradeRequired: true } : null) }));
vi.mock("../lib/templates.js", () => ({ withoutTemplateMedia: async (urls: string[]) => urls }));
vi.mock("../lib/auth/index.js", () => ({ authProvider: {} }));
vi.mock("../adapters/index.js", () => ({ adapters: [] }));

import { jobRoutes } from "./jobs.js";

const storage = { upload: vi.fn(), delete: vi.fn(async () => {}), list: vi.fn(), isLocal: () => true };

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(jobRoutes, { storage } as never);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

const FUTURE = new Date(Date.now() + 5 * 86_400_000);
const PAST = new Date(Date.now() - 86_400_000);

const post = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  status: "draft",
  approvalStatus: "pending",
  scheduledFor: FUTURE,
  userId: "marketing-1",
  submittedById: "rina",
  content: JSON.stringify({ title: `Title ${id}`, text: "Caption", category: "Blog Post", format: "single" }),
  targets: [{ id: `t-${id}`, accountId: "acc-1", account: { platform: "instagram" } }],
  designRequest: null,
  ...patch,
});

beforeEach(() => {
  fakeActivity.reset();
  h.role = "admin";
  h.rows = new Map();
  h.calls = [];
  h.notified = [];
  h.scheduled = [];
  h.planBlocked = false;
  h.stale = false;
  h.broken = false;
});

const call = (fn: string) => h.calls.filter((c) => c.fn === fn);
const bulk = (payload: object) => app.inject({ method: "POST", url: "/jobs/review-bulk", payload });
const put = (...rows: Record<string, unknown>[]) => rows.forEach((r) => h.rows.set(r.id as string, r));

describe("who may answer in bulk", () => {
  it.each(["member", "designer", null])("%s: 403, and nothing is read or written", async (role) => {
    h.role = role;
    put(post("p1"));
    const res = await bulk({ ids: ["p1"], action: "approve" });
    expect(res.statusCode).toBe(403);
    expect(h.calls).toEqual([]);
  });
});

describe("the request", () => {
  it.each([
    [{ ids: [], action: "approve" }],
    [{ action: "approve" }],
    [{ ids: ["p1"], action: "publish" }],
    [{ ids: Array.from({ length: 51 }, (_, i) => `p${i}`), action: "approve" }],
  ])("%j is a 400", async (payload) => {
    expect((await bulk(payload)).statusCode).toBe(400);
  });

  it("a reject with no note, or an empty one, is NOTE_REQUIRED or invalid, and nothing is written", async () => {
    put(post("p1"));
    for (const payload of [{ ids: ["p1"], action: "reject" }, { ids: ["p1"], action: "reject", note: "   " }]) {
      expect((await bulk(payload)).statusCode).toBe(400);
    }
    expect(call("update")).toHaveLength(0);
  });
});

describe("approve", () => {
  it("schedules each post at its own date and tells each sender", async () => {
    put(post("p1", { submittedById: "rina" }), post("p2", { submittedById: "budi" }));
    const json = (await bulk({ ids: ["p1", "p2"], action: "approve" })).json();
    expect(json).toEqual({ done: ["p1", "p2"], skipped: [] });
    expect(call("update").map((c) => (c.args as { data: { scheduledFor: Date; approvalStatus: string } }).data)).toEqual([
      expect.objectContaining({ status: "pending", approvalStatus: "approved", scheduledFor: FUTURE }),
      expect.objectContaining({ status: "pending", approvalStatus: "approved", scheduledFor: FUTURE }),
    ]);
    expect(h.scheduled).toHaveLength(2);
    expect(h.notified).toEqual([
      { workspaceId: "ws-1", userId: "rina", kind: "post_approved", postJobId: "p1", actorId: "dian" },
      { workspaceId: "ws-1", userId: "budi", kind: "post_approved", postJobId: "p2", actorId: "dian" },
    ]);
  });

  it("records who approved each post that was scheduled, and nothing for one that was skipped", async () => {
    put(post("p1"), post("p2", { scheduledFor: PAST }));
    await bulk({ ids: ["p1", "p2"], action: "approve" });
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "approved", actorId: "dian" }]);
  });

  it("a post whose date has passed is skipped, never moved to now, and the others still go", async () => {
    put(post("p1", { scheduledFor: PAST }), post("p2"));
    const json = (await bulk({ ids: ["p1", "p2"], action: "approve" })).json();
    expect(json.done).toEqual(["p2"]);
    expect(json.skipped).toEqual([expect.objectContaining({ id: "p1", title: "Title p1", code: "DATE_PASSED" })]);
    expect(call("update")).toHaveLength(1);
  });

  it.each([[null], [new Date(0)]])("a post with no date (%s) is skipped the same way", async (scheduledFor) => {
    put(post("p1", { scheduledFor }));
    expect((await bulk({ ids: ["p1"], action: "approve" })).json().skipped).toEqual([expect.objectContaining({ code: "DATE_PASSED" })]);
    expect(call("update")).toHaveLength(0);
  });

  it("a post that is not waiting (already answered, a plain draft, another workspace's, unknown) is skipped", async () => {
    put(post("p1", { approvalStatus: "approved", status: "pending" }), post("p2", { approvalStatus: null }), post("p3", { approvalStatus: "rejected" }));
    const json = (await bulk({ ids: ["p1", "p2", "p3", "ghost"], action: "approve" })).json();
    expect(json.done).toEqual([]);
    expect(json.skipped.map((s: { id: string; code: string }) => [s.id, s.code])).toEqual([
      ["p1", "NOT_PENDING"],
      ["p2", "NOT_PENDING"],
      ["p3", "NOT_PENDING"],
      ["ghost", "NOT_PENDING"],
    ]);
    expect(call("update")).toHaveLength(0);
  });

  it("a post with no account is refused by the same gate as the single route, and named", async () => {
    put(post("p1", { targets: [] }), post("p2"));
    const json = (await bulk({ ids: ["p1", "p2"], action: "approve" })).json();
    expect(json.done).toEqual(["p2"]);
    expect(json.skipped).toEqual([expect.objectContaining({ id: "p1", title: "Title p1" })]);
  });

  it("the plan limit skips with its own message, not a crash", async () => {
    h.planBlocked = true;
    put(post("p1"));
    const json = (await bulk({ ids: ["p1"], action: "approve" })).json();
    expect(json.skipped).toEqual([expect.objectContaining({ id: "p1", code: "PLAN_LIMIT", error: "Plan limit" })]);
  });

  it("the same id twice is answered once", async () => {
    put(post("p1"));
    const json = (await bulk({ ids: ["p1", "p1"], action: "approve" })).json();
    expect(json.done).toEqual(["p1"]);
    expect(h.scheduled).toHaveLength(1);
  });

  it("an owner may too", async () => {
    h.role = "owner";
    put(post("p1"));
    expect((await bulk({ ids: ["p1"], action: "approve" })).json().done).toEqual(["p1"]);
  });
});

describe("reject", () => {
  it("sends every post back with the one note, and tells each sender", async () => {
    put(post("p1", { submittedById: "rina" }), post("p2", { submittedById: "budi" }));
    const json = (await bulk({ ids: ["p1", "p2"], action: "reject", note: "  Fix the timeline  " })).json();
    expect(json).toEqual({ done: ["p1", "p2"], skipped: [] });
    expect(call("update").map((c) => (c.args as { data: object }).data)).toEqual([
      expect.objectContaining({ approvalStatus: "rejected", reviewNote: "Fix the timeline", reviewedByUserId: "dian" }),
      expect.objectContaining({ approvalStatus: "rejected", reviewNote: "Fix the timeline", reviewedByUserId: "dian" }),
    ]);
    expect(h.notified.map((n) => (n as { userId: string; kind: string }).kind)).toEqual(["post_sent_back", "post_sent_back"]);
    expect(h.scheduled).toHaveLength(0); // sending back never queues a publish
  });

  it("records who sent each post back, with the note, and nothing for a post that was skipped", async () => {
    put(post("p1"), post("p2", { approvalStatus: "rejected" }));
    await bulk({ ids: ["p1", "p2"], action: "reject", note: "Fix the timeline" });
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "rejected", actorId: "dian", note: "Fix the timeline", workspaceId: "ws-1" }]);
  });

  it("a date that has passed is no reason to refuse a reject", async () => {
    put(post("p1", { scheduledFor: PAST }));
    expect((await bulk({ ids: ["p1"], action: "reject", note: "No" })).json().done).toEqual(["p1"]);
  });

  it("a post that is not waiting is skipped, not rejected twice", async () => {
    put(post("p1", { approvalStatus: "rejected" }));
    const json = (await bulk({ ids: ["p1"], action: "reject", note: "No" })).json();
    expect(json.skipped).toEqual([expect.objectContaining({ id: "p1", code: "NOT_PENDING" })]);
    expect(call("update")).toHaveLength(0);
  });
});

describe("two answers at the same moment", () => {
  it("the write carries the state it was checked in, so only one of two approvers wins", async () => {
    put(post("p1"), post("p2", { approvalStatus: null }));
    await bulk({ ids: ["p1"], action: "approve" });
    await bulk({ ids: ["p1"], action: "reject", note: "No" });
    expect(call("update").map((c) => (c.args as { where: object }).where)).toEqual([
      { id: "p1", status: "draft", approvalStatus: "pending" },
      { id: "p1", status: "draft", approvalStatus: "pending" },
    ]);
  });

  it("an approval that lost the race is skipped, and nothing is queued or told", async () => {
    h.stale = true;
    put(post("p1"));
    const json = (await bulk({ ids: ["p1"], action: "approve" })).json();
    expect(json).toEqual({ done: [], skipped: [expect.objectContaining({ id: "p1", code: "ALREADY_ANSWERED" })] });
    expect(h.scheduled).toHaveLength(0);
    expect(h.notified).toEqual([]);
  });

  it("a rejection that lost the race is skipped, and nobody is told it was sent back", async () => {
    h.stale = true;
    put(post("p1"));
    const json = (await bulk({ ids: ["p1"], action: "reject", note: "No" })).json();
    expect(json.skipped).toEqual([expect.objectContaining({ id: "p1", code: "ALREADY_ANSWERED" })]);
    expect(h.notified).toEqual([]);
  });

  it("the single routes say 409 ALREADY_ANSWERED, not a 500", async () => {
    h.stale = true;
    put(post("p1"));
    const approve = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString() } });
    const reject = await app.inject({ method: "POST", url: "/jobs/p1/reject", payload: { note: "No" } });
    expect([approve.statusCode, approve.json().code]).toEqual([409, "ALREADY_ANSWERED"]);
    expect([reject.statusCode, reject.json().code]).toEqual([409, "ALREADY_ANSWERED"]);
  });

  it("any other database error is not mistaken for a lost race: the single route fails loudly, the bulk one names it", async () => {
    h.broken = true;
    put(post("p1"));
    const single = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString() } });
    expect(single.statusCode).toBe(500);
    const json = (await bulk({ ids: ["p1"], action: "approve" })).json();
    expect(json.skipped).toEqual([expect.objectContaining({ id: "p1", code: "FAILED" })]);
    expect(h.scheduled).toHaveLength(0);
  });
});
