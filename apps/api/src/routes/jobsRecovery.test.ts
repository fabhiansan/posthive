// Phase 3 recovery routes: retry-failed (only failed targets, never a post_unknown one, nothing else touched) and the reconcile
// route a person uses to settle a channel whose outcome is unknown (audit row, permissions, isolation, refusals, next repeat).
// Prisma is a small stateful fake; no platform is ever called.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Target = { id: string; accountId: string; postJobId: string; status: string; error: string | null; platformPostId: string | null; postRequestAt: Date | null; account: { platform: string } };
type Job = { id: string; workspaceId: string; userId: string; status: string; content: string; dryRun: boolean; approvedSubmissionId: string | null; requiresApprovedSubmission: boolean; scheduledFor: Date | null; commentText: string | null; targets: Target[] };

const h = vi.hoisted(() => ({
  role: "member" as string,
  approval: false,
  user: "rina",
  workspace: "ws-1",
  job: null as any,
  scheduled: [] as unknown[],
  removed: [] as unknown[],
  audit: [] as any[],
  repeats: [] as string[],
  queueDown: false,
  jobWrites: [] as any[],
  targetWrites: [] as any[],
  snapshot: null as null | { commentText: string | null },
  /** how many reconcile pre-reads must arrive before any of them continues (two requests that both saw the post failed) */
  barrier: 0,
  waiting: [] as Array<() => void>,
  chain: Promise.resolve() as Promise<unknown>,
}));

vi.mock("../lib/prisma.js", () => {
  const job = () => h.job as Job;
  const tx = {
    $queryRaw: async () => [{ status: job().status }],
    postJob: {
      updateMany: vi.fn(async (a: { where: { id: string; workspaceId: string; status: string }; data: Record<string, unknown> }) => {
        h.jobWrites.push(a.data);
        if (job().id !== a.where.id || job().workspaceId !== a.where.workspaceId || job().status !== a.where.status) return { count: 0 };
        Object.assign(job(), a.data);
        return { count: 1 };
      }),
    },
    postJobTarget: {
      updateMany: vi.fn(async (a: { where: { id?: string; postJobId: string; status: string }; data: Record<string, unknown> }) => {
        h.targetWrites.push(a.data);
        const hit = job().targets.filter((t) => t.postJobId === a.where.postJobId && t.status === a.where.status && (!a.where.id || t.id === a.where.id));
        hit.forEach((t) => Object.assign(t, a.data));
        return { count: hit.length };
      }),
      count: vi.fn(async (a: { where: { status: string | { in?: string[]; notIn?: string[] } } }) => {
        const s = a.where.status;
        return job().targets.filter((t) => (typeof s === "string" ? t.status === s : s.notIn ? !s.notIn.includes(t.status) : s.in!.includes(t.status))).length;
      }),
    },
    publishReconciliation: { create: vi.fn(async (a: { data: unknown }) => void h.audit.push(a.data)) },
  };
  return {
    prisma: {
      postJob: {
        findFirst: vi.fn(async (a: { where: { id: string; workspaceId: string }; select?: { targets?: { where: { id: string } } } }) => {
          if (!h.job || job().id !== a.where.id || job().workspaceId !== a.where.workspaceId) return null;
          const only = a.select?.targets?.where.id;
          const snap = { ...job(), targets: (only ? job().targets.filter((t) => t.id === only) : job().targets).map((t) => ({ ...t })) }; // a snapshot, as a real read is
          if (h.barrier > 0) {
            await new Promise<void>((go) => {
              h.waiting.push(go);
              if (h.waiting.length >= h.barrier) h.waiting.splice(0).forEach((f) => f());
            });
          }
          return snap;
        }),
      },
      contentSubmission: { findUnique: vi.fn(async () => h.snapshot) },
      // one transaction at a time, as the row lock (FOR UPDATE) makes two reconciliations of one post
      $transaction: (fn: (t: typeof tx) => unknown) => {
        const run = h.chain.then(() => fn(tx));
        h.chain = run.then(() => {}, () => {});
        return run;
      },
    },
  };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: h.user }),
    getWorkspaceId: () => h.workspace,
    getWorkspaceRole: async () => h.role,
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approval }),
  };
});
vi.mock("../lib/queue.js", () => ({
  schedulePostJob: vi.fn(async (...a: unknown[]) => {
    if (h.queueDown) throw new Error("redis down");
    h.scheduled.push(a);
  }),
  postJobQueue: { remove: vi.fn(async (id: string) => void h.removed.push(id)) },
}));
vi.mock("../runner/jobRunner.js", () => ({ spawnNextRepeat: vi.fn(async (id: string) => void h.repeats.push(id)) }));
vi.mock("../lib/notifications.js", async () => {
  const real = await vi.importActual<typeof import("../lib/notifications.js")>("../lib/notifications.js");
  return { ...real, notify: vi.fn(async () => {}), notifyAdmins: vi.fn(async () => {}) };
});
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));
vi.mock("../lib/templates.js", () => ({ withoutTemplateMedia: async (urls: string[]) => urls }));
vi.mock("../lib/auth/index.js", () => ({ authProvider: {} }));
vi.mock("../adapters/index.js", () => ({ adapters: [] }));

