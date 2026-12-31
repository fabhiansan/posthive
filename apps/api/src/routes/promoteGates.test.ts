// Every way of promoting a draft to a scheduled post stops while the design is with the designer, and when there is no account
// to post to: the web page's schedule (jobsDesignRequest.test.ts), the public REST API's approve and the MCP approve_draft.
// Duplicating a post through the API must not copy its Studio design link either.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StorageAdapter } from "../lib/storage.js";

const h = vi.hoisted(() => ({
  job: null as null | Record<string, unknown>,
  updates: [] as unknown[],
  created: [] as Array<{ data: Record<string, unknown> }>,
  queued: [] as unknown[],
  notified: [] as unknown[],
  barred: false,
  approvalRequired: false,
  role: "admin",
  enforced: 0,
  txs: 0,
  /** the format of the workspace template the post links to; undefined = no such template */
  templateFormat: undefined as string | null | undefined,
  /** the templates as the TRANSACTION reads them (null = same as above) and the post content the guarded write holds (null = the stored one) */
  txTemplates: null as null | Array<{ id: string; format: string | null }>,
  txContent: null as null | string,
}));
vi.mock("../lib/accountAccess.js", () => ({ accountsNotAllowed: async (_u: string, _w: string, ids: string[]) => (h.barred ? ids : []), ACCOUNT_NOT_ALLOWED: { error: "not allowed", code: "ACCOUNT_NOT_ALLOWED" } }));

vi.mock("../lib/prisma.js", () => ({
  prisma: {
    postJob: {
      findUnique: vi.fn(async () => h.job),
      findFirst: vi.fn(async () => h.job),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        h.created.push(args);
        return { id: "new", status: "draft", scheduledFor: null, targets: [] };
      }),
      update: vi.fn(async (args: { data: Record<string, unknown> }) => {
        h.updates.push(args);
        return { id: "p1", status: "pending", scheduledFor: new Date("2030-01-01T00:00:00Z") };
      }),
    },
    contentSubmission: { findUnique: vi.fn(async () => null) },
    template: { findMany: vi.fn(async () => (h.templateFormat === undefined ? [] : [{ id: "ckbbbbbbbbbbbbbbbbbbbbbbb", format: h.templateFormat }])) },
    // approvePost's transaction: the draft -> pending write (and the submission a post in review binds, none here)
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => {
      h.txs++;
      return fn({
        postJob: { update: vi.fn(async (args: { data: Record<string, unknown> }) => { h.updates.push(args); return { id: "p1", status: "pending", scheduledFor: new Date("2030-01-01T00:00:00Z"), content: h.txContent ?? (h.job as { content?: string } | null)?.content }; }) },
        template: { findMany: vi.fn(async () => h.txTemplates ?? (h.templateFormat === undefined ? [] : [{ id: "ckbbbbbbbbbbbbbbbbbbbbbbb", format: h.templateFormat }])) },
        contentSubmission: { findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 1 })) },
        reviewCommentDraft: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      });
    }),
  },
}));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => { h.enforced++; return null; } }));
vi.mock("../lib/queue.js", () => ({
  schedulePostJob: vi.fn(async (...a: unknown[]) => { h.queued.push(a); }),
  postJobQueue: {},
}));
vi.mock("../lib/notifications.js", () => ({ notify: vi.fn(async (rows: unknown[]) => void h.notified.push(...rows)) }));
vi.mock("../lib/auth/withApiKey.js", () => ({
  withApiKey: async (req: { apiKeyUser?: unknown }) => {
    req.apiKeyUser = { id: "admin-1", workspaceId: "ws-1", role: h.role, approvalRequired: h.approvalRequired, plan: "pro", planStatus: "active" };
  },
  canUseApi: () => true,
}));

import { publicApiRoutes } from "./publicApi.js";
import { handleTool } from "./mcp.js";
import { schedulePostJob } from "../lib/queue.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(publicApiRoutes, { storage: {} as StorageAdapter });
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

const CONTENT = { title: "T", text: "Caption", canvasInstanceId: "ckaaaaaaaaaaaaaaaaaaaaaaa", canvasTemplateId: "ckbbbbbbbbbbbbbbbbbbbbbbb" };
const PLAIN = { title: "T", text: "Caption" };
const draft = (patch: Record<string, unknown> = {}) => ({
  id: "p1", workspaceId: "ws-1", userId: "admin-1", status: "draft", approvalStatus: null, content: JSON.stringify(PLAIN), commentText: null,
  scheduledFor: new Date("2030-01-01T00:00:00Z"), designRequest: null, targets: [{ id: "t1", accountId: "acc-1", account: { platform: "linkedin" } }], ...patch,
});

