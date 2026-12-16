// A draft belongs to the workspace, not to the person who uploaded it. A quarter plan is imported by one person (the
// head of marketing) and kept by the team: when they have other work, a colleague must be able to edit the drafts and
// send them for review. These tests drive the routes that used to say "You can only edit/submit your own posts".
import { fakeActivity } from "../lib/fakeActivity.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  /** the Upload table: every url a test attaches must be a row of the person who attaches it */
  uploads: null as null | ReturnType<typeof import("../lib/fakeUploads.js").fakeUploads>,
  approval: false, // the workspace needs approval: the approvers (owner/admin) then only review
  role: "member" as string | null,
  viewer: "colleague",
  job: null as null | Record<string, unknown>,
  jobs: [] as Array<Record<string, unknown>>,
  calls: [] as Array<{ fn: string; args: unknown }>,
  /** what the next postJob.update throws: Prisma's "no row matches" (P2025) when another send got there first */
  updateError: null as null | Error,
}));

// who may post to which account is tested in lib/accountAccess.test.ts; here nobody is limited to a group
vi.mock("../lib/accountAccess.js", () => ({ accountsNotAllowed: async () => [], ACCOUNT_NOT_ALLOWED: { error: "not allowed", code: "ACCOUNT_NOT_ALLOWED" } }));
vi.mock("../lib/prisma.js", () => {
  const record = (fn: string, result: (args: unknown) => unknown) =>
    vi.fn(async (args: unknown) => {
      h.calls.push({ fn, args });
      return result(args);
    });
  return {
    prisma: {
    postActivity: fakeActivity.table,
      postJob: {
        findFirst: record("findFirst", () => h.job),
        findMany: record("findMany", () => h.jobs),
        update: record("update", (args) => {
          if (h.updateError) throw h.updateError;
          return { id: "p1", ...(args as { data: object }).data };
        }),
        updateMany: record("updateMany", () => ({ count: 1 })),
        create: record("create", (args) => ({ id: "new", ...(args as { data: object }).data })),
      },
      workspace: { findUnique: record("workspace.findUnique", () => ({ approvalRequired: true, plan: "pro" })) },
      // The rejected branch reads the newest submission's instanceVersion (a Canvas correction can prove itself).
      contentSubmission: { findFirst: record("contentSubmission.findFirst", () => null) },
      postJobTarget: { findMany: record("target.findMany", () => []), deleteMany: record("target.deleteMany", () => ({})), createMany: record("target.createMany", () => ({})) },
      account: { findMany: record("account.findMany", (args) => ((args as { where: { id: { in: string[] } } }).where.id.in.map((id) => ({ id })))) },
      $transaction: async (fn: (tx: unknown) => unknown) => fn(tx()),
      $queryRaw: (...a: [TemplateStringsArray, ...unknown[]]) => h.uploads!.$queryRaw(...a),
      upload: {
        deleteMany: record("upload.deleteMany", (args) => h.uploads!.upload.deleteMany(args as never)),
        updateMany: record("upload.updateMany", (args) => h.uploads!.upload.updateMany(args as never)),
      },
    },
  };
  /** the client a transaction body sees: the same fake, so every call is recorded in order */
  function tx() {
    return {
      postJob: {
        create: record("create", (args) => ({ id: "new", ...(args as { data: object }).data })),
        update: record("update", (args) => {
          if (h.updateError) throw h.updateError;
          return { id: "p1", ...(args as { data: object }).data };
        }),
        findFirst: async () => (h.job ? { content: h.job.content } : null),
      },
      contentSubmission: {
        updateMany: record("contentSubmission.updateMany", () => ({ count: 0 })),
        findFirst: record("contentSubmission.findFirst", () => null),
        create: record("contentSubmission.create", (args) => ({ id: "sub-1", ...(args as { data: object }).data })),
      },
      $queryRaw: (...a: [TemplateStringsArray, ...unknown[]]) => h.uploads!.$queryRaw(...a),
      $executeRaw: async () => 0,
      upload: {
        updateMany: record("upload.updateMany", (args) => h.uploads!.upload.updateMany(args as never)),
        deleteMany: record("upload.deleteMany", (args) => h.uploads!.upload.deleteMany(args as never)),
      },
      template: { findMany: async () => [] },
      legacyTemplateMedia: { findMany: async () => [] },
    };
  }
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
    // the real one reads the membership through the module's own getWorkspaceRole, not through this mock
    requireContentEditorRole: async () => (h.role === "designer" ? { error: "Content is created and edited by Admin and Marketing only.", code: "FORBIDDEN" } : null),
  };
});
// the e-mail to the approvers is tested in lib/reviewEmail.test.ts; here only that the routes ask for it
const emailed = vi.hoisted(() => ({ calls: [] as unknown[][], fail: false }));
vi.mock("../lib/reviewEmail.js", () => ({
  emailAdminsReviewSubmitted: (...a: unknown[]) => {
    emailed.calls.push(a);
    return emailed.fail ? Promise.reject(new Error("resend down")) : Promise.resolve();
  },
}));
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(), postJobQueue: { remove: vi.fn(async () => {}) } }));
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
beforeEach(() => {
  // a.png belongs to the head of marketing (it is on the draft); new.png was uploaded by the colleague who is editing
  h.uploads = fakeUploads([
    { url: "/uploads/a.png", userId: "head-of-marketing", claimedAt: new Date() },
    { url: "/uploads/new.png", userId: "colleague", claimedAt: null },
  ]);
  h.role = "member";
  h.approval = false;
  h.viewer = "colleague";
  h.job = null;
  h.jobs = [];
  h.calls = [];
  h.updateError = null;
  emailed.calls = [];
  emailed.fail = false;
  fakeActivity.reset();
  storage.delete.mockClear();
});

