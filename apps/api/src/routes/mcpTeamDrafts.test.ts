// The MCP update_post tool follows the same rule as the app: a draft belongs to the workspace (a quarter plan is
// imported by one person and kept by the team), a scheduled post stays with the person who made it.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeActivity } from "../lib/fakeActivity.js";

const h = vi.hoisted(() => ({
  job: null as null | Record<string, unknown>,
  updates: [] as unknown[],
  created: [] as Array<{ data: Record<string, unknown> }>,
  missingCanvas: false,
  raced: false,
  sub: null as null | Record<string, unknown>,
  deleted: [] as string[],
  told: [] as Array<Record<string, unknown>>,
}));

// who may post to which account is tested in lib/accountAccess.test.ts; here nobody is limited to a group
vi.mock("../lib/accountAccess.js", () => ({ accountsNotAllowed: async () => [], ACCOUNT_NOT_ALLOWED: { error: "not allowed", code: "ACCOUNT_NOT_ALLOWED" } }));
vi.mock("../lib/prisma.js", () => {
  const db = {
    account: { findMany: vi.fn(async () => [{ id: "acc-1" }]) },
    postJob: {
      findUnique: vi.fn(async () => h.job),
      findFirst: vi.fn(async () => h.job),
      // update_post's guarded write (status + approvalStatus as read), and the row it answers with
      updateMany: vi.fn(async (args: { data: Record<string, unknown> }) => { h.updates.push(args); return { count: h.raced ? 0 : 1 }; }),
      findUniqueOrThrow: vi.fn(async () => ({ id: "p1", status: h.job?.status, scheduledFor: null })),
      delete: vi.fn(async (args: { where: { id: string } }) => void h.deleted.push(args.where.id)),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        h.created.push(args);
        return { id: "new", status: args.data.status, scheduledFor: null, targets: [] };
      }),
      update: vi.fn(async (args: { data: Record<string, unknown> }) => {
        h.updates.push(args);
        return { id: "p1", status: h.job?.status, scheduledFor: null };
      }),
    },
    contentSubmission: { findUnique: vi.fn(async () => h.sub), findMany: vi.fn(async () => (h.sub ? [h.sub] : [])), updateMany: vi.fn(async () => ({ count: 1 })) },
    notification: { createMany: vi.fn(async (args: { data: Array<Record<string, unknown>> }) => void h.told.push(...args.data)) },
    revisionStudioLink: { findMany: vi.fn(async () => []) },
    reviewCommentDraft: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    postActivity: fakeActivity.table,
    upload: { updateMany: vi.fn(async () => ({ count: 0 })) },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
    $queryRaw: vi.fn(async () => h.missingCanvas ? [] : [{ url: "/uploads/canvas-designs/s1/p.png", userId: "head-of-marketing", claimedAt: new Date() }]),
  };
  return { prisma: db };
});
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn() }));
vi.mock("../lib/templates.js", async () => {
  const real = await vi.importActual<typeof import("../lib/templates.js")>("../lib/templates.js");
  return { ...real, findExternalTemplate: vi.fn(async () => ({ id: "t1", name: "Case Study", pillar: "Promotional", category: "Case Study", linkUrl: null, previewUrl: null })) };
});
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));
vi.mock("../lib/auth/withApiKey.js", () => ({ withApiKey: async () => {}, canUseApi: () => true }));

import { handleTool } from "./mcp.js";
import { schedulePostJob } from "../lib/queue.js";

const stored = (patch: Record<string, unknown> = {}) => ({
  id: "p1",
  workspaceId: "ws-1",
  userId: "head-of-marketing",
  status: "draft",
  approvalStatus: null,
  content: JSON.stringify({ title: "T", text: "Caption" }),
  scheduledFor: new Date("2030-03-07T01:00:00Z"),
  ...patch,
});

const update = (ctx: { role: string | null; approvalRequired: boolean }, userId = "colleague") =>
  handleTool("update_post", { post_id: "p1", content: "Edited caption" }, userId, "ws-1", ctx);

beforeEach(() => {
  h.job = null;
  h.updates = [];
  h.created = [];
  h.deleted = [];
  h.told = [];
  h.missingCanvas = false;
  fakeActivity.reset();
  h.raced = false;
  h.sub = null;
  vi.mocked(schedulePostJob).mockReset();
});