beforeEach(() => {
  h.job = null;
  h.updates = [];
  h.created = [];
  h.queued = [];
  h.notified = [];
  h.approvalRequired = false;
  h.role = "admin";
  h.enforced = 0;
  h.txs = 0;
  h.templateFormat = undefined;
  h.txTemplates = null;
  h.txContent = null;
  vi.mocked(schedulePostJob).mockClear();
});

const FUTURE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
const restApprove = () => app.inject({ method: "POST", url: "/api/v1/posts/p1/approve", payload: { scheduledFor: FUTURE } });
const mcpApprove = () => handleTool("approve_draft", { post_id: "p1", scheduled_time: FUTURE }, "admin-1", "ws-1", { role: h.role, approvalRequired: h.approvalRequired });

describe("approving a post in review answers the person who sent it (REST and MCP)", () => {
  const inReview = () => draft({ approvalStatus: "pending", submittedById: "marketing-1" });

  it("tells the sender, and tells nobody when a plain draft is scheduled", async () => {
    h.approvalRequired = true; // a genuine approval exists only while review is on
    h.job = inReview();
    expect((await restApprove()).statusCode).toBe(200);
    await mcpApprove();
    expect(h.notified).toEqual([
      { workspaceId: "ws-1", userId: "marketing-1", kind: "post_approved", postJobId: "p1", actorId: "admin-1" },
      { workspaceId: "ws-1", userId: "marketing-1", kind: "post_approved", postJobId: "p1", actorId: "admin-1" },
    ]);
    h.notified = [];
    h.job = draft();
    await restApprove();
    expect(h.notified).toEqual([]);
  });
});

