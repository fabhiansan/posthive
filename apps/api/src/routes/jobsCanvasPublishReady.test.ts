// Scheduling a Canvas (Path A) draft in a workspace WITHOUT review (no Marketing member): nobody approves it, so the schedule route
// freezes what the Studio drew into an immutable `publish_ready` ContentSubmission, in the same transaction as the promotion, and binds
// it by its OWN pointer (publishingSubmissionId). approvedSubmissionId and approvalStatus stay strictly "an admin approved this".
// Prisma is a small stateful fake with a rollback; the Upload lock protocol runs on lib/fakeUploads.ts.
import { fakeActivity } from "../lib/fakeActivity.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Post = Record<string, any>;
type Submission = Record<string, any>;

const h = vi.hoisted(() => ({
  userId: "u-me",
  role: "owner",
  approval: false,
  posts: new Map<string, Record<string, any>>(),
  instances: new Map<string, { id: string; workspaceId: string; version: number; overrides: unknown }>(),
  submissions: [] as Array<Record<string, any>>,
  files: new Map<string, Buffer>(),
  uploads: null as null | ReturnType<typeof import("../lib/fakeUploads.js").fakeUploads>,
  notified: [] as unknown[],
  scheduled: [] as unknown[],
  /** runs just before the transaction re-reads the post: an edit that slipped in */
  beforeFresh: null as null | (() => void),
  /** runs once at the start of the guarded promotion: an edit that got in between the route's read and the write */
  beforeUpdate: null as null | (() => void),
}));

vi.mock("../lib/accountAccess.js", () => ({ accountsNotAllowed: async () => [], ACCOUNT_NOT_ALLOWED: { error: "not allowed", code: "ACCOUNT_NOT_ALLOWED" } }));
vi.mock("../lib/prisma.js", () => {
  const gone = () => Object.assign(new Error("Record to update not found"), { code: "P2025" });
  const withTargets = (p: Post) => ({ ...p, targets: p.targets.map((t: any) => ({ ...t })) });
  const tx = () => ({
    reviewCommentDraft: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) }, // the Admin's saved slide comment drafts: none here
    $queryRaw: async (...a: unknown[]) => h.uploads!.$queryRaw(...(a as [TemplateStringsArray, ...unknown[]])),
    $executeRaw: async () => 0,
    upload: { updateMany: (a: never) => h.uploads!.upload.updateMany(a), deleteMany: (a: never) => h.uploads!.upload.deleteMany(a) },
    postJob: {
      update: async ({ where, data }: { where: { id: string; status?: string; approvalStatus?: string | null; requiresApprovedSubmission?: boolean }; data: Record<string, unknown> }) => {
        const hook = h.beforeUpdate;
        h.beforeUpdate = null;
        hook?.();
        const p = h.posts.get(where.id);
        // the guarded promotion: a draft that nobody has answered, and whose Canvas link nobody changed, since the read
        if (!p || (where.status !== undefined && p.status !== where.status) || (where.approvalStatus !== undefined && p.approvalStatus !== where.approvalStatus) || (where.requiresApprovedSubmission !== undefined && p.requiresApprovedSubmission !== where.requiresApprovedSubmission)) throw gone();
        Object.assign(p, data);
        // The app-level mirror of PostJob_one_submission_pointer_check (this fake is NOT PostgreSQL: the real CHECK is exercised in publishReadyDb.test.ts when DATABASE_URL is set)
        if (p.approvedSubmissionId && p.publishingSubmissionId) throw new Error("PostJob_one_submission_pointer_check");
        return withTargets(p);
      },
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
        h.beforeFresh?.();
        return withTargets(h.posts.get(where.id)!);
      },
    },
    contentSubmission: {
      findMany: async ({ where }: { where: { postJobId: string; status: string } }) => h.submissions.filter((s) => s.postJobId === where.postJobId && s.status === where.status),
      updateMany: async ({ where, data }: { where: { id?: string; postJobId: string; status?: string }; data: Record<string, unknown> }) => {
        const rows = h.submissions.filter((s) => (where.id === undefined || s.id === where.id) && s.postJobId === where.postJobId && (where.status === undefined || s.status === where.status));
        for (const s of rows) Object.assign(s, data);
        return { count: rows.length };
      },
      findFirst: async ({ where }: { where: { postJobId: string } }) => {
        const rows = h.submissions.filter((s) => s.postJobId === where.postJobId).sort((a, b) => b.number - a.number);
        return rows[0] ? { number: rows[0].number } : null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const s = { id: `sub-${h.submissions.length + 1}`, reviewedAt: null, reviewedByUserId: null, note: null, ...data };
        h.submissions.push(s);
        return s;
      },
    },
  });
  return {
    prisma: {
      postActivity: fakeActivity.table,
      postJob: {
        findFirst: async ({ where }: { where: { id: string; workspaceId: string } }) => {
          const p = h.posts.get(where.id);
          return p && p.workspaceId === where.workspaceId ? withTargets(p) : null;
        },
      },
      design: {
        findFirst: async ({ where }: { where: { id: string; workspaceId: string } }) => {
          const i = h.instances.get(where.id);
          return i && i.workspaceId === where.workspaceId ? { version: i.version, overrides: i.overrides } : null;
        },
      },
      contentSubmission: {
        findUnique: async ({ where }: { where: { id: string } }) => h.submissions.find((s) => s.id === where.id) ?? null,
      },
      // A refused transaction leaves nothing behind: the fake restores the posts, the snapshots and the claimed uploads
      $transaction: async (fn: (t: unknown) => unknown) => {
        const posts = new Map([...h.posts].map(([k, v]) => [k, structuredClone(v)]));
        const submissions = structuredClone(h.submissions);
        const uploads = new Map([...h.uploads!.rows].map(([k, v]) => [k, { ...v }]));
        try {
          return await fn(tx());
        } catch (err) {
          h.posts = posts;
          h.submissions = submissions;
          h.uploads!.rows.clear();
          for (const [k, v] of uploads) h.uploads!.rows.set(k, v);
          throw err;
        }
      },
    },
  };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    requireManageRole: async () => null,
    getUser: () => ({ id: h.userId }),
    getWorkspaceId: () => "ws-1",
    getWorkspaceRole: async () => h.role,
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approval }),
  };
});
vi.mock("../lib/notifications.js", () => ({
  notify: async (rows: unknown[]) => void h.notified.push(...rows),
  notifyAdmins: async (...args: unknown[]) => void h.notified.push(args),
}));
vi.mock("../lib/queue.js", () => ({ schedulePostJob: async (...args: unknown[]) => void h.scheduled.push(args), postJobQueue: {} }));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));

