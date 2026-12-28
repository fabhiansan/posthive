// A Canvas post (Path A) is published only from a submission an admin approved, and only an approval-ON workspace has that review.
// With approval OFF every way of scheduling or changing a Canvas post that is not already approved is refused with
// 409 APPROVAL_DISABLED before the queue and the worker; a Canvas post that holds a valid approved submission keeps working, and a
// plain (Path B) post is never touched by the rule.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "admin" as string | null,
  approval: false,
  viewer: "rina",
  job: null as null | Record<string, any>,
  /** the exact submission the post's approvedSubmissionId points at */
  sub: null as null | Record<string, any>,
  /** the submissions waiting for review (what approving binds) */
  pending: [] as Array<Record<string, any>>,
  calls: [] as Array<{ fn: string; args: any }>,
  scheduled: [] as unknown[],
  uploads: null as null | ReturnType<typeof import("../lib/fakeUploads.js").fakeUploads>,
}));

vi.mock("../lib/accountAccess.js", () => ({ accountsNotAllowed: async () => [], ACCOUNT_NOT_ALLOWED: { error: "not allowed", code: "ACCOUNT_NOT_ALLOWED" } }));
vi.mock("../lib/prisma.js", () => {
  const record = (fn: string, result: (args: any) => unknown) =>
    vi.fn(async (args: any) => {
      h.calls.push({ fn, args });
      return result(args);
    });
  const tx = {
    reviewCommentDraft: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) }, // the Admin's saved slide comment drafts: none here
    postJob: {
      update: record("update", (args) => ({ ...h.job, ...args.data })),
      // the PATCH's guarded write and the re-read of the post; the retry's status move
      updateMany: record("updateMany", () => ({ count: 1 })),
      findUniqueOrThrow: async () => {
        const wrote = h.calls.filter((c) => c.fn === "updateMany").at(-1)?.args as { data?: object } | undefined;
        return { ...h.job, ...(wrote?.data ?? {}) };
      },
      findFirst: async () => (h.job ? { content: h.job.content } : null),
    },
    postJobTarget: { updateMany: record("target.updateMany", () => ({ count: 1 })), count: record("target.count", () => 0) },
    contentSubmission: {
      findMany: record("contentSubmission.findMany", () => h.pending),
      updateMany: record("contentSubmission.updateMany", () => ({ count: 1 })),
    },
    $queryRaw: (...a: [TemplateStringsArray, ...unknown[]]) => h.uploads!.$queryRaw(...a),
    $executeRaw: async () => 0,
    upload: { updateMany: async () => ({ count: 0 }), deleteMany: async () => ({ count: 0 }) },
    template: { findMany: async () => [] },
    legacyTemplateMedia: { findMany: async () => [] },
  };
  return {
    prisma: {
      postJob: {
        findFirst: record("findFirst", () => h.job),
        findMany: record("findMany", () => (h.job ? [h.job] : [])),
        update: record("update", (args) => ({ ...h.job, ...args.data })),
        updateMany: tx.postJob.updateMany,
        findUniqueOrThrow: tx.postJob.findUniqueOrThrow,
      },
      postJobTarget: {
        updateMany: record("target.updateMany", () => ({ count: 1 })),
        findMany: record("target.findMany", () => []),
        deleteMany: record("target.deleteMany", () => ({})),
        createMany: record("target.createMany", () => ({})),
      },
      account: { findMany: record("account.findMany", (args) => args.where.id.in.map((id: string) => ({ id, platform: "linkedin" }))) },
      contentSubmission: { findUnique: record("contentSubmission.findUnique", () => h.sub) },
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
      $queryRaw: (...a: [TemplateStringsArray, ...unknown[]]) => h.uploads!.$queryRaw(...a),
      upload: { deleteMany: async () => ({ count: 0 }), updateMany: async () => ({ count: 0 }) },
    },
  };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: h.viewer }),
    getWorkspaceId: () => "ws-1",
    getWorkspaceRole: async () => h.role,
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approval }),
  };
});
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(async (...a: unknown[]) => void h.scheduled.push(a)), postJobQueue: { remove: vi.fn(async () => {}) } }));
vi.mock("../lib/notifications.js", () => ({ notify: vi.fn(async () => {}), notifyAdmins: vi.fn(async () => {}) }));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));
vi.mock("../lib/templates.js", () => ({ withoutTemplateMedia: async (urls: string[]) => urls }));
vi.mock("../lib/auth/index.js", () => ({ authProvider: {} }));
vi.mock("../adapters/index.js", () => ({ adapters: [] }));

