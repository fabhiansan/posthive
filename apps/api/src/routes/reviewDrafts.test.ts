// Saved Design comment drafts of the review page (ReviewCommentDraft): the three write routes, the page read, and what Reject, the note-only reject,
// Approve and a newer submission do with them. Same fake database as reviewComments.test.ts (it rolls a transaction back for real).
import { fakeActivity } from "../lib/fakeActivity.js";
import { fakeReview } from "../lib/fakeReviewDb.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "admin" as string | null,
  viewer: "dian",
  approvalRequired: true,
  notified: [] as Array<Record<string, unknown>>,
  notifyFails: false,
  scheduled: [] as unknown[],
}));

vi.mock("../lib/prisma.js", async () => {
  const { fakeReview: db } = await import("../lib/fakeReviewDb.js");
  const { fakeActivity: activity } = await import("../lib/fakeActivity.js");
  return {
    prisma: {
      ...db.tables(),
      postActivity: activity.table,
      notification: {
        createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => {
          if (h.notifyFails) throw new Error("notification table is down");
          h.notified.push(...data);
        },
      },
      $transaction: (fn: (tx: unknown) => Promise<unknown>) => db.transaction(fn),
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
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approvalRequired }),
    requireManageRole: async () => (real.isManageRole(h.role) ? null : { error: real.MANAGE_FORBIDDEN_MSG, code: "FORBIDDEN" }),
  };
});
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(async (...a: unknown[]) => void h.scheduled.push(a)), postJobQueue: { remove: vi.fn(async () => {}) } }));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));
vi.mock("../lib/templates.js", () => ({ withoutTemplateMedia: async (urls: string[]) => urls }));
vi.mock("../lib/auth/index.js", () => ({ authProvider: {} }));
vi.mock("../adapters/index.js", () => ({ adapters: [] }));

import { jobRoutes } from "./jobs.js";
import { reviewPageRoutes } from "./reviewPage.js";
import { reviewDraftRoutes } from "./reviewDrafts.js";