import { jobRoutes } from "./jobs.js";
import { fakeUploads } from "../lib/fakeUploads.js";

const INSTANCE = "ckaaaaaaaaaaaaaaaaaaaaaaa";
const WIDTH = 1080;
const HEIGHT = 1350;
const FUTURE = new Date(Date.now() + 5 * 86_400_000).toISOString();

const storage = {
  getBuffer: vi.fn(async (url: string) => {
    const file = h.files.get(url);
    if (!file) throw Object.assign(new Error("gone"), { code: "ENOENT" });
    return file;
  }),
  delete: vi.fn(async () => {}),
};

const content = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({ title: "When Data Leads!", text: "Caption", category: "Case Study", format: "carousel", mediaUrls: ["/uploads/manual.jpg"], canvasInstanceId: INSTANCE, ...patch });

const post = (patch: Post = {}) => {
  const p: Post = {
    id: "p1", workspaceId: "ws-1", userId: "u-me", submittedById: null, status: "draft", approvalStatus: null, reviewNote: null,
    reviewedByUserId: null, reviewedAt: null, submitCount: 0, approvedSubmissionId: null, publishingSubmissionId: null, requiresApprovedSubmission: true,
    scheduledFor: null, content: content(), commentText: "First comment", designRequest: null,
    targets: [
      { id: "t1", accountId: "a1", account: { platform: "linkedin", displayName: "Lilt" } },
      { id: "t2", accountId: "a2", account: { platform: "instagram", displayName: "Lilt IG" } },
    ],
    ...patch,
  };
  h.posts.set(p.id, p);
  return p;
};
const instance = (version = 3) => h.instances.set(INSTANCE, { id: INSTANCE, workspaceId: "ws-1", version, overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []] } });
const upload = (url: string, bytes: Buffer) => {
  h.files.set(url, bytes);
  h.uploads!.rows.set(url, { url, userId: "u-me", claimedAt: null });
};
const linkedinPdf = (pages = 2) => ({ platform: "linkedin", format: "pdf", slides: pages, width: WIDTH, height: HEIGHT, files: ["/uploads/li.pdf"] });
const instagramPngs = () => ({ platform: "instagram", format: "png", slides: 2, width: WIDTH, height: HEIGHT, files: ["/uploads/s1.png", "/uploads/s2.png"] });
const pdfOf = (pages: number) =>
  Buffer.from(`%PDF-1.4\n${Array.from({ length: pages }, (_, i) => `${i + 3} 0 obj << /Type /Page /Parent 2 0 R >> endobj`).join("\n")}\n2 0 obj << /Type /Pages /Kids [] /Count ${pages} >> endobj\n%%EOF\n`);