import { jobRoutes } from "./jobs.js";
import { fakeUploads } from "../lib/fakeUploads.js";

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
const LATER = new Date(Date.now() + 6 * 86_400_000).toISOString();
const CUID = "cjld2cjxh0000qzrmn831i7rn";
const artifact = { platform: "linkedin", format: "png", slides: 1, width: 1080, height: 1080, files: ["/uploads/x.png"] };
const validSub = { id: "sub-1", workspaceId: "ws-1", postJobId: "p1", status: "approved", canvasInstanceId: "ci1", artifacts: [artifact], content: { text: "Caption", canvasInstanceId: "ci1" }, commentText: null };

const base = (content: Record<string, unknown>, patch: Record<string, unknown> = {}) => ({
  id: "p1", workspaceId: "ws-1", status: "draft", approvalStatus: null, approvedSubmissionId: null, requiresApprovedSubmission: false,
  scheduledFor: FUTURE, userId: "rina", submittedById: "rina", commentText: null,
  content: JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", format: "single", ...content }),
  targets: [{ id: "t1", accountId: "acc-1", status: "post_failed", account: { platform: "linkedin" } }],
  designRequest: null,
  ...patch,
});
/** A Canvas post (Path A): the durable flag and the link to its design */
const canvas = (patch: Record<string, unknown> = {}) => base({ canvasInstanceId: "ci1" }, { requiresApprovedSubmission: true, ...patch });
/** a Canvas post that holds its approved submission, still waiting to go out */
const approvedCanvas = (patch: Record<string, unknown> = {}) => canvas({ status: "pending", approvalStatus: "approved", approvedSubmissionId: "sub-1", ...patch });

beforeEach(() => {
  h.role = "admin";
  h.approval = false;
  h.viewer = "rina";
  h.job = null;
  h.sub = null;
  h.pending = [];
  h.calls = [];
  h.scheduled = [];
  h.uploads = fakeUploads([]);
});

const call = (fn: string) => h.calls.filter((c) => c.fn === fn);
const schedule = () => app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString() } });
const bulk = () => app.inject({ method: "POST", url: "/jobs/review-bulk", payload: { ids: ["p1"], action: "approve" } });
const patch = (body: object) => app.inject({ method: "PATCH", url: "/jobs/p1", payload: body });
const retry = () => app.inject({ method: "POST", url: "/jobs/p1/retry-failed" });
const nothingWritten = () => {
  expect(call("update")).toHaveLength(0);
  expect(call("updateMany")).toHaveLength(0);
  expect(call("contentSubmission.updateMany")).toHaveLength(0);
  expect(call("target.updateMany")).toHaveLength(0);
  expect(call("target.deleteMany")).toHaveLength(0);
  expect(call("target.createMany")).toHaveLength(0);
  expect(h.scheduled).toEqual([]);
};
/** a change to a scheduled Canvas post: only its date may change */
const disabled = (res: { statusCode: number; json: () => { code?: string; error?: string } }, message = /only its date can be changed.*create a new one from the template/) => {
  expect([res.statusCode, res.json().code]).toEqual([409, "APPROVAL_DISABLED"]);
  expect(res.json().error).toMatch(message);
  expect(res.json().error).not.toMatch(/Canvas Studio|approved by an owner or admin|Marketing member/);
};
/** a failed Canvas post with no usable snapshot: it is recreated from the template, never scheduled again */
const cannotResend = (res: Parameters<typeof disabled>[0]) => disabled(res, /cannot be sent again.*Delete it and create a new post from the template/);

describe("approval ON: a Canvas post is approved from its waiting submission, as before", () => {
  beforeEach(() => {
    h.approval = true;
  });

  it("scheduling a post in review binds and approves the pending snapshot and queues it", async () => {
    h.job = canvas({ approvalStatus: "pending" });
    h.pending = [{ id: "sub-2", workspaceId: "ws-1", postJobId: "p1", status: "pending", canvasInstanceId: "ci1", artifacts: [artifact] }];
    const res = await schedule();
    expect(res.statusCode).toBe(200);
    expect(call("update")[0].args.data).toMatchObject({ status: "pending", approvalStatus: "approved", approvedSubmissionId: "sub-2" });
    expect(call("contentSubmission.updateMany")).toHaveLength(1);
    expect(h.scheduled).toHaveLength(1);
  });

  it("a Canvas post with no approved reference is SUBMISSION_MISSING (not APPROVAL_DISABLED), and a retry says so before the worker", async () => {
    h.job = canvas();
    const res = await schedule();
    expect([res.statusCode, res.json().code]).toEqual([409, "SUBMISSION_MISSING"]);
    h.role = "member";
    h.job = canvas({ status: "failed" });
    const again = await retry();
    expect([again.statusCode, again.json().code]).toEqual([409, "SUBMISSION_MISSING"]);
    nothingWritten();
  });
});