const storage = { upload: vi.fn(), delete: vi.fn(async () => {}), list: vi.fn(), isLocal: () => true };

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(jobRoutes, { storage } as never);
  await app.register(reviewPageRoutes);
  await app.register(reviewDraftRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

const FUTURE = new Date(Date.now() + 5 * 86_400_000);
const AT = new Date("2030-03-04T03:12:00Z");

const post = (patch: Record<string, unknown> = {}) => ({
  id: "p1", workspaceId: "ws-1", status: "draft", approvalStatus: "pending", scheduledFor: FUTURE, userId: "marketing-1", submittedById: "rina",
  content: JSON.stringify({ title: "Carousel", text: "Caption", category: "Blog Post", format: "carousel" }),
  designSource: "direct_upload", requiresApprovedSubmission: false, designRequest: null, approvedSubmissionId: null, publishingSubmissionId: null,
  targets: [{ id: "pt-1", accountId: "acc-1", account: { platform: "instagram" } }],
  ...patch,
});
const sub = (patch: Record<string, unknown> = {}) => ({
  id: "s2", workspaceId: "ws-1", postJobId: "p1", number: 1, status: "pending", content: { title: "Carousel", mediaUrls: ["/uploads/a.png", "/uploads/b.png", "/uploads/c.png"] },
  commentText: null, targets: [{ accountId: "acc-1", platform: "instagram", displayName: "Acc" }], canvasInstanceId: null, instanceVersion: null, artifacts: [],
  note: null, submittedByUserId: "rina", submittedAt: AT, ...patch,
});
const target = (id: string, position: number, patch: Record<string, unknown> = {}) => ({
  id, workspaceId: "ws-1", postJobId: "p1", submissionId: "s2", position, sourceKey: `canvas-slide-${position}`, kind: "image", mediaUrl: `/uploads/${position}.png`, posterUrl: null, width: 1080, height: 1350, ...patch,
});
/** A pending post "p1" with pending submission "s2" and `n` targets t1..tn. */
function seed(n = 3, postPatch: Record<string, unknown> = {}) {
  fakeReview.posts.push(post(postPatch));
  fakeReview.subs.push(sub());
  for (let i = 1; i <= n; i++) fakeReview.targets.push(target(`t${i}`, i));
  fakeReview.users.push({ id: "rina", name: "Rina A." }, { id: "dian", name: "Dian P." }, { id: "budi", name: "Budi" });
}

beforeEach(() => {
  fakeReview.reset();
  fakeActivity.reset();
  h.role = "admin";
  h.viewer = "dian";
  h.approvalRequired = true;
  h.notified = [];
  h.notifyFails = false;
  h.scheduled = [];
});


const reject = (body: object, id = "p1") => app.inject({ method: "POST", url: `/jobs/${id}/reject`, payload: body });
type C = { targetId: string; body: string; anchorX?: number | null; anchorY?: number | null };
/** The new reject body for the pending submission "s2". */
const send = (body: object) => reject({ submissionId: "s2", ...body });
const design = (comments: C[], extra: object = {}) => send({ revisionCategories: ["design"], comments, ...extra });
const textData = (extra: object = {}) => send({ revisionCategories: ["text_data"], ...extra });
const both = (extra: object = {}) => send({ revisionCategories: ["text_data", "design"], ...extra });
const code = (res: { statusCode: number; json: () => { code?: string } }) => [res.statusCode, res.json().code];
const sentBack = () => fakeReview.subs.find((s) => s.id === "s2")!;
const nothingChanged = () => {
  expect(sentBack()).toMatchObject({ status: "pending", note: null });
  expect(sentBack().revisionCategories ?? []).toEqual([]);
  expect(sentBack().generalNote ?? null).toBeNull();
  expect(sentBack().textSuggestions ?? null).toBeNull();
  expect(fakeReview.posts[0]).toMatchObject({ status: "draft", approvalStatus: "pending" });
  expect(fakeReview.posts[0].reviewNote).toBeUndefined();
  expect(fakeReview.comments).toEqual([]);
  expect(h.notified).toEqual([]);
  expect(fakeActivity.rows).toEqual([]);
};
const CATEGORY_REQUIRED = { error: "Choose what needs revision: Text / Data, Design, or both.", code: "CATEGORY_REQUIRED" };
const INVALID_CATEGORY = { error: "Choose Text / Data, Design, or both.", code: "INVALID_CATEGORY" };

const draftsUrl = (id = "p1") => `/jobs/${id}/review/drafts`;
const create = (patch: object = {}, id = "p1") => app.inject({ method: "POST", url: draftsUrl(id), payload: { submissionId: "s2", targetId: "t1", clientKey: "k1", body: "Fix the logo", ...patch } });
const patchDraft = (draftId: string, patch: object = {}) => app.inject({ method: "PATCH", url: `${draftsUrl()}/${draftId}`, payload: { submissionId: "s2", version: 1, body: "New text", ...patch } });
const del = (draftId: string, submissionId = "s2") => app.inject({ method: "DELETE", url: `${draftsUrl()}/${draftId}?submissionId=${submissionId}` });
const rejectWith = (comments: object[], extra: object = {}) => app.inject({ method: "POST", url: "/jobs/p1/reject", payload: { submissionId: "s2", revisionCategories: ["design"], comments, ...extra } });
const stored = (id: string) => fakeReview.drafts.find((d) => d.id === id);

describe("saving a draft", () => {
  it("creates one (201), shared by the workspace, and never returns the workspace, post, submission or author ids", async () => {
    seed(3);
    const res = await create({ anchorX: 0.25, anchorY: 0.5 });
    expect(res.statusCode).toBe(201);
    expect(res.json().draft).toEqual({ id: expect.any(String), targetId: "t1", body: "Fix the logo", anchorX: 0.25, anchorY: 0.5, version: 1, createdAt: expect.any(String), updatedAt: expect.any(String) });
    expect(fakeReview.drafts).toEqual([expect.objectContaining({ workspaceId: "ws-1", postJobId: "p1", submissionId: "s2", authorId: "dian", clientKey: "k1" })]);
  });

  it("a repeated first save (same clientKey) returns the stored draft, never a second one, whatever the retry says", async () => {
    seed(3);
    const first = (await create()).json().draft;
    const again = await create({ body: "Other text" });
    expect(again.statusCode).toBe(200);
    expect(again.json().draft).toEqual(first);
    expect(fakeReview.drafts).toHaveLength(1);
    expect(code(await create({ targetId: "t2" }))).toEqual([409, "CLIENT_KEY_CONFLICT"]);
  });

  it("trims the text and keeps a plain comment without an anchor", async () => {
    seed(3);
    expect((await create({ body: "  padded  " })).json().draft).toMatchObject({ body: "padded", anchorX: null, anchorY: null });
  });

  it.each([
    ["a blank text", { body: "  \n " }, [400, "COMMENT_REQUIRED"]],
    ["a NUL character", { body: "a\u0000b" }, [400, "INVALID_TEXT"]],
    ["2001 characters", { body: "x".repeat(2001) }, [400, "COMMENT_TOO_LONG"]],
    ["half an anchor", { anchorX: 0.5 }, [400, "INVALID_ANCHOR"]],
    ["an anchor outside 0..1", { anchorX: 1.5, anchorY: 0.5 }, [400, "INVALID_ANCHOR"]],
    ["an unknown slide", { targetId: "nope" }, [400, "INVALID_TARGET"]],
    ["another submission", { submissionId: "s1" }, [409, "STALE_SUBMISSION"]],
    ["an unknown field", { authorId: "x" }, [400, "INVALID_REQUEST"]],
  ])("refuses %s and stores nothing", async (_n, patch, expected) => {
    seed(3);
    expect(code(await create(patch))).toEqual(expected);
    expect(fakeReview.drafts).toEqual([]);
  });

  it("2000 emoji pass (code points, not UTF-16 units)", async () => {
    seed(3);
    expect((await create({ body: "\u{1F600}".repeat(2000) })).statusCode).toBe(201);
  });

  it("a slide of ANOTHER submission is refused too", async () => {
    seed(3);
    fakeReview.targets.push(target("other", 1, { submissionId: "s1" }));
    expect(code(await create({ targetId: "other" }))).toEqual([400, "INVALID_TARGET"]);
  });

  it.each([["member"], ["designer"], [null]])("%s may not save, change or delete one (403) and nothing is stored", async (role) => {
    seed(3);
    h.role = "admin";
    const id = (await create()).json().draft.id;
    h.role = role;
    expect((await create({ clientKey: "k2" })).statusCode).toBe(403);
    expect((await patchDraft(id)).statusCode).toBe(403);
    expect((await del(id)).statusCode).toBe(403);
    expect(fakeReview.drafts).toHaveLength(1);
    expect(stored(id)).toMatchObject({ body: "Fix the logo", version: 1 });
  });

  it("an owner may save; another post of the workspace is a 404; a post that is not waiting is a 409 NOT_PENDING", async () => {
    seed(3);
    h.role = "owner";
    expect((await create()).statusCode).toBe(201);
    expect((await create({}, "nope")).statusCode).toBe(404);
    Object.assign(fakeReview.posts[0], { status: "scheduled", approvalStatus: "approved" });
    expect(code(await create({ clientKey: "k2" }))).toEqual([409, "NOT_PENDING"]);
  });

});

describe("changing and deleting a draft", () => {
  it("PATCH saves the new text, bumps the version and records who saved it last", async () => {
    seed(3);
    const id = (await create()).json().draft.id;
    h.viewer = "budi";
    const res = await patchDraft(id, { anchorX: 0.1, anchorY: 0.2 });
    expect(res.json().draft).toMatchObject({ id, body: "New text", version: 2, anchorX: 0.1, anchorY: 0.2 });
    expect(stored(id)).toMatchObject({ authorId: "budi", version: 2 });
  });

  it("a stale version is a 409 STALE_DRAFT and writes nothing (two reviewers, one comment)", async () => {
    seed(3);
    const id = (await create()).json().draft.id;
    expect((await patchDraft(id)).statusCode).toBe(200);
    expect(code(await patchDraft(id, { body: "Mine", version: 1 }))).toEqual([409, "STALE_DRAFT"]);
    expect(stored(id)).toMatchObject({ body: "New text", version: 2 });
  });

  it("PATCH keeps the slide: only text and anchor change; a blank text or a missing draft is refused", async () => {
    seed(3);
    const id = (await create()).json().draft.id;
    expect(code(await patchDraft(id, { body: " " }))).toEqual([400, "COMMENT_REQUIRED"]);
    expect(code(await patchDraft("nope"))).toEqual([404, "DRAFT_NOT_FOUND"]);
    expect(code(await patchDraft(id, { targetId: "t2" }))).toEqual([400, "INVALID_REQUEST"]);
    expect(stored(id)).toMatchObject({ targetId: "t1", body: "Fix the logo" });
  });

  it("DELETE removes it; deleting it again is a 404 DRAFT_NOT_FOUND; a draft of another post is not reachable", async () => {
    seed(3);
    const id = (await create()).json().draft.id;
    expect((await del(id)).json()).toEqual({ deleted: true });
    expect(fakeReview.drafts).toEqual([]);
    expect(code(await del(id))).toEqual([404, "DRAFT_NOT_FOUND"]);
    const again = (await create()).json().draft.id;
    expect(code(await del(again, "s1"))).toEqual([409, "STALE_SUBMISSION"]);
    expect(fakeReview.drafts).toHaveLength(1);
  });
});

describe("what reads see", () => {
  it("GET /jobs/:id/review carries the drafts in creation order for an owner or an admin", async () => {
    seed(3);
    await create({ clientKey: "a", body: "First" });
    await create({ clientKey: "b", targetId: "t2", body: "Second", anchorX: 0.5, anchorY: 0.5 });
    const res = await app.inject({ method: "GET", url: "/jobs/p1/review" });
    expect(res.statusCode).toBe(200);
    expect(res.json().drafts.map((d: { body: string }) => d.body)).toEqual(["First", "Second"]);
    expect(Object.keys(res.json().drafts[0]).sort()).toEqual(["anchorX", "anchorY", "body", "createdAt", "id", "targetId", "updatedAt", "version"]);
    expect(res.json().comments).toEqual([]);
  });

  it("the history read never carries drafts, even of a pending submission", async () => {
    seed(3);
    await create();
    for (const role of ["admin", "member", "designer"]) {
      h.role = role;
      const res = await app.inject({ method: "GET", url: "/jobs/p1/submissions/s2/review" });
      expect(JSON.stringify(res.json())).not.toContain("Fix the logo");
      expect(res.json()).not.toHaveProperty("drafts");
    }
  });

  it("Marketing cannot read the page (so no drafts either)", async () => {
    seed(3);
    await create();
    h.role = "member";
    const res = await app.inject({ method: "GET", url: "/jobs/p1/review" });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.json())).not.toContain("Fix the logo");
  });
});