const package_ = () => ({ instanceVersion: 3, artifacts: [linkedinPdf(), instagramPngs()] });

let app: FastifyInstance;
let png: Buffer;
beforeAll(async () => {
  const sharp = (await import("sharp")).default;
  png = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: "#ffffff" } }).png().toBuffer();
  app = Fastify();
  await app.register(jobRoutes, { storage } as never);
  await app.ready();
});
afterAll(async () => void (await app.close()));

beforeEach(() => {
  h.userId = "u-me";
  h.role = "owner";
  h.approval = false;
  h.posts = new Map();
  h.instances.clear();
  h.submissions = [];
  h.files.clear();
  h.notified = [];
  h.scheduled = [];
  h.beforeFresh = null;
  h.beforeUpdate = null;
  fakeActivity.reset();
  h.uploads = fakeUploads([], () => []);
  instance();
  upload("/uploads/li.pdf", pdfOf(2));
  upload("/uploads/s1.png", png);
  upload("/uploads/s2.png", png);
});

const schedule = (payload: Record<string, unknown> = {}) => app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE, ...payload } as never });
const claimed = () => [...h.uploads!.rows.values()].filter((r) => r.claimedAt !== null).length;
const untouched = () => {
  expect(h.submissions).toHaveLength(0);
  expect(h.posts.get("p1")).toMatchObject({ status: "draft", scheduledFor: null, publishingSubmissionId: null });
  expect(claimed()).toBe(0);
  expect(h.scheduled).toEqual([]);
  expect(fakeActivity.rows).toEqual([]);
};

