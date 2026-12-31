// T7: the public REST API is a publishing path too. Retargeting or approving a post with an approved Canvas design must refuse an
// incompatible final channel before any content/target write or queue call.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StorageAdapter } from "../lib/storage.js";
import { fakeActivity } from "../lib/fakeActivity.js";

const h = vi.hoisted(() => ({
  approvalRequired: false,
  job: null as null | Record<string, any>,
  accounts: [] as Array<{ id: string; platform: string }>,
  updates: [] as Array<Record<string, any>>,
  created: [] as Array<Record<string, any>>,
  released: [] as string[][],
  locked: [] as string[][],
  missingCanvas: false,
  raced: false,
  /** the targets as the transaction reads them (default: the post's own, all pending) */
  present: null as null | Array<{ id: string; accountId: string; status: string }>,
  sub: null as null | Record<string, any>,
  targetDeletes: vi.fn(async () => ({ count: 1 })),
  targetCreates: vi.fn(async () => ({ count: 1 })),
}));

// who may post to which account is tested in lib/accountAccess.test.ts; here nobody is limited to a group
vi.mock("../lib/accountAccess.js", () => ({ accountsNotAllowed: async () => [], ACCOUNT_NOT_ALLOWED: { error: "not allowed", code: "ACCOUNT_NOT_ALLOWED" } }));
vi.mock("../lib/prisma.js", () => ({
  prisma: {
    account: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => h.accounts.filter((a) => where.id.in.includes(a.id))) },
    postJob: {
      delete: vi.fn(async () => ({})),
      findFirst: vi.fn(async () => h.job),
      update: vi.fn(async (args: { data: Record<string, any> }) => {
        h.updates.push(args);
        return { ...h.job, ...args.data };
      }),
      create: vi.fn(async (args: { data: Record<string, any> }) => {
        h.created.push(args.data);
        return { id: "new", status: args.data.status, scheduledFor: args.data.scheduledFor, targets: [] };
      }),
    },
    postJobTarget: { deleteMany: h.targetDeletes, createMany: h.targetCreates },
    postActivity: fakeActivity.table,
    contentSubmission: { findUnique: vi.fn(async () => h.sub) },
    revisionStudioLink: { findMany: vi.fn(async () => []) },
    // approvePost's transaction: the draft -> pending write (and, for a post in review, the submission it binds)
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
      fn({
        postJob: { update: vi.fn(async (args: { data: Record<string, any> }) => { h.updates.push(args); return { ...h.job, ...args.data }; }) },
        revisionStudioLink: { findMany: vi.fn(async () => []) },
        contentSubmission: { findMany: vi.fn(async () => (h.sub ? [h.sub] : [])), updateMany: vi.fn(async () => ({ count: 1 })) },
        reviewCommentDraft: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      })),
  },
}));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(async () => {}), postJobQueue: { remove: vi.fn(async () => {}) } }));
vi.mock("../lib/auth/withApiKey.js", () => ({
  withApiKey: async (req: { apiKeyUser?: unknown }) => {
    req.apiKeyUser = { id: "u1", workspaceId: "ws-1", role: "admin", approvalRequired: h.approvalRequired, plan: "pro", planStatus: "active" };
  },
  canUseApi: () => true,
}));
vi.mock("../lib/mediaDelete.js", async () => {
  const real = await vi.importActual<typeof import("../lib/mediaDelete.js")>("../lib/mediaDelete.js");
  return {
    ...real,
    withUploads: async (urls: Iterable<string>, prepare: (tx: unknown) => unknown, fn: (db: unknown) => unknown) => {
      h.locked.push([...urls]);
      const tx = {
        $queryRaw: vi.fn(async () => h.missingCanvas ? [] : [
          { url: "/uploads/canvas-designs/s1/p.png", userId: "u1", claimedAt: new Date() },
          { url: "/uploads/old.png", userId: "u1", claimedAt: new Date() },
          { url: "/uploads/new.png", userId: "u1", claimedAt: new Date() },
          ...Array.from({ length: 20 }, (_, i) => ({ url: `/uploads/p${i}.png`, userId: "u1", claimedAt: new Date() })),
        ]),
        upload: { updateMany: vi.fn(async () => ({ count: 1 })) },
        postJobTarget: {
          findMany: vi.fn(async () => h.present ?? (h.job?.targets ?? []).map((t: any) => ({ id: t.id, accountId: t.accountId, status: "pending" }))),
          deleteMany: h.targetDeletes,
          createMany: h.targetCreates,
        },
        postJob: {
          update: vi.fn(async (args: { data: Record<string, any> }) => { h.updates.push(args); return { ...h.job, ...args.data }; }),
          // the PATCH's guarded write (status + approvalStatus as read) and the row it answers with
          updateMany: vi.fn(async (args: { data: Record<string, any> }) => { h.updates.push(args); return { count: h.raced ? 0 : 1 }; }),
          findUniqueOrThrow: vi.fn(async () => ({ ...h.job, ...(h.updates.at(-1) as { data: Record<string, any> } | undefined)?.data })),
        },
      };
      await prepare(tx);
      return fn(tx);
    },
    releaseMedia: vi.fn(async (_storage: unknown, urls: Iterable<string>) => { h.released.push([...urls]); }),
  };
});

