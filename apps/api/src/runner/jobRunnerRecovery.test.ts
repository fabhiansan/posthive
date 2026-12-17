// Phase 3 runner guarantees, against a stateful fake database: one execution per post and per target however often the queue
// delivers it, fenced writes, LinkedIn's unknown outcome, the atomic finalize, retry isolation, interrupted targets, and the repeat
// of a Canvas (Path A) post. No platform is called: the adapters are fakes.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const h = vi.hoisted(() => ({
  jobs: new Map<string, Record<string, any>>(),
  targets: [] as Array<Record<string, any>>,
  created: [] as Array<Record<string, any>>,
  notified: [] as any[],
  scheduled: [] as unknown[],
  emails: [] as unknown[],
  createPost: vi.fn(),
  child: null as null | { id: string },
  full: null as null | Record<string, any>,
  design: null as null | Record<string, any>,
  member: null as null | Record<string, any>,
  workspace: { plan: "pro", planStatus: "active", _count: { members: 1 }, webhookUrl: null } as Record<string, any>,
  /** makes a target write throw when it returns true (the data written is passed) */
  writeThrows: null as null | ((data: Record<string, any>) => boolean),
  sentry: [] as Array<{ err: unknown; ctx: any }>,
}));

/** the few Prisma where-shapes the runner uses: equality, {in}, {not}, {notIn}, AND */
function match(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === "AND") return (v as Row[]).every((w) => match(row, w));
    if (k === "OR") return (v as Row[]).some((w) => match(row, w));
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("in" in v) return v.in.includes(row[k]);
      if ("notIn" in v) return !v.notIn.includes(row[k]);
      if ("not" in v) return row[k] !== v.not;
      return false;
    }
    return row[k] === v;
  });
}
const apply = (row: Row, data: Row) => {
  for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && "increment" in v ? row[k] + v.increment : v;
};

vi.mock("../lib/prisma.js", () => {
  const prisma: any = {
    postJob: {
      updateMany: vi.fn(async (a: { where: Row; data: Row }) => {
        const hit = [...h.jobs.values()].filter((j) => match(j, a.where));
        hit.forEach((j) => apply(j, a.data));
        return { count: hit.length };
      }),
      findUnique: vi.fn(async () => h.full),
      findFirst: vi.fn(async (a: { where: Row }) => (a.where.repeatParentId ? h.child : { id: "x" })),
      create: vi.fn(async (a: { data: Row }) => (h.created.push(a.data), { id: "child-1" })),
    },
    postJobTarget: {
      updateMany: vi.fn(async (a: { where: Row; data: Row }) => {
        if (h.writeThrows?.(a.data)) throw new Error("db write failed");
        const hit = h.targets.filter((t) => match(t, a.where));
        hit.forEach((t) => apply(t, a.data));
        return { count: hit.length };
      }),
      findMany: vi.fn(async (a: { where: Row }) => h.targets.filter((t) => match(t, a.where)).map((t) => ({ ...t, account: { platform: t.platform } }))),
      update: vi.fn(async (a: { where: { id: string }; data: Row }) => void apply(h.targets.find((t) => t.id === a.where.id)!, a.data)),
    },
    workspace: { findUnique: vi.fn(async () => h.workspace) },
    contentSubmission: { findUnique: vi.fn(async () => null) },
    design: { findFirst: vi.fn(async () => h.design) },
    workspaceMember: { findFirst: vi.fn(async () => h.member) },
    user: { findUnique: vi.fn(async () => ({ email: "a@b.c" })) },
    $executeRaw: vi.fn(async () => 0),
    $transaction: async (fn: (t: unknown) => unknown) => fn(prisma),
  };
  return { prisma };
});
vi.mock("@sentry/node", () => ({ captureException: vi.fn((err: unknown, ctx: unknown) => void h.sentry.push({ err, ctx })), captureMessage: vi.fn((msg: string, ctx: unknown) => void h.sentry.push({ err: msg, ctx })) }));
vi.mock("../lib/mirroring.js", () => ({ withMirrorTargets: async (_id: string, _ws: string | null, targets: unknown[]) => ({ targets, added: new Set<string>() }) }));
vi.mock("../adapters/index.js", () => ({ getAdapter: () => ({ refreshTokenIfNeeded: async (a: unknown) => a, createPost: h.createPost, createComment: vi.fn() }) }));
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(async (...a: unknown[]) => void h.scheduled.push(a)) }));
vi.mock("../lib/mailer.js", () => ({ sendPostFailedEmail: vi.fn(async (...a: unknown[]) => void h.emails.push(a)) }));
vi.mock("../lib/notifications.js", () => ({ notify: vi.fn(async (rows: unknown[]) => void h.notified.push(...rows)) }));

