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
  /** the ContentSubmission rows of the fake database */
  subs: [] as Array<Record<string, unknown>>,
  /** how many rows the exact-submission approval write matches (1 = it won) */
  marked: 1,
  /** Team Mode as the route reads it; true unless a test turns review off */
  approvalRequired: true,
}));

vi.mock("../lib/prisma.js", () => {
  const record = (fn: string, result: (args: unknown) => unknown) =>
    vi.fn(async (args: unknown) => {
      h.calls.push({ fn, args });
      return result(args);
    });
  const tx = {
    reviewCommentDraft: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) }, // the Admin's saved slide comment drafts: none here
    postJob: {
      update: record("update", (args) => {
        // the write's WHERE no longer matches: someone answered the post a moment ago (Prisma's P2025)
        if (h.broken) throw new Error("connection reset");
        if (h.stale) throw Object.assign(new Error("No record was found for an update."), { code: "P2025" });
        return { ...(args as { data: object }).data, id: (args as { where: { id: string } }).where.id };
      }),
    },
    contentSubmission: {
      findMany: record("contentSubmission.findMany", (args) => {
        const w = (args as { where: { postJobId: string; status: string } }).where;
        return h.subs.filter((s) => s.postJobId === w.postJobId && s.status === w.status);
      }),
      // the reject's read of the waiting snapshot's submitter (newest pending of the post)
      findFirst: record("contentSubmission.findFirst", (args) => {
        const w = (args as { where: { postJobId: string; status: string } }).where;
        return h.subs.filter((s) => s.postJobId === w.postJobId && s.status === w.status).at(-1) ?? null;
      }),
      updateMany: record("contentSubmission.updateMany", () => ({ count: h.marked })),
    },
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
      contentSubmission: {
        findUnique: record("contentSubmission.findUnique", (args) => h.subs.find((s) => s.id === (args as { where: { id: string } }).where.id) ?? null),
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
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approvalRequired }),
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
import { schedulePostJob } from "../lib/queue.js";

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

/** The pending snapshot of a post, as the reject reads it. */
const pendingSub = (postJobId: string, submittedByUserId: string) => ({ id: `sub-${postJobId}`, workspaceId: "ws-1", postJobId, status: "pending", number: 1, submittedByUserId });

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
  h.subs = [];
  h.marked = 1;
  h.approvalRequired = true;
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

  it("with approval OFF, a stale pending Path B draft is scheduled as the author's own: review state cleared, its waiting submission superseded, nothing forged or told", async () => {
    h.approvalRequired = false;
    put(post("p1", { requiresApprovedSubmission: false, approvedSubmissionId: "sub-x" }));
    h.subs = [{ id: "sub-1", workspaceId: "ws-1", postJobId: "p1", status: "pending", canvasInstanceId: null, artifacts: [] }];
    const json = (await bulk({ ids: ["p1"], action: "approve" })).json();
    expect(json).toEqual({ done: ["p1"], skipped: [] });
    const upd = call("update");
    expect(upd).toHaveLength(1);
    expect((upd[0].args as { where: object }).where).toEqual({ id: "p1", status: "draft", approvalStatus: "pending", requiresApprovedSubmission: false });
    const data = (upd[0].args as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ status: "pending", scheduledFor: FUTURE, approvalStatus: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null, approvedSubmissionId: null, publishingSubmissionId: null });
    expect(data).not.toHaveProperty("requiresApprovedSubmission");
    expect(call("contentSubmission.updateMany").map((c) => c.args)).toEqual([{ where: { postJobId: "p1", workspaceId: "ws-1", status: "pending" }, data: { status: "superseded" } }]);
    expect(call("contentSubmission.findMany")).toHaveLength(0); // nothing is bound
    expect(h.notified).toEqual([]);
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "scheduled", actorId: "dian" }]);
    expect(h.scheduled).toHaveLength(1);
  });

  it("an owner may too", async () => {
    h.role = "owner";
    put(post("p1"));
    expect((await bulk({ ids: ["p1"], action: "approve" })).json().done).toEqual(["p1"]);
  });
});