import { publicApiRoutes } from "./publicApi.js";
import { schedulePostJob } from "../lib/queue.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(publicApiRoutes, { storage: {} as StorageAdapter });
  await app.ready();
});
afterAll(async () => void (await app.close()));
beforeEach(() => {
  h.approvalRequired = false;
  h.job = null;
  h.accounts = [];
  h.updates = [];
  h.created = [];
  h.released = [];
  h.locked = [];
  h.missingCanvas = false;
  fakeActivity.reset();
  h.raced = false;
  h.present = null;
  h.sub = null;
  h.targetDeletes.mockClear();
  h.targetCreates.mockClear();
  vi.mocked(schedulePostJob).mockClear();
});

const designContent = JSON.stringify({
  text: "Caption",
  mediaUrls: ["/uploads/canvas-designs/s1/p.png"],
  canvasDesigns: [{ submissionId: "s1", mediaUrl: "/uploads/canvas-designs/s1/p.png", bytes: 1200 }],
});
const job = (patch: Record<string, unknown> = {}) => ({
  id: "p1", workspaceId: "ws-1", userId: "u1", status: "pending", approvalStatus: null,
  scheduledFor: new Date("2030-01-01T00:00:00Z"), content: designContent, commentText: null,
  targets: [{ id: "t1", account: { platform: "linkedin" } }],
  ...patch,
});
const future = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