describe("the history of a post changed through MCP", () => {
  it("update_post records who edited it and the caption from and to", async () => {
    h.job = stored();
    await update({ role: "member", approvalRequired: true });
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "edited", actorId: "colleague", fields: ["text"], changes: { text: { from: "Caption", to: "Edited caption" } } }]);
  });

  it("an update that changes nothing (the same caption) records nothing", async () => {
    h.job = stored();
    await handleTool("update_post", { post_id: "p1", content: "Caption" }, "colleague", "ws-1", { role: "member", approvalRequired: true });
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("an update that is refused records nothing", async () => {
    h.job = stored({ approvalStatus: "pending" });
    await expect(update({ role: "designer", approvalRequired: true })).rejects.toThrow();
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("create_post records the creation by the person behind the key", async () => {
    await handleTool("create_post", { content: "Caption", account_ids: ["acc-1"] }, "colleague", "ws-1", { role: "member", approvalRequired: true });
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "new", action: "created", actorId: "colleague" }]);
  });

  it("approve_draft records \"scheduled\" when nobody had to approve, and \"approved\" when it was in review", async () => {
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
    h.job = stored({ userId: "admin", targets: [{ id: "t1", accountId: "acc-1", account: { platform: "linkedin" } }], designRequest: null }); // the admin's own draft: the shared approval hides other people's plain drafts
    await handleTool("approve_draft", { post_id: "p1", scheduled_time: future }, "admin", "ws-1", { role: "admin", approvalRequired: false });
    expect(fakeActivity.actions()).toEqual(["scheduled"]);
    fakeActivity.reset();
    h.job = stored({ approvalStatus: "pending", targets: [{ id: "t1", accountId: "acc-1", account: { platform: "linkedin" } }], designRequest: null });
    await handleTool("approve_draft", { post_id: "p1", scheduled_time: future }, "admin", "ws-1", { role: "admin", approvalRequired: true });
    expect(fakeActivity.rows).toMatchObject([{ action: "approved", actorId: "admin" }]);
  });

  it("duplicate_post records the copy as created by the person behind the key", async () => {
    h.job = stored({ targets: [{ accountId: "acc-1", mirrored: false }] });
    await handleTool("duplicate_post", { post_id: "p1" }, "colleague", "ws-1", { role: "member", approvalRequired: true });
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "new", action: "created", actorId: "colleague" }]);
  });

  it("create_from_template records the creation", async () => {
    await handleTool("create_from_template", { template_id: "t1", account_ids: ["acc-1"] }, "colleague", "ws-1", { role: "member", approvalRequired: true });
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "new", action: "created", actorId: "colleague" }]);
  });

  it("delete_post records the delete after the post is gone", async () => {
    h.job = stored();
    await handleTool("delete_post", { post_id: "p1" }, "head-of-marketing", "ws-1", { role: "member", approvalRequired: false });
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "deleted", actorId: "head-of-marketing" }]);
  });

  it("a delete that is refused (another person's post) records nothing", async () => {
    h.job = stored();
    await expect(handleTool("delete_post", { post_id: "p1" }, "colleague", "ws-1", { role: "member", approvalRequired: false })).rejects.toThrow();
    expect(fakeActivity.rows).toHaveLength(0);
  });
});

describe("update_post: a quarter that is over", () => {
  it("refuses a draft dated in a past quarter and writes nothing, whoever the key is for", async () => {
    h.job = stored({ scheduledFor: new Date("2020-03-07T01:00:00Z") });
    await expect(update({ role: "member", approvalRequired: true })).rejects.toThrow(/a quarter that is over/);
    await expect(update({ role: "admin", approvalRequired: false }, "admin")).rejects.toThrow(/a quarter that is over/);
    expect(h.updates).toHaveLength(0);
  });
});