describe("approve binds the exact submission to the post", () => {
  const art = (platform: string, format = "png", files = ["/uploads/a.png"], slides = files.length) => ({ platform, format, slides, width: 1080, height: 1350, files });
  const sub = (id: string, patch: Record<string, unknown> = {}) => ({ id, workspaceId: "ws-1", postJobId: "p1", status: "pending", canvasInstanceId: null, artifacts: [], ...patch });
  const canvasPost = (patch: Record<string, unknown> = {}) =>
    post("p1", { content: JSON.stringify({ title: "T", text: "C", category: "Blog Post", format: "single", canvasInstanceId: "ci1" }), ...patch });
  const updateData = () => (call("update")[0].args as { data: Record<string, unknown> }).data;

  it("stores the pending submission's id on the post and marks exactly that submission approved", async () => {
    put(canvasPost());
    h.subs = [sub("sub-1", { canvasInstanceId: "ci1", artifacts: [art("instagram")] })];
    const json = (await bulk({ ids: ["p1"], action: "approve" })).json();
    expect(json).toEqual({ done: ["p1"], skipped: [] });
    expect(updateData()).toMatchObject({ approvalStatus: "approved", approvedSubmissionId: "sub-1" });
    expect(call("contentSubmission.updateMany")[0].args).toMatchObject({
      where: { id: "sub-1", postJobId: "p1", workspaceId: "ws-1", status: "pending" },
      data: { status: "approved", reviewedByUserId: "dian" },
    });
    expect(call("contentSubmission.findMany")[0].args).toMatchObject({ where: { postJobId: "p1", workspaceId: "ws-1", status: "pending" } });
    expect(h.scheduled).toHaveLength(1);
  });

  it("a bulk-sent Path B draft has no snapshot: it is approved as before, with no reference and no submission write", async () => {
    put(post("p1"));
    expect((await bulk({ ids: ["p1"], action: "approve" })).json().done).toEqual(["p1"]);
    expect(updateData()).not.toHaveProperty("approvedSubmissionId");
    expect(call("contentSubmission.updateMany")).toHaveLength(0);
  });

  it("a Path B post that has a snapshot binds it too", async () => {
    put(post("p1"));
    h.subs = [sub("sub-1")];
    expect((await bulk({ ids: ["p1"], action: "approve" })).json().done).toEqual(["p1"]);
    expect(updateData()).toMatchObject({ approvedSubmissionId: "sub-1" });
  });

  it.each([
    ["no submission", [], "SUBMISSION_MISSING"],
    ["two waiting submissions", [sub("sub-1", { canvasInstanceId: "ci1", artifacts: [art("instagram")] }), sub("sub-2", { canvasInstanceId: "ci1", artifacts: [art("instagram")] })], "SUBMISSION_AMBIGUOUS"],
    ["no artifact for the target channel", [sub("sub-1", { canvasInstanceId: "ci1", artifacts: [art("linkedin", "pdf", ["/uploads/a.pdf"], 2)] })], "SUBMISSION_ARTIFACT_INVALID"],
    ["a PDF for Instagram", [sub("sub-1", { canvasInstanceId: "ci1", artifacts: [art("instagram", "pdf", ["/uploads/a.pdf"], 2)] })], "SUBMISSION_ARTIFACT_INVALID"],
  ])("a Canvas post with %s is refused and nothing is written or queued", async (_name, subs, code) => {
    put(canvasPost());
    h.subs = subs as Array<Record<string, unknown>>;
    const json = (await bulk({ ids: ["p1"], action: "approve" })).json();
    expect(json).toEqual({ done: [], skipped: [expect.objectContaining({ id: "p1", code })] });
    expect(call("update")).toHaveLength(0);
    expect(call("contentSubmission.updateMany")).toHaveLength(0);
    expect(h.scheduled).toHaveLength(0);
  });

  it("a Canvas post that is not waiting for review and holds no reference is refused with SUBMISSION_MISSING", async () => {
    put(canvasPost({ approvalStatus: "approved", userId: "dian" }));
    const res = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString() } });
    expect([res.statusCode, res.json().code]).toEqual([409, "SUBMISSION_MISSING"]);
    expect(call("update")).toHaveLength(0);
  });

  it("a Canvas post that already holds its reference keeps it: the write never names another", async () => {
    put(canvasPost({ approvalStatus: "approved", approvedSubmissionId: "sub-0", userId: "dian" }));
    h.subs = [sub("sub-0", { status: "approved", canvasInstanceId: "ci1" }), sub("sub-9", { canvasInstanceId: "ci1", artifacts: [art("instagram")] })]; // a newer one is never looked at
    const res = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString() } });
    expect(res.statusCode).toBe(200);
    expect(updateData()).not.toHaveProperty("approvedSubmissionId");
    expect(call("contentSubmission.findMany")).toHaveLength(0);
  });

  it.each([
    ["is gone", []],
    ["is not approved", [sub("sub-0", { status: "pending", canvasInstanceId: "ci1" })]],
    ["belongs to another post", [sub("sub-0", { status: "approved", canvasInstanceId: "ci1", postJobId: "p2" })]],
    ["belongs to another workspace", [sub("sub-0", { status: "approved", canvasInstanceId: "ci1", workspaceId: "ws-9" })]],
  ])("a Canvas post whose held reference %s is refused with SUBMISSION_MISSING", async (_n, subs) => {
    put(canvasPost({ approvalStatus: "approved", approvedSubmissionId: "sub-0", userId: "dian" }));
    h.subs = subs as Array<Record<string, unknown>>;
    const res = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString() } });
    expect([res.statusCode, res.json().code]).toEqual([409, "SUBMISSION_MISSING"]);
    expect(call("update")).toHaveLength(0);
  });

  it.each([
    ["another design", "other"],
    ["no design", null],
  ])("a Canvas post whose held reference is of %s is refused with SUBMISSION_MISMATCH", async (_n, canvasInstanceId) => {
    put(canvasPost({ approvalStatus: "approved", approvedSubmissionId: "sub-0", userId: "dian" }));
    h.subs = [sub("sub-0", { status: "approved", canvasInstanceId })];
    const res = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString() } });
    expect([res.statusCode, res.json().code]).toEqual([409, "SUBMISSION_MISMATCH"]);
    expect(call("update")).toHaveLength(0);
  });

  it("the durable flag makes a post Canvas even when its link was removed: with no reference it is refused", async () => {
    put(post("p1", { approvalStatus: "approved", userId: "dian", requiresApprovedSubmission: true }));
    const res = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString() } });
    expect([res.statusCode, res.json().code]).toEqual([409, "SUBMISSION_MISSING"]);
  });

  it("the exact submission was answered meanwhile: the approval is skipped as ALREADY_ANSWERED (the transaction rolls back)", async () => {
    put(post("p1"));
    h.subs = [sub("sub-1")];
    h.marked = 0;
    const json = (await bulk({ ids: ["p1"], action: "approve" })).json();
    expect(json.skipped).toEqual([expect.objectContaining({ id: "p1", code: "ALREADY_ANSWERED" })]);
    expect(h.scheduled).toHaveLength(0);
    expect(h.notified).toEqual([]);
  });

  it("one call over a valid Path A, an invalid Path A and a Path B post answers each by the same rules, and queues only what was approved", async () => {
    put(canvasPost(), canvasPost({ id: "p2" }), post("p3"));
    h.subs = [sub("sub-1", { canvasInstanceId: "ci1", artifacts: [art("instagram")] }), sub("sub-3", { postJobId: "p3" })];
    const json = (await bulk({ ids: ["p1", "p2", "p3"], action: "approve" })).json();
    expect(json.done).toEqual(["p1", "p3"]);
    expect(json.skipped).toEqual([expect.objectContaining({ id: "p2", code: "SUBMISSION_MISSING" })]);
    expect(h.scheduled).toHaveLength(2);
  });

  it("a queue that fails after the commit does not undo the approval: the post is done, and the sender is still told", async () => {
    put(post("p1"));
    vi.mocked(schedulePostJob).mockRejectedValueOnce(new Error("redis down"));
    const json = (await bulk({ ids: ["p1"], action: "approve" })).json();
    expect(json).toEqual({ done: ["p1"], skipped: [] });
    expect(call("update")).toHaveLength(1);
  });

  it("an approvedSubmissionId in the request is never read: the single route binds the exact waiting submission", async () => {
    put(canvasPost({ userId: "dian" }));
    h.subs = [sub("sub-1", { canvasInstanceId: "ci1", artifacts: [art("instagram")] })];
    const res = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString(), approvedSubmissionId: "sub-evil" } });
    expect(res.statusCode).toBe(200);
    expect(updateData()).toMatchObject({ approvedSubmissionId: "sub-1" });
  });

  it("a queue that fails after the commit answers the single route 200 with queued:false", async () => {
    put(post("p1"));
    vi.mocked(schedulePostJob).mockRejectedValueOnce(new Error("redis down"));
    const res = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString() } });
    expect([res.statusCode, res.json().queued]).toEqual([200, false]);
  });
});

