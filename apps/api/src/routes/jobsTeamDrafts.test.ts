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
  /** the PATCH's guarded write finds no row: someone approved, sent or moved the post meanwhile */
  raced: false,
  /** the accounts this person may not post to */
  notAllowed: [] as string[],
  /** what the transaction reads back for the post (a PATCH that landed after the submit's first read), over the stored row */
  fresh: null as null | Record<string, unknown>,
  /** the same, for one post of a bulk send (by id) */
  freshById: {} as Record<string, Record<string, unknown>>,
  /** the targets as the transaction reads them (default: the post's own, all pending) */
  present: null as null | Array<{ id: string; accountId: string; status: string }>,
  /** the post's newest submission as the PATCH / submit read it (status, content, commentText, targets, instanceVersion) */
  latest: null as null | Record<string, unknown>,
  /** the templates the workspace holds (id, format, workspaceId): the format/template guard reads them in ONE query */
  templates: [] as Array<{ id: string; format: string | null; workspaceId: string }>,
  /** the templates as the TRANSACTION reads them (the committed state under the lock); null = the same as `templates` */
  txTemplatesOverride: null as null | Array<{ id: string; format: string | null; workspaceId: string }>,
  /** the post content as the transaction reads it under the lock; null = the stored one */
  txContent: null as null | string,
}));