describe("approval OFF: a Canvas draft is scheduled from a fresh publish_ready snapshot", () => {
  it("writes the snapshot, the pointer and the promotion together; no approval, no reviewer, no admin notice; queued once", async () => {
    post();
    const res = await schedule(package_());
    expect(res.statusCode).toBe(200);

    expect(h.submissions).toHaveLength(1);
    expect(h.submissions[0]).toMatchObject({
      number: 1, status: "publish_ready", postJobId: "p1", workspaceId: "ws-1", canvasInstanceId: INSTANCE, instanceVersion: 3,
      commentText: "First comment", submittedByUserId: "u-me", reviewedAt: null, reviewedByUserId: null, note: null,
      content: { title: "When Data Leads!", format: "carousel", canvasInstanceId: INSTANCE },
      artifacts: [linkedinPdf(), instagramPngs()],
    });
    expect(h.submissions[0]!.targets).toEqual([
      { accountId: "a1", platform: "linkedin", displayName: "Lilt" },
      { accountId: "a2", platform: "instagram", displayName: "Lilt IG" },
    ]);
    expect([...h.submissions[0]!.mediaUrls].sort()).toEqual(["/uploads/li.pdf", "/uploads/manual.jpg", "/uploads/s1.png", "/uploads/s2.png"]);
    // nobody reviews a publish_ready snapshot, so nobody comments on it: no review slide targets are written for it
    expect("reviewTargets" in h.submissions[0]!).toBe(false);

    // Path A stays the discriminator; nothing is forged as an approval
    expect(h.posts.get("p1")).toMatchObject({ status: "pending", requiresApprovedSubmission: true, publishingSubmissionId: h.submissions[0]!.id, approvalStatus: null, approvedSubmissionId: null, reviewedByUserId: null, reviewedAt: null, submitCount: 0, submittedById: null });
    expect(new Date(h.posts.get("p1")!.scheduledFor).toISOString()).toBe(FUTURE);
    expect(claimed()).toBe(3);
    expect(h.notified).toEqual([]);
    expect(fakeActivity.actions("p1")).toEqual(["scheduled"]);
    expect(h.scheduled).toHaveLength(1);
  });

  it("ignores any submission or approval id in the request: the pointer is the snapshot made here", async () => {
    post();
    const res = await schedule({ ...package_(), approvedSubmissionId: "sub-evil", publishingSubmissionId: "sub-evil", approvalStatus: "approved", status: "approved", reviewedByUserId: "x" });
    expect(res.statusCode).toBe(200);
    expect(h.posts.get("p1")).toMatchObject({ publishingSubmissionId: h.submissions[0]!.id, approvedSubmissionId: null, approvalStatus: null, reviewedByUserId: null });
    expect(h.submissions[0]!.id).not.toBe("sub-evil");
  });

  it("with no Studio files (or an empty list) it is 409 CANVAS_SNAPSHOT_REQUIRED and nothing is written", async () => {
    post();
    for (const payload of [{}, { instanceVersion: 3 }, { instanceVersion: 3, artifacts: [] }, { artifacts: [linkedinPdf(), instagramPngs()] }]) {
      const res = await schedule(payload);
      expect([res.statusCode, res.json().code]).toEqual([409, "CANVAS_SNAPSHOT_REQUIRED"]);
    }
    untouched();
  });

  it("refuses a design that changed, files of the wrong shape or bytes, and a missing channel file: nothing written or claimed", async () => {
    post();
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ ...package_(), instanceVersion: 2 }, 409, "STALE_DESIGN"],
      [{ instanceVersion: 3, artifacts: [linkedinPdf()] }, 422, "ARTIFACTS_REQUIRED"],
      [{ instanceVersion: 3, artifacts: [{ ...linkedinPdf(), format: "png", files: ["/uploads/s1.png", "/uploads/s2.png"] }, instagramPngs()] }, 422, "ARTIFACTS_INVALID"],
      [{ instanceVersion: 3, artifacts: [linkedinPdf(3), instagramPngs()] }, 422, "ARTIFACTS_INVALID"],
    ];
    for (const [payload, status, code] of cases) {
      const res = await schedule(payload);
      expect([res.statusCode, res.json().code]).toEqual([status, code]);
    }
    upload("/uploads/three.pdf", pdfOf(3));
    const wrongPages = await schedule({ instanceVersion: 3, artifacts: [{ ...linkedinPdf(), files: ["/uploads/three.pdf"] }, instagramPngs()] });
    expect([wrongPages.statusCode, wrongPages.json().code]).toEqual([422, "ARTIFACT_INVALID"]);
    untouched();
  });

  it("rolls everything back when the post is not complete: no promotion, no snapshot, no claim, no queue, no history", async () => {
    post({ content: content({ category: undefined }) });
    const res = await schedule(package_());
    expect([res.statusCode, res.json().code]).toEqual([422, "INCOMPLETE"]);
    untouched();
  });

  it("rolls back when the post's design was swapped between the read and the write", async () => {
    post();
    // the route read the post; inside the transaction it is found naming another design (an edit that got in between)
    h.beforeFresh = () => void (h.posts.get("p1")!.content = content({ canvasInstanceId: "ckbbbbbbbbbbbbbbbbbbbbbbb" }));
    const res = await schedule(package_());
    expect([res.statusCode, res.json().code]).toEqual([409, "POST_CHANGED"]);
    untouched();
  });

  // Stale review state from an earlier team mode must never be a dead end here: nobody can answer a review, so the draft is scheduled from a
  // fresh snapshot and the leftovers are cleared (never forged as an approval), in the same guarded transaction.
  const old = (patch: Record<string, unknown> = {}) => ({ workspaceId: "ws-1", postJobId: "p1", canvasInstanceId: INSTANCE, artifacts: [], content: { text: "Caption", canvasInstanceId: INSTANCE }, commentText: null, targets: [], reviewedAt: null, reviewedByUserId: null, note: null, ...patch });
  const CLEARED = { approvalStatus: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null, approvedSubmissionId: null };

  it.each([
    ["waiting in review", { approvalStatus: "pending", submittedById: "u-writer", submitCount: 2 }],
    ["sent back", { approvalStatus: "rejected", reviewNote: "Fix the title", reviewedByUserId: "u-admin", reviewedAt: new Date("2026-01-01T00:00:00Z") }],
    ["marked approved with an approved reference", { approvalStatus: "approved", approvedSubmissionId: "sub-1", reviewedByUserId: "u-admin", reviewedAt: new Date("2026-01-01T00:00:00Z") }],
    ["marked approved with no reference", { approvalStatus: "approved" }],
    ["holding an old publish_ready pointer", { publishingSubmissionId: "sub-1" }],
    ["holding both pointers (invalid)", { approvedSubmissionId: "sub-1", publishingSubmissionId: "sub-2" }],
  ])("a Canvas draft %s is scheduled from a fresh publish_ready snapshot with the review state cleared", async (_n, stale) => {
    h.submissions.push(
      old({ id: "sub-1", number: 1, status: "changes_requested", note: "Fix the title", reviewedByUserId: "u-admin" }),
      old({ id: "sub-2", number: 2, status: "pending" }),
      old({ id: "sub-3", number: 3, status: "publish_ready" }),
    );
    const before = structuredClone(h.submissions.filter((s) => s.id !== "sub-2"));
    post(stale);
    const res = await schedule(package_());
    expect(res.statusCode).toBe(200);
    // a new immutable publish_ready row, bound by its own pointer; no approval pointer; nothing forged
    expect(h.submissions).toHaveLength(4);
    const fresh = h.submissions[3]!;
    expect(fresh).toMatchObject({ number: 4, status: "publish_ready", reviewedAt: null, reviewedByUserId: null, note: null, submittedByUserId: "u-me" });
    expect(h.posts.get("p1")).toMatchObject({ ...CLEARED, status: "pending", requiresApprovedSubmission: true, publishingSubmissionId: fresh.id, submittedById: stale.submittedById ?? null });
    // the stale pending one is superseded; the immutable older rows (sent back with its note, the earlier publish_ready) are untouched
    expect(h.submissions[1]).toMatchObject({ id: "sub-2", status: "superseded" });
    expect(h.submissions.filter((s) => s.id !== "sub-2" && s.id !== fresh.id)).toEqual(before);
    expect(h.notified).toEqual([]); // nobody answered a review, so nobody is told it was approved
    expect(fakeActivity.actions("p1")).toEqual(["scheduled"]);
    expect(h.scheduled).toHaveLength(1);
  });

  it("a draft that holds a valid publish_ready snapshot is NOT scheduled from it: it is always a fresh snapshot (the old row stays)", async () => {
    h.submissions.push(old({ id: "sub-9", number: 1, status: "publish_ready" }));
    post({ publishingSubmissionId: "sub-9" });
    const res = await schedule(package_());
    expect(res.statusCode).toBe(200);
    expect(h.submissions).toHaveLength(2);
    expect(h.submissions[0]).toMatchObject({ id: "sub-9", status: "publish_ready" });
    expect(h.posts.get("p1")).toMatchObject({ status: "pending", publishingSubmissionId: h.submissions[1]!.id });
    expect(h.posts.get("p1")!.publishingSubmissionId).not.toBe("sub-9");
  });

  it("with no Studio files a draft in ANY stale state is CANVAS_SNAPSHOT_REQUIRED (never CHANGES_REQUESTED or a schedule from an old row); nothing is cleared or written", async () => {
    h.submissions.push(old({ id: "sub-9", number: 1, status: "publish_ready" }));
    for (const stale of [{ approvalStatus: "pending" }, { approvalStatus: "rejected" }, { approvalStatus: "approved", approvedSubmissionId: "sub-9" }, { publishingSubmissionId: "sub-9" }]) {
      post(stale);
      const res = await schedule();
      expect([res.statusCode, res.json().code]).toEqual([409, "CANVAS_SNAPSHOT_REQUIRED"]);
      expect(h.posts.get("p1")).toMatchObject({ status: "draft", scheduledFor: null, ...stale });
    }
    expect(h.submissions).toHaveLength(1);
    expect(h.scheduled).toEqual([]);
  });

  it("a stale review is not cleared when the schedule is refused: a bad package rolls everything back", async () => {
    h.submissions.push(old({ id: "sub-2", number: 1, status: "pending" }));
    post({ approvalStatus: "pending", submittedById: "u-writer" });
    h.beforeFresh = () => void (h.posts.get("p1")!.content = content({ canvasInstanceId: "ckbbbbbbbbbbbbbbbbbbbbbbb" }));
    const res = await schedule(package_());
    expect([res.statusCode, res.json().code]).toEqual([409, "POST_CHANGED"]);
    expect(h.posts.get("p1")).toMatchObject({ status: "draft", approvalStatus: "pending", submittedById: "u-writer", publishingSubmissionId: null });
    expect(h.submissions).toEqual([expect.objectContaining({ id: "sub-2", status: "pending" })]);
    expect(h.scheduled).toEqual([]);
  });

  it("a design-request still with the designer blocks a stale-review draft too (the review state is not an excuse)", async () => {
    post({ approvalStatus: "pending", designRequest: { status: "sent" } });
    const res = await schedule(package_());
    expect([res.statusCode, res.json().code]).toEqual([409, "IN_DESIGN"]);
    expect(h.submissions).toHaveLength(0);
  });

  it("the guarded write carries requiresApprovedSubmission: a Canvas link removed or added after the read leaves no row, so an unbound post is never scheduled", async () => {
    for (const [before, flip] of [[true, false], [false, true]] as const) {
      h.submissions = [];
      h.scheduled = [];
      post(before ? {} : { requiresApprovedSubmission: false, content: content() });
      h.beforeUpdate = () => void (h.posts.get("p1")!.requiresApprovedSubmission = flip);
      // (the flag is read as `before` by the route; a Canvas link in the content makes it a Canvas post either way)
      const res = await schedule(package_());
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("ALREADY_ANSWERED");
      expect(h.posts.get("p1")).toMatchObject({ status: "draft", scheduledFor: null, publishingSubmissionId: null }); // (the fake's rollback restores its own copy of the flag; the concurrent edit is what made the write find no row)
      expect(h.submissions).toHaveLength(0);
      expect(claimed()).toBe(0);
      expect(h.scheduled).toEqual([]);
    }
  });
  it("a plain (Path B) draft is scheduled as before: no snapshot, no pointer", async () => {
    post({ requiresApprovedSubmission: false, content: content({ canvasInstanceId: undefined }) });
    const res = await schedule();
    expect(res.statusCode).toBe(200);
    expect(h.submissions).toHaveLength(0);
    expect(h.posts.get("p1")).toMatchObject({ status: "pending", publishingSubmissionId: null });
    expect(h.scheduled).toHaveLength(1);
  });
});