describe("update_post: a colleague edits the head of marketing's draft", () => {
  it("a member key under the approval flow: allowed on a draft", async () => {
    h.job = stored();
    await expect(update({ role: "member", approvalRequired: true })).resolves.toBeTruthy();
    expect(h.updates).toHaveLength(1);
  });

  it("a member without the approval flow: allowed on a draft", async () => {
    h.job = stored();
    await expect(update({ role: "member", approvalRequired: false })).resolves.toBeTruthy();
  });

  it("an edit to a colleague's draft in review pulls it back to a draft, so it is sent again", async () => {
    h.job = stored({ approvalStatus: "pending" });
    await update({ role: "member", approvalRequired: true });
    expect(h.updates[0]).toMatchObject({ data: { approvalStatus: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null } });
  });

  it.each([
    ["a draft in review", { approvalStatus: "pending" }],
    ["an approved scheduled post", { status: "pending", approvalStatus: "approved", approvedSubmissionId: "sub-1" }],
    ["a post that only holds an approved snapshot", { approvedSubmissionId: "sub-1" }],
  ])("a real content edit of %s voids the decision and the approved snapshot, whoever edits", async (_n, patch) => {
    h.job = stored(patch);
    await update({ role: "admin", approvalRequired: false }, "admin");
    expect(h.updates[0]).toMatchObject({ data: { approvalStatus: null, approvedSubmissionId: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null } });
  });

  it("an update that changes nothing keeps the approval and the snapshot", async () => {
    h.job = stored({ status: "pending", approvalStatus: "approved", approvedSubmissionId: "sub-1", content: JSON.stringify({ title: "T", text: "Edited caption" }) });
    await update({ role: "admin", approvalRequired: false }, "admin");
    expect(h.updates[0]).not.toHaveProperty("data.approvedSubmissionId");
    expect(h.updates[0]).not.toHaveProperty("data.approvalStatus");
  });

  it("an approved (scheduled) post stays frozen for a member key under the approval flow, even the uploader's own", async () => {
    h.job = stored({ status: "pending", approvalStatus: "approved" });
    await expect(update({ role: "member", approvalRequired: true })).rejects.toThrow(/frozen/);
    await expect(update({ role: "member", approvalRequired: true }, "head-of-marketing")).rejects.toThrow(/frozen/);
    expect(h.updates).toHaveLength(0);
  });

  it("a scheduled post of a colleague stays closed to a member without the approval flow; the uploader may edit it", async () => {
    h.job = stored({ status: "pending" });
    await expect(update({ role: "member", approvalRequired: false })).rejects.toThrow("You can only edit your own posts.");
    await expect(update({ role: "member", approvalRequired: false }, "head-of-marketing")).resolves.toBeTruthy();
  });

  it("the design team never edits, a draft in review included", async () => {
    h.job = stored({ approvalStatus: "pending" });
    await expect(update({ role: "designer", approvalRequired: true })).rejects.toThrow(/Marketing. Approvers review it/);
    expect(h.updates).toHaveLength(0);
  });

  it("a post of another workspace is not found", async () => {
    h.job = stored({ workspaceId: "ws-other" });
    await expect(update({ role: "member", approvalRequired: true })).rejects.toThrow("Post not found");
  });

  it("an admin edits any draft or scheduled post when the workspace has no approval", async () => {
    h.job = stored({ status: "pending" });
    await expect(update({ role: "admin", approvalRequired: false })).resolves.toBeTruthy();
  });

  it("with approval on, an admin key only reviews: it cannot edit, create, duplicate or use a template", async () => {
    h.job = stored({ status: "pending" });
    const ctx = { role: "admin", approvalRequired: true };
    await expect(update(ctx)).rejects.toThrow(/Marketing/);
    await expect(handleTool("create_post", { text: "x", account_ids: ["a"] }, "admin", "ws-1", ctx)).rejects.toThrow(/Marketing/);
    await expect(handleTool("duplicate_post", { post_id: "p1" }, "admin", "ws-1", ctx)).rejects.toThrow(/Marketing/);
    await expect(handleTool("create_from_template", { template_id: "t1" }, "admin", "ws-1", ctx)).rejects.toThrow(/Marketing/);
    expect(h.updates).toHaveLength(0);
  });

  it("a text-only edit locks the final Canvas picture and refuses if its Upload row disappeared", async () => {
    const url = "/uploads/canvas-designs/s1/p.png";
    h.job = stored({ content: JSON.stringify({ text: "Caption", mediaUrls: [url], canvasDesigns: [{ submissionId: "s1", mediaUrl: url, bytes: 1200 }] }) });
    await expect(handleTool("update_post", { post_id: "p1", content: "Edited" }, "admin", "ws-1", { role: "admin", approvalRequired: false })).resolves.toBeTruthy();
    expect(h.updates).toHaveLength(1);
    h.updates = [];
    h.missingCanvas = true;
    await expect(handleTool("update_post", { post_id: "p1", content: "Stale" }, "admin", "ws-1", { role: "admin", approvalRequired: false })).rejects.toThrow(/removed|uploaded/);
    expect(h.updates).toHaveLength(0);
  });
});