describe("approval OFF: nothing can approve a Canvas post", () => {
  it("scheduling a Canvas draft that sends no design files is CANVAS_SNAPSHOT_REQUIRED, and nothing is written or queued", async () => {
    h.job = canvas();
    const res = await schedule();
    expect([res.statusCode, res.json().code]).toEqual([409, "CANVAS_SNAPSHOT_REQUIRED"]);
    expect(res.json().error).toMatch(/Edit Content.*Schedule Post/);
    expect(res.json().error).not.toMatch(/Canvas Studio/);
    nothingWritten();
  });

  // The fresh snapshot (and the clearing of stale review state) is covered in jobsCanvasPublishReady.test.ts. Here: with no Studio package the
  // same states answer CANVAS_SNAPSHOT_REQUIRED, never a dead end and never a schedule from an old reference.
  it.each([
    ["sent back (rejected)", { approvalStatus: "rejected" }],
    ["still waiting in review", { approvalStatus: "pending" }],
    ["marked approved with no reference", { approvalStatus: "approved", approvedSubmissionId: null }],
    ["holding a valid approved submission from an earlier team mode", { approvalStatus: "approved", approvedSubmissionId: "sub-1" }],
    ["holding a publish_ready pointer", { publishingSubmissionId: "sub-p" }],
  ])("a Canvas draft %s, scheduled with no design files, is CANVAS_SNAPSHOT_REQUIRED and nothing is written", async (_n, patch) => {
    h.sub = validSub;
    h.pending = [{ id: "sub-2", workspaceId: "ws-1", postJobId: "p1", status: "pending", canvasInstanceId: "ci1", artifacts: [artifact] }];
    h.job = canvas(patch);
    const res = await schedule();
    expect([res.statusCode, res.json().code]).toEqual([409, "CANVAS_SNAPSHOT_REQUIRED"]);
    // review-bulk only answers posts waiting in review; it sends no files either
    if (patch.approvalStatus === "pending") expect((await bulk()).json()).toMatchObject({ done: [], skipped: [{ id: "p1", code: "CANVAS_SNAPSHOT_REQUIRED" }] });
    nothingWritten();
  });

  it("a plain (Path B) post schedules as before", async () => {
    h.job = base({});
    expect((await schedule()).statusCode).toBe(200);
    expect(h.scheduled).toHaveLength(1);
  });
});

describe("approval OFF: PATCH /jobs/:id on a Canvas post", () => {
  it("a scheduled Canvas post refuses a change of text, comment, channel or Canvas link before anything is written", async () => {
    h.sub = validSub;
    h.job = approvedCanvas();
    for (const body of [{ text: "Edited" }, { commentText: "First comment" }, { accountIds: [CUID] }, { canvasInstanceId: CUID }, { canvasInstanceId: null }]) {
      disabled(await patch(body));
    }
    nothingWritten();
  });

  it("a Canvas link cannot be added to a scheduled plain post", async () => {
    h.job = base({}, { status: "pending" });
    disabled(await patch({ canvasInstanceId: CUID }));
    nothingWritten();
  });

  it("a date-only change reschedules a post that holds its valid approved submission, and keeps the reference", async () => {
    h.sub = validSub;
    h.job = approvedCanvas();
    const res = await patch({ scheduledFor: LATER });
    expect(res.statusCode).toBe(200);
    expect(call("updateMany")[0].args.data).not.toHaveProperty("approvedSubmissionId");
    expect(h.scheduled).toHaveLength(1);
  });

  it("a date-only change is refused, before the queue, when the reference is missing or invalid", async () => {
    h.job = approvedCanvas({ approvedSubmissionId: null });
    disabled(await patch({ scheduledFor: LATER }));
    h.sub = { ...validSub, status: "pending" };
    h.job = approvedCanvas();
    disabled(await patch({ scheduledFor: LATER }));
    nothingWritten();
  });

  it("a draft stays free to edit, and a Canvas link can still be saved on it", async () => {
    h.job = canvas();
    expect((await patch({ text: "Edited" })).statusCode).toBe(200);
    h.job = base({});
    expect((await patch({ canvasInstanceId: CUID })).statusCode).toBe(200);
    expect(call("updateMany").at(-1)!.args.data).toMatchObject({ requiresApprovedSubmission: true });
    expect(h.scheduled).toEqual([]);
  });

  it("a scheduled plain post is edited and rescheduled as before", async () => {
    h.job = base({}, { status: "pending" });
    expect((await patch({ text: "Edited", scheduledFor: LATER })).statusCode).toBe(200);
    expect(h.scheduled).toHaveLength(1);
  });
});