/** A draft the head of marketing imported: complete, so it can go to review. */
const draft = (patch: Record<string, unknown> = {}) => ({
  id: "p1",
  status: "draft",
  approvalStatus: null,
  userId: "head-of-marketing",
  scheduledFor: new Date("2030-03-07T01:00:00Z"),
  commentText: null,
  content: JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.png"] }),
  targets: [{ accountId: "acc-1", account: { platform: "instagram" } }],
  designRequest: null,
  ...patch,
});

const patch = (body: object) => app.inject({ method: "PATCH", url: "/jobs/p1", payload: body });
const call = (fn: string) => h.calls.filter((c) => c.fn === fn);

describe("PATCH /jobs/:id: a colleague edits a draft the head of marketing uploaded", () => {
  it("a plain draft: allowed", async () => {
    h.job = draft();
    const res = await patch({ title: "A better title" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse((call("update")[0].args as { data: { content: string } }).data.content).title).toBe("A better title");
  });

  it("a draft in review is read-only for Marketing; a draft sent back is editable again", async () => {
    h.job = draft({ approvalStatus: "pending" });
    const inReview = await patch({ text: "Edited" });
    expect(inReview.statusCode).toBe(403);
    expect(inReview.json()).toMatchObject({ code: "IN_REVIEW" });
    h.job = draft({ approvalStatus: "rejected" });
    expect((await patch({ text: "Edited again" })).statusCode).toBe(200);
  });

  it("the uploader's own edit is just as allowed (nothing changed for them)", async () => {
    h.viewer = "head-of-marketing";
    h.job = draft();
    expect((await patch({ title: "Mine" })).statusCode).toBe(200);
  });

  it("an edit to a colleague's draft in review is refused before anything is written", async () => {
    h.job = draft({ approvalStatus: "pending" });
    expect((await patch({ text: "Changed caption" })).statusCode).toBe(403);
    expect(call("update")).toHaveLength(0);
  });

  it("a date-only change by a manager does not pull it back out of review", async () => {
    h.role = "admin";
    h.job = draft({ approvalStatus: "pending" });
    await patch({ scheduledFor: "2030-03-09T01:00:00.000Z" });
    expect((call("update")[0].args as { data: Record<string, unknown> }).data).not.toHaveProperty("approvalStatus");
  });

  it("an approved post is still locked for Marketing, a colleague's or their own", async () => {
    h.job = draft({ status: "pending", approvalStatus: "approved" });
    expect((await patch({ title: "x" })).statusCode).toBe(403);
    h.viewer = "head-of-marketing";
    expect((await patch({ title: "x" })).statusCode).toBe(403);
    expect(call("update")).toHaveLength(0);
  });

  it("with approval on, an owner or an admin only reviews: no edit of any post, in review or not", async () => {
    h.approval = true;
    for (const role of ["admin", "owner"]) {
      h.role = role;
      for (const j of [draft(), draft({ approvalStatus: "pending" }), draft({ approvalStatus: "rejected" }), draft({ status: "pending", approvalStatus: "approved" })]) {
        h.job = j;
        const res = await patch({ title: "x" });
        expect([res.statusCode, res.json().code]).toEqual([403, "FORBIDDEN"]);
      }
    }
    expect(call("update")).toHaveLength(0);
  });

  it("with approval off, the owner edits as before", async () => {
    h.role = "owner";
    h.job = draft();
    expect((await patch({ title: "x" })).statusCode).toBe(200);
  });

  it("a published post stays closed", async () => {
    h.job = draft({ status: "done" });
    expect((await patch({ title: "x" })).statusCode).toBe(409);
  });

  it("the design team still cannot edit content, and a colleague's draft is no exception", async () => {
    h.role = "designer";
    h.job = draft({ approvalStatus: "pending" });
    expect((await patch({ title: "x" })).statusCode).toBe(403);
    expect(call("update")).toHaveLength(0);
  });

  it("a post of another workspace is still not found: the lookup is by workspace", async () => {
    h.job = null;
    expect((await patch({ title: "x" })).statusCode).toBe(404);
    expect(call("findFirst")[0].args).toMatchObject({ where: { id: "p1", workspaceId: "ws-1" } });
  });

  // The orphan cleaner deletes an upload nobody claimed after a day. A picture added while editing is as much the
  // post's as one added when it was made, so the edit claims it: otherwise the picture of a draft that waits for review
  // disappears and the drawer shows an empty box.
  it("a picture added in an edit is claimed by the editor, so the orphan cleaner leaves it alone", async () => {
    h.job = draft();
    await patch({ mediaUrls: ["/uploads/a.png", "/uploads/new.png"] });
    const claim = call("upload.updateMany");
    expect(claim).toHaveLength(1);
    const args = claim[0].args as { where: Record<string, unknown>; data: { claimedAt: unknown } };
    // only the picture that is new in this edit is claimed, by the editor; the one the draft already held is only locked
    expect(args.where).toEqual({ url: { in: ["/uploads/new.png"] }, userId: "colleague" });
    expect(args.data.claimedAt).toBeInstanceOf(Date);
    expect(h.uploads!.rows.get("/uploads/new.png")!.claimedAt).toBeInstanceOf(Date);
  });

  it("a picture that was removed (or never uploaded by the editor) is refused with a 409 and the post is not changed", async () => {
    h.job = draft();
    const res = await patch({ mediaUrls: ["/uploads/a.png", "/uploads/gone.png"] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "MEDIA_UNAVAILABLE" });
    h.uploads!.rows.set("/uploads/theirs.png", { url: "/uploads/theirs.png", userId: "someone-else", claimedAt: null });
    expect((await patch({ mediaUrls: ["/uploads/theirs.png"] })).statusCode).toBe(409);
  });

  it("an edit that does not touch the pictures claims nothing", async () => {
    h.job = draft();
    await patch({ title: "Only the title" });
    expect(call("upload.updateMany")).toHaveLength(0);
  });

  it("removing every picture claims nothing", async () => {
    h.job = draft();
    await patch({ mediaUrls: [] });
    expect(call("upload.updateMany")).toHaveLength(0);
  });

  it("a file a colleague removes from the draft goes when it is the author's and nothing else uses it, so no row points at a deleted file", async () => {
    h.job = draft();
    await patch({ mediaUrls: [] });
    expect(storage.delete).toHaveBeenCalledWith("/uploads/a.png");
    const where = (call("upload.deleteMany")[0].args as { where: Record<string, unknown> }).where;
    expect(where).toEqual({ url: { in: ["/uploads/a.png"] } });
    expect(h.uploads!.rows.has("/uploads/a.png")).toBe(false);
  });
});

describe("POST /jobs: the pictures of a new post", () => {
  const ACCOUNT = "cmw0000000000000000000000";
  const create = (mediaUrls: string[]) =>
    app.inject({ method: "POST", url: "/jobs", payload: { draft: true, accountIds: [ACCOUNT], content: { text: "Caption", mediaUrls } } });

  it("are claimed by the person who made it, in the transaction that stores the post", async () => {
    h.viewer = "head-of-marketing";
    const res = await create(["/uploads/a.png"]);
    expect(res.statusCode).toBe(201);
    const claim = call("upload.updateMany");
    expect(claim).toHaveLength(1);
    expect((claim[0].args as { where: unknown }).where).toEqual({ url: { in: ["/uploads/a.png"] }, userId: "head-of-marketing" });
    // the lock comes before the post is written: the order is lock, claim, create
    const order = h.uploads!.log.map((l) => l.fn);
    expect(order[0]).toBe("lock");
    expect(h.calls.map((c) => c.fn).indexOf("upload.updateMany")).toBeLessThan(h.calls.map((c) => c.fn).indexOf("create"));
  });

  it("a picture the person did not upload, or that was removed, refuses the post with a 409 and stores nothing", async () => {
    h.viewer = "head-of-marketing";
    expect((await create(["/uploads/new.png"])).statusCode).toBe(409); // another person's upload
    expect((await create(["/uploads/never.png"])).statusCode).toBe(409); // no such upload
    expect(call("create")).toHaveLength(0);
  });

  it("an address that is not a file of ours is refused with a 400: a path out of the uploads folder, a private address, another scheme", async () => {
    h.viewer = "head-of-marketing";
    for (const bad of ["/uploads/../../etc/passwd", "../secret.png", "file:///etc/passwd", "javascript:alert(1)", "http://169.254.169.254/latest/meta-data", "https://example.com/pic.png"]) {
      const res = await create([bad]);
      expect(res.statusCode, bad).toBe(400);
      expect(res.json()).toMatchObject({ code: "INVALID_MEDIA_URL" });
    }
    expect(call("create")).toHaveLength(0);
  });

  it("the API's own address in front of an upload is accepted and stored as the path (the public docs show it that way)", async () => {
    h.viewer = "head-of-marketing";
    process.env.PUBLIC_API_URL = "https://api.example.test";
    try {
      expect((await create(["https://api.example.test/uploads/a.png"])).statusCode).toBe(201);
      expect(JSON.parse((call("create")[0].args as { data: { content: string } }).data.content).mediaUrls).toEqual(["/uploads/a.png"]);
    } finally {
      delete process.env.PUBLIC_API_URL;
    }
  });

  it("a post with no pictures claims nothing", async () => {
    expect((await create([])).statusCode).toBe(201);
    expect(call("upload.updateMany")).toHaveLength(0);
  });
});

const submit = () => app.inject({ method: "POST", url: "/jobs/p1/submit" });

describe("POST /jobs/:id/submit: a colleague sends the head's draft for review", () => {
  // Sending for approval is a team-mode action: the workspace has Marketing, so approval is on
  beforeEach(() => {
    h.approval = true;
  });

  it("is allowed when the draft has everything the review needs", async () => {
    h.job = draft();
    const res = await submit();
    expect(res.statusCode).toBe(200);
    expect(call("update")[0].args).toMatchObject({ data: { approvalStatus: "pending" } });
  });

  it("asks for the e-mail to the approvers, for this post and from this sender", async () => {
    h.job = draft();
    expect((await submit()).statusCode).toBe(200);
    expect(emailed.calls).toEqual([["ws-1", ["p1"], "colleague"]]);
  });

  it("a send that is refused (missing field) e-mails nobody", async () => {
    h.job = draft({ content: JSON.stringify({ title: "Only a title" }) });
    expect((await submit()).statusCode).toBeGreaterThanOrEqual(400);
    expect(emailed.calls).toHaveLength(0);
  });

  it("an e-mail that fails never fails the send", async () => {
    emailed.fail = true;
    h.job = draft();
    expect((await submit()).statusCode).toBe(200);
  });

  it("records who sent it, when, and that this is one more send (round 2 after a revision)", async () => {
    h.job = draft();
    await submit();
    const { data } = call("update")[0].args as { data: Record<string, unknown> };
    expect(data).toMatchObject({ submittedById: "colleague", submitCount: { increment: 1 } });
    expect(data.submittedAt).toBeInstanceOf(Date);
  });

  it("still refuses a draft that lacks a field, naming it", async () => {
    h.job = draft({ content: JSON.stringify({ title: "T", category: "Blog Post", format: "single" }) });
    const res = await submit();
    expect(res.statusCode).toBe(422);
    expect(res.json().missing).toEqual(["caption", "media"]);
  });

  it("refuses a draft the reviewer sent back until its content changes: 409, and nothing is written", async () => {
    h.job = draft({ approvalStatus: "rejected" });
    const res = await submit();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "NEEDS_CHANGES" });
    expect(call("update")).toHaveLength(0);
  });

  it("after a colleague's edit changed the content, the same draft is a plain draft again and goes to review", async () => {
    h.job = draft({ approvalStatus: "rejected" });
    await patch({ text: "A new caption that answers the review" });
    expect(call("update")[0].args).toMatchObject({ data: { approvalStatus: null, reviewNote: null } });
    h.job = draft({ approvalStatus: null }); // what the row is now
    expect((await submit()).statusCode).toBe(200);
  });

  it("an edit that does not change the content leaves the rejection in place, so the draft still cannot be sent", async () => {
    h.job = draft({ approvalStatus: "rejected" });
    await patch({ scheduledFor: "2030-03-09T01:00:00.000Z" });
    expect((call("update")[0].args as { data: Record<string, unknown> }).data).not.toHaveProperty("approvalStatus");
    expect((await submit()).statusCode).toBe(409);
  });

  it("still refuses a post that is not a draft, and one already in review", async () => {
    h.job = draft({ status: "pending" });
    expect((await submit()).statusCode).toBe(409);
    h.job = draft({ approvalStatus: "pending" });
    expect((await submit()).statusCode).toBe(409);
  });

  it("the design team still never submits", async () => {
    h.role = "designer";
    h.job = draft();
    expect((await submit()).statusCode).toBe(403);
    expect(call("update")).toHaveLength(0);
  });

  // Two sends at the same moment both read "not in review"; only the write can tell which one was first.
  it("the write itself only matches a draft that is not in review and was not sent back, in this workspace", async () => {
    h.job = draft();
    await submit();
    expect(call("update")[0].args).toMatchObject({
      where: { id: "p1", workspaceId: "ws-1", status: "draft", OR: [{ approvalStatus: null }, { approvalStatus: "approved" }] },
    });
  });

  it("the second of two sends at the same moment finds no row to change: 409, one round counted", async () => {
    h.job = draft();
    h.updateError = Object.assign(new Error("Record to update not found."), { code: "P2025" });
    const res = await submit();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "Already awaiting review" });
  });

  it("any other database error is not turned into a 409", async () => {
    h.job = draft();
    h.updateError = Object.assign(new Error("connection lost"), { code: "P1001" });
    expect((await submit()).statusCode).toBe(500);
  });
});