import { runJob, settleInterrupted, spawnNextRepeat } from "./jobRunner.js";
import { prisma } from "../lib/prisma.js";
import { PublishError, PublishOutcomeUnknown } from "../lib/publishError.js";

const mkTarget = (id: string, platform = "linkedin", patch: Row = {}): Row => ({
  id, postJobId: "job-1", accountId: `a-${id}`, platform, status: "pending", attempts: 0, error: null, platformPostId: null, replyContext: null, postRequestAt: null, ...patch,
});
/** the object the worker hands to runJob: a read made BEFORE any claim, so it stays "pending" however the database moves on */
const handed = (patch: Row = {}) => ({
  id: "job-1", status: "pending", dryRun: false, userId: "u1", workspaceId: "ws-1", scheduledFor: new Date("2026-11-10T02:00:00Z"), commentText: null,
  approvedSubmissionId: null, requiresApprovedSubmission: false, content: JSON.stringify({ text: "Hello" }),
  targets: h.targets.map((t) => ({ ...t, account: { platform: t.platform } })), ...patch,
}) as never;
const state = (id: string) => h.targets.find((t) => t.id === id)!;
const sleep = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  h.jobs = new Map([["job-1", { id: "job-1", status: "pending" }]]);
  h.targets = [mkTarget("t1")];
  h.created = [];
  h.notified = [];
  h.scheduled = [];
  h.emails = [];
  h.child = null;
  h.full = null;
  h.design = { createdByUserId: "u1" };
  h.member = { userId: "u1" };
  h.workspace = { plan: "pro", planStatus: "active", _count: { members: 1 }, webhookUrl: null };
  h.writeThrows = null;
  h.sentry = [];
  h.createPost.mockReset().mockResolvedValue({ platformPostId: "ext-1", replyContext: { uri: "u", cid: "c" } });
  vi.mocked(prisma.postJob.findUnique).mockClear();
});