describe("public API T7 compatibility and provenance gates", () => {
  const canvasUrl = "/uploads/canvas-designs/s1/p.png";

  it("create refuses a Canvas-design URL because this writer cannot supply validated metadata", async () => {
    h.accounts = [{ id: "li", platform: "linkedin" }];
    const res = await app.inject({ method: "POST", url: "/api/v1/posts", payload: { content: "Caption", images: [canvasUrl], accountIds: ["li"], draft: true } });
    expect([res.statusCode, res.json().code]).toEqual([400, "DESIGN_METADATA_REQUIRED"]);
    expect(h.created).toHaveLength(0);
  });

  it("PATCH cannot introduce a Canvas-design URL without matching metadata", async () => {
    h.job = job({ content: JSON.stringify({ text: "Caption", mediaUrls: [] }) });
    const res = await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { images: [canvasUrl] } });
    expect([res.statusCode, res.json().code]).toEqual([409, "DESIGN_METADATA_REQUIRED"]);
    expect(h.updates).toHaveLength(0);
  });

  it("replacing pictures releases the removed held files instead of leaving claimed orphans", async () => {
    const oldUrl = "/uploads/old.png";
    const newUrl = "/uploads/new.png";
    h.job = job({ content: JSON.stringify({ text: "Caption", mediaUrls: [oldUrl] }) });
    const res = await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { images: [newUrl] } });
    expect(res.statusCode).toBe(200);
    expect(h.released).toEqual([[oldUrl]]);
  });

  it("PATCH takes up to MAX_POST_FILES (20) images, like POST: 11 and 20 pass, 21 is refused", async () => {
    const urls = (n: number) => Array.from({ length: n }, (_, i) => `/uploads/p${i}.png`);
    h.job = job({ content: JSON.stringify({ text: "Caption", mediaUrls: [] }) });
    for (const n of [11, 20]) {
      const ok = await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { images: urls(n) } });
      expect([n, ok.statusCode]).toEqual([n, 200]);
    }
    h.updates = [];
    const res = await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { images: urls(21) } });
    expect([res.statusCode, res.json().error]).toEqual([400, "images must be an array of at most 20 URLs"]);
    expect(h.updates).toHaveLength(0);
  });

  it("PATCH retargeting to Instagram is refused before content, targets or queue are written", async () => {
    h.job = job();
    h.accounts = [{ id: "ig", platform: "instagram" }];
    const res = await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { accountIds: ["ig"] } });
    expect([res.statusCode, res.json().code]).toEqual([409, "DESIGN_IMAGE_INCOMPATIBLE"]);
    expect(res.json().problems[0]).toMatch(/Instagram.*JPEG/);
    expect(h.updates).toHaveLength(0);
    expect(h.targetDeletes).not.toHaveBeenCalled();
    expect(h.targetCreates).not.toHaveBeenCalled();
    expect(schedulePostJob).not.toHaveBeenCalled();
  });

  it("a text-only PATCH still locks the final Canvas media before writing stale whole content", async () => {
    h.job = job();
    const res = await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { content: "Edited" } });
    expect(res.statusCode).toBe(200);
    expect(h.locked).toEqual([[canvasUrl]]);
  });

  it("a real content or comment PATCH voids the review decision and the approved snapshot; an identical one keeps them", async () => {
    // a Path B post (a Canvas post's change is refused with approval off: see the APPROVAL_DISABLED tests below)
    const held = { approvalStatus: "approved", approvedSubmissionId: "sub-1" };
    h.job = job(held);
    await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { content: "Edited" } });
    expect(h.updates[0]).toMatchObject({ data: { approvalStatus: null, approvedSubmissionId: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null } });
    expect((h.updates[0] as { data: Record<string, unknown> }).data).not.toHaveProperty("requiresApprovedSubmission");
    h.updates = [];
    h.job = job(held);
    await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { commentText: "First comment" } });
    expect(h.updates[0]).toMatchObject({ data: { approvedSubmissionId: null } });
    h.updates = [];
    h.job = job({ ...held, commentText: "same" });
    await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { commentText: "same" } });
    expect((h.updates[0] as { data: Record<string, unknown> } | undefined)?.data ?? {}).not.toHaveProperty("approvedSubmissionId");
  });

  it("a channel change voids the review decision and the approved snapshot; the same channels again keep them", async () => {
    const held = { approvalStatus: "approved", approvedSubmissionId: "sub-1", targets: [{ id: "t1", accountId: "li", account: { platform: "linkedin" } }] };
    h.accounts = [{ id: "li", platform: "linkedin" }, { id: "li2", platform: "linkedin" }];
    h.job = job(held);
    expect((await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { accountIds: ["li", "li2"] } })).statusCode).toBe(200);
    expect(h.updates[0]).toMatchObject({ data: { approvalStatus: null, approvedSubmissionId: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null } });
    h.updates = [];
    h.job = job(held);
    expect((await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { accountIds: ["li2"] } })).statusCode).toBe(200);
    expect(h.updates[0]).toMatchObject({ data: { approvedSubmissionId: null } });
    h.updates = [];
    h.job = job(held);
    expect((await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { accountIds: ["li"] } })).statusCode).toBe(200);
    expect(h.updates[0].data).not.toHaveProperty("approvedSubmissionId");
    expect(h.updates[0].data).not.toHaveProperty("approvalStatus");
  });

  describe("a channel change is a diff in the post's own transaction", () => {
    const one = { id: "t1", accountId: "li", account: { platform: "linkedin" } };
    const patchIds = (accountIds: string[]) => app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { accountIds } });
    beforeEach(() => {
      h.accounts = [{ id: "li", platform: "linkedin" }, { id: "li2", platform: "linkedin" }, { id: "li3", platform: "linkedin" }];
    });

    it("keeps the existing pending target, creates only the added account and deletes only the removed one", async () => {
      h.job = job({ targets: [one, { id: "t2", accountId: "li2", account: { platform: "linkedin" } }] });
      expect((await patchIds(["li", "li3"])).statusCode).toBe(200);
      expect(h.targetDeletes).toHaveBeenCalledWith({ where: { id: { in: ["t2"] } } });
      expect(h.targetCreates).toHaveBeenCalledWith({ data: [{ postJobId: "p1", accountId: "li3" }] });
    });

    it("a target that is not pending refuses the edit with POST_CHANGED and writes no target", async () => {
      h.job = job({ targets: [one] });
      h.present = [{ id: "t1", accountId: "li", status: "post_done" }];
      const res = await patchIds(["li2"]);
      expect([res.statusCode, res.json().code]).toEqual([409, "POST_CHANGED"]);
      expect(h.targetDeletes).not.toHaveBeenCalled();
      expect(h.targetCreates).not.toHaveBeenCalled();
    });

    it("the same accounts again touch no target", async () => {
      h.job = job({ targets: [one] });
      expect((await patchIds(["li"])).statusCode).toBe(200);
      expect(h.targetDeletes).not.toHaveBeenCalled();
      expect(h.targetCreates).not.toHaveBeenCalled();
    });
  });

  describe("approval OFF: a scheduled Canvas post can no longer be approved again", () => {
    const canvasPost = (patch: Record<string, unknown> = {}) =>
      job({ content: JSON.stringify({ text: "Caption", canvasInstanceId: "ci1" }), requiresApprovedSubmission: true, approvalStatus: "approved", approvedSubmissionId: "sub-1", ...patch });
    const validSub = { id: "sub-1", workspaceId: "ws-1", postJobId: "p1", status: "approved", canvasInstanceId: "ci1", artifacts: [], content: { text: "Caption", canvasInstanceId: "ci1" }, commentText: null };
    const patch = (payload: Record<string, unknown>) => app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload });
    const refused = async (res: { statusCode: number; json: () => { code?: string } }) => {
      expect([res.statusCode, res.json().code]).toEqual([409, "APPROVAL_DISABLED"]);
      expect(h.updates).toHaveLength(0);
      expect(h.targetDeletes).not.toHaveBeenCalled();
      expect(schedulePostJob).not.toHaveBeenCalled();
    };

    it("refuses a content, comment or channel change, even for a post that holds a valid approved submission", async () => {
      h.sub = validSub;
      h.accounts = [{ id: "li", platform: "linkedin" }, { id: "li2", platform: "linkedin" }];
      h.job = canvasPost({ targets: [{ id: "t1", accountId: "li", account: { platform: "linkedin" } }] });
      await refused(await patch({ content: "Edited" }));
      await refused(await patch({ commentText: "First comment" }));
      await refused(await patch({ accountIds: ["li", "li2"] }));
    });

    it("a date-only change still reschedules a post that holds its valid approved submission", async () => {
      h.sub = validSub;
      h.job = canvasPost();
      expect((await patch({ scheduledFor: future() })).statusCode).toBe(200);
      expect(schedulePostJob).toHaveBeenCalledWith("p1", expect.any(Date));
    });

    it("a date-only change is refused when the reference is missing, foreign, not approved or for another design", async () => {
      h.job = canvasPost({ approvedSubmissionId: null });
      await refused(await patch({ scheduledFor: future() }));
      for (const bad of [null, { ...validSub, postJobId: "other" }, { ...validSub, status: "pending" }, { ...validSub, canvasInstanceId: "ci2" }]) {
        h.sub = bad;
        h.job = canvasPost();
        await refused(await patch({ scheduledFor: future() }));
      }
    });

    it("a Path B post is edited and rescheduled as before", async () => {
      h.job = job({ content: JSON.stringify({ text: "Caption" }) });
      expect((await patch({ content: "Edited", scheduledFor: future() })).statusCode).toBe(200);
      expect(schedulePostJob).toHaveBeenCalled();
    });
  });

  it("a text-only PATCH returns 409 and writes nothing when the final Canvas Upload row disappeared", async () => {
    h.job = job();
    h.missingCanvas = true;
    const res = await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { content: "Stale" } });
    expect([res.statusCode, res.json().code]).toEqual([409, "MEDIA_UNAVAILABLE"]);
    expect(h.updates).toHaveLength(0);
  });

  it("PATCH content that leaves an Instagram target is refused before the content write", async () => {
    h.job = job({ targets: [{ id: "t1", account: { platform: "instagram" } }] });
    const res = await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { content: "Edited" } });
    expect([res.statusCode, res.json().code]).toEqual([409, "DESIGN_IMAGE_INCOMPATIBLE"]);
    expect(h.updates).toHaveLength(0);
  });

  it("an invalid target change is refused before a simultaneous content edit is written", async () => {
    h.job = job();
    const res = await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { content: "Edited", accountIds: ["missing"] } });
    expect(res.statusCode).toBe(400);
    expect(h.updates).toHaveLength(0);
  });

  it("approve refuses an Instagram draft before updating or queueing it", async () => {
    h.job = job({ status: "draft", designRequest: null, targets: [{ id: "t1", account: { platform: "instagram" } }] });
    const res = await app.inject({ method: "POST", url: "/api/v1/posts/p1/approve", payload: { scheduledFor: future() } });
    expect([res.statusCode, res.json().code]).toEqual([409, "DESIGN_IMAGE_INCOMPATIBLE"]);
    expect(h.updates).toHaveLength(0);
    expect(schedulePostJob).not.toHaveBeenCalled();
  });

  it("PATCH records who edited the caption, from and to; the person is the one behind the key", async () => {
    h.job = job({ content: JSON.stringify({ text: "Caption" }) });
    const res = await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { content: "New caption" } });
    expect(res.statusCode).toBe(200);
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "edited", actorId: "u1", fields: ["text"], changes: { text: { from: "Caption", to: "New caption" } } }]);
  });

  it("PATCH with the same caption records nothing, and a refused PATCH records nothing", async () => {
    h.job = job({ content: JSON.stringify({ text: "Caption" }) });
    await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { content: "Caption" } });
    expect(fakeActivity.rows).toHaveLength(0);
    await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { content: "Edited", accountIds: ["missing"] } });
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("PATCH records a new date and a changed channel too", async () => {
    h.accounts = [{ id: "acc-9", platform: "instagram" }];
    h.job = job({ content: JSON.stringify({ text: "Caption" }) });
    await app.inject({ method: "PATCH", url: "/api/v1/posts/p1", payload: { scheduledFor: future(), accountIds: ["acc-9"] } });
    expect(fakeActivity.rows[0].fields).toEqual(expect.arrayContaining(["scheduledFor", "accounts"]));
  });

  it("approve records \"scheduled\" for a draft nobody sent for review, and \"approved\" for one that was", async () => {
    h.job = job({ status: "draft", designRequest: null });
    await app.inject({ method: "POST", url: "/api/v1/posts/p1/approve", payload: { scheduledFor: future() } });
    expect(fakeActivity.rows).toMatchObject([{ action: "scheduled", actorId: "u1" }]);
    fakeActivity.reset();
    h.approvalRequired = true; // a genuine approval exists only while review is on
    h.job = job({ status: "draft", approvalStatus: "pending", designRequest: null });
    await app.inject({ method: "POST", url: "/api/v1/posts/p1/approve", payload: { scheduledFor: future() } });
    expect(fakeActivity.rows).toMatchObject([{ action: "approved", actorId: "u1" }]);
    // approval off: a stale pending state is nobody's approval, so the activity says "scheduled"
    fakeActivity.reset();
    h.approvalRequired = false;
    h.job = job({ status: "draft", approvalStatus: "pending", designRequest: null });
    await app.inject({ method: "POST", url: "/api/v1/posts/p1/approve", payload: { scheduledFor: future() } });
    expect(fakeActivity.rows).toMatchObject([{ action: "scheduled", actorId: "u1" }]);
  });

  it("DELETE records who deleted the post, after it is gone; a refused delete records nothing", async () => {
    h.job = job({ status: "pending" });
    await app.inject({ method: "DELETE", url: "/api/v1/posts/p1" });
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "deleted", actorId: "u1" }]);
    fakeActivity.reset();
    h.job = job({ status: "done" }); // a published post cannot be deleted
    expect((await app.inject({ method: "DELETE", url: "/api/v1/posts/p1" })).statusCode).toBe(400);
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("a refused approve records nothing", async () => {
    h.job = job({ status: "draft", designRequest: null, targets: [{ id: "t1", account: { platform: "instagram" } }] });
    await app.inject({ method: "POST", url: "/api/v1/posts/p1/approve", payload: { scheduledFor: future() } });
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("approve still schedules a compatible draft", async () => {
    h.job = job({ status: "draft", designRequest: null });
    const res = await app.inject({ method: "POST", url: "/api/v1/posts/p1/approve", payload: { scheduledFor: future() } });
    expect(res.statusCode).toBe(200);
    expect(h.updates).toHaveLength(1);
    expect(schedulePostJob).toHaveBeenCalledWith("p1", expect.any(Date));
  });

  it("approve shares the canonical rules: with approval off a Canvas draft is 409 CANVAS_SNAPSHOT_REQUIRED (no Studio files here, no client id is read), nothing written or queued", async () => {
    h.job = job({ status: "draft", designRequest: null, requiresApprovedSubmission: true, approvedSubmissionId: null, content: JSON.stringify({ text: "Caption", canvasInstanceId: "ci1" }) });
    const res = await app.inject({ method: "POST", url: "/api/v1/posts/p1/approve", payload: { scheduledFor: future(), approvedSubmissionId: "sub-evil", publishingSubmissionId: "sub-evil", instanceVersion: 1, artifacts: [{ platform: "linkedin" }] } });
    expect([res.statusCode, res.json().code]).toEqual([409, "CANVAS_SNAPSHOT_REQUIRED"]);
    expect(h.updates).toHaveLength(0);
    expect(schedulePostJob).not.toHaveBeenCalled();
  });

  it("a queue that fails after the commit answers 200 with queued:false", async () => {
    h.job = job({ status: "draft", designRequest: null });
    vi.mocked(schedulePostJob).mockRejectedValueOnce(new Error("redis down"));
    const res = await app.inject({ method: "POST", url: "/api/v1/posts/p1/approve", payload: { scheduledFor: future() } });
    expect([res.statusCode, res.json().queued]).toEqual([200, false]);
    expect(h.updates).toHaveLength(1);
  });
});