describe("approval ON: unchanged", () => {
  beforeEach(() => void (h.approval = true));

  it("a Canvas draft that was never submitted is still SUBMISSION_MISSING: no snapshot is made at schedule time, the files are ignored", async () => {
    post({ approvalStatus: null });
    const res = await schedule(package_());
    expect([res.statusCode, res.json().code]).toEqual([409, "SUBMISSION_MISSING"]);
    untouched();
  });

  it("an admin approval of a pending submission still binds it as approved, with the reviewer, and notifies the sender", async () => {
    h.submissions.push({ id: "sub-1", workspaceId: "ws-1", postJobId: "p1", number: 1, status: "pending", canvasInstanceId: INSTANCE, artifacts: [], targets: [{ accountId: "a1" }, { accountId: "a2" }] });
    post({ approvalStatus: "pending", submittedById: "u-writer", publishingSubmissionId: "sub-stale" });
    const res = await schedule();
    // the pending snapshot has no artifacts for these channels: the declared-shape check refuses it, as before
    expect([res.statusCode, res.json().code]).toEqual([409, "SUBMISSION_ARTIFACT_INVALID"]);
    h.submissions[0]!.artifacts = [linkedinPdf(), instagramPngs()];
    const ok = await schedule();
    expect(ok.statusCode).toBe(200);
    expect(h.posts.get("p1")).toMatchObject({ status: "pending", approvalStatus: "approved", approvedSubmissionId: "sub-1", reviewedByUserId: "u-me", publishingSubmissionId: null }); // a stale publish_ready pointer is dropped: one pointer only
    expect(h.submissions[0]).toMatchObject({ status: "approved", reviewedByUserId: "u-me" });
    expect(h.notified).toEqual([expect.objectContaining({ kind: "post_approved", userId: "u-writer" })]);
    expect(fakeActivity.actions("p1")).toEqual(["approved"]);
  });

  it("sending a post back clears BOTH submission pointers, keeps the reviewer's note on the snapshot, and the one-pointer invariant holds", async () => {
    h.submissions.push({ id: "sub-1", workspaceId: "ws-1", postJobId: "p1", number: 1, status: "pending", canvasInstanceId: INSTANCE, artifacts: [], targets: [] });
    post({ approvalStatus: "pending", submittedById: "u-writer", approvedSubmissionId: "sub-1", publishingSubmissionId: null });
    // a stray publish_ready pointer from an earlier team mode must not survive a rejection either (the fake mirrors the CHECK, it is not PostgreSQL)
    h.posts.get("p1")!.publishingSubmissionId = "sub-stale";
    h.posts.get("p1")!.approvedSubmissionId = null;
    const res = await app.inject({ method: "POST", url: "/jobs/p1/reject", payload: { note: "Fix the title" } });
    expect(res.statusCode).toBe(200);
    expect(h.posts.get("p1")).toMatchObject({ approvalStatus: "rejected", reviewNote: "Fix the title", approvedSubmissionId: null, publishingSubmissionId: null });
    expect(h.submissions[0]).toMatchObject({ status: "changes_requested", note: "Fix the title" });
  });
});