import { jobRoutes } from "./jobs.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(jobRoutes, { storage: { upload: vi.fn(), delete: vi.fn(async () => {}), list: vi.fn(), isLocal: () => true } } as never);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

const target = (id: string, status: string, patch: Partial<Target> = {}): Target => ({
  id, accountId: "acc-1", postJobId: "p1", status, error: status === "post_failed" || status === "post_unknown" ? "stored reason" : null, platformPostId: status === "post_done" ? "ext-1" : null,
  postRequestAt: status === "post_unknown" ? new Date() : null, account: { platform: "linkedin" }, ...patch,
});
const makeJob = (targets: Target[], patch: Partial<Job> = {}): Job => ({
  id: "p1", workspaceId: "ws-1", userId: "rina", status: "failed", dryRun: false, approvedSubmissionId: null, requiresApprovedSubmission: false, scheduledFor: new Date(), commentText: null,
  content: JSON.stringify({ title: "T", text: "Caption" }), targets, ...patch,
});

const retry = () => app.inject({ method: "POST", url: "/jobs/p1/retry-failed" });
const reconcile = (body: unknown, tid = "t1") => app.inject({ method: "POST", url: `/jobs/p1/targets/${tid}/reconcile`, payload: body as object });
const URN = "urn:li:share:7001";

beforeEach(() => {
  Object.assign(h, { role: "member", approval: false, user: "rina", workspace: "ws-1", queueDown: false, scheduled: [], removed: [], audit: [], repeats: [], jobWrites: [], targetWrites: [], snapshot: null, barrier: 0, waiting: [], chain: Promise.resolve() });
  h.job = makeJob([target("t1", "post_unknown"), target("t2", "post_done")]);
});