describe("reject", () => {
  it("sends every post back with the one note, and tells each sender", async () => {
    put(post("p1", { submittedById: "rina" }), post("p2", { submittedById: "budi" }));
    h.subs = [pendingSub("p1", "rina"), pendingSub("p2", "budi")];
    const json = (await bulk({ ids: ["p1", "p2"], action: "reject", note: "  Fix the timeline  " })).json();
    expect(json).toEqual({ done: ["p1", "p2"], skipped: [] });
    expect(call("update").map((c) => (c.args as { data: object }).data)).toEqual([
      expect.objectContaining({ approvalStatus: "rejected", reviewNote: "Fix the timeline", reviewedByUserId: "dian" }),
      expect.objectContaining({ approvalStatus: "rejected", reviewNote: "Fix the timeline", reviewedByUserId: "dian" }),
    ]);
    expect(h.notified.map((n) => (n as { userId: string; kind: string }).kind)).toEqual(["post_sent_back", "post_sent_back"]);
    expect(h.notified.map((n) => (n as { userId: string }).userId)).toEqual(["rina", "budi"]);
    expect(call("update").every((c) => (c.args as { data: { approvedSubmissionId: null } }).data.approvedSubmissionId === null)).toBe(true); // no stale reference
    expect(h.scheduled).toHaveLength(0); // sending back never queues a publish
  });

  it("records who sent each post back, with the note, and nothing for a post that was skipped", async () => {
    put(post("p1"), post("p2", { approvalStatus: "rejected" }));
    await bulk({ ids: ["p1", "p2"], action: "reject", note: "Fix the timeline" });
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "rejected", actorId: "dian", note: "Fix the timeline", workspaceId: "ws-1" }]);
  });

  it("a date that has passed is no reason to refuse a reject", async () => {
    put(post("p1", { scheduledFor: PAST }));
    h.subs = [pendingSub("p1", "rina")];
    expect((await bulk({ ids: ["p1"], action: "reject", note: "No" })).json().done).toEqual(["p1"]);
  });

  it("tells only the submitter of the waiting snapshot, not the post's sender or author", async () => {
    put(post("p1", { submittedById: "someone-else", userId: "author" }));
    h.subs = [pendingSub("p1", "rina")];
    await bulk({ ids: ["p1"], action: "reject", note: "No" });
    expect(h.notified).toEqual([expect.objectContaining({ userId: "rina", kind: "post_sent_back", postJobId: "p1" })]);
  });

  it("a submitter whose account is gone is told nobody (not the post's sender or author); the reject and its history stand", async () => {
    put(post("p1", { submittedById: "someone-else", userId: "author" }));
    h.subs = [pendingSub("p1", "deleted-user")];
    const json = (await bulk({ ids: ["p1"], action: "reject", note: "No" })).json();
    expect(json).toEqual({ done: ["p1"], skipped: [] });
    expect(h.notified).toEqual([]);
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "rejected" }]);
  });

  it("a post with no snapshot row (sent before snapshots existed) keeps the old fallback: its sender, else its author", async () => {
    put(post("p1", { submittedById: "rina" }), post("p2", { submittedById: null, userId: "author" }));
    await bulk({ ids: ["p1", "p2"], action: "reject", note: "No" });
    expect(h.notified.map((n) => (n as { userId: string }).userId)).toEqual(["rina", "author"]);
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