// Path B (no Canvas design) under approval OFF: the same rule as Path A, minus the snapshot. A review state an earlier team mode left is
// nobody's to answer, so the explicit schedule normalizes it (cleared, never forged as an approval) and the post schedules as the author's own.
describe("Path B draft with a stale review state", () => {
  const plain = (patch: Post = {}) => post({ requiresApprovedSubmission: false, content: content({ canvasInstanceId: undefined }), ...patch });
  const subRow = (patch: Record<string, unknown> = {}) => ({ id: "sub-p", workspaceId: "ws-1", postJobId: "p1", number: 1, status: "pending", canvasInstanceId: null, artifacts: [], targets: [{ accountId: "a1" }], reviewedAt: null, reviewedByUserId: null, note: null, ...patch });
  const NOT_APPROVED = { approvalStatus: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null, approvedSubmissionId: null, publishingSubmissionId: null, requiresApprovedSubmission: false };

  it("approval OFF, stale pending: schedules as the author's own; the pending submission is superseded, answered history untouched, nothing forged, no snapshot", async () => {
    h.submissions.push(subRow({ id: "sub-old", number: 1, status: "changes_requested", note: "Shorter", reviewedByUserId: "u-admin", reviewedAt: new Date("2026-01-01T00:00:00Z") }), subRow({ id: "sub-p", number: 2 }));
    const before = structuredClone(h.submissions[0]);
    plain({ approvalStatus: "pending", submittedById: "u-writer", submitCount: 2 });
    const content0 = h.posts.get("p1")!.content;
    const res = await schedule();
    expect(res.statusCode).toBe(200);
    expect(h.posts.get("p1")).toMatchObject({ ...NOT_APPROVED, status: "pending", submittedById: "u-writer", submitCount: 2, content: content0 });
    expect(new Date(h.posts.get("p1")!.scheduledFor).toISOString()).toBe(FUTURE);
    expect(h.submissions).toHaveLength(2); // no snapshot made
    expect(h.submissions[0]).toEqual(before);
    expect(h.submissions[1]).toMatchObject({ id: "sub-p", status: "superseded", reviewedAt: null, reviewedByUserId: null, note: null });
    expect(h.notified).toEqual([]);
    expect(fakeActivity.actions("p1")).toEqual(["scheduled"]);
    expect(h.scheduled).toHaveLength(1);
  });

  it("approval OFF, stale sent back: refused CHANGES_REQUESTED until a real edit clears it; nothing is written, logged, queued, notified or superseded", async () => {
    h.submissions.push(subRow({ id: "sub-r", status: "changes_requested", note: "Fix", reviewedByUserId: "u-admin", reviewedAt: new Date("2026-01-01T00:00:00Z") }), subRow({ id: "sub-p", number: 2 }));
    const before = structuredClone(h.submissions);
    plain({ approvalStatus: "rejected", reviewNote: "Fix", reviewedByUserId: "u-admin", reviewedAt: new Date("2026-01-01T00:00:00Z") });
    const post0 = structuredClone(h.posts.get("p1"));
    const res = await schedule();
    expect([res.statusCode, res.json().code]).toEqual([409, "CHANGES_REQUESTED"]);
    expect(h.posts.get("p1")).toEqual(post0);
    expect(h.submissions).toEqual(before);
    expect(h.notified).toEqual([]);
    expect(fakeActivity.rows).toEqual([]);
    expect(h.scheduled).toEqual([]);
  });

  it("approval OFF, a sent-back draft whose edit cleared the rejection schedules the normal way: own schedule, no approval, no snapshot, queued once", async () => {
    h.submissions.push(subRow({ id: "sub-r", status: "changes_requested", note: "Fix", reviewedByUserId: "u-admin", reviewedAt: new Date("2026-01-01T00:00:00Z") }));
    const before = structuredClone(h.submissions);
    plain({ approvalStatus: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null }); // what PATCH's CLEARED_REVIEW leaves
    expect((await schedule()).statusCode).toBe(200);
    expect(h.posts.get("p1")).toMatchObject({ ...NOT_APPROVED, status: "pending" });
    expect(h.submissions).toEqual(before);
    expect(h.notified).toEqual([]);
    expect(fakeActivity.actions("p1")).toEqual(["scheduled"]);
    expect(h.scheduled).toHaveLength(1);
  });

  it.each([
    ["marked approved with a reference", { approvalStatus: "approved", approvedSubmissionId: "sub-a", reviewedByUserId: "u-admin", reviewedAt: new Date("2026-01-01T00:00:00Z") }],
    ["holding a publish_ready pointer", { publishingSubmissionId: "sub-a" }],
  ])("approval OFF, stale %s: normalized and scheduled, no CHANGES_REQUESTED, answered rows untouched", async (_n, stale) => {
    h.submissions.push(subRow({ id: "sub-a", status: "approved", reviewedByUserId: "u-admin", reviewedAt: new Date("2026-01-01T00:00:00Z") }));
    const before = structuredClone(h.submissions);
    plain(stale);
    const res = await schedule();
    expect(res.statusCode).toBe(200);
    expect(h.posts.get("p1")).toMatchObject({ ...NOT_APPROVED, status: "pending" });
    expect(h.submissions).toEqual(before);
    expect(h.notified).toEqual([]);
    expect(fakeActivity.actions("p1")).toEqual(["scheduled"]);
    expect(h.scheduled).toHaveLength(1);
  });

  it("approval OFF, a clean plain draft still schedules: no review state, no snapshot, activity 'scheduled', queued once", async () => {
    plain();
    expect((await schedule()).statusCode).toBe(200);
    expect(h.posts.get("p1")).toMatchObject({ ...NOT_APPROVED, status: "pending" });
    expect(h.submissions).toHaveLength(0);
    expect(fakeActivity.actions("p1")).toEqual(["scheduled"]);
    expect(h.scheduled).toHaveLength(1);
  });

  it("approval ON: a pending Path B draft is still genuinely approved (bound, reviewer and time, 'approved', sender told); a rejected one is still refused", async () => {
    h.approval = true;
    h.submissions.push(subRow());
    plain({ approvalStatus: "pending", submittedById: "u-writer" });
    expect((await schedule()).statusCode).toBe(200);
    expect(h.posts.get("p1")).toMatchObject({ status: "pending", approvalStatus: "approved", approvedSubmissionId: "sub-p", reviewedByUserId: "u-me", publishingSubmissionId: null });
    expect(h.posts.get("p1")!.reviewedAt).toBeInstanceOf(Date);
    expect(h.submissions[0]).toMatchObject({ status: "approved", reviewedByUserId: "u-me" });
    expect(h.notified).toEqual([expect.objectContaining({ kind: "post_approved", userId: "u-writer" })]);
    expect(fakeActivity.actions("p1")).toEqual(["approved"]);

    h.scheduled = [];
    plain({ approvalStatus: "rejected" });
    const res = await schedule();
    expect([res.statusCode, res.json().code]).toEqual([409, "CHANGES_REQUESTED"]);
    expect(h.scheduled).toEqual([]);
  });

  it("approval OFF: a stale pending draft whose design is with the designer, or with no account, is refused before any write or queue", async () => {
    h.submissions.push(subRow());
    for (const [patch, status, code] of [[{ designRequest: { status: "sent" } }, 409, "IN_DESIGN"], [{ targets: [] }, 422, "NO_ACCOUNT"]] as const) {
      plain({ approvalStatus: "pending", ...patch });
      const res = await schedule();
      expect([res.statusCode, res.json().code]).toEqual([status, code]);
      expect(h.posts.get("p1")).toMatchObject({ status: "draft", approvalStatus: "pending", scheduledFor: null });
      expect(h.submissions).toEqual([expect.objectContaining({ id: "sub-p", status: "pending" })]);
      expect(h.scheduled).toEqual([]);
      expect(fakeActivity.rows).toEqual([]);
    }
  });

  it.each([
    ["the review state changed", () => void (h.posts.get("p1")!.approvalStatus = "rejected")],
    ["it was scheduled", () => void (h.posts.get("p1")!.status = "pending")],
    ["the Canvas flag changed", () => void (h.posts.get("p1")!.requiresApprovedSubmission = true)],
  ])("a write that finds the post changed since the read (%s) is ALREADY_ANSWERED: nothing cleared, superseded or queued", async (_n, change) => {
    h.submissions.push(subRow());
    plain({ approvalStatus: "pending" });
    h.beforeUpdate = change;
    const res = await schedule();
    expect([res.statusCode, res.json().code]).toEqual([409, "ALREADY_ANSWERED"]);
    expect(h.submissions).toEqual([expect.objectContaining({ id: "sub-p", status: "pending" })]);
    expect(h.posts.get("p1")).toMatchObject({ scheduledFor: null, approvalStatus: "pending" }); // (the fake's rollback restores its own copy)
    expect(h.scheduled).toEqual([]);
    expect(fakeActivity.rows).toEqual([]);
  });

  it.each(["pending", "running", "done", "failed"])("a %s post is never rewritten: 409, review fields and submissions stay as they were", async (status) => {
    h.submissions.push(subRow());
    plain({ status, approvalStatus: "approved", approvedSubmissionId: "sub-p", scheduledFor: new Date("2030-01-01T00:00:00Z") });
    const before = structuredClone(h.posts.get("p1"));
    const res = await schedule();
    expect(res.statusCode).toBe(409);
    expect(h.posts.get("p1")).toEqual(before);
    expect(h.submissions).toEqual([expect.objectContaining({ id: "sub-p", status: "pending" })]);
    expect(h.scheduled).toEqual([]);
  });
});