describe("POST /jobs/:id/retry-failed", () => {
  it("retries only the failed targets: a successful one is untouched, attempts is never reset, and the post is queued once", async () => {
    h.job = makeJob([target("a", "post_failed"), target("b", "post_done"), target("c", "comment_done")]);
    const res = await retry();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ retrying: 1 });
    expect(h.job.targets.map((t: Target) => t.status)).toEqual(["pending", "post_done", "comment_done"]);
    expect(h.job.targets[1].platformPostId).toBe("ext-1");
    expect(h.targetWrites[0]).toEqual({ status: "pending", error: null, postRequestAt: null }); // no `attempts`, no post id
    expect(h.job.status).toBe("pending");
    expect(h.scheduled).toHaveLength(1);
  });

  it("a post with ONLY post_unknown channels is refused with 409 OUTCOME_UNKNOWN that points to the check card; nothing is written or queued", async () => {
    h.job = makeJob([target("u", "post_unknown"), target("d", "post_done")]);
    const res = await retry();
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("OUTCOME_UNKNOWN");
    expect(res.json().error).toMatch(/check card/);
    expect(h.jobWrites).toEqual([]);
    expect(h.targetWrites).toEqual([]);
    expect(h.scheduled).toEqual([]);
  });

  it("failed + unknown: only the failed channel is retried, the unknown one is left alone, and the post is queued", async () => {
    h.job = makeJob([target("a", "post_failed"), target("u", "post_unknown"), target("d", "post_done")]);
    const res = await retry();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ retrying: 1 });
    expect(h.job.targets.map((t: Target) => t.status)).toEqual(["pending", "post_unknown", "post_done"]);
    expect(h.job.targets[1]).toMatchObject({ error: "stored reason", postRequestAt: expect.any(Date) }); // untouched: the check card still has its facts
    expect(h.job.status).toBe("pending");
    expect(h.scheduled).toHaveLength(1);
  });

  it("a post with no failed and no unknown channel is a plain 400", async () => {
    h.job = makeJob([target("d", "post_done")]);
    expect((await retry()).statusCode).toBe(400);
    expect(h.jobWrites).toEqual([]);
  });

  it("a post that is not failed any more (the request lost the race) is refused and writes no target", async () => {
    h.job = makeJob([target("a", "post_failed")], { status: "running" });
    const busy = await retry();
    expect(busy.statusCode).toBe(409);
    expect(busy.json().code).toBe("POST_BUSY");
    // the pre-read sees "failed" but the guarded move does not: someone else finalises between the two
    h.job.status = "failed";
    h.jobWrites.length = 0;
    const real = h.job;
    const origFind = (await import("../lib/prisma.js")).prisma.postJob.findFirst as any;
    origFind.mockImplementationOnce(async () => {
      const copy = { ...real, targets: real.targets };
      real.status = "done"; // finalised by someone else between the read and the write
      return copy;
    });
    const res = await retry();
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("POST_BUSY");
    expect(h.targetWrites).toEqual([]);
    expect(h.scheduled).toEqual([]);
  });

  it("a queue that is down after the commit still answers 200: the stuck-job cron queues the pending post", async () => {
    h.job = makeJob([target("a", "post_failed")]);
    h.queueDown = true;
    const res = await retry();
    expect(res.statusCode).toBe(200);
    expect(h.job.status).toBe("pending");
  });

  it("a Canvas post without its approved submission is refused before anything is written", async () => {
    h.job = makeJob([target("a", "post_failed")], { requiresApprovedSubmission: true });
    const res = await retry();
    expect(res.statusCode).toBe(409);
    expect(h.jobWrites).toEqual([]);
  });
});