describe("a Canvas post scheduled from its publish_ready snapshot (no review)", () => {
  const readySub = { ...validSub, id: "sub-p", status: "publish_ready" };
  const ready = (patch: Record<string, unknown> = {}) => canvas({ status: "pending", publishingSubmissionId: "sub-p", ...patch });

  it("a date-only change reschedules it and keeps the pointer", async () => {
    h.sub = readySub;
    h.job = ready();
    expect((await patch({ scheduledFor: LATER })).statusCode).toBe(200);
    expect(call("updateMany")[0].args.data).not.toHaveProperty("publishingSubmissionId");
    expect(call("contentSubmission.findUnique")[0].args.where).toEqual({ id: "sub-p" });
    expect(h.scheduled).toHaveLength(1);
  });

  it("refuses a change of text, comment, channel or Canvas link before anything is written", async () => {
    h.sub = readySub;
    h.job = ready();
    for (const body of [{ text: "Edited" }, { commentText: "First comment" }, { accountIds: [CUID] }, { canvasInstanceId: CUID }, { canvasInstanceId: null }]) disabled(await patch(body));
    nothingWritten();
  });

  it("a date-only change is refused when the pointer's row is not publish_ready, not this post's, or both pointers are set", async () => {
    for (const bad of [{ ...readySub, status: "pending" }, { ...readySub, status: "approved" }, { ...readySub, postJobId: "other" }, { ...readySub, canvasInstanceId: "ci2" }, null]) {
      h.sub = bad;
      h.job = ready();
      disabled(await patch({ scheduledFor: LATER }));
    }
    h.sub = readySub;
    h.job = ready({ approvedSubmissionId: "sub-1" });
    disabled(await patch({ scheduledFor: LATER }));
    nothingWritten();
  });

  it("retry-failed reuses the same pointer, with approval off or on; a missing or wrong one is refused first", async () => {
    h.sub = readySub;
    for (const approval of [false, true]) {
      h.approval = approval;
      h.role = approval ? "member" : "admin";
      h.calls = [];
      h.scheduled = [];
      h.job = ready({ status: "failed" });
      expect((await retry()).statusCode).toBe(200);
      expect(call("target.updateMany")).toHaveLength(1);
      expect(h.scheduled).toHaveLength(1);
    }
    h.approval = false;
    h.role = "admin";
    h.calls = [];
    h.scheduled = [];
    h.sub = { ...readySub, status: "superseded" };
    h.job = ready({ status: "failed" });
    cannotResend(await retry());
    nothingWritten();
  });
});

describe("POST /jobs/:id/retry-failed on a Canvas post", () => {
  it("approval OFF: refused before any target is reset or queued when it holds no valid approved submission", async () => {
    h.job = canvas({ status: "failed" });
    cannotResend(await retry());
    h.sub = { ...validSub, canvasInstanceId: "ci2" };
    h.job = canvas({ status: "failed", approvalStatus: "approved", approvedSubmissionId: "sub-1" });
    cannotResend(await retry());
    nothingWritten();
  });

  it("with its valid approved submission the retry goes ahead, with approval off or on", async () => {
    h.sub = validSub;
    for (const approval of [false, true]) {
      h.approval = approval;
      h.role = approval ? "member" : "admin";
      h.calls = [];
      h.scheduled = [];
      h.job = canvas({ status: "failed", approvalStatus: "approved", approvedSubmissionId: "sub-1" });
      expect((await retry()).statusCode).toBe(200);
      expect(call("target.updateMany")).toHaveLength(1);
      expect(h.scheduled).toHaveLength(1);
    }
  });

  it("a plain post is retried as before", async () => {
    h.job = base({}, { status: "failed" });
    expect((await retry()).statusCode).toBe(200);
    expect(h.scheduled).toHaveLength(1);
  });
});