describe("update_post with approval OFF: a scheduled Canvas post can no longer be approved again", () => {
  const off = { role: "admin", approvalRequired: false };
  const canvasPost = (patch: Record<string, unknown> = {}) =>
    stored({ status: "pending", requiresApprovedSubmission: true, approvalStatus: "approved", approvedSubmissionId: "sub-1", content: JSON.stringify({ title: "T", text: "Caption", canvasInstanceId: "ci1" }), ...patch });
  const validSub = { id: "sub-1", workspaceId: "ws-1", postJobId: "p1", status: "approved", canvasInstanceId: "ci1", artifacts: [], content: { text: "Caption", canvasInstanceId: "ci1" }, commentText: null };
  const future = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const run = (args: Record<string, unknown>, ctx = off) => handleTool("update_post", { post_id: "p1", ...args }, "admin", "ws-1", ctx);

  it("refuses a change of text or comment, even with a valid approved submission, before any write", async () => {
    h.sub = validSub;
    h.job = canvasPost();
    await expect(run({ content: "Edited" })).rejects.toThrow(/only its date can be changed/);
    await expect(run({ first_comment: "First" })).rejects.toThrow(/only its date can be changed/);
    expect(h.updates).toHaveLength(0);
  });

  it("a time-only change passes only with the valid approved submission it holds", async () => {
    h.sub = validSub;
    h.job = canvasPost();
    await expect(run({ scheduled_time: future() })).resolves.toBeTruthy();
    expect(h.updates).toHaveLength(1);
    h.updates = [];
    for (const bad of [null, { ...validSub, status: "pending" }, { ...validSub, postJobId: "other" }, { ...validSub, canvasInstanceId: "ci2" }]) {
      h.sub = bad;
      await expect(run({ scheduled_time: future() })).rejects.toThrow(/only its date can be changed/);
    }
    h.job = canvasPost({ approvedSubmissionId: null });
    await expect(run({ scheduled_time: future() })).rejects.toThrow(/only its date can be changed/);
    expect(h.updates).toHaveLength(0);
  });

  it("a Canvas draft and a plain scheduled post are edited as before, and approval ON is unchanged", async () => {
    h.job = canvasPost({ status: "draft", approvalStatus: null, approvedSubmissionId: null });
    await expect(run({ content: "Edited" })).resolves.toBeTruthy();
    h.job = stored({ status: "pending" });
    await expect(run({ content: "Edited", scheduled_time: future() })).resolves.toBeTruthy();
    h.job = canvasPost({ status: "draft", approvalStatus: "rejected", approvedSubmissionId: null });
    await expect(run({ content: "Edited" }, { role: "member", approvalRequired: true })).resolves.toBeTruthy();
    expect(h.updates).toHaveLength(3);
  });
});