describe("POST /jobs/:id/targets/:targetId/reconcile", () => {
  it("published: records the post's id (LinkedIn keeps only the urn), settles the channel, finishes the post, audits it and spawns the next repeat once", async () => {
    h.job = makeJob([target("t1", "post_unknown"), target("t2", "comment_done")]);
    const res = await reconcile({ action: "published", externalId: `https://www.linkedin.com/feed/update/${URN}/` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "done", target: { id: "t1", status: "comment_done" } });
    expect(h.job.targets[0]).toMatchObject({ status: "comment_done", platformPostId: URN, error: null });
    expect(h.audit).toEqual([{ workspaceId: "ws-1", postJobId: "p1", targetId: "t1", platform: "linkedin", action: "published", externalId: URN, previousError: "stored reason", byUserId: "rina" }]);
    expect(h.repeats).toEqual(["p1"]);
    expect(h.scheduled).toEqual([]);
  });

  it("published: the channel gets its publish time (analytics counts the post in that month); not published: it gets none", async () => {
    h.job = makeJob([target("t1", "post_unknown")]);
    const before = Date.now();
    await reconcile({ action: "published", externalId: URN });
    expect(h.job.targets[0].publishedAt).toBeInstanceOf(Date);
    expect(h.job.targets[0].publishedAt.getTime()).toBeGreaterThanOrEqual(before);
    h.job = makeJob([target("t1", "post_unknown")]);
    expect((await reconcile({ action: "not_published", confirmDuplicateRisk: true })).statusCode).toBe(200);
    expect(h.job.targets[0].publishedAt).toBeUndefined();
  });

  it("published while another channel is still failed: the post stays failed and no repeat is spawned", async () => {
    h.job = makeJob([target("t1", "post_unknown"), target("t2", "post_failed")]);
    const res = await reconcile({ action: "published", externalId: URN });
    expect(res.json().status).toBe("failed");
    expect(h.repeats).toEqual([]);
  });

  it("published on a dry-run post does not spawn a repeat", async () => {
    h.job = makeJob([target("t1", "post_unknown")], { dryRun: true });
    expect((await reconcile({ action: "published", externalId: URN })).json().status).toBe("done");
    expect(h.repeats).toEqual([]);
  });

  it.each([
    ["a share link", "https://www.linkedin.com/posts/rina-x_launch-activity-7123456789012345678-AbCd?utm_source=share", "urn:li:activity:7123456789012345678"],
    ["a ugcPost share link", "https://www.linkedin.com/posts/rina-x_launch-ugcPost-7123456789012345678-AbCd", "urn:li:ugcPost:7123456789012345678"],
    ["a URL-encoded urn address", "https://www.linkedin.com/feed/update/urn%3Ali%3AugcPost%3A7001/", "urn:li:ugcPost:7001"],
    ["an activity urn", "urn:li:activity:7002", "urn:li:activity:7002"],
  ])("LinkedIn: %s is turned into the urn that is stored", async (_n, pasted, urn) => {
    const res = await reconcile({ action: "published", externalId: pasted });
    expect(res.statusCode).toBe(200);
    expect(h.job.targets[0].platformPostId).toBe(urn);
    expect(h.audit[0].externalId).toBe(urn);
  });

  it("another platform: the id is stored as typed (trimmed); an empty, overlong or control-character one is 400 and writes nothing", async () => {
    h.job = makeJob([target("t1", "post_unknown", { account: { platform: "bluesky" } })]);
    expect((await reconcile({ action: "published", externalId: "  at://did:plc:x/app.bsky.feed.post/3k  " })).statusCode).toBe(200);
    expect(h.job.targets[0].platformPostId).toBe("at://did:plc:x/app.bsky.feed.post/3k");
    for (const bad of ["x".repeat(201), "line\nbreak", "tab\there", "   "]) {
      h.job = makeJob([target("t1", "post_unknown", { account: { platform: "bluesky" } })]);
      const res = await reconcile({ action: "published", externalId: bad });
      expect(res.statusCode).toBe(400);
      expect(h.job.targets[0].status).toBe("post_unknown");
    }
  });

  it("a LinkedIn answer that holds no urn is 400 INVALID_EXTERNAL_ID and writes nothing", async () => {
    const res = await reconcile({ action: "published", externalId: "https://linkedin.com/feed/something" });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("INVALID_EXTERNAL_ID");
    expect(h.audit).toEqual([]);
    expect(h.job.targets[0].status).toBe("post_unknown");
  });

  it("not_published needs the explicit confirmation of the duplicate risk, else 400 INVALID_REQUEST", async () => {
    for (const body of [{ action: "not_published" }, { action: "not_published", confirmDuplicateRisk: false }, { action: "nope" }, {}]) {
      const res = await reconcile(body);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe("INVALID_REQUEST");
    }
    expect(h.audit).toEqual([]);
    expect(h.job.targets[0].status).toBe("post_unknown");
  });

  it("not_published: the channel goes back to pending (attempts untouched), the post is queued again, the audit row has no id, no repeat", async () => {
    const res = await reconcile({ action: "not_published", confirmDuplicateRisk: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "pending", target: { id: "t1", status: "pending" } });
    expect(h.job.targets[0]).toMatchObject({ status: "pending", error: null, postRequestAt: null });
    expect(h.targetWrites[0]).not.toHaveProperty("attempts");
    expect(h.job.targets[1].status).toBe("post_done");
    expect(h.audit).toEqual([expect.objectContaining({ action: "not_published", externalId: null, previousError: "stored reason" })]);
    expect(h.scheduled).toHaveLength(1);
    expect(h.repeats).toEqual([]);
  });

  it("not_published with the queue down still answers 200 (the cron queues the pending post)", async () => {
    h.queueDown = true;
    expect((await reconcile({ action: "not_published", confirmDuplicateRisk: true })).statusCode).toBe(200);
    expect(h.job.status).toBe("pending");
  });

  it("not_published of a Canvas post without a valid approved submission is refused, nothing written", async () => {
    h.job = makeJob([target("t1", "post_unknown")], { requiresApprovedSubmission: true });
    const res = await reconcile({ action: "not_published", confirmDuplicateRisk: true });
    expect(res.statusCode).toBe(409);
    expect(h.audit).toEqual([]);
    expect(h.job.targets[0].status).toBe("post_unknown");
  });

  it("refuses while the job is busy (running or queued) with POST_BUSY, writing nothing", async () => {
    for (const status of ["running", "pending", "done"]) {
      h.job = makeJob([target("t1", "post_unknown")], { status });
      const res = await reconcile({ action: "published", externalId: URN });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("POST_BUSY");
    }
    expect(h.audit).toEqual([]);
  });

  it("a channel that is no longer post_unknown (settled by someone else) is 409 TARGET_CHANGED and writes no audit", async () => {
    h.job = makeJob([target("t1", "comment_done"), target("t2", "post_unknown")]);
    const res = await reconcile({ action: "published", externalId: URN });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("TARGET_CHANGED");
    expect(h.audit).toEqual([]);
  });

  it("a target that is not this post's, and another workspace's post, are 404", async () => {
    expect((await reconcile({ action: "published", externalId: URN }, "nope")).statusCode).toBe(404);
    h.workspace = "ws-2";
    expect((await reconcile({ action: "published", externalId: URN })).statusCode).toBe(404);
  });

  it("permissions (legacy basics): the design team is 403; Marketing settles only its own post; an admin settles any", async () => {
    h.role = "designer";
    expect((await reconcile({ action: "published", externalId: URN })).statusCode).toBe(403);
    h.role = "member";
    h.user = "someone-else";
    expect((await reconcile({ action: "published", externalId: URN })).statusCode).toBe(404);
    h.role = "admin";
    expect((await reconcile({ action: "published", externalId: URN })).statusCode).toBe(200);
    expect(h.audit).toHaveLength(1);
    expect(h.audit[0].byUserId).toBe("someone-else");
  });
});