describe("POST /jobs/submit-bulk: a colleague sends several of the head's drafts at once", () => {
  // Sending for approval is a team-mode action: the workspace has Marketing, so approval is on
  beforeEach(() => {
    h.approval = true;
  });

  const ids = ["ckaaaaaaaaaaaaaaaaaaaaaaa", "ckbbbbbbbbbbbbbbbbbbbbbbb", "ckccccccccccccccccccccccc"];
  const bulk = () => app.inject({ method: "POST", url: "/jobs/submit-bulk", payload: { ids } });

  it("submits the complete ones, skips the incomplete with a reason, and never says 'Not your post'", async () => {
    h.jobs = [
      draft({ id: ids[0] }),
      draft({ id: ids[1], content: JSON.stringify({ title: "Only a title" }) }),
      draft({ id: ids[2], status: "pending" }),
    ];
    const res = await bulk();
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.submitted).toEqual([ids[0]]);
    expect(json.skipped.map((s: { reason: string }) => s.reason)).toEqual(["Missing required fields", "Not a draft"]);
    expect(JSON.stringify(json)).not.toContain("Not your post");
  });

  it("skips a draft that was sent back, saying so, and sends the other complete ones", async () => {
    h.jobs = [draft({ id: ids[0], approvalStatus: "rejected" }), draft({ id: ids[1] }), draft({ id: ids[2], status: "pending" })];
    const json = (await bulk()).json();
    expect(json.submitted).toEqual([ids[1]]);
    expect(json.skipped).toEqual([
      expect.objectContaining({ id: ids[0], reason: "Sent back for changes: change it first" }),
      expect.objectContaining({ id: ids[2], reason: "Not a draft" }),
    ]);
  });

  it("e-mails the approvers once for the whole batch, with the posts that were sent and not the skipped ones", async () => {
    h.jobs = [draft({ id: ids[0] }), draft({ id: ids[1], content: JSON.stringify({ title: "Only a title" }) }), draft({ id: ids[2] })];
    await bulk();
    expect(emailed.calls).toEqual([["ws-1", [ids[0], ids[2]], "colleague"]]);
  });

  it("a batch where nothing was sent e-mails nobody", async () => {
    h.jobs = [draft({ id: ids[0], status: "pending" })];
    await bulk();
    expect(emailed.calls).toHaveLength(0);
  });

  it("stamps every submitted draft with who sent it and one more send", async () => {
    h.jobs = [draft({ id: ids[0] }), draft({ id: ids[1] })];
    await bulk();
    const { data } = call("updateMany")[0].args as { data: Record<string, unknown> };
    expect(data).toMatchObject({ approvalStatus: "pending", submittedById: "colleague", submitCount: { increment: 1 } });
    expect(data.submittedAt).toBeInstanceOf(Date);
  });

  it("the write only matches drafts that are still not in review and not sent back, so a double send counts one round", async () => {
    h.jobs = [draft({ id: ids[0] })];
    await bulk();
    expect(call("updateMany")[0].args).toMatchObject({
      where: { id: { in: [ids[0]] }, workspaceId: "ws-1", status: "draft", OR: [{ approvalStatus: null }, { approvalStatus: "approved" }] },
    });
  });

  it("only the drafts of this workspace are read", async () => {
    h.jobs = [];
    await bulk();
    expect(call("findMany")[0].args).toMatchObject({ where: { workspaceId: "ws-1" } });
  });

  it("the design team still cannot", async () => {
    h.role = "designer";
    expect((await bulk()).statusCode).toBe(403);
  });
});