describe("approve_draft: an approved Canvas design must be compatible with every final target", () => {
  const future = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const withDesign = (platform: string) => stored({
    userId: "admin",
    content: JSON.stringify({ text: "Caption", mediaUrls: ["/uploads/canvas-designs/s1/p.png"], canvasDesigns: [{ submissionId: "s1", mediaUrl: "/uploads/canvas-designs/s1/p.png", bytes: 1200 }] }),
    designRequest: null,
    targets: [{ id: "t1", account: { platform } }],
  });
  const approve = () => handleTool("approve_draft", { post_id: "p1", scheduled_time: future() }, "admin", "ws-1", { role: "admin", approvalRequired: false });

  it("refuses Instagram before updating or queueing the post", async () => {
    h.job = withDesign("instagram");
    await expect(approve()).rejects.toThrow(/Instagram.*JPEG/);
    expect(h.updates).toHaveLength(0);
    expect(schedulePostJob).not.toHaveBeenCalled();
  });

  it("allows a compatible target and queues it", async () => {
    h.job = withDesign("linkedin");
    await expect(approve()).resolves.toBeTruthy();
    expect(h.updates).toHaveLength(1);
    expect(schedulePostJob).toHaveBeenCalledWith("p1", expect.any(Date));
  });

  it("shares the canonical rules: with approval off a Canvas draft is refused, nothing written or queued", async () => {
    h.job = stored({ userId: "admin", requiresApprovedSubmission: true, approvedSubmissionId: null, designRequest: null, content: JSON.stringify({ text: "Caption", canvasInstanceId: "ci1" }), targets: [{ id: "t1", account: { platform: "linkedin" } }] });
    // MCP has no Studio files to freeze into a snapshot: the Canvas draft is scheduled from Edit Content
    await expect(approve()).rejects.toThrow(/Edit Content[\s\S]*Schedule Post/);
    expect(h.updates).toHaveLength(0);
    expect(schedulePostJob).not.toHaveBeenCalled();
  });

  it("a queue that fails after the commit still approves, and says queued:false", async () => {
    h.job = withDesign("linkedin");
    vi.mocked(schedulePostJob).mockRejectedValueOnce(new Error("redis down"));
    const res = (await approve()) as { content: Array<{ text: string }> };
    expect(JSON.parse(res.content[0]!.text)).toMatchObject({ id: "p1", queued: false });
    expect(h.updates).toHaveLength(1);
  });

  it("checks ownership before revealing whether another member's draft is incompatible", async () => {
    h.job = { ...withDesign("instagram"), userId: "someone-else" };
    await expect(handleTool("approve_draft", { post_id: "p1", scheduled_time: future() }, "colleague", "ws-1", { role: "member", approvalRequired: false }))
      .rejects.toThrow("You can only approve your own drafts.");
    expect(h.updates).toHaveLength(0);
    expect(schedulePostJob).not.toHaveBeenCalled();
  });
});

describe("create_post: a post that goes to review is its first send", () => {
  const create = (ctx: { role: string | null; approvalRequired: boolean }) =>
    handleTool("create_post", { content: "Caption", account_ids: ["acc-1"] }, "colleague", "ws-1", ctx);

  it("a member key under the approval flow: waits for review, as send number 1 by that member", async () => {
    await create({ role: "member", approvalRequired: true });
    expect(h.created[0].data).toMatchObject({ status: "draft", approvalStatus: "pending", submittedById: "colleague", submitCount: 1 });
    expect(h.created[0].data.submittedAt).toBeInstanceOf(Date);
  });

  it("an owner key (approval off) is not under the flow, so nothing was sent for review and nothing is stamped", async () => {
    await create({ role: "owner", approvalRequired: false });
    expect(h.created[0].data).toMatchObject({ approvalStatus: null });
    expect(h.created[0].data).not.toHaveProperty("submittedAt");
  });

  it("create refuses a Canvas-design URL without validated metadata", async () => {
    await expect(handleTool("create_post", { content: "Caption", account_ids: ["acc-1"], media_urls: ["/uploads/canvas-designs/s1/p.png"] }, "colleague", "ws-1", { role: "member", approvalRequired: false }))
      .rejects.toThrow(/without its design details/);
    expect(h.created).toHaveLength(0);
  });
});

describe("delete_post: an approver's key deletes Marketing's post", () => {
  it("with approval off it is allowed, and tells the author and the sender, never the key's owner", async () => {
    h.job = stored({ status: "draft", submittedById: "rina" });
    await handleTool("delete_post", { post_id: "p1" }, "dian", "ws-1", { role: "admin", approvalRequired: false });
    expect(h.deleted).toEqual(["p1"]);
    expect(h.told.map((r) => [r.userId, r.kind, r.title])).toEqual([["head-of-marketing", "post_deleted", "T"], ["rina", "post_deleted", "T"]]);
  });

  it("with approval on the approvers only approve or reject: their key deletes nothing", async () => {
    h.job = stored({ status: "draft", submittedById: "rina" });
    await expect(handleTool("delete_post", { post_id: "p1" }, "dian", "ws-1", { role: "admin", approvalRequired: true })).rejects.toThrow(/admins approve or reject only/);
    expect(h.deleted).toEqual([]);
    expect(h.told).toEqual([]);
  });

  it("Marketing deleting its own draft tells nobody, and the design team may not delete", async () => {
    h.job = stored({ userId: "colleague" });
    await handleTool("delete_post", { post_id: "p1" }, "colleague", "ws-1", { role: "member", approvalRequired: false });
    expect(h.deleted).toEqual(["p1"]);
    expect(h.told).toEqual([]);
    h.deleted = [];
    await expect(handleTool("delete_post", { post_id: "p1" }, "d", "ws-1", { role: "designer", approvalRequired: false })).rejects.toThrow(/deleted and retried by Marketing/);
    expect(h.deleted).toEqual([]);
  });
});