// who may post to which account is tested in lib/accountAccess.test.ts; here nobody is limited to a group
vi.mock("../lib/accountAccess.js", () => ({ accountsNotAllowed: async (_u: string, _w: string, ids: string[]) => ids.filter((i) => h.notAllowed.includes(i)), ACCOUNT_NOT_ALLOWED: { error: "not allowed", code: "ACCOUNT_NOT_ALLOWED" } }));
vi.mock("../lib/prisma.js", () => {
  const record = (fn: string, result: (args: unknown) => unknown) =>
    vi.fn(async (args: unknown) => {
      h.calls.push({ fn, args });
      return result(args);
    });
  /** the post as the database holds it after the last guarded write: the stored row with that write's data on top */
  const reread = (id?: string) => {
    // a bulk send holds several posts (h.jobs, by id); a single send holds h.job
    const base = (id ? h.jobs.find((j) => j.id === id) : undefined) ?? h.job;
    const wrote = h.calls.filter((c) => c.fn === "updateMany" && (!id || !h.jobs.length || (c.args as { where?: { id?: string } }).where?.id === id)).at(-1)?.args as { data?: object } | undefined;
    const job = base as { targets: Array<{ account: object }> };
    return { ...base, ...(wrote?.data ?? {}), ...(h.fresh ?? {}), ...(id ? h.freshById[id] ?? {} : {}), targets: ((h.fresh?.targets as typeof job.targets | undefined) ?? job.targets).map((t) => ({ ...t, account: { displayName: "Acc", ...t.account } })) };
  };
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
        updateMany: record("updateMany", () => ({ count: h.raced ? 0 : 1 })),
        create: record("create", (args) => ({ id: "new", ...(args as { data: object }).data })),
        findUniqueOrThrow: async (args?: { where?: { id?: string } }) => reread(args?.where?.id),
      },
      workspace: { findUnique: record("workspace.findUnique", () => ({ approvalRequired: true, plan: "pro" })) },
      template: {
        findMany: record("template.findMany", (args) => {
          const where = (args as { where: { id: { in: string[] }; workspaceId: string } }).where;
          return h.templates.filter((t) => where.id.in.includes(t.id) && t.workspaceId === where.workspaceId).map(({ id, format }) => ({ id, format }));
        }),
      },
      // The rejected branch reads the newest submission (a Canvas correction or a changed snapshot can prove itself); PATCH reads its status.
      contentSubmission: { findFirst: record("contentSubmission.findFirst", () => h.latest) },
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
          return { id: "p1", content: h.txContent ?? h.job?.content, ...(args as { data: object }).data };
        }),
        // the content as the transaction reads it under the lock (default: the stored one; txContent = a write that landed after the route's first read)
        findFirst: async () => (h.job ? { content: h.txContent ?? h.job.content } : null),
        // the PATCH's guarded write, and the re-read of the post that it and the submit make in the same transaction
        updateMany: record("updateMany", () => ({ count: h.raced ? 0 : 1 })),
        findUniqueOrThrow: async (args?: { where?: { id?: string } }) => reread(args?.where?.id),
      },
      postJobTarget: {
        findMany: async () => h.present ?? ((h.job?.targets ?? []) as Array<{ id?: string; accountId: string }>).map((t, i) => ({ id: t.id ?? `t${i + 1}`, accountId: t.accountId, status: "pending" })),
        deleteMany: record("target.deleteMany", () => ({})),
        createMany: record("target.createMany", () => ({})),
      },
      contentSubmission: {
        findMany: async () => [],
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
      revisionStudioLink: { findMany: async () => [] }, // a resubmitted post clears its Revision Studio links
      reviewCommentDraft: { deleteMany: async () => ({ count: 0 }) },
      template: { findMany: record("template.findMany", (args) => {
        const where = (args as { where: { id: { in: string[] }; workspaceId: string } }).where;
        return (h.txTemplatesOverride ?? h.templates).filter((t) => where.id.in.includes(t.id) && t.workspaceId === where.workspaceId).map(({ id, format }) => ({ id, format }));
      }) },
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
  // a.jpg belongs to the head of marketing (it is on the draft); new.jpg was uploaded by the colleague who is editing
  h.uploads = fakeUploads([
    { url: "/uploads/a.jpg", userId: "head-of-marketing", claimedAt: new Date() },
    { url: "/uploads/new.jpg", userId: "colleague", claimedAt: null },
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
  h.raced = false;
  h.notAllowed = [];
  h.fresh = null;
  h.freshById = {};
  h.present = null;
  h.latest = null;
  h.templates = [];
  h.txTemplatesOverride = null;
  h.txContent = null;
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
  content: JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.jpg"] }),
  targets: [{ accountId: "acc-1", account: { platform: "instagram" } }],
  designRequest: null,
  ...patch,
});

/** A complete draft that also carries a persisted Design Path (Path A, direct upload), so it may be sent for approval. */
const sendable = (patchRow: Record<string, unknown> = {}) => draft({ designSource: "direct_upload", ...patchRow });

const patch = (body: object) => app.inject({ method: "PATCH", url: "/jobs/p1", payload: body });
const call = (fn: string) => h.calls.filter((c) => c.fn === fn);

describe("PATCH /jobs/:id: a colleague edits a draft the head of marketing uploaded", () => {
  it("a plain draft: allowed", async () => {
    h.job = draft();
    const res = await patch({ title: "A better title" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse((call("updateMany")[0].args as { data: { content: string } }).data.content).title).toBe("A better title");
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
    expect(call("updateMany")).toHaveLength(0);
  });

  it("a date-only change by a manager does not pull it back out of review", async () => {
    h.role = "admin";
    h.job = draft({ approvalStatus: "pending" });
    await patch({ scheduledFor: "2030-03-09T01:00:00.000Z" });
    expect((call("updateMany")[0].args as { data: Record<string, unknown> }).data).not.toHaveProperty("approvalStatus");
  });

  it("an approved post is still locked for Marketing, a colleague's or their own", async () => {
    h.job = draft({ status: "pending", approvalStatus: "approved" });
    expect((await patch({ title: "x" })).statusCode).toBe(403);
    h.viewer = "head-of-marketing";
    expect((await patch({ title: "x" })).statusCode).toBe(403);
    expect(call("updateMany")).toHaveLength(0);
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
    expect(call("updateMany")).toHaveLength(0);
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
    expect(call("updateMany")).toHaveLength(0);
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
    await patch({ mediaUrls: ["/uploads/a.jpg", "/uploads/new.jpg"] });
    const claim = call("upload.updateMany");
    expect(claim).toHaveLength(1);
    const args = claim[0].args as { where: Record<string, unknown>; data: { claimedAt: unknown } };
    // only the picture that is new in this edit is claimed, by the editor; the one the draft already held is only locked
    expect(args.where).toEqual({ url: { in: ["/uploads/new.jpg"] }, userId: "colleague" });
    expect(args.data.claimedAt).toBeInstanceOf(Date);
    expect(h.uploads!.rows.get("/uploads/new.jpg")!.claimedAt).toBeInstanceOf(Date);
  });

  it("a picture that was removed (or never uploaded by the editor) is refused with a 409 and the post is not changed", async () => {
    h.job = draft();
    const res = await patch({ mediaUrls: ["/uploads/a.jpg", "/uploads/gone.jpg"] });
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

  it("an edit takes up to 20 files like a new post does, and refuses the 21st with a 400", async () => {
    h.job = draft();
    const files = (n: number) => Array.from({ length: n }, (_, i) => `/uploads/slide-${i}.jpg`);
    expect((await patch({ mediaUrls: files(21) })).statusCode).toBe(400);
    expect((await patch({ mediaUrls: files(20) })).statusCode).not.toBe(400);
  });

  it("removing every picture claims nothing", async () => {
    h.job = draft();
    await patch({ mediaUrls: [] });
    expect(call("upload.updateMany")).toHaveLength(0);
  });

  it("a file a colleague removes from the draft goes when it is the author's and nothing else uses it, so no row points at a deleted file", async () => {
    h.job = draft();
    await patch({ mediaUrls: [] });
    expect(storage.delete).toHaveBeenCalledWith("/uploads/a.jpg");
    const where = (call("upload.deleteMany")[0].args as { where: Record<string, unknown> }).where;
    expect(where).toEqual({ url: { in: ["/uploads/a.jpg"] } });
    expect(h.uploads!.rows.has("/uploads/a.jpg")).toBe(false);
  });
});

describe("POST /jobs: the pictures of a new post", () => {
  const ACCOUNT = "cmw0000000000000000000000";
  const create = (mediaUrls: string[]) =>
    app.inject({ method: "POST", url: "/jobs", payload: { draft: true, accountIds: [ACCOUNT], content: { text: "Caption", mediaUrls } } });

  it("are claimed by the person who made it, in the transaction that stores the post", async () => {
    h.viewer = "head-of-marketing";
    const res = await create(["/uploads/a.jpg"]);
    expect(res.statusCode).toBe(201);
    const claim = call("upload.updateMany");
    expect(claim).toHaveLength(1);
    expect((claim[0].args as { where: unknown }).where).toEqual({ url: { in: ["/uploads/a.jpg"] }, userId: "head-of-marketing" });
    // the lock comes before the post is written: the order is lock, claim, create
    const order = h.uploads!.log.map((l) => l.fn);
    expect(order[0]).toBe("lock");
    expect(h.calls.map((c) => c.fn).indexOf("upload.updateMany")).toBeLessThan(h.calls.map((c) => c.fn).indexOf("create"));
  });

  it("a post takes up to 20 files for every plan (an Instagram carousel), and the 21st is refused with a 400", async () => {
    h.viewer = "head-of-marketing";
    const files = (n: number) => Array.from({ length: n }, (_, i) => `/uploads/slide-${i}.jpg`);
    const twenty = await create(files(20));
    expect(twenty.statusCode).not.toBe(400); // the count passes (these fake files are nobody's, so it stops later, at the claim)
    expect(twenty.statusCode).not.toBe(402);
    const tooMany = await create(files(21));
    expect(tooMany.statusCode).toBe(400);
    expect(JSON.stringify(tooMany.json())).toMatch(/20/);
  });

  it("a picture the person did not upload, or that was removed, refuses the post with a 409 and stores nothing", async () => {
    h.viewer = "head-of-marketing";
    expect((await create(["/uploads/new.jpg"])).statusCode).toBe(409); // another person's upload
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
      expect((await create(["https://api.example.test/uploads/a.jpg"])).statusCode).toBe(201);
      expect(JSON.parse((call("create")[0].args as { data: { content: string } }).data.content).mediaUrls).toEqual(["/uploads/a.jpg"]);
    } finally {
      delete process.env.PUBLIC_API_URL;
    }
  });

  it("a post with no pictures claims nothing", async () => {
    expect((await create([])).statusCode).toBe(201);
    expect(call("upload.updateMany")).toHaveLength(0);
  });
});

// The still of a video (content.videoPosters): the bell draws it, so it is checked like a picture and kept alive like one.
describe("videoPosters: the still of a video", () => {
  const ACCOUNT = "cmw0000000000000000000000";
  const mine = (url: string, userId = "head-of-marketing") => h.uploads!.rows.set(url, { url, userId, claimedAt: null });
  const create = (videoPosters: unknown, mediaUrls = ["/uploads/v.mp4"]) =>
    app.inject({ method: "POST", url: "/jobs", payload: { draft: true, accountIds: [ACCOUNT], content: { text: "Caption", mediaUrls, videoPosters } } });
  const withVideo = (videoPosters: Record<string, string> = { "/uploads/v.mp4": "/uploads/p.jpg" }) =>
    draft({ content: JSON.stringify({ title: "T", mediaUrls: ["/uploads/v.mp4"], videoPosters }) });
  const storedContent = () => JSON.parse((call("updateMany")[0].args as { data: { content: string } }).data.content) as Record<string, unknown>;

  beforeEach(() => {
    mine("/uploads/v.mp4");
    mine("/uploads/p.jpg");
  });

  it("a new post stores the map and claims the video and its still in the same transaction", async () => {
    h.viewer = "head-of-marketing";
    const res = await create({ "/uploads/v.mp4": "/uploads/p.jpg" });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse((call("create")[0].args as { data: { content: string } }).data.content).videoPosters).toEqual({ "/uploads/v.mp4": "/uploads/p.jpg" });
    expect((call("upload.updateMany")[0].args as { where: { url: { in: string[] } } }).where.url.in.sort()).toEqual(["/uploads/p.jpg", "/uploads/v.mp4"]);
  });

  it("a still that is not the person's upload is refused (409), an outside address too (400), and nothing is stored", async () => {
    h.viewer = "head-of-marketing";
    mine("/uploads/theirs.jpg", "someone-else");
    expect((await create({ "/uploads/v.mp4": "/uploads/theirs.jpg" })).statusCode).toBe(409);
    const external = await create({ "/uploads/v.mp4": "https://example.com/p.jpg" });
    expect([external.statusCode, external.json().code]).toEqual([400, "INVALID_MEDIA_URL"]);
    expect(call("create")).toHaveLength(0);
  });

  it("a key that is not a video of the post, or a value that is a video or unsafe, is a 400 and nothing is stored", async () => {
    h.viewer = "head-of-marketing";
    for (const map of [{ "/uploads/other.mp4": "/uploads/p.jpg" }, { "/uploads/v.mp4": "/uploads/v.mp4" }, { "/uploads/v.mp4": "javascript:alert(1)" }, { "/uploads/v.mp4": "/uploads/a/b/p.jpg" }]) {
      const res = await create(map);
      expect([res.statusCode, res.json().code], JSON.stringify(map)).toEqual([400, "INVALID_VIDEO_POSTER"]);
    }
    expect((await create("x")).statusCode).toBe(400);
    expect(call("create")).toHaveLength(0);
  });

  it("an edit that sends a map claims the new still, and refuses a bad key before writing", async () => {
    mine("/uploads/p2.jpg", "colleague");
    h.job = withVideo();
    const bad = await patch({ videoPosters: { "/uploads/nope.mp4": "/uploads/p2.jpg" } });
    expect([bad.statusCode, bad.json().code]).toEqual([400, "INVALID_VIDEO_POSTER"]);
    expect(call("updateMany")).toHaveLength(0);
    expect((await patch({ videoPosters: { "/uploads/v.mp4": "/uploads/p2.jpg" } })).statusCode).toBe(200);
    expect(storedContent().videoPosters).toEqual({ "/uploads/v.mp4": "/uploads/p2.jpg" });
    // only the new still is claimed; the video and the old still are only locked
    expect((call("upload.updateMany")[0].args as { where: unknown }).where).toEqual({ url: { in: ["/uploads/p2.jpg"] }, userId: "colleague" });
  });

  it("replacing the still releases the old one when nothing else uses it; clearing the map drops the key", async () => {
    mine("/uploads/p2.jpg", "colleague");
    h.job = withVideo();
    await patch({ videoPosters: { "/uploads/v.mp4": "/uploads/p2.jpg" } });
    expect(storage.delete).toHaveBeenCalledWith("/uploads/p.jpg");
    expect(storage.delete).not.toHaveBeenCalledWith("/uploads/v.mp4");
    h.calls = [];
    expect((await patch({ videoPosters: {} })).statusCode).toBe(200);
    expect(storedContent()).not.toHaveProperty("videoPosters");
  });

  it("an edit that removes the video prunes its entry and releases the still with it; one that keeps the video leaves the map alone", async () => {
    h.job = withVideo();
    await patch({ mediaUrls: ["/uploads/v.mp4"], title: "Same video" });
    expect(call("updateMany")).toHaveLength(1);
    expect(storedContent().videoPosters).toEqual({ "/uploads/v.mp4": "/uploads/p.jpg" });
    h.calls = [];
    await patch({ mediaUrls: [] });
    expect(storedContent()).not.toHaveProperty("videoPosters");
    expect(storage.delete).toHaveBeenCalledWith("/uploads/p.jpg");
    expect(storage.delete).toHaveBeenCalledWith("/uploads/v.mp4");
  });
});

// Supporting assets (Generate Design, Step 3): files kept with the post for the AI and the designer. Checked and claimed like a
// picture, but never publish media: mediaUrls, the file limits and the platform checks do not see them.
describe("supportingAssets: uploaded files kept with the post", () => {
  const ACCOUNT = "cmw0000000000000000000000";
  const own = (url: string, userId = "colleague") => h.uploads!.rows.set(url, { url, userId, claimedAt: null });
  const asset = (url: string, over: Record<string, unknown> = {}) => ({ url, name: "port_crane.jpg", size: 2_400_000, type: "image/jpeg", ...over });
  const create = (supportingAssets: unknown, content: object = {}) =>
    app.inject({ method: "POST", url: "/jobs", payload: { draft: true, accountIds: [ACCOUNT], content: { text: "Caption", supportingAssets, ...content } } });
  const created = () => JSON.parse((call("create")[0].args as { data: { content: string } }).data.content) as Record<string, unknown>;
  const stored = () => JSON.parse((call("updateMany")[0].args as { data: { content: string } }).data.content) as Record<string, unknown>;
  const withAssets = (assets: unknown[], extra: object = {}) =>
    draft({ content: JSON.stringify({ title: "T", mediaUrls: ["/uploads/a.jpg"], assetNotes: "https://drive.example/logo", format: "single", supportingAssets: assets, ...extra }) });

  beforeEach(() => {
    own("/uploads/s1.jpg");
    own("/uploads/s2.png");
  });

  it("a new post stores the list in the order sent, claims each file in the same transaction, and leaves mediaUrls alone", async () => {
    const list = [asset("/uploads/s2.png", { name: "brief.png", type: "image/png", size: 0 }), asset("/uploads/s1.jpg")];
    expect((await create(list)).statusCode).toBe(201);
    expect(created().supportingAssets).toEqual(list);
    expect(created().mediaUrls).toEqual([]);
    const claim = (call("upload.updateMany")[0].args as { where: { url: { in: string[] }; userId: string } }).where;
    expect([[...claim.url.in].sort(), claim.userId]).toEqual([["/uploads/s1.jpg", "/uploads/s2.png"], "colleague"]);
    expect(h.calls.map((c) => c.fn).indexOf("upload.updateMany")).toBeLessThan(h.calls.map((c) => c.fn).indexOf("create"));
  });

  it("no file-count rule: more than 20 files are accepted (they are not media)", async () => {
    const many = Array.from({ length: 25 }, (_, i) => { own(`/uploads/m${i}.jpg`); return asset(`/uploads/m${i}.jpg`, { name: `m${i}.jpg` }); });
    expect((await create(many)).statusCode).toBe(201);
    expect((created().supportingAssets as unknown[]).length).toBe(25);
  });

  it("the API's own address in front of an upload is stored as the path", async () => {
    process.env.PUBLIC_API_URL = "https://api.example.test";
    try {
      expect((await create([asset("https://api.example.test/uploads/s1.jpg")])).statusCode).toBe(201);
      expect((created().supportingAssets as { url: string }[])[0].url).toBe("/uploads/s1.jpg");
    } finally {
      delete process.env.PUBLIC_API_URL;
    }
  });

  it("a new post with a PDF is a 400 and nothing is stored", async () => {
    const res = await create([asset("/uploads/s2.png", { name: "a.pdf", type: "application/pdf" })]);
    expect(res.statusCode).toBe(400);
    expect(call("create")).toHaveLength(0);
  });

  it("a malformed list is a 400 and nothing is stored", async () => {
    const ok = asset("/uploads/s1.jpg");
    const bad: unknown[] = [
      "x", { url: ok.url }, [{ ...ok, name: undefined }], [{ ...ok, name: "   " }], [{ ...ok, name: "n".repeat(256) }], [{ ...ok, type: "image/gif" }], [{ ...ok, type: "text/html" }], [{ ...ok, type: "application/pdf" }],
      [{ ...ok, size: -1 }], [{ ...ok, size: 10_000_001 }], [{ ...ok, size: 1.5 }], [{ ...ok, size: "5" }], [{ ...ok, url: "" }], [{ ...ok, url: 5 }], [{ ...ok, extra: true }], [null], ["/uploads/s1.jpg"],
    ];
    for (const list of bad) expect((await create(list)).statusCode, JSON.stringify(list)).toBe(400);
    expect(call("create")).toHaveLength(0);
  });

  it("a file that is not the person's upload is a 409 (MEDIA_UNAVAILABLE); an outside address is a 400; nothing is stored", async () => {
    own("/uploads/theirs.png", "someone-else");
    for (const url of ["/uploads/theirs.png", "/uploads/never.png"]) {
      const res = await create([asset(url, { type: "image/png" })]);
      expect([res.statusCode, res.json().code], url).toEqual([409, "MEDIA_UNAVAILABLE"]);
    }
    for (const url of ["https://example.com/a.png", "javascript:alert(1)", "/uploads/../../etc/passwd"]) {
      const res = await create([asset(url)]);
      expect([res.statusCode, res.json().code], url).toEqual([400, "INVALID_MEDIA_URL"]);
    }
    expect(call("create")).toHaveLength(0);
  });

  it("an edit saves the list whole and in order, keeps assetNotes, mediaUrls and the rest, and claims only the new file", async () => {
    h.job = withAssets([asset("/uploads/old.pdf", { name: "old.pdf", type: "application/pdf" })]);
    own("/uploads/old.pdf", "head-of-marketing");
    const list = [asset("/uploads/old.pdf", { name: "old.pdf", type: "application/pdf" }), asset("/uploads/s1.jpg")];
    expect((await patch({ supportingAssets: list })).statusCode).toBe(200);
    expect(stored()).toMatchObject({ title: "T", mediaUrls: ["/uploads/a.jpg"], assetNotes: "https://drive.example/logo", format: "single", supportingAssets: list });
    // the kept file is only locked; the new one is claimed by the editor; mediaUrls files are not touched
    expect((call("upload.updateMany")[0].args as { where: unknown }).where).toEqual({ url: { in: ["/uploads/s1.jpg"] }, userId: "colleague" });
  });

  it("an edit that does not send the list keeps it, and claims nothing for it", async () => {
    const list = [asset("/uploads/old.pdf", { name: "old.pdf", type: "application/pdf" })];
    h.job = withAssets(list);
    expect((await patch({ title: "Only the title" })).statusCode).toBe(200);
    expect(stored()).toMatchObject({ title: "Only the title", supportingAssets: list });
    expect(call("upload.updateMany")).toHaveLength(0);
  });

  it("an existing file is accepted unchanged even with no Upload row (an older post is kept as it is)", async () => {
    const kept = asset("/uploads/legacy.pdf", { name: "legacy.pdf", type: "application/pdf" });
    h.job = withAssets([kept]);
    expect((await patch({ supportingAssets: [kept] })).statusCode).toBe(200);
  });

  it("a PDF is legacy: an edit may resend the stored one unchanged next to a new photo, never add or change one", async () => {
    const legacy = asset("/uploads/old.pdf", { name: "old.pdf", type: "application/pdf" });
    h.job = withAssets([legacy]);
    own("/uploads/s2.pdf");
    for (const list of [
      [legacy, asset("/uploads/s2.pdf", { name: "new.pdf", type: "application/pdf" })],
      [{ ...legacy, name: "renamed.pdf" }],
      [{ ...legacy, size: 5 }],
      [{ ...legacy, url: "/uploads/s2.pdf" }],
      [asset("/uploads/old.pdf", { name: "old.pdf", type: "image/png" }), asset("/uploads/s1.jpg", { type: "application/pdf" })],
    ]) {
      const res = await patch({ supportingAssets: list });
      expect([res.statusCode, res.json().code], JSON.stringify(list)).toEqual([400, "SUPPORTING_ASSET_PDF"]);
    }
    expect(call("updateMany")).toHaveLength(0);
    // a post with no PDF stored cannot receive one either
    h.job = withAssets([]);
    expect((await patch({ supportingAssets: [legacy] })).json().code).toBe("SUPPORTING_ASSET_PDF");
    expect(call("updateMany")).toHaveLength(0);
  });

  it("a file that is someone else's or gone is a 409 and the post is not written", async () => {
    h.job = withAssets([]);
    own("/uploads/theirs.png", "someone-else");
    for (const url of ["/uploads/theirs.png", "/uploads/never.png"]) {
      const res = await patch({ supportingAssets: [asset(url, { type: "image/png" })] });
      expect([res.statusCode, res.json().code], url).toEqual([409, "MEDIA_UNAVAILABLE"]);
    }
    const external = await patch({ supportingAssets: [asset("https://example.com/a.png")] });
    expect([external.statusCode, external.json().code]).toEqual([400, "INVALID_MEDIA_URL"]);
    expect((await patch({ supportingAssets: [{ ...asset("/uploads/s1.jpg"), type: "image/webp" }] })).statusCode).toBe(400);
    expect(call("updateMany")).toHaveLength(0);
  });

  it("clearing the list stores [] and releases the file the author uploaded when nothing else uses it; the pictures stay", async () => {
    own("/uploads/old.pdf", "head-of-marketing");
    h.job = withAssets([asset("/uploads/old.pdf", { name: "old.pdf", type: "application/pdf" })]);
    expect((await patch({ supportingAssets: [] })).statusCode).toBe(200);
    expect(stored()).toMatchObject({ supportingAssets: [], mediaUrls: ["/uploads/a.jpg"], assetNotes: "https://drive.example/logo" });
    expect(storage.delete).toHaveBeenCalledWith("/uploads/old.pdf");
    expect(storage.delete).not.toHaveBeenCalledWith("/uploads/a.jpg");
  });

  it("removing only the legacy PDF is allowed: the photos keep their order and only the PDF's file is released", async () => {
    own("/uploads/old.pdf", "head-of-marketing");
    own("/uploads/s1.jpg", "head-of-marketing");
    own("/uploads/s2.png", "head-of-marketing");
    const pdf = asset("/uploads/old.pdf", { name: "old.pdf", type: "application/pdf" });
    const [p2, p1] = [asset("/uploads/s2.png", { type: "image/png" }), asset("/uploads/s1.jpg")];
    h.job = withAssets([p2, pdf, p1]);
    expect((await patch({ supportingAssets: [p2, p1] })).statusCode).toBe(200);
    expect((stored().supportingAssets as { url: string }[]).map((a) => a.url)).toEqual(["/uploads/s2.png", "/uploads/s1.jpg"]);
    expect(storage.delete.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["/uploads/old.pdf"]);
  });

  it("it is a normal content edit: a post in review stays closed to Marketing, and the design team cannot edit", async () => {
    h.job = withAssets([], { }) as Record<string, unknown>;
    h.job.approvalStatus = "pending";
    const inReview = await patch({ supportingAssets: [asset("/uploads/s1.jpg")] });
    expect([inReview.statusCode, inReview.json().code]).toEqual([403, "IN_REVIEW"]);
    h.job.approvalStatus = null;
    h.role = "designer";
    expect((await patch({ supportingAssets: [asset("/uploads/s1.jpg")] })).statusCode).toBe(403);
    expect(call("updateMany")).toHaveLength(0);
  });

  it("a real change sends a post that was sent back out of its rejected state like any content edit", async () => {
    h.job = withAssets([]);
    h.job.approvalStatus = "rejected";
    await patch({ supportingAssets: [asset("/uploads/s1.jpg")] });
    expect((call("updateMany")[0].args as { data: Record<string, unknown> }).data).toMatchObject({ approvalStatus: null });
  });
});

const submit = () => app.inject({ method: "POST", url: "/jobs/p1/submit" });

describe("POST /jobs/:id/submit: a colleague sends the head's draft for review", () => {
  // Sending for approval is a team-mode action: the workspace has Marketing, so approval is on
  beforeEach(() => {
    h.approval = true;
  });

  it("is allowed when the draft has everything the review needs", async () => {
    h.job = sendable();
    const res = await submit();
    expect(res.statusCode).toBe(200);
    expect(call("update")[0].args).toMatchObject({ data: { approvalStatus: "pending" } });
  });

  it("asks for the e-mail to the approvers, for this post and from this sender", async () => {
    h.job = sendable();
    expect((await submit()).statusCode).toBe(200);
    expect(emailed.calls).toEqual([["ws-1", ["p1"], "colleague"]]);
  });

  it("a send that is refused (missing field) e-mails nobody", async () => {
    h.job = sendable({ content: JSON.stringify({ title: "Only a title" }) });
    expect((await submit()).statusCode).toBeGreaterThanOrEqual(400);
    expect(emailed.calls).toHaveLength(0);
  });

  it("an e-mail that fails never fails the send", async () => {
    emailed.fail = true;
    h.job = sendable();
    expect((await submit()).statusCode).toBe(200);
  });

  it("records who sent it, when, and that this is one more send (round 2 after a revision)", async () => {
    h.job = sendable();
    await submit();
    const { data } = call("update")[0].args as { data: Record<string, unknown> };
    expect(data).toMatchObject({ submittedById: "colleague", submitCount: { increment: 1 } });
    expect(data.submittedAt).toBeInstanceOf(Date);
  });

  it("still refuses a draft that lacks a field, naming it", async () => {
    h.job = sendable({ content: JSON.stringify({ title: "T", category: "Blog Post", format: "single" }) });
    const res = await submit();
    expect(res.statusCode).toBe(422);
    expect(res.json().missing).toEqual(["caption", "media"]);
  });

  it("refuses a draft the reviewer sent back until its content changes: 409, and nothing is written", async () => {
    h.job = sendable({ approvalStatus: "rejected" });
    const res = await submit();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "NEEDS_CHANGES" });
    expect(call("update")).toHaveLength(0);
  });

  describe("a rejected draft whose content differs from the snapshot the admin sent back (revision edit, preserveRejection)", () => {
    const SNAP = { title: "T", text: "Caption", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.jpg"] };
    const sentBack = (patchSnap: Record<string, unknown> = {}) => (h.latest = { status: "changes_requested", instanceVersion: null, content: SNAP, commentText: null, targets: [{ accountId: "acc-1", platform: "instagram", displayName: "Acc" }], ...patchSnap });

    it("unchanged since the snapshot (even with a re-ordered, empty-filled copy): NEEDS_CHANGES, nothing written", async () => {
      h.job = sendable({ approvalStatus: "rejected", content: JSON.stringify({ mediaUrls: ["/uploads/a.jpg"], format: "single", category: "Blog Post", text: "Caption", title: "T", perAccount: {}, canvasInstanceId: null }) });
      sentBack({ content: { ...SNAP, canvasTemplateId: "tpl" } }); // the Studio link is not a correction
      const res = await submit();
      expect([res.statusCode, res.json().code]).toEqual([409, "NEEDS_CHANGES"]);
      expect(call("update")).toHaveLength(0);
      expect(call("contentSubmission.create")).toHaveLength(0);
    });

    it.each([
      ["the caption", { content: JSON.stringify({ ...SNAP, text: "Fixed caption" }) }, {}],
      ["the pictures", { content: JSON.stringify({ ...SNAP, mediaUrls: ["/uploads/a.jpg", "/uploads/new.jpg"] }) }, {}],
      ["the first comment", {}, { commentText: "Added comment" }],
      ["the channels (another account)", { targets: [{ accountId: "acc-2", account: { platform: "instagram" } }] }, {}],
      ["the channels (one more account)", { targets: [{ accountId: "acc-1", account: { platform: "instagram" } }, { accountId: "acc-2", account: { platform: "instagram" } }] }, {}],
    ])("a different %s than the snapshot is the proof: one new submission, the post goes back to review", async (_n, jobPatch, snapPatch) => {
      h.job = sendable({ approvalStatus: "rejected", ...jobPatch });
      sentBack(snapPatch);
      const res = await submit();
      expect(res.statusCode).toBe(200);
      expect(call("contentSubmission.create")).toHaveLength(1);
      expect(call("update")[0].args).toMatchObject({ where: { id: "p1", status: "draft" }, data: { approvalStatus: "pending", reviewNote: null, reviewedByUserId: null } });
      expect(fakeActivity.actions()).toContain("submitted");
    });

    it("an empty and a missing comment are the same; only the snapshot of a sent-back round counts (status), and one with no readable content proves nothing", async () => {
      h.job = sendable({ approvalStatus: "rejected", commentText: "" });
      sentBack({ commentText: null });
      expect((await submit()).statusCode).toBe(409);
      h.job = sendable({ approvalStatus: "rejected", content: JSON.stringify({ ...SNAP, text: "Changed" }) });
      for (const odd of [{ status: "superseded" }, { status: "pending" }, { content: null }, { content: "not an object" }, { content: [1] }]) {
        sentBack(odd);
        expect((await submit()).statusCode, JSON.stringify(odd)).toBe(409);
      }
      h.latest = null; // no snapshot at all
      expect((await submit()).statusCode).toBe(409);
      expect(call("update")).toHaveLength(0);
    });
  });

  describe("PATCH preserveRejection: a revision edit keeps the post sent back", () => {
    const CUID = "ckaaaaaaaaaaaaaaaaaaaaaaa";
    const rej = (extra: Record<string, unknown> = {}) => sendable({ approvalStatus: "rejected", reviewNote: "Fix", reviewedByUserId: "admin-1", reviewedAt: new Date("2030-01-01T00:00:00Z"), approvedSubmissionId: "old", publishingSubmissionId: "old", targets: [{ accountId: CUID, account: { platform: "instagram" } }], ...extra });
    const data = () => (call("updateMany")[0].args as { data: Record<string, unknown> }).data;
    beforeEach(() => {
      h.approval = true;
      h.latest = { status: "changes_requested" };
    });

    it("rejected + a real content change + the flag: content saved, rejection note and reviewer kept, snapshot pointers cleared, no submission, one edited entry", async () => {
      h.job = rej();
      const res = await patch({ text: "A fixed caption", preserveRejection: true });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(data().content as string).text).toBe("A fixed caption");
      expect(data()).toMatchObject({ approvedSubmissionId: null, publishingSubmissionId: null });
      for (const k of ["approvalStatus", "reviewNote", "reviewedByUserId", "reviewedAt"]) expect(data(), k).not.toHaveProperty(k);
      expect(call("updateMany")[0].args).toMatchObject({ where: { status: "draft", approvalStatus: "rejected" } });
      expect(call("contentSubmission.create")).toHaveLength(0);
      expect(call("contentSubmission.updateMany")).toHaveLength(0);
      expect(fakeActivity.actions()).toEqual(["edited"]);
    });

    it("the flag is not content: it is never stored, and the other kinds of change (comment, channels) count too", async () => {
      h.job = rej();
      await patch({ commentText: "New comment", preserveRejection: true });
      expect(data()).not.toHaveProperty("approvalStatus");
      expect(data()).not.toHaveProperty("preserveRejection");
      h.calls = [];
      h.job = rej();
      await patch({ accountIds: ["ckbbbbbbbbbbbbbbbbbbbbbbb"], preserveRejection: true });
      expect(data()).not.toHaveProperty("approvalStatus");
    });

    it("without the flag, with false, or with a non-boolean: the old behavior (the decision is cleared) or a 400", async () => {
      for (const flag of [{}, { preserveRejection: false }]) {
        h.calls = [];
        h.job = rej();
        expect((await patch({ text: "A fixed caption", ...flag })).statusCode).toBe(200);
        expect(data()).toMatchObject({ approvalStatus: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null, approvedSubmissionId: null, publishingSubmissionId: null });
      }
      h.calls = [];
      h.job = rej();
      expect((await patch({ text: "x", preserveRejection: "yes" })).statusCode).toBe(400);
      expect(call("updateMany")).toHaveLength(0);
    });

    it("an edit with no real change keeps everything as before (a date only)", async () => {
      h.job = rej();
      expect((await patch({ scheduledFor: "2030-03-09T01:00:00.000Z", preserveRejection: true })).statusCode).toBe(200);
      for (const k of ["approvalStatus", "reviewNote", "approvedSubmissionId"]) expect(data(), k).not.toHaveProperty(k);
    });

    it.each([
      ["the latest submission is not a sent-back one", () => { h.latest = { status: "superseded" }; }],
      ["there is no submission at all", () => { h.latest = null; }],
      ["approval is off", () => { h.approval = false; }],
    ])("%s: the flag is ignored and the decision is cleared as before", async (_n, arrange) => {
      h.job = rej();
      arrange();
      expect((await patch({ text: "A fixed caption", preserveRejection: true })).statusCode).toBe(200);
      expect(data()).toMatchObject({ approvalStatus: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null, approvedSubmissionId: null, publishingSubmissionId: null });
    });

    it("a changed Canvas link voids the old decision even with the flag", async () => {
      h.job = rej();
      expect((await patch({ canvasInstanceId: CUID, preserveRejection: true })).statusCode).toBe(200);
      expect(data()).toMatchObject({ approvalStatus: null, reviewNote: null });
    });

    it("an owner or an admin with approval on cannot edit at all (403), flag or not", async () => {
      for (const role of ["owner", "admin"]) {
        h.calls = [];
        h.role = role;
        h.job = rej();
        expect((await patch({ text: "x", preserveRejection: true })).statusCode).toBe(403);
        expect(call("updateMany")).toHaveLength(0);
      }
    });

    it("a post that is not a rejected draft (plain draft, in review) is never given a rejection back", async () => {
      h.job = rej({ approvalStatus: null, reviewNote: null });
      expect((await patch({ text: "A fixed caption", preserveRejection: true })).statusCode).toBe(200);
      expect(data().approvalStatus ?? null).toBeNull(); // never "rejected"
      h.calls = [];
      h.job = rej({ approvalStatus: "pending" });
      expect((await patch({ text: "x", preserveRejection: true })).statusCode).toBe(403); // IN_REVIEW
      expect(call("updateMany")).toHaveLength(0);
    });
  });

  it("after a colleague's edit changed the content, the same draft is a plain draft again and goes to review", async () => {
    h.job = sendable({ approvalStatus: "rejected" });
    await patch({ text: "A new caption that answers the review" });
    expect(call("updateMany")[0].args).toMatchObject({ data: { approvalStatus: null, reviewNote: null } });
    h.job = sendable({ approvalStatus: null }); // what the row is now
    expect((await submit()).statusCode).toBe(200);
  });

  it("an edit that does not change the content leaves the rejection in place, so the draft still cannot be sent", async () => {
    h.job = sendable({ approvalStatus: "rejected" });
    await patch({ scheduledFor: "2030-03-09T01:00:00.000Z" });
    expect((call("updateMany")[0].args as { data: Record<string, unknown> }).data).not.toHaveProperty("approvalStatus");
    expect((await submit()).statusCode).toBe(409);
  });

  it("still refuses a post that is not a draft, and one already in review", async () => {
    h.job = sendable({ status: "pending" });
    expect((await submit()).statusCode).toBe(409);
    h.job = sendable({ approvalStatus: "pending" });
    expect((await submit()).statusCode).toBe(409);
  });

  it("the design team still never submits", async () => {
    h.role = "designer";
    h.job = sendable();
    expect((await submit()).statusCode).toBe(403);
    expect(call("update")).toHaveLength(0);
  });

  // Two sends at the same moment both read "not in review"; only the write can tell which one was first.
  it("the write itself only matches a draft that is not in review and was not sent back, in this workspace", async () => {
    h.job = sendable();
    await submit();
    expect(call("update")[0].args).toMatchObject({
      where: { id: "p1", workspaceId: "ws-1", status: "draft", OR: [{ approvalStatus: null }, { approvalStatus: "approved" }] },
    });
  });

  it("the second of two sends at the same moment finds no row to change: 409, one round counted", async () => {
    h.job = sendable();
    h.updateError = Object.assign(new Error("Record to update not found."), { code: "P2025" });
    const res = await submit();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "Already awaiting review" });
  });

  it("any other database error is not turned into a 409", async () => {
    h.job = sendable();
    h.updateError = Object.assign(new Error("connection lost"), { code: "P1001" });
    expect((await submit()).statusCode).toBe(500);
  });
});