describe("REST approve and MCP approve_draft", () => {
  it("schedule a plain draft that has an account", async () => {
    h.job = draft();
    expect((await restApprove()).statusCode).toBe(200);
    await expect(mcpApprove()).resolves.toBeTruthy();
    expect(h.updates).toHaveLength(2);
    expect(h.queued).toHaveLength(2);
  });

  it("refuse a draft whose design is with the designer: 409 IN_DESIGN over REST, the same words over MCP, nothing queued", async () => {
    h.job = draft({ designRequest: { status: "sent" } });
    const res = await restApprove();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "IN_DESIGN" });
    await expect(mcpApprove()).rejects.toThrow(/design request is with the designer/);
    expect(h.updates).toHaveLength(0);
    expect(h.queued).toHaveLength(0);
    expect(h.txs).toBe(0);
    expect(h.enforced).toBe(0);
  });

  describe("a Content Format that contradicts the linked template's format", () => {
    const linked = (format: string) => draft({ content: JSON.stringify({ ...PLAIN, format, canvasTemplateId: "ckbbbbbbbbbbbbbbbbbbbbbbb" }) });

    it("is refused 422 FORMAT_MISMATCH over REST and MCP: nothing written, queued or charged", async () => {
      h.templateFormat = "carousel";
      h.job = linked("single");
      const res = await restApprove();
      expect([res.statusCode, res.json().code]).toEqual([422, "FORMAT_MISMATCH"]);
      await expect(mcpApprove()).rejects.toThrow(/Single Image but its template is Carousel/);
      expect(h.updates).toHaveLength(0);
      expect(h.queued).toHaveLength(0);
      expect(h.txs).toBe(0);
      expect(h.enforced).toBe(0);
    });

    it("is judged again on the row and template the approval transaction holds: nothing queued, nobody notified (REST and MCP)", async () => {
      h.templateFormat = "single"; // the early read passes...
      h.job = linked("single");
      h.txTemplates = [{ id: "ckbbbbbbbbbbbbbbbbbbbbbbb", format: "carousel" }]; // ...the template is a carousel once the row is held
      const res = await restApprove();
      expect([res.statusCode, res.json().code]).toEqual([422, "FORMAT_MISMATCH"]);
      await expect(mcpApprove()).rejects.toThrow(/Single Image but its template is Carousel/);
      expect(h.queued).toHaveLength(0);
      expect(h.notified).toHaveLength(0);
      // the same for content that was edited into a mismatch after the first read
      h.txTemplates = null;
      h.templateFormat = "carousel";
      h.job = draft();
      h.txContent = JSON.stringify({ ...PLAIN, format: "single", canvasTemplateId: "ckbbbbbbbbbbbbbbbbbbbbbbb" });
      expect((await restApprove()).json().code).toBe("FORMAT_MISMATCH");
      expect(h.queued).toHaveLength(0);
    });

    it("matching, other-kind or missing templates schedule as before", async () => {
      for (const t of ["single", "story", null, undefined]) {
        h.templateFormat = t;
        h.job = linked("single");
        expect((await restApprove()).statusCode, String(t)).toBe(200);
      }
    });
  });

  it("a saved brief that was not sent does not stop them", async () => {
    h.job = draft({ designRequest: { status: "draft" } });
    expect((await restApprove()).statusCode).toBe(200);
  });

  it("approving a draft already in review is not blocked by the request (the reviewer decides that)", async () => {
    h.approvalRequired = true;
    h.job = draft({ approvalStatus: "pending", designRequest: { status: "sent" } });
    expect((await restApprove()).statusCode).toBe(200);
    await expect(mcpApprove()).resolves.toBeTruthy();
  });

  it("with approval off, a stale pending Path B draft schedules as the author's own: no approval fields, no notification, stale state cleared (REST and MCP)", async () => {
    h.job = draft({ approvalStatus: "pending", submittedById: "marketing-1" });
    expect((await restApprove()).statusCode).toBe(200);
    await expect(mcpApprove()).resolves.toBeTruthy();
    expect(h.notified).toEqual([]);
    for (const u of h.updates as Array<{ data: Record<string, unknown> }>) {
      expect(u.data).toMatchObject({ status: "pending", approvalStatus: null, reviewedByUserId: null, reviewedAt: null, approvedSubmissionId: null, publishingSubmissionId: null, reviewNote: null });
    }
    expect(h.queued).toHaveLength(2);
  });

  it("with approval off, a stale pending Path B draft whose design is with the designer is still refused IN_DESIGN", async () => {
    h.job = draft({ approvalStatus: "pending", designRequest: { status: "sent" } });
    expect((await restApprove()).json()).toMatchObject({ code: "IN_DESIGN" });
    await expect(mcpApprove()).rejects.toThrow(/design request is with the designer/);
    expect(h.updates).toHaveLength(0);
    expect(h.queued).toHaveLength(0);
  });

  it("with approval off, a sent-back Path B draft is refused CHANGES_REQUESTED over REST and MCP: no write, no queue, no notification", async () => {
    h.job = draft({ approvalStatus: "rejected" });
    expect((await restApprove()).json()).toMatchObject({ code: "CHANGES_REQUESTED" });
    await expect(mcpApprove()).rejects.toThrow(/Edit the post's content before scheduling it/);
    expect(h.updates).toHaveLength(0);
    expect(h.queued).toHaveLength(0);
    expect(h.notified).toEqual([]);
    expect(h.txs).toBe(0); // no transaction, so no activity, submission or approval write
    expect(h.enforced).toBe(0); // and the plan is not charged
    expect(schedulePostJob).not.toHaveBeenCalled();
  });

  it("with approval off, a sent-back draft whose design is with the designer is IN_DESIGN first", async () => {
    h.job = draft({ approvalStatus: "rejected", designRequest: { status: "sent" } });
    expect((await restApprove()).json()).toMatchObject({ code: "IN_DESIGN" });
  });

  it("with approval on, a rejected Path B draft is still refused (sent back)", async () => {
    h.approvalRequired = true;
    h.job = draft({ approvalStatus: "rejected" });
    const res = await restApprove();
    expect(res.json()).toMatchObject({ code: "CHANGES_REQUESTED" });
    expect(res.json().error).toMatch(/Marketing edits it and sends it for review again/); // approval-on wording unchanged
    expect(h.updates).toHaveLength(0);
    expect(h.txs).toBe(0);
    expect(h.enforced).toBe(0);
  });

  it("with approval off, an owner or admin schedules a draft another person wrote (REST and MCP), whatever stale review state it carries", async () => {
    for (const role of ["owner", "admin"]) {
      for (const approvalStatus of [null, "pending", "approved"]) {
        h.role = role;
        h.updates = [];
        h.queued = [];
        h.job = draft({ userId: "marketing-1", approvalStatus });
        expect((await restApprove()).statusCode).toBe(200);
        await expect(mcpApprove()).resolves.toBeTruthy();
        expect(h.updates).toHaveLength(2);
        expect(h.queued).toHaveLength(2);
      }
    }
    expect(h.notified).toEqual([]);
  });

  it("with approval off, a corrected (no longer sent back) draft of another author is readable by REST, and the design team still gets none", async () => {
    h.job = draft({ userId: "marketing-1" });
    expect((await app.inject({ method: "GET", url: "/api/v1/posts/p1" })).statusCode).toBe(200);
    h.approvalRequired = true;
    expect((await app.inject({ method: "GET", url: "/api/v1/posts/p1" })).statusCode).toBe(404);
    h.approvalRequired = false;
    h.role = "designer";
    expect((await app.inject({ method: "GET", url: "/api/v1/posts/p1" })).statusCode).toBe(404);
  });

  it("with approval on, an admin key cannot approve another person's plain draft: 404, nothing written", async () => {
    h.approvalRequired = true;
    h.job = draft({ userId: "marketing-1" });
    expect((await restApprove()).statusCode).toBe(404);
    expect(h.updates).toHaveLength(0);
    expect(h.txs).toBe(0);
    expect(h.enforced).toBe(0);
  });

  it.each([
    ["a Canvas link in its content", { content: JSON.stringify(CONTENT) }, "CANVAS_SNAPSHOT_REQUIRED", /Edit Content.*Schedule Post/],
    ["the durable Canvas flag, though the link was removed", { requiresApprovedSubmission: true }, "CANVAS_SNAPSHOT_REQUIRED", /Edit Content.*Schedule Post/],
    ["the durable Canvas flag, left in review by an earlier team mode", { requiresApprovedSubmission: true, approvalStatus: "pending" }, "CANVAS_SNAPSHOT_REQUIRED", /Edit Content.*Schedule Post/],
  ])("with approval off, refuse a Canvas (Path A) post with %s: the API and MCP have no Studio files, nothing queued", async (_n, patch, code, message) => {
    h.job = draft(patch);
    const res = await restApprove();
    expect([res.statusCode, res.json().code]).toEqual([409, code]);
    await expect(mcpApprove()).rejects.toThrow(message);
    expect(h.updates).toHaveLength(0);
    expect(h.queued).toHaveLength(0);
  });

  it("refuse a draft with no account: 422 NO_ACCOUNT, so nothing is 'published' to no one", async () => {
    h.job = draft({ targets: [] });
    const res = await restApprove();
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: "NO_ACCOUNT" });
    await expect(mcpApprove()).rejects.toThrow(/at least one account/);
    expect(h.updates).toHaveLength(0);
    expect(h.queued).toHaveLength(0);
  });
});