// With approval off there is no Marketing member: an owner/admin key is the only editor, and a draft another person wrote (a sent-back one
// left by an earlier team mode) stays visible to it after a genuine edit clears the review state.
describe("approval OFF: a sent-back Path B draft of another author, through MCP", () => {
  const off = { role: "admin", approvalRequired: false };
  const on = { role: "admin", approvalRequired: true };
  const rejected = (patch: Record<string, unknown> = {}) =>
    stored({ approvalStatus: "rejected", reviewNote: "Fix", reviewedByUserId: "admin-9", targets: [{ id: "t1", accountId: "acc-1", account: { platform: "linkedin" } }], designRequest: null, ...patch });
  const future = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const run = (args: Record<string, unknown>, ctx = off, role = "admin") => handleTool("update_post", { post_id: "p1", ...args }, role, "ws-1", ctx);
  const approve = (ctx = off) => handleTool("approve_draft", { post_id: "p1", scheduled_time: future() }, "admin", "ws-1", ctx);
  const get = (ctx = off) => handleTool("get_post", { post_id: "p1" }, "admin", "ws-1", ctx);
  const written = () => (h.updates.at(-1) as { data: Record<string, unknown> }).data;

  it("a genuine caption or first-comment edit clears the sent-back state, and the corrected draft is then readable and schedules", async () => {
    for (const args of [{ content: "A corrected caption" }, { first_comment: "A new first comment" }]) {
      h.updates = [];
      h.job = rejected();
      await expect(run(args)).resolves.toBeTruthy();
      expect(written()).toMatchObject({ approvalStatus: null, approvedSubmissionId: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null });
      // the row as the write leaves it: the other author's draft, no review state
      h.job = { ...(h.job as object), ...written() };
      await expect(get()).resolves.toBeTruthy();
      h.updates = [];
      await expect(approve()).resolves.toBeTruthy();
      expect(h.updates).toHaveLength(1);
      expect(h.told).toEqual([]);
    }
  });

  it("a date-only update, and the same caption again, leave the sent-back state in place", async () => {
    h.job = rejected();
    await expect(run({ scheduled_time: future() })).resolves.toBeTruthy();
    expect(written()).not.toHaveProperty("approvalStatus");
    expect(written()).not.toHaveProperty("reviewNote");
    h.updates = [];
    await expect(run({ content: "Caption" })).resolves.toBeTruthy(); // stored text is "Caption"
    expect(written()).not.toHaveProperty("approvalStatus");
    expect(written()).not.toHaveProperty("reviewNote");
  });

  it("an unedited sent-back draft is refused in approval-off words; nothing is written, queued or told", async () => {
    h.job = rejected();
    await expect(approve()).rejects.toThrow(/Edit the post's content before scheduling it/);
    expect(h.updates).toHaveLength(0);
    expect(schedulePostJob).not.toHaveBeenCalled();
    expect(h.told).toEqual([]);
    expect(fakeActivity.rows).toEqual([]);
  });

  it("a stale approved draft of another author schedules directly, cleared and not forged as an approval", async () => {
    h.job = rejected({ approvalStatus: "approved", approvedSubmissionId: null, reviewNote: null });
    await expect(approve()).resolves.toBeTruthy();
    expect(written()).toMatchObject({ status: "pending", approvalStatus: null, reviewedByUserId: null, reviewedAt: null, approvedSubmissionId: null });
    expect(h.told).toEqual([]);
    expect(schedulePostJob).toHaveBeenCalledTimes(1);
  });

  it("approval ON is unchanged: an admin key cannot read or approve another person's plain draft, and the refusal is the Marketing one", async () => {
    h.job = rejected({ approvalStatus: null });
    await expect(get(on)).rejects.toThrow("Post not found");
    await expect(approve(on)).rejects.toThrow("Job not found");
    h.job = rejected();
    await expect(approve(on)).rejects.toThrow(/Marketing edits it and sends it for review again/);
    expect(h.updates).toHaveLength(0);
    expect(schedulePostJob).not.toHaveBeenCalled();
  });

  it("the design team stays out with approval off", async () => {
    h.job = rejected({ approvalStatus: null });
    await expect(get({ role: "designer", approvalRequired: false })).rejects.toThrow("Post not found");
  });
});