const PATH_REQUIRED = "DESIGN_PATH_REQUIRED";
const noSideEffects = () => {
  for (const fn of ["update", "updateMany", "contentSubmission.create", "upload.updateMany"]) expect(call(fn)).toHaveLength(0);
  expect(emailed.calls).toHaveLength(0);
  expect(fakeActivity.rows).toHaveLength(0);
};

describe("a post needs exactly one persisted Design Path before approval", () => {
  beforeEach(() => {
    h.approval = true;
  });

  it("submit: a complete draft with media but no persisted path is refused: media is not read as a direct upload", async () => {
    h.job = draft(); // mediaUrls present, no designSource, no designRequest, no canvas link
    const res = await submit();
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: PATH_REQUIRED, error: "Select a Design Path before sending for approval." });
    noSideEffects();
  });

  it("submit: an incomplete pathless draft gets the path error first", async () => {
    h.job = draft({ content: JSON.stringify({ title: "Only a title" }) });
    expect((await submit()).json()).toMatchObject({ code: PATH_REQUIRED });
    noSideEffects();
  });

  it("submit: Path A direct upload goes through", async () => {
    h.job = draft({ designSource: "direct_upload" });
    expect((await submit()).statusCode).toBe(200);
    expect(call("update")[0].args).toMatchObject({ data: { approvalStatus: "pending" } });
    expect(call("contentSubmission.create")).toHaveLength(1);
  });

  it.each(["draft", "done"])("submit: Path B with a %s design request goes through", async (status) => {
    h.job = draft({ designRequest: { status } });
    expect((await submit()).statusCode).toBe(200);
    expect(call("update")[0].args).toMatchObject({ data: { approvalStatus: "pending" } });
  });

  it("submit: a design request still with the designer stays IN_DESIGN", async () => {
    h.job = draft({ designRequest: { status: "sent" } });
    const res = await submit();
    expect([res.statusCode, res.json().code]).toEqual([409, "IN_DESIGN"]);
  });

  it.each([
    ["direct upload", { designSource: "direct_upload" }, undefined],
    ["a canvasInstanceId", {}, { canvasInstanceId: "inst-1" }],
    ["a canvasTemplateId", {}, { canvasTemplateId: "tpl-1" }],
    ["canvasDesigns", {}, { canvasDesigns: [{ url: "/uploads/a.jpg" }] }],
    ["requiresApprovedSubmission", { requiresApprovedSubmission: true }, undefined],
  ])("submit: a design request together with %s is a conflict, refused with no side effects", async (_n, row, content) => {
    h.job = draft({
      ...row,
      designRequest: { status: "draft" },
      content: JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.jpg"], ...content }),
    });
    const res = await submit();
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: PATH_REQUIRED, error: expect.stringContaining("conflicting Path A and Path B") });
    noSideEffects();
  });

  it("bulk: pathless and conflicting drafts are skipped with their reason and nothing is written; valid ones go", async () => {
    const ids = ["ckaaaaaaaaaaaaaaaaaaaaaaa", "ckbbbbbbbbbbbbbbbbbbbbbbb", "ckccccccccccccccccccccccc", "ckddddddddddddddddddddddd"];
    h.jobs = [
      draft({ id: ids[0] }),
      draft({ id: ids[1], designSource: "direct_upload", designRequest: { status: "draft" } }),
      draft({ id: ids[2], designSource: "direct_upload" }),
      draft({ id: ids[3], designRequest: { status: "done" } }),
    ];
    const json = (await app.inject({ method: "POST", url: "/jobs/submit-bulk", payload: { ids } })).json();
    expect(json.submitted).toEqual([ids[2], ids[3]]);
    expect(json.skipped).toEqual([
      expect.objectContaining({ id: ids[0], reason: "Select a Design Path before sending for approval." }),
      expect.objectContaining({ id: ids[1], reason: expect.stringContaining("conflicting Path A and Path B") }),
    ]);
    expect(call("updateMany").map((c) => (c.args as { where: { id: string } }).where.id)).toEqual([ids[2], ids[3]]);
    expect(emailed.calls).toEqual([["ws-1", [ids[2], ids[3]], "colleague"]]);
  });

  it("bulk: only pathless drafts: no write, no e-mail, no history", async () => {
    const id = "ckaaaaaaaaaaaaaaaaaaaaaaa";
    h.jobs = [draft({ id })];
    const json = (await app.inject({ method: "POST", url: "/jobs/submit-bulk", payload: { ids: [id] } })).json();
    expect(json.submitted).toEqual([]);
    expect(json.skipped).toEqual([expect.objectContaining({ id, reason: "Select a Design Path before sending for approval." })]);
    noSideEffects();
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
      sendable({ id: ids[0] }),
      sendable({ id: ids[1], content: JSON.stringify({ title: "Only a title" }) }),
      sendable({ id: ids[2], status: "pending" }),
    ];
    const res = await bulk();
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.submitted).toEqual([ids[0]]);
    expect(json.skipped.map((s: { reason: string }) => s.reason)).toEqual(["Missing required fields", "Not a draft"]);
    expect(JSON.stringify(json)).not.toContain("Not your post");
  });

  it("skips a draft that was sent back, saying so, and sends the other complete ones", async () => {
    h.jobs = [sendable({ id: ids[0], approvalStatus: "rejected" }), sendable({ id: ids[1] }), sendable({ id: ids[2], status: "pending" })];
    const json = (await bulk()).json();
    expect(json.submitted).toEqual([ids[1]]);
    expect(json.skipped).toEqual([
      expect.objectContaining({ id: ids[0], reason: "Sent back for changes: change it first" }),
      expect.objectContaining({ id: ids[2], reason: "Not a draft" }),
    ]);
  });

  it("e-mails the approvers once for the whole batch, with the posts that were sent and not the skipped ones", async () => {
    h.jobs = [sendable({ id: ids[0] }), sendable({ id: ids[1], content: JSON.stringify({ title: "Only a title" }) }), sendable({ id: ids[2] })];
    await bulk();
    expect(emailed.calls).toEqual([["ws-1", [ids[0], ids[2]], "colleague"]]);
  });

  it("a batch where nothing was sent e-mails nobody", async () => {
    h.jobs = [sendable({ id: ids[0], status: "pending" })];
    await bulk();
    expect(emailed.calls).toHaveLength(0);
  });

  it("stamps every submitted draft with who sent it and one more send", async () => {
    h.jobs = [sendable({ id: ids[0] }), sendable({ id: ids[1] })];
    await bulk();
    const { data } = call("updateMany")[0].args as { data: Record<string, unknown> };
    expect(data).toMatchObject({ approvalStatus: "pending", submittedById: "colleague", submitCount: { increment: 1 } });
    expect(data.submittedAt).toBeInstanceOf(Date);
  });

  it("the write only matches drafts that are still not in review and not sent back, so a double send counts one round", async () => {
    h.jobs = [sendable({ id: ids[0] })];
    await bulk();
    expect(call("updateMany")[0].args).toMatchObject({
      where: { id: ids[0], workspaceId: "ws-1", status: "draft", OR: [{ approvalStatus: null }, { approvalStatus: "approved" }] },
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
    h.job = sendable();
    await patch({ title: "A better title", text: "Caption" }); // the caption is sent with the value it already has
    expect(rows("edited")).toHaveLength(1);
    expect(rows("edited")[0]).toMatchObject({ actorId: "colleague", postJobId: "p1", workspaceId: "ws-1", fields: ["title"], changes: { title: { from: "T", to: "A better title" } } });
  });

  it("a re-save of the same values records nothing", async () => {
    h.job = sendable();
    await patch({ title: "T", text: "Caption" });
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("a new date, a new comment and a changed channel are recorded as fields too", async () => {
    h.job = sendable();
    await patch({ scheduledFor: "2030-04-01T01:00:00.000Z", commentText: "First comment", accountIds: ["ckaaaaaaaaaaaaaaaaaaaaaaa"] });
    const [row] = rows("edited");
    expect(row.fields.sort()).toEqual(["accounts", "commentText", "scheduledFor"]);
    expect(row.changes!.scheduledFor).toEqual({ from: "2030-03-07T01:00:00.000Z", to: "2030-04-01T01:00:00.000Z" });
  });

  it("an edit that is refused (a post in review is read-only for Marketing) records nothing", async () => {
    h.job = sendable({ approvalStatus: "pending" });
    expect((await patch({ text: "Edited" })).statusCode).toBe(403);
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("opening the Studio (the link to its design) is not an edit", async () => {
    h.job = sendable();
    await patch({ canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: "ckddddddddddddddddddddddd" });
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("a send for approval records who sent it", async () => {
    h.job = sendable();
    await submit();
    expect(fakeActivity.actions("p1")).toEqual(["submitted"]);
    expect(rows("submitted")[0].actorId).toBe("colleague");
  });

  it("a bulk send records one row for each post that went, and none for the skipped", async () => {
    const ids = ["ckaaaaaaaaaaaaaaaaaaaaaaa", "ckbbbbbbbbbbbbbbbbbbbbbbb"];
    h.jobs = [sendable({ id: ids[0] }), sendable({ id: ids[1], content: JSON.stringify({ title: "Only a title" }) })];
    await app.inject({ method: "POST", url: "/jobs/submit-bulk", payload: { ids } });
    expect(fakeActivity.rows.map((r) => [r.postJobId, r.action])).toEqual([[ids[0], "submitted"]]);
  });

  it("a bulk send writes its history in ONE insert, however many posts it holds (no query per post)", async () => {
    const ids = ["ckaaaaaaaaaaaaaaaaaaaaaaa", "ckbbbbbbbbbbbbbbbbbbbbbbb", "ckccccccccccccccccccccccc"];
    h.jobs = ids.map((id) => sendable({ id }));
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

describe("PATCH /jobs/:id: a stale approval and a lost race", () => {
  const staleApproved = (patchRow: Record<string, unknown> = {}) => draft({ status: "pending", approvalStatus: "approved", approvedSubmissionId: "sub-old", ...patchRow });
  const written = () => (call("updateMany")[0].args as { where: Record<string, unknown>; data: Record<string, unknown> });

  it.each([
    ["the caption", { text: "A new caption" }],
    ["the first comment", { commentText: "New comment" }],
    ["the pictures", { mediaUrls: ["/uploads/a.jpg", "/uploads/new.jpg"] }],
  ])("a Path B edit of %s voids the stale approval and its reference in the same write, and rewrites no submission", async (_n, body) => {
    h.role = "owner";
    h.job = staleApproved();
    const res = await patch(body);
    expect(res.statusCode).toBe(200);
    expect(written().data).toMatchObject({ approvalStatus: null, approvedSubmissionId: null, reviewNote: null });
    // the snapshots (and what they hold) are history: an edit never touches them or flips the post's Canvas requirement
    expect(call("contentSubmission.updateMany")).toHaveLength(0);
    expect(written().data).not.toHaveProperty("requiresApprovedSubmission");
  });

  it("a date-only edit keeps the approval and its reference", async () => {
    h.role = "owner";
    h.job = staleApproved();
    await patch({ scheduledFor: "2030-03-09T01:00:00.000Z" });
    expect(written().data).not.toHaveProperty("approvalStatus");
    expect(written().data).not.toHaveProperty("approvedSubmissionId");
  });

  it("the write is a compare-and-set on the status and the approval it read", async () => {
    h.job = draft({ approvalStatus: "rejected" });
    await patch({ text: "Fixed" });
    expect(written().where).toEqual({ id: "p1", workspaceId: "ws-1", status: "draft", approvalStatus: "rejected" });
  });

  it("a send for review that wins between the read and the write: 409 POST_CHANGED, nothing else is written or claimed", async () => {
    h.job = draft();
    h.raced = true;
    const res = await patch({ text: "Edited", mediaUrls: ["/uploads/a.jpg", "/uploads/new.jpg"] });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("POST_CHANGED");
  });

  it("the same race on a date-only edit is also refused, never silently dropped", async () => {
    h.job = draft();
    h.raced = true;
    const res = await patch({ scheduledFor: "2030-03-09T01:00:00.000Z" });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("POST_CHANGED");
  });
});

describe("POST /jobs/submit-bulk: a draft that changes while it is being sent", () => {
  beforeEach(() => { h.approval = true; }); // sending for approval is a team-mode action
  const ids = ["ckaaaaaaaaaaaaaaaaaaaaaaa", "ckbbbbbbbbbbbbbbbbbbbbbbb"];

  it("is skipped with the reason 'changed while sending', never counted as submitted, and its ids are not duplicated", async () => {
    h.jobs = [sendable({ id: ids[0] }), sendable({ id: ids[1] })];
    h.raced = true;
    const res = await app.inject({ method: "POST", url: "/jobs/submit-bulk", payload: { ids: [...ids, ids[0]] } });
    expect(res.statusCode).toBe(200);
    expect(res.json().submitted).toEqual([]);
    expect(res.json().skipped).toEqual([
      expect.objectContaining({ id: ids[0], reason: expect.stringMatching(/changed while/i) }),
      expect.objectContaining({ id: ids[1], reason: expect.stringMatching(/changed while/i) }),
    ]);
  });

  it("the write names each draft's content and date, so a draft edited after it was read is not sent", async () => {
    h.jobs = [sendable({ id: ids[0] })];
    await app.inject({ method: "POST", url: "/jobs/submit-bulk", payload: { ids: [ids[0], ids[0]] } });
    expect(call("updateMany")).toHaveLength(1); // the duplicate id is sent once
    expect(call("updateMany")[0].args).toMatchObject({ where: { id: ids[0], content: expect.any(String), scheduledFor: expect.any(Date) } });
  });
});

describe("POST /jobs/submit-bulk: each sent post gets its immutable snapshot and review slide targets in the same transaction", () => {
  beforeEach(() => { h.approval = true; });
  const ids = ["ckaaaaaaaaaaaaaaaaaaaaaaa", "ckbbbbbbbbbbbbbbbbbbbbbbb", "ckccccccccccccccccccccccc"];
  const bulk = (list: string[] = ids) => app.inject({ method: "POST", url: "/jobs/submit-bulk", payload: { ids: list } });
  const snapshots = () => call("contentSubmission.create").map((c) => (c.args as { data: Record<string, any> }).data);
  const media = (urls: string[]) => JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", format: "single", mediaUrls: urls });

  it("Direct Upload and Path B posts get a pending ContentSubmission with their targets (images only for Path B); the response shape is unchanged", async () => {
    h.jobs = [
      sendable({ id: ids[0], content: media(["/uploads/a.jpg", "/uploads/v.mp4"]) }),
      draft({ id: ids[1], designRequest: { status: "done" }, content: media(["/uploads/b.jpg", "/uploads/v.mp4"]) }),
    ];
    const res = await bulk(ids.slice(0, 2));
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json()).sort()).toEqual(["skipped", "submitted"]);
    expect(res.json()).toEqual({ submitted: [ids[0], ids[1]], skipped: [] });
    const [first, second] = snapshots();
    expect(first).toMatchObject({ workspaceId: "ws-1", postJobId: ids[0], status: "pending", number: 1, canvasInstanceId: null, instanceVersion: null, artifacts: [], submittedByUserId: "colleague" });
    expect(first.reviewTargets.create.map((t: any) => [t.position, t.kind, t.mediaUrl, t.workspaceId, t.postJobId, t.sourceKey])).toEqual([[1, "image", "/uploads/a.jpg", "ws-1", ids[0], null], [2, "video", "/uploads/v.mp4", "ws-1", ids[0], null]]);
    expect(second).toMatchObject({ postJobId: ids[1], status: "pending" });
    expect(second.reviewTargets.create.map((t: any) => [t.kind, t.mediaUrl])).toEqual([["image", "/uploads/b.jpg"]]);
  });

  it("the snapshot is written after the guarded write, in the same transaction, from the post as it is then", async () => {
    h.jobs = [sendable({ id: ids[0] })];
    await bulk([ids[0]]);
    expect(h.calls.map((c) => c.fn).filter((f) => ["updateMany", "contentSubmission.create"].includes(f))).toEqual(["updateMany", "contentSubmission.create"]);
    expect(snapshots()[0].targets).toEqual([{ accountId: "acc-1", platform: "instagram", displayName: "Acc" }]);
  });

  it("skipped posts (no path, conflict, incomplete, not a draft, designer has it) create no snapshot and no targets", async () => {
    h.jobs = [
      draft({ id: ids[0] }),
      sendable({ id: ids[1], designRequest: { status: "draft" } }),
      sendable({ id: ids[2], content: JSON.stringify({ title: "Only a title" }) }),
    ];
    const json = (await bulk()).json();
    expect(json.submitted).toEqual([]);
    expect(json.skipped).toHaveLength(3);
    expect(call("updateMany")).toHaveLength(0);
    expect(snapshots()).toHaveLength(0);
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["a template id + direct_upload", { designSource: "direct_upload" }, { canvasTemplateId: "tpl-1" }],
    ["canvasDesigns + direct_upload", { designSource: "direct_upload" }, { canvasDesigns: [{ submissionId: "s1", mediaUrl: "/uploads/a.jpg" }] }],
    ["a template id + a DesignRequest", { designRequest: { status: "done" } }, { canvasTemplateId: "tpl-1" }],
    ["direct_upload + a DesignRequest", { designSource: "direct_upload", designRequest: { status: "done" } }, {}],
  ])("%s is a conflict: skipped with the conflict reason, no write and no snapshot", async (_n, row, extra) => {
    h.jobs = [draft({ id: ids[0], ...row, content: JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.jpg"], ...extra }) })];
    const json = (await bulk([ids[0]])).json();
    expect(json.submitted).toEqual([]);
    expect(json.skipped).toEqual([expect.objectContaining({ id: ids[0], reason: expect.stringContaining("conflicting Path A and Path B") })]);
    expect(call("updateMany")).toHaveLength(0);
    expect(snapshots()).toHaveLength(0);
  });

  it("a Canvas post is still skipped (its files come from the Studio): no snapshot", async () => {
    h.jobs = [sendable({ id: ids[0], designSource: null, requiresApprovedSubmission: true }), draft({ id: ids[1], content: JSON.stringify({ title: "T", canvasInstanceId: "ckdddddddddddddddddddddd" }) })];
    const json = (await bulk(ids.slice(0, 2))).json();
    expect(json.skipped.map((s: { reason: string }) => s.reason)).toEqual(["Open the post: its design is sent from the Studio", "Open the post: its design is sent from the Studio"]);
    expect(snapshots()).toHaveLength(0);
  });

  it("a legacy whitespace-only canvasInstanceId is no Canvas link: a Direct Upload draft is sent with its snapshot and targets; one with no path is skipped as pathless", async () => {
    const withLink = (link: string) => JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.jpg"], canvasInstanceId: link });
    h.jobs = [sendable({ id: ids[0], content: withLink("   ") }), draft({ id: ids[1], content: withLink("  ") })];
    const json = (await bulk(ids.slice(0, 2))).json();
    expect(json.submitted).toEqual([ids[0]]);
    expect(json.skipped).toEqual([expect.objectContaining({ id: ids[1], reason: "Select a Design Path before sending for approval." })]);
    expect(snapshots()).toHaveLength(1);
    expect(snapshots()[0]).toMatchObject({ postJobId: ids[0], canvasInstanceId: null, instanceVersion: null });
    expect(snapshots()[0].reviewTargets.create.map((t: any) => [t.kind, t.mediaUrl])).toEqual([["image", "/uploads/a.jpg"]]);
  });

  it("a template-only Path A post (no Canvas link) is sent with a snapshot but no targets: it is neither direct_upload nor Path B", async () => {
    h.jobs = [draft({ id: ids[0], content: JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.jpg"], canvasTemplateId: "tpl-1" }) })];
    const json = (await bulk([ids[0]])).json();
    expect(json.submitted).toEqual([ids[0]]);
    expect(snapshots()).toHaveLength(1);
    expect(snapshots()[0].reviewTargets).toBeUndefined();
  });

  it("a post that raced (the guarded write matched nothing) is skipped and writes no snapshot", async () => {
    h.jobs = [sendable({ id: ids[0] }), sendable({ id: ids[1] })];
    h.raced = true;
    const json = (await bulk(ids.slice(0, 2))).json();
    expect(json.submitted).toEqual([]);
    expect(json.skipped.map((s: { reason: string }) => s.reason)).toEqual([expect.stringMatching(/changed while/i), expect.stringMatching(/changed while/i)]);
    expect(snapshots()).toHaveLength(0);
    expect(fakeActivity.rows).toHaveLength(0);
    expect(emailed.calls).toHaveLength(0);
  });

  it("a repeated id is sent once: one guarded write, one snapshot", async () => {
    h.jobs = [sendable({ id: ids[0] })];
    const json = (await bulk([ids[0], ids[0], ids[0]])).json();
    expect(json.submitted).toEqual([ids[0]]);
    expect(call("updateMany")).toHaveLength(1);
    expect(snapshots()).toHaveLength(1);
  });

  it("a post already in review (or sent back) creates no second snapshot", async () => {
    h.jobs = [sendable({ id: ids[0], approvalStatus: "pending" }), sendable({ id: ids[1], approvalStatus: "rejected" })];
    await bulk(ids.slice(0, 2));
    expect(snapshots()).toHaveLength(0);
  });

  it("a snapshot the transaction refuses (the post became incomplete) skips just that post: not submitted, no history, no e-mail; the others go", async () => {
    h.jobs = [sendable({ id: ids[0] }), sendable({ id: ids[1] })];
    h.freshById = { [ids[0]]: { content: JSON.stringify({ title: "Only a title" }) } }; // only the first post is read back incomplete
    const json = (await bulk(ids.slice(0, 2))).json();
    expect(json.submitted).toEqual([ids[1]]);
    expect(json.skipped).toEqual([expect.objectContaining({ id: ids[0], reason: expect.stringContaining("Complete the required fields first") })]);
    expect(fakeActivity.rows.map((r) => r.postJobId)).toEqual([ids[1]]);
    expect(emailed.calls).toEqual([["ws-1", [ids[1]], "colleague"]]);
  });

  it("a DesignRequest that appeared before the transaction's read (origin changed) skips the post as 'changed while sending'", async () => {
    h.jobs = [sendable({ id: ids[0] })];
    h.fresh = { designRequest: { id: "dr-1" } };
    const json = (await bulk([ids[0]])).json();
    expect(json.submitted).toEqual([]);
    expect(json.skipped).toEqual([expect.objectContaining({ id: ids[0], reason: expect.stringMatching(/changed while/i) })]);
    expect(snapshots()).toHaveLength(0);
  });
});

const A1 = "ckaaaaaaaaaaaaaaaaaaaaaa1", A2 = "ckaaaaaaaaaaaaaaaaaaaaaa2", A3 = "ckaaaaaaaaaaaaaaaaaaaaaa3", A9 = "ckaaaaaaaaaaaaaaaaaaaaaa9";
describe("PATCH /jobs/:id: a change of accounts", () => {
  const staleApproved = (patchRow: Record<string, unknown> = {}) =>
    draft({ status: "pending", approvalStatus: "approved", approvedSubmissionId: "sub-old", targets: [{ id: "t1", accountId: A1, account: { platform: "instagram" } }], ...patchRow });

  it("an account this person may not post to writes NOTHING: not the content, not the review state, not the targets, not the files", async () => {
    h.role = "owner";
    h.job = staleApproved();
    h.notAllowed = [A2];
    const res = await patch({ text: "A new caption", mediaUrls: ["/uploads/a.jpg", "/uploads/new.jpg"], accountIds: [A2] });
    expect([res.statusCode, res.json().code]).toEqual([403, "ACCOUNT_NOT_ALLOWED"]);
    for (const fn of ["updateMany", "update", "target.deleteMany", "target.createMany", "upload.updateMany", "upload.deleteMany"]) expect(call(fn)).toHaveLength(0);
  });

  it("an account of another workspace is a 400 that writes nothing either", async () => {
    h.role = "owner";
    h.job = staleApproved();
    const spy = vi.mocked((await import("../lib/prisma.js")).prisma.account.findMany);
    spy.mockResolvedValueOnce([]);
    const res = await patch({ text: "A new caption", accountIds: ["ckzzzzzzzzzzzzzzzzzzzzzzz"] });
    expect(res.statusCode).toBe(400);
    expect(call("updateMany")).toHaveLength(0);
    expect(call("target.createMany")).toHaveLength(0);
  });

  it("the targets are diffed in the same transaction, after the post's guarded write: only the added account is created, only the removed one deleted", async () => {
    h.role = "owner";
    h.job = staleApproved({ targets: [{ id: "t1", accountId: A1, account: { platform: "instagram" } }, { id: "t2", accountId: A3, account: { platform: "instagram" } }] });
    const res = await patch({ accountIds: [A1, A2] });
    expect(res.statusCode).toBe(200);
    expect(h.calls.map((c) => c.fn).filter((f) => ["updateMany", "target.deleteMany", "target.createMany"].includes(f))).toEqual(["updateMany", "target.deleteMany", "target.createMany"]);
    expect(call("target.deleteMany")[0].args).toEqual({ where: { id: { in: ["t2"] } } });
    expect(call("target.createMany")[0].args).toEqual({ data: [{ postJobId: "p1", accountId: A2 }] });
    // a channel change is a real change: the stale approval goes in the same write
    expect((call("updateMany")[0].args as { data: object }).data).toMatchObject({ approvalStatus: null, approvedSubmissionId: null });
  });

  it("a target that is no longer pending refuses the whole edit with POST_CHANGED", async () => {
    h.role = "owner";
    h.job = staleApproved();
    h.present = [{ id: "t1", accountId: A1, status: "post_done" }];
    const res = await patch({ accountIds: [A2] });
    expect([res.statusCode, res.json().code]).toEqual([409, "POST_CHANGED"]);
    expect(call("target.deleteMany")).toHaveLength(0);
    expect(call("target.createMany")).toHaveLength(0);
  });

  it("the same accounts again touch no target", async () => {
    h.job = draft({ targets: [{ id: "t1", accountId: A1, account: { platform: "instagram" } }] });
    expect((await patch({ accountIds: [A1] })).statusCode).toBe(200);
    expect(call("target.deleteMany")).toHaveLength(0);
    expect(call("target.createMany")).toHaveLength(0);
  });
});

describe("PATCH /jobs/:id: a text edit keeps what the page does not show (Path B)", () => {
  it("the Figma link, the Studio's export, the pictures and the other fields survive a caption edit", async () => {
    const stored = { title: "T", text: "Caption", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.jpg"], designFigmaUrl: "https://www.figma.com/file/abc", canvasExport: { files: ["/uploads/a.jpg"], at: "x" }, youtubeTitle: "Kept", perAccount: { "acc-1": { text: "Own" } } };
    h.job = draft({ content: JSON.stringify(stored) });
    const res = await patch({ text: "A new caption" });
    expect(res.statusCode).toBe(200);
    const written = JSON.parse(((call("updateMany")[0].args as { data: { content: string } }).data).content);
    expect(written).toEqual({ ...stored, text: "A new caption" });
  });
});

describe("POST /jobs/:id/submit: the snapshot is built from the post as the transaction reads it", () => {
  beforeEach(() => { h.approval = true; }); // sending for approval is a team-mode action
  it("an edit that landed after the first read is what the reviewer gets: content and targets are the fresh ones", async () => {
    h.job = sendable();
    h.fresh = {
      content: JSON.stringify({ title: "T", text: "Edited meanwhile", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.jpg"] }),
      targets: [{ accountId: A1, account: { platform: "instagram" } }],
    };
    const res = await submit();
    expect(res.statusCode).toBe(200);
    const data = (call("contentSubmission.create")[0].args as { data: { content: { text: string }; targets: Array<{ accountId: string }> } }).data;
    expect(data.content.text).toBe("Edited meanwhile");
    expect(data.targets.map((t) => t.accountId)).toEqual([A1]);
  });

  it("channels that changed to another platform meanwhile: 409 POST_CHANGED and no snapshot is created", async () => {
    h.job = sendable();
    h.fresh = { targets: [{ accountId: A9, account: { platform: "linkedin" } }] };
    const res = await submit();
    expect([res.statusCode, res.json().code]).toEqual([409, "POST_CHANGED"]);
    expect(call("contentSubmission.create")).toHaveLength(0);
  });
});

describe("PATCH /jobs/:id with approval off: a sent-back Path B draft needs a real edit before it can be scheduled", () => {
  const CUID = "ckaaaaaaaaaaaaaaaaaaaaaaa";
  const rejected = (extra: Record<string, unknown> = {}) => draft({ approvalStatus: "rejected", reviewNote: "Fix", reviewedByUserId: "admin-1", reviewedAt: new Date("2030-01-01T00:00:00Z"), targets: [{ accountId: CUID, account: { platform: "instagram" } }], ...extra });
  const data = () => (call("updateMany")[0].args as { data: Record<string, unknown> }).data;

  it.each([
    ["date only", { scheduledFor: "2030-03-09T01:00:00.000Z" }],
    ["an empty save", {}],
    ["the same title, caption and channel", { title: "T", text: "Caption", accountIds: [CUID] }],
    ["the same channel listed twice", { accountIds: [CUID, CUID] }],
  ])("%s does not clear the rejection", async (_n, body) => {
    for (const role of ["owner", "admin", "member"]) {
      h.calls = [];
      h.role = role;
      h.job = rejected();
      expect((await patch(body)).statusCode).toBe(200);
      expect(data()).not.toHaveProperty("approvalStatus");
      expect(data()).not.toHaveProperty("reviewNote");
    }
  });

  it.each([
    ["the caption", { text: "A new caption" }],
    ["the first comment", { commentText: "New comment" }],
    ["the pictures", { mediaUrls: ["/uploads/a.jpg", "/uploads/new.jpg"] }],
    ["the channels", { accountIds: ["ckbbbbbbbbbbbbbbbbbbbbbbb"] }],
  ])("a real edit of %s clears only the review state, by owner, admin and member, and writes no submission", async (_n, body) => {
    for (const role of ["owner", "admin", "member"]) {
      h.calls = [];
      h.role = role;
      h.job = rejected();
      expect((await patch(body)).statusCode).toBe(200);
      expect(data()).toMatchObject({ approvalStatus: null, approvedSubmissionId: null, publishingSubmissionId: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null });
      expect(data()).not.toHaveProperty("requiresApprovedSubmission");
      expect(call("contentSubmission.updateMany")).toHaveLength(0);
      expect(call("contentSubmission.create")).toHaveLength(0);
      expect(fakeActivity.actions()).not.toContain("approved");
    }
  });

  it("the design team cannot edit it, and nothing is written", async () => {
    h.role = "designer";
    h.job = rejected();
    expect((await patch({ text: "x" })).statusCode).toBe(403);
    expect(call("updateMany")).toHaveLength(0);
  });

  it("a post already scheduled, running, published or failed is not given a review clear (or is refused)", async () => {
    h.role = "owner";
    h.job = rejected({ status: "pending", approvalStatus: null });
    expect((await patch({ text: "x" })).statusCode).toBe(200);
    expect(data()).not.toHaveProperty("reviewNote");
    for (const status of ["running", "done", "failed"]) {
      h.calls = [];
      h.job = rejected({ status });
      expect((await patch({ text: "y" })).statusCode).toBe(409);
      expect(call("updateMany")).toHaveLength(0);
    }
  });

  it("an edit that loses the race to a schedule or a review answer is POST_CHANGED, and the guard names the rejection it read", async () => {
    h.job = rejected();
    h.raced = true;
    const res = await patch({ text: "Fixed" });
    expect([res.statusCode, res.json().code]).toEqual([409, "POST_CHANGED"]);
    expect(call("updateMany")[0].args).toMatchObject({ where: { status: "draft", approvalStatus: "rejected" } });
  });
});

const ACC = "cjld2cjxh0000qzrmn831i7rn";
const CANVAS_ID = "cjld2cjxh0001qzrmn831i7rn";
const post = (body: Record<string, unknown>) => app.inject({ method: "POST", url: "/jobs", payload: { draft: true, accountIds: [ACC], ...body } });
const stored = (content: Record<string, unknown>) => draft({ content: JSON.stringify({ title: "T", text: "Caption", format: "single", mediaUrls: ["/uploads/a.jpg"], ...content }) });
const wrote = () => call("updateMany").filter((c) => !(c.args as { where: { postJobId?: string } }).where.postJobId).map((c) => (c.args as { data: Record<string, unknown> }).data);

describe("POST /jobs: designSource (the editor's explicit direct upload)", () => {
  const created = () => (call("create")[0]?.args as { data: Record<string, unknown> } | undefined)?.data;

  it("direct_upload with an uploaded file: stored", async () => {
    const res = await post({ designSource: "direct_upload", content: { text: "Hi", mediaUrls: ["/uploads/new.jpg"] } });
    expect(res.statusCode).toBe(201);
    expect(created()).toMatchObject({ designSource: "direct_upload" });
  });

  it("direct_upload with no file: refused, nothing created", async () => {
    const res = await post({ designSource: "direct_upload", content: { text: "Hi" } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "DESIGN_SOURCE_INVALID" });
    expect(call("create")).toHaveLength(0);
  });

  it.each(["canvasInstanceId", "canvasTemplateId"])("direct_upload with a raw %s in the content: refused", async (key) => {
    const res = await post({ designSource: "direct_upload", content: { mediaUrls: ["/uploads/new.jpg"], [key]: CANVAS_ID } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "DESIGN_SOURCE_INVALID" });
    expect(call("create")).toHaveLength(0);
  });

  it("without designSource the create data has no such property", async () => {
    const res = await post({ content: { mediaUrls: ["/uploads/new.jpg"] } });
    expect(res.statusCode).toBe(201);
    expect(created()).not.toHaveProperty("designSource");
  });

  it.each(["template", "other"])("an invalid value (%s): 400, nothing created", async (value) => {
    const res = await post({ designSource: value, content: { mediaUrls: ["/uploads/new.jpg"] } });
    expect(res.statusCode).toBe(400);
    expect(call("create")).toHaveLength(0);
  });
});

describe("PATCH /jobs/:id: designSource", () => {
  it("direct_upload on a clean draft with media: written", async () => {
    h.job = stored({});
    const res = await patch({ designSource: "direct_upload" });
    expect(res.statusCode).toBe(200);
    expect(wrote()[0]).toMatchObject({ designSource: "direct_upload" });
  });

  it("direct_upload with no media: refused", async () => {
    h.job = stored({ mediaUrls: [] });
    const res = await patch({ designSource: "direct_upload" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "DESIGN_SOURCE_INVALID" });
    expect(call("updateMany")).toHaveLength(0);
  });

  it("direct_upload on a post with a design request (even a draft brief): refused", async () => {
    h.job = draft({ designRequest: { id: "dr1" } });
    const res = await patch({ designSource: "direct_upload" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "DESIGN_SOURCE_INVALID" });
    expect(call("updateMany")).toHaveLength(0);
  });

  it.each([
    ["a stored canvasInstanceId", () => stored({ canvasInstanceId: CANVAS_ID }), {}],
    ["a stored canvasTemplateId", () => stored({ canvasTemplateId: CANVAS_ID }), {}],
    ["stored canvasDesigns (even cleared in the same save)", () => stored({ canvasDesigns: [{ url: "/uploads/a.jpg" }] }), { canvasDesigns: [] }],
    ["requiresApprovedSubmission", () => draft({ requiresApprovedSubmission: true }), {}],
    ["an incoming canvasInstanceId", () => stored({}), { canvasInstanceId: CANVAS_ID }],
    ["an incoming canvasTemplateId", () => stored({}), { canvasTemplateId: CANVAS_ID }],
  ])("direct_upload with %s: refused", async (_n, make, extra) => {
    h.job = make();
    const res = await patch({ designSource: "direct_upload", ...extra });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "DESIGN_SOURCE_INVALID" });
    expect(call("updateMany")).toHaveLength(0);
  });

  it("direct_upload on a legacy whitespace-only canvasInstanceId is written, and it does not make the post Studio-gated", async () => {
    h.job = stored({ canvasInstanceId: "   " });
    const res = await patch({ designSource: "direct_upload" });
    expect(res.statusCode).toBe(200);
    expect(wrote()[0]).toMatchObject({ designSource: "direct_upload" });
    expect(wrote()[0]).not.toHaveProperty("requiresApprovedSubmission");
  });

  it("an unrelated edit keeps a stored classification: no designSource key written", async () => {
    h.job = stored({});
    (h.job as Record<string, unknown>).designSource = "direct_upload";
    const res = await patch({ text: "Edited" });
    expect(res.statusCode).toBe(200);
    expect(wrote()[0]).not.toHaveProperty("designSource");
  });

  it("an invalid value: 400, nothing written", async () => {
    h.job = stored({});
    const res = await patch({ designSource: "template" });
    expect(res.statusCode).toBe(400);
    expect(call("updateMany")).toHaveLength(0);
  });
});

describe("Content Format vs template format: an incompatible pair is never saved or sent", () => {
  const TPL = "ckbbbbbbbbbbbbbbbbbbbbbbb";
  const ids = ["ckaaaaaaaaaaaaaaaaaaaaaaa", "ckccccccccccccccccccccccc"];
  const body = (extra: Record<string, unknown> = {}) => JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.jpg"], ...extra });
  const linked = (extra: Record<string, unknown> = {}, row: Record<string, unknown> = {}) => draft({ content: body({ canvasTemplateId: TPL, ...extra }), ...row });
  const tpl = (format: string | null, workspaceId = "ws-1") => { h.templates = [{ id: TPL, format, workspaceId }]; };
  const refusedBody = (word: string, other: string) => ({ error: `This post is ${word} but its template is ${other}. Change the Content Format or pick another template.`, code: "FORMAT_MISMATCH" });
  const nothingWritten = () => {
    expect(call("updateMany")).toHaveLength(0);
    expect(call("update")).toHaveLength(0);
    expect(call("create")).toHaveLength(0);
    expect(fakeActivity.rows).toHaveLength(0);
    expect(storage.delete).not.toHaveBeenCalled();
  };

  describe("PATCH /jobs/:id", () => {
    it("a matching template format is saved (single/single and carousel/carousel)", async () => {
      tpl("single");
      h.job = draft({ content: body() }); // the pair changes (a template is linked): one lookup, inside the write transaction
      expect((await patch({ canvasTemplateId: TPL })).statusCode).toBe(200);
      tpl("carousel");
      h.job = draft({ content: body({ format: "carousel" }) });
      expect((await patch({ canvasTemplateId: TPL })).statusCode).toBe(200);
      expect(call("template.findMany")).toHaveLength(2); // one lookup per save that changes the pair
      h.calls = [];
      h.job = linked({ format: "carousel" });
      expect((await patch({ text: "Edited again" })).statusCode).toBe(200); // the pair is untouched: no lookup at all
      expect(call("template.findMany")).toHaveLength(0);
    });

    it("changing the format to the other one is refused 422 FORMAT_MISMATCH, nothing written (single template, carousel post)", async () => {
      tpl("single");
      h.job = linked();
      const res = await patch({ format: "carousel" });
      expect([res.statusCode, res.json()]).toEqual([422, refusedBody("Carousel", "Single Image")]);
      nothingWritten();
    });

    it("changing the format to the other one is refused (carousel template, single post)", async () => {
      tpl("carousel");
      h.job = linked({ format: "carousel" });
      const res = await patch({ format: "single" });
      expect([res.statusCode, res.json()]).toEqual([422, refusedBody("Single Image", "Carousel")]);
      nothingWritten();
    });

    it("linking the post to a template of the other format is refused", async () => {
      tpl("carousel");
      h.job = draft({ content: body() });
      const res = await patch({ canvasTemplateId: TPL });
      expect([res.statusCode, res.json().code]).toEqual([422, "FORMAT_MISMATCH"]);
      nothingWritten();
    });

    it("a template of another format kind (reel_cover, story, video, null) never blocks", async () => {
      for (const format of ["reel_cover", "story", "video", null]) {
        h.calls = [];
        tpl(format);
        h.job = linked();
        expect((await patch({ format: "carousel" })).statusCode, String(format)).toBe(200);
      }
    });

    it("a missing, deleted or other-workspace template never blocks", async () => {
      h.templates = [];
      h.job = linked();
      expect((await patch({ format: "carousel" })).statusCode).toBe(200);
      tpl("single", "ws-2");
      h.job = linked();
      expect((await patch({ format: "carousel" })).statusCode).toBe(200);
    });

    it("a post with no format yet, or no template (Direct Upload), is not checked: no template query", async () => {
      tpl("carousel");
      h.job = draft({ designSource: "direct_upload", content: body() });
      expect((await patch({ text: "Edited" })).statusCode).toBe(200);
      h.job = linked({ format: undefined });
      expect((await patch({ text: "No format yet" })).statusCode).toBe(200);
      expect(call("template.findMany")).toHaveLength(0);
    });

    describe("a post that already holds a mismatch (legacy: a template edited later, an old save)", () => {
      const TPL2 = "ckdddddddddddddddddddddd";
      const legacy = () => { tpl("carousel"); h.job = linked(); }; // single post, carousel template

      it("an unrelated edit (title, caption, media, category) is saved: the stored pair is untouched", async () => {
        legacy();
        const res = await patch({ title: "New title", text: "New caption", mediaUrls: ["/uploads/a.jpg"], category: "Blog Post" });
        expect(res.statusCode).toBe(200);
        const content = JSON.parse((call("updateMany")[0].args as { data: { content: string } }).data.content);
        expect(content).toMatchObject({ title: "New title", format: "single", canvasTemplateId: TPL });
        expect(fakeActivity.rows.length).toBeGreaterThan(0);
      });

      it("sending the same format and template again is no change either", async () => {
        legacy();
        expect((await patch({ format: "single", canvasTemplateId: TPL, text: "Same pair" })).statusCode).toBe(200);
      });

      it("moving it to another incompatible pair is refused, nothing written", async () => {
        legacy();
        h.templates = [{ id: TPL, format: "carousel", workspaceId: "ws-1" }, { id: TPL2, format: "carousel", workspaceId: "ws-1" }];
        const res = await patch({ canvasTemplateId: TPL2 });
        expect([res.statusCode, res.json().code]).toEqual([422, "FORMAT_MISMATCH"]);
        nothingWritten();
        // and the other side: a carousel post on a single template (legacy) switched to a format that still contradicts another template
        h.calls = [];
        h.templates = [{ id: TPL, format: "single", workspaceId: "ws-1" }, { id: TPL2, format: "single", workspaceId: "ws-1" }];
        h.job = linked({ format: "carousel" });
        const other = await patch({ canvasTemplateId: TPL2 });
        expect([other.statusCode, other.json().code]).toEqual([422, "FORMAT_MISMATCH"]);
        nothingWritten();
      });

      it("fixing it is saved: the format follows the template, the template is cleared, or another compatible template is picked", async () => {
        legacy();
        expect((await patch({ format: "carousel" })).statusCode).toBe(200);
        legacy();
        expect((await patch({ canvasTemplateId: null })).statusCode).toBe(200);
        legacy();
        h.templates.push({ id: TPL2, format: "single", workspaceId: "ws-1" });
        expect((await patch({ canvasTemplateId: TPL2 })).statusCode).toBe(200);
      });

      it("a post with no stored mismatch can never be given one (the format is read from the row the write holds)", async () => {
        tpl("carousel");
        h.job = draft({ content: body({ format: "carousel", canvasTemplateId: TPL }) });
        const res = await patch({ format: "single" });
        expect([res.statusCode, res.json().code]).toEqual([422, "FORMAT_MISMATCH"]);
        nothingWritten();
      });
    });

    describe("judged on the row and template the write holds, not on the first read", () => {
      it("a PATCH that was compatible with the first read is refused when the row changed under the lock (no write, no activity, no upload released)", async () => {
        tpl("carousel");
        h.job = draft({ content: body({ format: "carousel" }) }); // first read: carousel, no template: {format:"single"} looks fine
        h.txContent = body({ format: "carousel", canvasTemplateId: TPL }); // under the lock: a concurrent PATCH linked the carousel template
        const res = await patch({ format: "single", mediaUrls: ["/uploads/a.jpg", "/uploads/new.jpg"] });
        expect([res.statusCode, res.json().code]).toEqual([422, "FORMAT_MISMATCH"]);
        nothingWritten();
        expect(call("upload.deleteMany")).toHaveLength(0);
      });

      it("a template that became the other format since the first read refuses a post being linked to it", async () => {
        tpl("single");
        h.txTemplatesOverride = [{ id: TPL, format: "carousel", workspaceId: "ws-1" }];
        h.job = draft({ content: body() });
        const res = await patch({ canvasTemplateId: TPL });
        expect([res.statusCode, res.json().code]).toEqual([422, "FORMAT_MISMATCH"]);
        nothingWritten();
      });
    });
  });

  describe("POST /jobs/:id/submit", () => {
    beforeEach(() => { h.approval = true; });

    it("a legacy mismatch is refused before anything is written: no snapshot, no activity, no e-mail", async () => {
      tpl("carousel");
      h.job = linked();
      const res = await submit();
      expect([res.statusCode, res.json()]).toEqual([422, refusedBody("Single Image", "Carousel")]);
      nothingWritten();
      expect(call("contentSubmission.create")).toHaveLength(0);
      expect(emailed.calls).toHaveLength(0);
    });

    it("a matching template is sent as before", async () => {
      tpl("single");
      h.job = linked();
      expect((await submit()).statusCode).toBe(200);
    });

    it("a missing template and a Direct Upload post are sent as before", async () => {
      h.job = linked();
      expect((await submit()).statusCode).toBe(200);
      h.job = sendable();
      expect((await submit()).statusCode).toBe(200);
    });
  });

  describe("POST /jobs/submit-bulk", () => {
    beforeEach(() => { h.approval = true; });
    const bulk = () => app.inject({ method: "POST", url: "/jobs/submit-bulk", payload: { ids } });

    it("a mismatched post is skipped with the message, the matching and the Direct Upload ones go; ONE template query", async () => {
      tpl("carousel");
      h.jobs = [linked({}, { id: ids[0] }), sendable({ id: ids[1] })];
      const json = (await bulk()).json();
      expect(json.submitted).toEqual([ids[1]]);
      expect(json.skipped).toEqual([expect.objectContaining({ id: ids[0], reason: refusedBody("Single Image", "Carousel").error })]);
      expect(call("template.findMany")).toHaveLength(1);
      expect(call("contentSubmission.create").map((c) => (c.args as { data: { postJobId: string } }).data.postJobId)).toEqual([ids[1]]);
    });

    it("a matching template is sent", async () => {
      tpl("single");
      h.jobs = [linked({}, { id: ids[0] })];
      expect((await bulk()).json().submitted).toEqual([ids[0]]);
    });

    it("a template that changed after the batch check is refused in the post's own transaction: skipped, no snapshot", async () => {
      tpl("single"); // the batch check passes...
      h.txTemplatesOverride = [{ id: TPL, format: "carousel", workspaceId: "ws-1" }]; // ...the template is a carousel by the time the write holds the row
      h.jobs = [linked({}, { id: ids[0] }), sendable({ id: ids[1] })];
      const json = (await bulk()).json();
      expect(json.submitted).toEqual([ids[1]]);
      expect(json.skipped).toEqual([expect.objectContaining({ id: ids[0], reason: refusedBody("Single Image", "Carousel").error })]);
      expect(call("contentSubmission.create").map((c) => (c.args as { data: { postJobId: string } }).data.postJobId)).toEqual([ids[1]]);
    });
  });

  describe("fresh checks in the write transaction", () => {
    it("submit: a template that turned into the other format after the first read refuses 422 and writes no snapshot, activity or e-mail", async () => {
      h.approval = true;
      tpl("single");
      h.txTemplatesOverride = [{ id: TPL, format: "carousel", workspaceId: "ws-1" }];
      h.job = linked();
      const res = await submit();
      expect([res.statusCode, res.json()]).toEqual([422, refusedBody("Single Image", "Carousel")]);
      expect(call("contentSubmission.create")).toHaveLength(0);
      expect(fakeActivity.rows).toHaveLength(0);
      expect(emailed.calls).toHaveLength(0);
    });

    it("submit: content that changed to a mismatch after the first read refuses 422 (the row the write holds is judged, not the early read)", async () => {
      h.approval = true;
      tpl("carousel");
      h.job = sendable(); // read as single with no template ...
      h.txContent = body({ canvasTemplateId: TPL }); // ... but a PATCH linked the carousel template before the write took the row
      const res = await submit();
      expect([res.statusCode, res.json().code]).toEqual([422, "FORMAT_MISMATCH"]);
      expect(call("contentSubmission.create")).toHaveLength(0);
      expect(fakeActivity.rows).toHaveLength(0);
    });
  });
});