describe("reconcile permissions per action (published = any content role; not_published = the retry route's rule)", () => {
  const PUBLISHED = { action: "published", externalId: URN };
  const NOT_PUBLISHED = { action: "not_published", confirmDuplicateRisk: true };
  const who = (role: string, user: string, approval: boolean) => Object.assign(h, { role, user, approval });
  const retryStatus = async () => { h.job = makeJob([target("a", "post_failed")]); return (await retry()).statusCode; };
  const fresh = () => { h.job = makeJob([target("t1", "post_unknown")]); h.audit.length = 0; };

  // [role, user, approval, published, not_published]; the post is rina's. 200 = done, 403 = role refused, 404 = not their post
  it.each([
    ["owner", "boss", false, 200, 200],
    ["admin", "boss", false, 200, 200],
    ["owner", "boss", true, 200, 403], // approval on: the approvers only review, so they cannot send again; they can still record what the platform shows
    ["admin", "boss", true, 200, 403],
    ["member", "rina", false, 200, 200],
    ["member", "rina", true, 200, 200],
    ["member", "someone-else", false, 404, 404],
    ["member", "someone-else", true, 404, 404],
    ["designer", "dee", false, 403, 403],
    ["designer", "dee", true, 403, 403],
  ])("%s (%s) approval=%s: published -> %i, not_published -> %i", async (role, user, approval, published, notPublished) => {
    who(role as string, user as string, approval as boolean);
    fresh();
    expect((await reconcile(PUBLISHED)).statusCode).toBe(published);
    fresh();
    expect((await reconcile(NOT_PUBLISHED)).statusCode).toBe(notPublished);
    if (published !== 200) expect(h.audit).toEqual([]);
  });

  it("not_published agrees with retry-failed for every role (the same condition, not a copy that can drift)", async () => {
    for (const [role, approval] of [["owner", false], ["owner", true], ["admin", true], ["member", false], ["designer", false]] as const) {
      who(role, "rina", approval);
      const retried = (await retryStatus()) === 200;
      fresh();
      expect((await reconcile(NOT_PUBLISHED)).statusCode === 200).toBe(retried);
    }
  });
});