describe("duplicating a post onto accounts the person may not use", () => {
  it("is refused, and nothing is copied: a member limited to some account groups cannot reach the others through a copy", async () => {
    h.job = draft();
    h.barred = true;
    const res = await app.inject({ method: "POST", url: "/api/v1/posts/p1/duplicate" });
    expect([res.statusCode, res.json().code]).toEqual([403, "ACCOUNT_NOT_ALLOWED"]);
    await expect(handleTool("duplicate_post", { post_id: "p1" }, "admin-1", "ws-1", { role: "admin", approvalRequired: false })).rejects.toThrow(/not allowed/);
    expect(h.created).toHaveLength(0);
    h.barred = false;
  });
});

describe("duplicating a post through the API", () => {
  it.each([
    ["a Canvas link in its content", { content: JSON.stringify(CONTENT) }],
    ["the durable Canvas flag", { requiresApprovedSubmission: true, approvedSubmissionId: "sub-1" }],
  ])("refuses a Canvas (Path A) post with %s: the copy would carry none of its design, nothing is created", async (_n, patch) => {
    h.job = draft(patch);
    const res = await app.inject({ method: "POST", url: "/api/v1/posts/p1/duplicate" });
    expect([res.statusCode, res.json().code]).toEqual([409, "CANVAS_POST"]);
    await expect(handleTool("duplicate_post", { post_id: "p1" }, "admin-1", "ws-1", { role: "admin", approvalRequired: false })).rejects.toThrow("Canvas design cannot be copied; create a new post from the template");
    expect(h.created).toHaveLength(0);
  });

  it("a Path B post is copied as before: a plain draft with no Canvas flag and no approved snapshot", async () => {
    h.job = draft();
    expect((await app.inject({ method: "POST", url: "/api/v1/posts/p1/duplicate" })).statusCode).toBe(201);
    await handleTool("duplicate_post", { post_id: "p1" }, "admin-1", "ws-1", { role: "admin", approvalRequired: false });
    expect(h.created).toHaveLength(2);
    for (const { data } of h.created) {
      expect(JSON.parse(data.content as string)).toEqual({ title: "T", text: "Caption" });
      expect(data).not.toHaveProperty("requiresApprovedSubmission");
      expect(data).not.toHaveProperty("approvedSubmissionId");
    }
  });
});