describe("POST /jobs: with approval on, Marketing saves a draft and sends it for approval; it never schedules on create", () => {
  // Sending for approval is a team-mode action: the workspace has Marketing, so approval is on
  beforeEach(() => {
    h.approval = true;
  });

  const create = (payload: object) =>
    app.inject({ method: "POST", url: "/jobs", payload: { content: { text: "Caption" }, accountIds: ["ckaaaaaaaaaaaaaaaaaaaaaaa"], ...payload } });
  const created = () => (call("create")[0].args as { data: Record<string, unknown> }).data;

  it("a member's schedule is refused with SUBMIT_REQUIRED, and nothing is written (no \"in review\" post without a snapshot)", async () => {
    const res = await create({ scheduledFor: "2030-01-01T01:00:00.000Z" });
    expect([res.statusCode, res.json().code]).toEqual([403, "SUBMIT_REQUIRED"]);
    expect(call("create")).toHaveLength(0);
  });

  it("a member's plain draft is saved as a draft with no review stamp", async () => {
    expect((await create({ draft: true })).statusCode).toBe(201);
    expect(created()).toMatchObject({ status: "draft" });
    expect(created()).not.toHaveProperty("approvalStatus");
    expect(created()).not.toHaveProperty("submittedAt");
  });

  it("an owner or admin schedules as before (they are the approvers)", async () => {
    for (const role of ["owner", "admin"]) {
      h.calls = [];
      h.role = role;
      expect((await create({ scheduledFor: "2030-01-01T01:00:00.000Z" })).statusCode).toBe(201);
      expect(created()).toMatchObject({ status: "pending" });
    }
  });
});