describe("reconcile replay and concurrency: one winner, one audit row, one queue/repeat", () => {
  const PUBLISHED = { action: "published", externalId: URN };
  const NOT_PUBLISHED = { action: "not_published", confirmDuplicateRisk: true };

  it("published twice: the first is 200, the second 409 POST_BUSY (the post is done); one audit row and one repeat", async () => {
    h.job = makeJob([target("t1", "post_unknown"), target("t2", "post_done")]);
    expect((await reconcile(PUBLISHED)).statusCode).toBe(200);
    const again = await reconcile(PUBLISHED);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe("POST_BUSY");
    expect(h.audit).toHaveLength(1);
    expect(h.repeats).toEqual(["p1"]);
  });

  it("published twice while another channel keeps the post failed: the second is 409 TARGET_CHANGED; one audit row and no repeat", async () => {
    h.job = makeJob([target("t1", "post_unknown"), target("t2", "post_failed")]);
    expect((await reconcile(PUBLISHED)).statusCode).toBe(200);
    const again = await reconcile(PUBLISHED);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe("TARGET_CHANGED");
    expect(h.audit).toHaveLength(1);
    expect(h.repeats).toEqual([]);
  });

  it("not_published twice: the second is 409 POST_BUSY (the post is queued again); one audit row, one queue entry, no repeat", async () => {
    expect((await reconcile(NOT_PUBLISHED)).statusCode).toBe(200);
    const again = await reconcile(NOT_PUBLISHED);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe("POST_BUSY");
    expect(h.audit).toHaveLength(1);
    expect(h.scheduled).toHaveLength(1);
    expect(h.repeats).toEqual([]);
  });

  it("two published requests that both read the post as failed at once: exactly one wins, one audit row, one repeat", async () => {
    h.barrier = 2; // both pre-reads are done before either transaction starts
    const [a, b] = await Promise.all([reconcile(PUBLISHED), reconcile(PUBLISHED)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.statusCode === 409)!.json().code).toBe("POST_BUSY");
    expect(h.audit).toHaveLength(1);
    expect(h.repeats).toEqual(["p1"]);
  });

  it("two not_published requests at once: exactly one wins, one audit row, the post is queued once", async () => {
    h.barrier = 2;
    const [a, b] = await Promise.all([reconcile(NOT_PUBLISHED), reconcile(NOT_PUBLISHED)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect(h.audit).toHaveLength(1);
    expect(h.scheduled).toHaveLength(1);
  });

  it("a published and a not_published request at once: one wins and the other changes nothing", async () => {
    h.barrier = 2;
    const [a, b] = await Promise.all([reconcile(PUBLISHED), reconcile(NOT_PUBLISHED)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect(h.audit).toHaveLength(1);
    expect(h.scheduled.length + h.repeats.length).toBe(1);
  });
});

describe("reconcile published: a first comment the post owed is never claimed as added", () => {
  const on = (platform: string, patch: Partial<Job> = {}) => (h.job = makeJob([target("t1", "post_unknown", { account: { platform } })], patch));
  const published = () => reconcile({ action: "published", externalId: URN }); // a urn is a fine id on every platform

  it("a platform with comments and a first comment: comment_failed with what to do, the post stays failed, no repeat", async () => {
    on("bluesky", { commentText: "First comment" });
    const res = await published();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "failed", target: { id: "t1", status: "comment_failed" } });
    expect(h.job.targets[0]).toMatchObject({ status: "comment_failed", platformPostId: URN });
    expect(h.job.targets[0].error).toMatch(/first comment was not added.*Add the comment on the platform itself/);
    expect(h.job.status).toBe("failed");
    expect(h.repeats).toEqual([]);
    expect(h.audit).toHaveLength(1);
  });

  it("the account's own comment counts, and an own empty one clears it", async () => {
    on("bluesky", { content: JSON.stringify({ perAccount: { "acc-1": { commentText: "Only here" } } }) });
    expect((await published()).json().target.status).toBe("comment_failed");
    on("bluesky", { commentText: "Everywhere", content: JSON.stringify({ perAccount: { "acc-1": { commentText: "  " } } }) });
    expect((await published()).json().target.status).toBe("comment_done");
  });

  it("a Canvas post uses its approved snapshot's comment, not the live one", async () => {
    h.snapshot = { commentText: "From the snapshot" };
    on("bluesky", { approvedSubmissionId: "sub-1", commentText: null });
    expect((await published()).json().target.status).toBe("comment_failed");
    h.snapshot = { commentText: null };
    on("bluesky", { approvedSubmissionId: "sub-1", commentText: "live comment" });
    expect((await published()).json().target.status).toBe("comment_done");
  });

  it.each([
    ["linkedin has no comment API", "linkedin", { commentText: "c" }],
    ["telegram has none", "telegram", { commentText: "c" }],
    ["a private YouTube video takes none", "youtube", { commentText: "c", content: JSON.stringify({ youtubeVisibility: "private" }) }],
    ["no comment was set", "bluesky", { commentText: null }],
    ["a blank comment", "bluesky", { commentText: "   " }],
  ])("comment_done as before when %s", async (_n, platform, patch) => {
    on(platform, patch as Partial<Job>);
    const res = await published();
    expect(res.json()).toEqual({ status: "done", target: { id: "t1", status: "comment_done" } });
    expect(h.repeats).toEqual(["p1"]);
  });
});