describe("Reject turns the drafts into comments, once", () => {
  it("a draft named by draftId takes the request's text; an unnamed one is added as stored; every draft is deleted; comments follow slide order", async () => {
    seed(3);
    const a = (await create({ clientKey: "a", body: "Saved A" })).json().draft.id;
    await create({ clientKey: "b", targetId: "t2", body: "Saved B", anchorX: 0.3, anchorY: 0.4 });
    const res = await rejectWith([{ targetId: "t1", body: "Edited A", draftId: a }, { targetId: "t3", body: "Brand new" }]);
    expect(res.statusCode).toBe(200);
    expect(fakeReview.drafts).toEqual([]);
    expect(fakeReview.comments.map((c) => [c.targetId, c.body, c.anchorX, c.authorId, c.categories])).toEqual([
      ["t1", "Edited A", null, "dian", ["design"]],
      ["t2", "Saved B", 0.3, "dian", ["design"]],
      ["t3", "Brand new", null, "dian", ["design"]],
    ]);
    expect(sentBack().status).toBe("changes_requested");
  });

  it("a request with only the saved drafts (no comments array entries) still sends them", async () => {
    seed(3);
    await create({ body: "Only saved" });
    const res = await app.inject({ method: "POST", url: "/jobs/p1/reject", payload: { submissionId: "s2", revisionCategories: ["design"], comments: [] } });
    expect(res.statusCode).toBe(200);
    expect(fakeReview.comments.map((c) => c.body)).toEqual(["Only saved"]);
    expect(fakeReview.drafts).toEqual([]);
  });

  it.each([
    ["an unknown draft", () => [{ targetId: "t1", body: "x", draftId: "nope" }]],
    ["the same draft twice", (id: string) => [{ targetId: "t1", body: "x", draftId: id }, { targetId: "t1", body: "y", draftId: id }]],
    ["a draft on another slide", (id: string) => [{ targetId: "t2", body: "x", draftId: id }]],
  ])("%s is refused (400 INVALID_DRAFT) and everything stays, drafts included", async (_n, build) => {
    seed(3);
    const id = (await create()).json().draft.id;
    const res = await rejectWith(build(id));
    expect(code(res)).toEqual([400, "INVALID_DRAFT"]);
    expect(fakeReview.drafts).toHaveLength(1);
    expect(fakeReview.comments).toEqual([]);
    expect(sentBack().status).toBe("pending");
  });

  it("a failing comment insert rolls the reject back and the drafts are still there", async () => {
    seed(3);
    await create();
    fakeReview.failComments = true;
    const res = await rejectWith([{ targetId: "t2", body: "x" }]);
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(fakeReview.drafts).toHaveLength(1);
    expect(fakeReview.comments).toEqual([]);
    expect(sentBack().status).toBe("pending");
  });

  it("the note-only reject (and review-bulk) turns the saved drafts into comments in the same transaction", async () => {
    seed(3);
    await create({ body: "Saved C" });
    const res = await app.inject({ method: "POST", url: "/jobs/p1/reject", payload: { note: "See the slides" } });
    expect(res.statusCode).toBe(200);
    expect(fakeReview.comments).toEqual([expect.objectContaining({ targetId: "t1", body: "Saved C", authorId: "dian", categories: ["design"] })]);
    expect(fakeReview.drafts).toEqual([]);
  });

  it("the bulk reject does the same", async () => {
    seed(3);
    await create({ body: "Saved D" });
    const res = await app.inject({ method: "POST", url: "/jobs/review-bulk", payload: { ids: ["p1"], action: "reject", note: "Bulk" } });
    expect(res.json().done).toEqual(["p1"]);
    expect(fakeReview.comments.map((c) => c.body)).toEqual(["Saved D"]);
    expect(fakeReview.drafts).toEqual([]);
  });
});

describe("Approve and a newer submission end the drafts", () => {
  it("Approve deletes the drafts of the submission it approved", async () => {
    seed(3);
    await create();
    const res = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString() } });
    expect(res.statusCode).toBe(200);
    expect(fakeReview.drafts).toEqual([]);
    expect(fakeReview.comments).toEqual([]);
  });

  it("a failed Approve (no date) leaves the drafts untouched", async () => {
    seed(3, { scheduledFor: null });
    await create();
    const res = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: {} });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(fakeReview.drafts).toHaveLength(1);
  });
});