describe("the history of a post: who did what, written by the routes", () => {
  // Sending for approval is a team-mode action: the workspace has Marketing, so approval is on
  beforeEach(() => {
    h.approval = true;
  });

  const rows = (action: string) => fakeActivity.rows.filter((r) => r.action === action) as Array<{ actorId: string; postJobId: string; workspaceId: string; fields: string[]; changes: Record<string, { from: unknown; to: unknown }> | null; note: string | null }>;

  it("an edit records the person, the fields that changed, and the value before and after", async () => {
    h.job = draft();
    await patch({ title: "A better title", text: "Caption" }); // the caption is sent with the value it already has
    expect(rows("edited")).toHaveLength(1);
    expect(rows("edited")[0]).toMatchObject({ actorId: "colleague", postJobId: "p1", workspaceId: "ws-1", fields: ["title"], changes: { title: { from: "T", to: "A better title" } } });
  });

  it("a re-save of the same values records nothing", async () => {
    h.job = draft();
    await patch({ title: "T", text: "Caption" });
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("a new date, a new comment and a changed channel are recorded as fields too", async () => {
    h.job = draft();
    await patch({ scheduledFor: "2030-04-01T01:00:00.000Z", commentText: "First comment", accountIds: ["ckaaaaaaaaaaaaaaaaaaaaaaa"] });
    const [row] = rows("edited");
    expect(row.fields.sort()).toEqual(["accounts", "commentText", "scheduledFor"]);
    expect(row.changes!.scheduledFor).toEqual({ from: "2030-03-07T01:00:00.000Z", to: "2030-04-01T01:00:00.000Z" });
  });

  it("an edit that is refused (a post in review is read-only for Marketing) records nothing", async () => {
    h.job = draft({ approvalStatus: "pending" });
    expect((await patch({ text: "Edited" })).statusCode).toBe(403);
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("opening the Studio (the link to its design) is not an edit", async () => {
    h.job = draft();
    await patch({ canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: "ckddddddddddddddddddddddd" });
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("a send for approval records who sent it", async () => {
    h.job = draft();
    await submit();
    expect(fakeActivity.actions("p1")).toEqual(["submitted"]);
    expect(rows("submitted")[0].actorId).toBe("colleague");
  });

  it("a bulk send records one row for each post that went, and none for the skipped", async () => {
    const ids = ["ckaaaaaaaaaaaaaaaaaaaaaaa", "ckbbbbbbbbbbbbbbbbbbbbbbb"];
    h.jobs = [draft({ id: ids[0] }), draft({ id: ids[1], content: JSON.stringify({ title: "Only a title" }) })];
    await app.inject({ method: "POST", url: "/jobs/submit-bulk", payload: { ids } });
    expect(fakeActivity.rows.map((r) => [r.postJobId, r.action])).toEqual([[ids[0], "submitted"]]);
  });

  it("a bulk send writes its history in ONE insert, however many posts it holds (no query per post)", async () => {
    const ids = ["ckaaaaaaaaaaaaaaaaaaaaaaa", "ckbbbbbbbbbbbbbbbbbbbbbbb", "ckccccccccccccccccccccccc"];
    h.jobs = ids.map((id) => draft({ id }));
    await app.inject({ method: "POST", url: "/jobs/submit-bulk", payload: { ids } });
    expect(fakeActivity.rows).toHaveLength(3);
    expect(fakeActivity.inserts).toBe(1);
  });

  it("a created draft records its author, and a refused create records nothing", async () => {
    h.role = "member";
    h.approval = true;
    const ok = await app.inject({ method: "POST", url: "/jobs", payload: { draft: true, accountIds: ["ckaaaaaaaaaaaaaaaaaaaaaaa"], content: { text: "Caption" } } });
    expect(ok.statusCode).toBe(201);
    expect(fakeActivity.actions()).toEqual(["created"]);
    fakeActivity.reset();
    const refused = await app.inject({ method: "POST", url: "/jobs", payload: { draft: false, scheduledFor: "2030-01-01T01:00:00.000Z", accountIds: ["ckaaaaaaaaaaaaaaaaaaaaaaa"], content: { text: "Caption" } } });
    expect(refused.statusCode).toBe(403);
    expect(fakeActivity.rows).toHaveLength(0);
  });
});