describe("claims: one execution however often the queue delivers", () => {
  it("two concurrent deliveries of one post publish once", async () => {
    await Promise.all([runJob(handed()), runJob(handed())]);
    expect(h.createPost).toHaveBeenCalledTimes(1);
    expect(state("t1")).toMatchObject({ status: "post_done", platformPostId: "ext-1", attempts: 1 });
    expect(h.jobs.get("job-1")!.status).toBe("done");
  });

  it("a redelivery after the post finished (a stale payload) sends nothing", async () => {
    await runJob(handed());
    await runJob(handed());
    expect(h.createPost).toHaveBeenCalledTimes(1);
  });

  it("a target another run already claimed is not published again, even when the job claim was won", async () => {
    const stale = handed();
    h.targets[0]!.status = "posting"; // claimed by a run whose job row was moved back to pending by a recovery
    await runJob(stale);
    expect(h.createPost).not.toHaveBeenCalled();
    expect(state("t1").attempts).toBe(0);
    expect(h.jobs.get("job-1")!.status).toBe("running"); // never finalised while a target is posting: the cron recovers it
  });

  it("a run that lost its target claim to a recovery writes no result", async () => {
    h.createPost.mockImplementation(async () => {
      // while the platform call is out, a recovery settles the target and a retry claims it again (attempts moves on)
      Object.assign(state("t1"), { status: "post_failed", attempts: 2, error: "recovered" });
      return { platformPostId: "late", replyContext: null };
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await runJob(handed());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("claim was lost"));
    warn.mockRestore();
    expect(state("t1")).toMatchObject({ status: "post_failed", error: "recovered", platformPostId: null });
    // the platform has the post and nothing records it: the id is in Sentry (ids only, no token or URL)
    expect(h.sentry).toEqual([expect.objectContaining({
      err: expect.stringMatching(/claim was lost/),
      ctx: expect.objectContaining({ level: "error", tags: expect.objectContaining({ platform: "linkedin", step: "post_done_claim_lost" }), extra: { postJobId: "job-1", accountId: "a-t1", targetId: "t1", platformPostId: "late" } }),
    })]);
  });

  it("a claim clears the marker of an earlier attempt and raises the fence; a pre-marker failure leaves it cleared", async () => {
    h.targets = [mkTarget("t1", "linkedin", { attempts: 2, postRequestAt: new Date("2020-01-01T00:00:00Z") })];
    h.createPost.mockRejectedValue(new Error("could not read the file")); // never reaches the marker hook
    await runJob(handed());
    expect(state("t1")).toMatchObject({ status: "post_failed", attempts: 3, postRequestAt: null });
  });
});

describe("LinkedIn: a request that may have been sent is unknown, never failed", () => {
  const fails = (err: unknown, marker: boolean) =>
    h.createPost.mockImplementation(async (_a: unknown, _c: unknown, hooks: { beforePublish(): Promise<void> }) => {
      if (marker) await hooks.beforePublish();
      throw err;
    });

  it.each([
    ["a network error", new Error("socket hang up")],
    ["an outcome-unknown error", new PublishOutcomeUnknown("LinkedIn", "timeout")],
  ])("after the marker, %s is post_unknown with the check message, and the post fails (no retry)", async (_n, err) => {
    fails(err, true);
    await runJob(handed());
    expect(state("t1").status).toBe("post_unknown");
    expect(state("t1").postRequestAt).toBeInstanceOf(Date);
    expect(state("t1").error).toMatch(/may already have been published|check/i);
    expect(h.jobs.get("job-1")!.status).toBe("failed");
    expect(h.notified).toEqual([expect.objectContaining({ kind: "post_failed", postJobId: "job-1" })]);
  });

  it("the platform's plain refusal after the marker is a safe failure", async () => {
    fails(new PublishError("LinkedIn", "forbidden", 403), true);
    await runJob(handed());
    expect(state("t1").status).toBe("post_failed");
  });

  it("a failure before the marker is never unknown", async () => {
    fails(new Error("could not read the file"), false);
    await runJob(handed());
    expect(state("t1")).toMatchObject({ status: "post_failed", postRequestAt: null });
  });

  it.each([
    ["a definitive refusal while initialising or uploading (4xx)", new PublishError("LinkedIn image upload failed", "forbidden", 403)],
    ["an unreadable approved file", new Error("The approved PDF for LinkedIn is missing.")],
    ["a processing failure", new PublishError("LinkedIn document processing failed", "FAILED", 422)],
    ["even an outcome-unknown error raised before the request was marked", new PublishOutcomeUnknown("LinkedIn upload", "timeout")],
  ])("pre-POST: %s stays a retryable post_failed, never unknown", async (_n, err) => {
    fails(err, false);
    await runJob(handed());
    expect(state("t1")).toMatchObject({ status: "post_failed", postRequestAt: null });
    expect(state("t1").error).not.toMatch(/may already have been published/i);
  });

  it("a confirmed success is post_done with the platform's id", async () => {
    h.createPost.mockImplementation(async (_a: unknown, _c: unknown, hooks: { beforePublish(): Promise<void> }) => {
      await hooks.beforePublish();
      return { platformPostId: "urn:li:share:77", replyContext: null };
    });
    await runJob(handed());
    expect(state("t1")).toMatchObject({ status: "post_done", platformPostId: "urn:li:share:77" });
  });

  it("another platform's error is never unknown, marker or not", async () => {
    h.targets = [mkTarget("t1", "bluesky")];
    fails(new Error("socket hang up"), true);
    await runJob(handed());
    expect(state("t1").status).toBe("post_failed");
  });
});

describe("the finalize is atomic: whoever moves running -> final owns the follow-ups", () => {
  it("a run that lost the finalize (a reconciliation got there first) sends no repeat, e-mail or notification", async () => {
    h.full = { repeatInterval: "daily", scheduledFor: new Date(), content: "{}", targets: [], workspaceId: "ws-1", userId: "u1" };
    h.createPost.mockImplementation(async () => {
      h.jobs.get("job-1")!.status = "done"; // settled elsewhere while the platform call was out
      throw new Error("boom");
    });
    await runJob(handed());
    expect(prisma.postJob.findUnique).not.toHaveBeenCalled(); // spawnNextRepeat reads the post first
    expect(h.created).toEqual([]); // and nothing was created
    expect(h.emails).toEqual([]);
    expect(h.notified).toEqual([]);
  });

  it("a success finalizes once and spawns the next occurrence once", async () => {
    h.full = { repeatInterval: "daily", repeatEndsAt: null, repeatParentId: null, scheduledFor: new Date("2026-11-10T02:00:00Z"), content: "{}", commentText: null, userId: "u1", workspaceId: "ws-1", approvalStatus: null, requiresApprovedSubmission: false, targets: [{ id: "t1", accountId: "a-t1", mirrored: false }] };
    await Promise.all([runJob(handed()), runJob(handed())]);
    expect(h.created).toHaveLength(1);
  });

  it("a post with an unknown channel and nothing open is failed and e-mailed once", async () => {
    h.targets = [mkTarget("t1"), mkTarget("t2", "bluesky")];
    h.createPost.mockImplementation(async (_a: unknown, _c: unknown, hooks: { beforePublish(): Promise<void> }) => {
      await hooks.beforePublish();
      throw new Error("socket hang up");
    });
    await runJob(handed());
    await sleep();
    expect(h.jobs.get("job-1")!.status).toBe("failed");
    expect(state("t1").status).toBe("post_unknown");
    expect(state("t2").status).toBe("post_failed");
    expect(h.emails).toHaveLength(1);
  });
});

describe("retry isolation", () => {
  it("a post_unknown channel next to a pending one: only the pending one is published, the unknown one is never claimed, the post ends failed and no repeat is made", async () => {
    h.full = { repeatInterval: "daily", repeatEndsAt: null, repeatParentId: null, scheduledFor: new Date("2026-11-10T02:00:00Z"), content: "{}", commentText: null, userId: "u1", workspaceId: "ws-1", approvalStatus: null, requiresApprovedSubmission: false, targets: [{ id: "t1", accountId: "a-t1", mirrored: false }] };
    const marker = new Date("2026-11-10T02:00:00Z");
    h.targets = [mkTarget("t1", "linkedin", { status: "post_unknown", attempts: 1, postRequestAt: marker, error: "stored" }), mkTarget("t2", "bluesky")];
    await runJob(handed());
    expect(h.createPost).toHaveBeenCalledTimes(1);
    expect(state("t2")).toMatchObject({ status: "post_done", attempts: 1 });
    expect(state("t1")).toMatchObject({ status: "post_unknown", attempts: 1, postRequestAt: marker, error: "stored" });
    expect(h.jobs.get("job-1")!.status).toBe("failed");
    expect(h.created).toEqual([]);
    expect(prisma.postJob.findUnique).not.toHaveBeenCalled(); // spawnNextRepeat was never reached
    expect(h.scheduled).toEqual([]);
  });

  it("a run over a post with a published and a pending target publishes only the pending one", async () => {
    h.targets = [mkTarget("t1", "bluesky", { status: "post_done", platformPostId: "kept", attempts: 1 }), mkTarget("t2", "bluesky")];
    await runJob(handed());
    expect(h.createPost).toHaveBeenCalledTimes(1);
    expect(state("t1")).toMatchObject({ status: "post_done", platformPostId: "kept", attempts: 1 });
    expect(state("t2").status).toBe("post_done");
  });

  it("a retried target keeps counting attempts (the fence is never reset)", async () => {
    h.targets = [mkTarget("t1", "bluesky", { attempts: 3 })];
    await runJob(handed());
    expect(state("t1").attempts).toBe(4);
  });
});

describe("a workspace on hold", () => {
  it("fails only pending targets (a published one stays published) and moves running -> failed", async () => {
    h.workspace = { ...h.workspace, planStatus: "on_hold" };
    h.targets = [mkTarget("t1", "bluesky", { status: "post_done", attempts: 1 }), mkTarget("t2", "bluesky")];
    await runJob(handed());
    expect(h.createPost).not.toHaveBeenCalled();
    expect(state("t1").status).toBe("post_done");
    expect(state("t2").status).toBe("post_failed");
    expect(h.jobs.get("job-1")!.status).toBe("failed");
  });
});

describe("settleInterrupted: what is known decides", () => {
  it("a target with no request marker is not sent (failed, safe to retry); with a marker it is unknown (a person checks)", async () => {
    h.targets = [mkTarget("a", "linkedin", { status: "posting" }), mkTarget("b", "linkedin", { status: "posting", postRequestAt: new Date() }), mkTarget("c", "linkedin", { status: "post_done" })];
    await settleInterrupted(prisma as never, { postJobId: "job-1" });
    expect(state("a")).toMatchObject({ status: "post_failed", error: expect.stringMatching(/nothing was published/) });
    expect(state("b").status).toBe("post_unknown");
    expect(state("c").status).toBe("post_done");
  });
});

describe("spawnNextRepeat", () => {
  const canvasContent = JSON.stringify({ text: "Hi", canvasInstanceId: "ci1", canvasTemplateId: "ct1" });
  const parent = (patch: Row = {}) => ({
    repeatInterval: "weekly", repeatEndsAt: null, repeatParentId: null, scheduledFor: new Date("2026-11-10T02:00:00Z"), content: canvasContent, commentText: "c",
    userId: "u1", workspaceId: "ws-1", approvalStatus: "approved", approvedSubmissionId: "old-sub", requiresApprovedSubmission: true,
    targets: [{ id: "t1", accountId: "acc-1", mirrored: false }, { id: "t2", accountId: "acc-m", mirrored: true }], ...patch,
  });

  it("Path A: the next one is a draft that keeps the Canvas link and the requirement, carries no approval or old submission, and is not queued", async () => {
    h.full = parent();
    await spawnNextRepeat("job-1");
    expect(h.created).toHaveLength(1);
    const data = h.created[0]!;
    expect(data).toMatchObject({ status: "draft", approvalStatus: null, requiresApprovedSubmission: true, content: canvasContent, repeatParentId: "job-1" });
    expect(data).not.toHaveProperty("approvedSubmissionId");
    expect(data.targets.create).toEqual([{ accountId: "acc-1" }]); // the mirror is not copied
    expect(h.scheduled).toEqual([]);
  });

  it("Path A in a workspace without review (no Marketing member) repeats too: a fresh draft with no pointer of either kind, not queued", async () => {
    h.workspace = { ...h.workspace, _count: { members: 0 } };
    // the parent was published from a publish_ready snapshot: nothing of it is copied to the child
    h.full = parent({ approvalStatus: null, approvedSubmissionId: null, publishingSubmissionId: "pub-1" });
    await spawnNextRepeat("job-1");
    expect(h.created).toHaveLength(1);
    const data = h.created[0]!;
    expect(data).toMatchObject({ status: "draft", approvalStatus: null, requiresApprovedSubmission: true, content: canvasContent, repeatParentId: "job-1" });
    expect(data).not.toHaveProperty("approvedSubmissionId");
    expect(data).not.toHaveProperty("publishingSubmissionId");
    expect(h.scheduled).toEqual([]);
    expect(h.notified).toEqual([]);
  });

  it.each([
    ["its design is missing or archived", () => { h.design = null; }],
    ["the design's creator left the workspace", () => { h.member = null; }],
  ])("Path A stops when %s: nothing is created, and the author is told why", async (_n, arrange) => {
    h.full = parent();
    arrange();
    await spawnNextRepeat("job-1");
    expect(h.created).toEqual([]);
    expect(h.scheduled).toEqual([]);
    expect(h.notified).toEqual([expect.objectContaining({ kind: "repeat_stopped", userId: "u1", postJobId: "job-1", note: expect.stringMatching(/not created/) })]);
  });

  it("Path B is unchanged: queued as pending, the stale Studio link stripped", async () => {
    h.full = parent({ requiresApprovedSubmission: false, approvalStatus: null, approvedSubmissionId: null, content: JSON.stringify({ text: "Hi", canvasTemplateId: "ct1" }) });
    await spawnNextRepeat("job-1");
    expect(h.created[0]).toMatchObject({ status: "pending", approvalStatus: null });
    expect(h.created[0]!.content).not.toContain("canvasTemplateId");
    expect(h.scheduled).toHaveLength(1);
  });

  it("an occurrence that already exists for that date is not created twice", async () => {
    h.full = parent({ requiresApprovedSubmission: false, approvalStatus: null });
    h.child = { id: "already" };
    await spawnNextRepeat("job-1");
    expect(h.created).toEqual([]);
    expect(h.scheduled).toEqual([]);
  });
});

describe("every platform is marked before its adapter is called", () => {
  it("a non-LinkedIn target carries the marker when the platform is asked (and a dry run writes none)", async () => {
    h.targets = [mkTarget("t1", "bluesky")];
    let seen: unknown = "unset";
    h.createPost.mockImplementation(async () => {
      seen = state("t1").postRequestAt;
      return { platformPostId: "ext-1", replyContext: null };
    });
    await runJob(handed());
    expect(seen).toBeInstanceOf(Date);
    expect(state("t1").status).toBe("post_done");

    h.jobs.set("job-2", { id: "job-2", status: "pending" });
    h.targets = [mkTarget("d1", "bluesky", { postJobId: "job-2" })];
    await runJob(handed({ id: "job-2", dryRun: true }));
    expect(h.createPost).toHaveBeenCalledTimes(1); // the dry run called no adapter
    expect(state("d1")).toMatchObject({ status: "post_done", postRequestAt: null });
  });

  it("a marker that cannot be written means the adapter is not called and the target is a safe failure", async () => {
    h.targets = [mkTarget("t1", "bluesky")];
    h.writeThrows = (d) => d.postRequestAt instanceof Date; // the marker write (the claim only clears it)
    await runJob(handed());
    expect(h.createPost).not.toHaveBeenCalled();
    expect(state("t1")).toMatchObject({ status: "post_failed", postRequestAt: null, error: expect.stringMatching(/nothing was published/) });
  });

  it("a non-LinkedIn adapter error stays an ordinary, retryable post_failed even though its marker was written", async () => {
    h.targets = [mkTarget("t1", "bluesky")];
    h.createPost.mockRejectedValue(new Error("socket hang up"));
    await runJob(handed());
    expect(state("t1").status).toBe("post_failed");
    expect(state("t1").postRequestAt).toBeInstanceOf(Date);
    expect(state("t1").error).not.toMatch(/may already have been published/i);
  });

  it("the worker dying mid-call (marker stored, status still posting) settles a non-LinkedIn target as post_unknown", async () => {
    h.targets = [mkTarget("t1", "bluesky", { status: "posting", attempts: 1, postRequestAt: new Date() })];
    await settleInterrupted(prisma as never, { postJobId: "job-1" });
    expect(state("t1").status).toBe("post_unknown");
  });

  it.each(["linkedin", "bluesky"])("%s: a post_done write that throws leaves the marker, so the target is post_unknown (a person reconciles it)", async (platform) => {
    h.targets = [mkTarget("t1", platform)];
    h.createPost.mockImplementation(async (_a: unknown, _c: unknown, hooks?: { beforePublish(): Promise<void> }) => {
      await hooks?.beforePublish();
      return { platformPostId: "ext-lost", replyContext: null };
    });
    h.writeThrows = (d) => d.status === "post_done";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await runJob(handed());
    log.mockRestore();
    expect(state("t1")).toMatchObject({ status: "post_unknown", platformPostId: null, postRequestAt: expect.any(Date), error: expect.stringMatching(/check|may already/i) });
    expect(h.jobs.get("job-1")!.status).toBe("failed");
  });

  it("a post_done write that throws after the platform answered is logged with the post id, sent to Sentry, and leaves the target post_unknown", async () => {
    h.targets = [mkTarget("t1", "bluesky")];
    h.createPost.mockResolvedValue({ platformPostId: "ext-lost", replyContext: null });
    h.writeThrows = (d) => d.status === "post_done";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await runJob(handed());
    log.mockRestore();
    expect(h.sentry).toEqual([expect.objectContaining({ ctx: expect.objectContaining({ extra: expect.objectContaining({ platformPostId: "ext-lost", targetId: "t1" }) }) })]);
    expect(state("t1")).toMatchObject({ status: "post_unknown", platformPostId: null });
    expect(h.jobs.get("job-1")!.status).toBe("failed");
  });
});

describe("settleInterrupted is fenced by the claim", () => {
  it("a stale run (fence 1) does not settle the newer claim (attempts 2) of the same target; the right fence does", async () => {
    h.targets = [mkTarget("t1", "bluesky", { status: "posting", attempts: 2, postRequestAt: new Date() }), mkTarget("t2", "bluesky", { status: "posting", attempts: 1 })];
    await settleInterrupted(prisma as never, { postJobId: "job-1" }, new Map([["t1", 1]]));
    expect(state("t1").status).toBe("posting");
    expect(state("t2").status).toBe("posting"); // not claimed by this run either
    await settleInterrupted(prisma as never, { postJobId: "job-1" }, new Map([["t1", 2], ["t2", 1]]));
    expect(state("t1").status).toBe("post_unknown");
    expect(state("t2").status).toBe("post_failed");
  });

  it("an empty claim set settles nothing", async () => {
    h.targets = [mkTarget("t1", "bluesky", { status: "posting", attempts: 1 })];
    await settleInterrupted(prisma as never, { postJobId: "job-1" }, new Map());
    expect(state("t1").status).toBe("posting");
  });
});