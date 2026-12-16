// Submit for Review (Step 5): the immutable snapshot and its platform files, the lock, resubmission history, and the
// decision the admin gives the snapshot. Prisma is a small stateful fake; the Upload lock protocol runs on
// lib/fakeUploads.ts.
import { fakeActivity } from "../lib/fakeActivity.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Post = {
  id: string;
  workspaceId: string;
  userId: string;
  submittedById: string | null;
  status: string;
  approvalStatus: string | null;
  reviewNote: string | null;
  scheduledFor: Date;
  content: string;
  commentText: string | null;
  designRequest: { status: string } | null;
  targets: Array<{ id: string; accountId: string; account: { platform: string; displayName: string } }>;
};
type Submission = { id: string; postJobId: string; number: number; status: string; note?: string | null; mediaUrls?: string[]; instanceVersion?: number | null };

const h = vi.hoisted(() => ({
  userId: "u-me",
  workspace: "ws-1",
  role: "member",
  approvalRequired: true,
  posts: new Map<string, Post>(),
  instances: new Map<string, { id: string; workspaceId: string; version: number; overrides: unknown }>(),
  submissions: [] as Submission[],
  files: new Map<string, Buffer>(),
  uploads: null as null | ReturnType<typeof import("../lib/fakeUploads.js").fakeUploads>,
  notified: [] as unknown[],
  scheduled: [] as unknown[],
}));

vi.mock("../lib/prisma.js", () => {
  const gone = () => Object.assign(new Error("Record to update not found"), { code: "P2025" });
  const tx = () => ({
    $queryRaw: async (...a: unknown[]) => h.uploads!.$queryRaw(...(a as [TemplateStringsArray, ...unknown[]])),
    $executeRaw: async () => 0,
    upload: {
      updateMany: (a: never) => h.uploads!.upload.updateMany(a),
      deleteMany: (a: never) => h.uploads!.upload.deleteMany(a),
    },
    postJob: {
      update: async ({ where, data }: { where: { id: string; status?: string; OR?: unknown[] }; data: Record<string, unknown> }) => {
        const p = h.posts.get(where.id);
        // The send's own WHERE: a draft that nobody has sent or answered since
        const open = where.status === undefined || p?.status === where.status;
        const allowed = (where.OR as Array<{ approvalStatus: string | null }> | undefined)?.map((o) => o.approvalStatus);
        const submittable = !allowed || allowed.includes(p?.approvalStatus ?? null);
        if (!p || !open || !submittable) throw gone();
        if (data.submitCount && typeof data.submitCount === "object") data.submitCount = 1;
        Object.assign(p, data);
        return { ...p };
      },
    },
    contentSubmission: {
      updateMany: async ({ where, data }: { where: { postJobId: string; status?: string }; data: Record<string, unknown> }) => {
        const rows = h.submissions.filter((s) => s.postJobId === where.postJobId && (where.status === undefined || s.status === where.status));
        for (const s of rows) Object.assign(s, data);
        return { count: rows.length };
      },
      findFirst: async ({ where }: { where: { postJobId: string } }) => {
        const rows = h.submissions.filter((s) => s.postJobId === where.postJobId).sort((a, b) => b.number - a.number);
        return rows[0] ? { number: rows[0].number } : null;
      },
      create: async ({ data }: { data: Omit<Submission, "id" | "status"> }) => {
        const s: Submission = { id: `sub-${h.submissions.length + 1}`, status: "pending", ...data };
        h.submissions.push(s);
        return s;
      },
    },
  });
  const why = (where: { status?: string }) => where.status;
  return {    prisma: {
    postActivity: fakeActivity.table,
      workspace: { findUnique: async () => ({ approvalRequired: h.approvalRequired }) },
      postJob: {
        findFirst: async ({ where }: { where: { id: string; workspaceId: string } }) => {
          const p = h.posts.get(where.id);
          return p && p.workspaceId === where.workspaceId ? { ...p } : null;
        },
      },
      design: {
        findFirst: async ({ where }: { where: { id: string; workspaceId: string } }) => {
          const i = h.instances.get(where.id);
          return i && i.workspaceId === where.workspaceId ? { version: i.version, overrides: i.overrides } : null;
        },
      },
      // Read outside the transaction by the send-back branch: the newest snapshot's version, to see a Canvas correction.
      contentSubmission: {
        findFirst: async ({ where }: { where: { postJobId: string } }) => {
          const rows = h.submissions.filter((s) => s.postJobId === where.postJobId).sort((a, b) => b.number - a.number);
          return rows[0] ? { instanceVersion: rows[0].instanceVersion ?? null } : null;
        },
      },
      $transaction: async (fn: (t: unknown) => unknown) => fn(tx()),
    },
  };
});

vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: h.userId }),
    getWorkspaceId: () => h.workspace,
    getWorkspaceRole: async () => h.role,
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: true }),
    requireManageRole: async () => (h.role === "owner" || h.role === "admin" ? null : { error: "Forbidden", code: "FORBIDDEN" }),
    requireContentEditorRole: async () => (h.role === "designer" ? { error: "Forbidden", code: "FORBIDDEN" } : null),
  };
});

vi.mock("../lib/notifications.js", () => ({
  notify: async (rows: unknown[]) => void h.notified.push(...rows),
  notifyAdmins: async (...args: unknown[]) => void h.notified.push(args),
}));
vi.mock("../lib/queue.js", () => ({
  schedulePostJob: async (...args: unknown[]) => void h.scheduled.push(args),
  postJobQueue: {},
}));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));

import { jobRoutes } from "./jobs.js";
import { fakeUploads } from "../lib/fakeUploads.js";

const INSTANCE = "ckaaaaaaaaaaaaaaaaaaaaaaa";
const WIDTH = 1080;
const HEIGHT = 1350;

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

const post = (patch: Partial<Post> = {}) => {
  const p: Post = {
    id: "p1",
    workspaceId: "ws-1",
    userId: "u-me",
    submittedById: null,
    status: "draft",
    approvalStatus: null,
    reviewNote: null,
    scheduledFor: new Date(Date.now() + 86_400_000),
    content: content(),
    commentText: "First comment",
    designRequest: null,
    targets: [
      { id: "t1", accountId: "a1", account: { platform: "linkedin", displayName: "Lilt" } },
      { id: "t2", accountId: "a2", account: { platform: "instagram", displayName: "Lilt IG" } },
    ],
    ...patch,
  };
  h.posts.set(p.id, p);
  return p;
};
const instance = (version = 3) => {
  h.instances.set(INSTANCE, { id: INSTANCE, workspaceId: "ws-1", version, overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []] } });
};
const upload = (url: string, bytes: Buffer, owner = "u-me") => {
  h.files.set(url, bytes);
  h.uploads!.rows.set(url, { url, userId: owner, claimedAt: null });
};

const linkedinPdf = (pages = 2, url = "/uploads/li.pdf") => ({ platform: "linkedin", format: "pdf", slides: pages, width: WIDTH, height: HEIGHT, files: [url] });
const instagramPngs = () => ({ platform: "instagram", format: "png", slides: 2, width: WIDTH, height: HEIGHT, files: ["/uploads/s1.png", "/uploads/s2.png"] });
/** A real-shaped PDF: one `/Type /Page` object per page, then the page tree. */
const pdfOf = (pages: number) =>
  Buffer.from(`%PDF-1.4\n${Array.from({ length: pages }, (_, i) => `${i + 3} 0 obj << /Type /Page /Parent 2 0 R >> endobj`).join("\n")}\n2 0 obj << /Type /Pages /Kids [] /Count ${pages} >> endobj\n%%EOF\n`);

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
  h.workspace = "ws-1";
  h.role = "member";
  h.approvalRequired = true;
  h.posts.clear();
  h.instances.clear();
  h.submissions = [];
  h.files.clear();
  h.notified = [];
  h.scheduled = [];
  storage.getBuffer.mockClear();
  h.uploads = fakeUploads([], () => []);
});

const submit = (payload: unknown = {}) => app.inject({ method: "POST", url: "/jobs/p1/submit", payload: payload as never });
const bodyOf = (r: { body: string }) => JSON.parse(r.body) as Record<string, unknown>;

describe("POST /jobs/:id/submit — the snapshot and its platform files", () => {
  beforeEach(() => {
    instance();
    upload("/uploads/li.pdf", pdfOf(2));
    upload("/uploads/s1.png", png);
    upload("/uploads/s2.png", png);
    post();
  });

  it("stores the snapshot with one package per platform, locks the post and claims only its files", async () => {
    const res = await submit({ instanceVersion: 3, artifacts: [linkedinPdf(), instagramPngs()] });
    expect(res.statusCode).toBe(200);
    const body = bodyOf(res);
    expect(body.approvalStatus).toBe("pending");
    const submission = body.submission as Record<string, unknown>;
    expect(submission).toMatchObject({ number: 1, status: "pending", canvasInstanceId: INSTANCE, instanceVersion: 3, commentText: "First comment" });
    // The snapshot keeps what was sent: the content, the channels it was for, and every drawn file plus the manual ones
    expect(submission.content).toMatchObject({ title: "When Data Leads!", format: "carousel", canvasInstanceId: INSTANCE });
    expect(submission.targets).toEqual([
      { accountId: "a1", platform: "linkedin", displayName: "Lilt" },
      { accountId: "a2", platform: "instagram", displayName: "Lilt IG" },
    ]);
    expect(submission.artifacts).toEqual([linkedinPdf(), instagramPngs()]);
    expect((submission.mediaUrls as string[]).sort()).toEqual(["/uploads/li.pdf", "/uploads/manual.jpg", "/uploads/s1.png", "/uploads/s2.png"]);
    expect(h.submissions).toHaveLength(1);
    expect([...h.uploads!.rows.values()].every((r) => r.claimedAt !== null)).toBe(true);
    expect(h.notified.at(-1)).toEqual(["ws-1", "review_submitted", ["p1"], "u-me"]);
  });

  it("sends a Canvas post that has no manual media: the design is the media", async () => {
    post({ content: content({ mediaUrls: [] }) });
    const res = await submit({ instanceVersion: 3, artifacts: [linkedinPdf(), instagramPngs()] });
    expect(res.statusCode).toBe(200);
    const submission = bodyOf(res).submission as Record<string, unknown>;
    // Only the drawn files are referenced: there was nothing manual to add.
    expect((submission.mediaUrls as string[]).sort()).toEqual(["/uploads/li.pdf", "/uploads/s1.png", "/uploads/s2.png"]);
  });

  it("refuses a May-1 rename: a post that uses Canvas sends no files, so nothing is written", async () => {
    const res = await submit({});
    expect(res.statusCode).toBe(422);
    expect(bodyOf(res).code).toBe("ARTIFACTS_REQUIRED");
    expect(h.submissions).toHaveLength(0);
    expect(h.posts.get("p1")!.approvalStatus).toBeNull();
    expect([...h.uploads!.rows.values()].some((r) => r.claimedAt !== null)).toBe(false);
  });

  it("refuses a design that changed since it was drawn", async () => {
    const res = await submit({ instanceVersion: 2, artifacts: [linkedinPdf(), instagramPngs()] });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res).code).toBe("STALE_DESIGN");
    expect(h.submissions).toHaveLength(0);
  });

  it("refuses a LinkedIn carousel that is not one PDF, and an Instagram one that is", async () => {
    const images = { ...linkedinPdf(), format: "png", files: ["/uploads/s1.png", "/uploads/s2.png"] };
    const first = await submit({ instanceVersion: 3, artifacts: [images, instagramPngs()] });
    expect(first.statusCode).toBe(422);
    expect(bodyOf(first).code).toBe("ARTIFACTS_INVALID");

    const pdf = { ...instagramPngs(), format: "pdf", files: ["/uploads/li.pdf"] };
    const second = await submit({ instanceVersion: 3, artifacts: [linkedinPdf(), pdf] });
    expect(second.statusCode).toBe(422);
    expect(bodyOf(second).code).toBe("ARTIFACTS_INVALID");
  });

  it("refuses a PDF whose pages are not the deck's slides", async () => {
    upload("/uploads/three.pdf", pdfOf(3));
    const res = await submit({ instanceVersion: 3, artifacts: [{ ...linkedinPdf(), files: ["/uploads/three.pdf"] }, instagramPngs()] });
    expect(res.statusCode).toBe(422);
    expect(bodyOf(res).code).toBe("ARTIFACT_INVALID");
    expect(h.submissions).toHaveLength(0);
  });

  it("refuses a send once the admin approved it, and writes nothing", async () => {
    post({ status: "pending", approvalStatus: "approved" });
    const res = await submit({ instanceVersion: 3, artifacts: [linkedinPdf(), instagramPngs()] });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res).error).toBe("Only drafts can be submitted for review");
    expect(h.submissions).toHaveLength(0);
    expect(h.posts.get("p1")!.approvalStatus).toBe("approved");
  });

  it("refuses a second send while the first is waiting", async () => {
    post({ approvalStatus: "pending" });
    const res = await submit({ instanceVersion: 3, artifacts: [linkedinPdf(), instagramPngs()] });
    expect(res.statusCode).toBe(409);
    expect((bodyOf(res).error as string)).toMatch(/waiting/i);
  });
});

describe("POST /jobs/:id/submit — resubmission keeps the history", () => {
  beforeEach(() => {
    instance();
    upload("/uploads/li.pdf", pdfOf(2));
    upload("/uploads/s1.png", png);
    upload("/uploads/s2.png", png);
    // Sent back once; the edit that answered it cleared the post's rejection, not the record of it
    h.submissions.push({ id: "sub-0", postJobId: "p1", number: 1, status: "changes_requested", note: "Tighten the copy" });
    post();
  });

  it("adds a second snapshot and leaves the first one exactly as it was", async () => {
    const res = await submit({ instanceVersion: 3, artifacts: [linkedinPdf(), instagramPngs()] });
    expect(res.statusCode).toBe(200);
    expect(h.submissions).toHaveLength(2);
    expect(h.submissions[0]).toEqual({ id: "sub-0", postJobId: "p1", number: 1, status: "changes_requested", note: "Tighten the copy" });
    expect(h.submissions[1]).toMatchObject({ number: 2, status: "pending" });
  });

  it("supersedes only a snapshot that is still waiting, never an answered one", async () => {
    h.submissions.push({ id: "sub-1", postJobId: "p1", number: 2, status: "pending" });
    h.posts.get("p1")!.approvalStatus = null; // as if the send had been undone
    const res = await submit({ instanceVersion: 3, artifacts: [linkedinPdf(), instagramPngs()] });
    expect(res.statusCode).toBe(200);
    expect(h.submissions.find((s) => s.id === "sub-1")!.status).toBe("superseded");
    expect(h.submissions[0].status).toBe("changes_requested");
    expect(h.submissions[2]).toMatchObject({ number: 3, status: "pending" });
  });
});

describe("a send-back can be answered by a newer Canvas deck", () => {
  beforeEach(() => {
    instance(3);
    upload("/uploads/li.pdf", pdfOf(2));
    upload("/uploads/s1.png", png);
    upload("/uploads/s2.png", png);
    // Sent back with the deck at version 1: the correction is the design, not the post's fields.
    h.submissions.push({ id: "sub-0", postJobId: "p1", number: 1, status: "changes_requested", note: "Fix the headline", instanceVersion: 1 });
    post({ approvalStatus: "rejected", reviewNote: "Fix the headline" });
  });

  it("sends again once the deck moved past the version that was sent back, and keeps the note on the old row", async () => {
    const res = await submit({ instanceVersion: 3, artifacts: [linkedinPdf(), instagramPngs()] });
    expect(res.statusCode).toBe(200);
    expect(h.posts.get("p1")!.approvalStatus).toBe("pending");
    expect(h.submissions).toHaveLength(2);
    expect(h.submissions[0]).toEqual({ id: "sub-0", postJobId: "p1", number: 1, status: "changes_requested", note: "Fix the headline", instanceVersion: 1 });
    expect(h.submissions[1]).toMatchObject({ number: 2, status: "pending", instanceVersion: 3 });
  });

  it("refuses the same deck again: nothing changed since the send-back, so nothing is written", async () => {
    instance(1);
    const res = await submit({ instanceVersion: 1, artifacts: [linkedinPdf(), instagramPngs()] });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toEqual({ error: "Sent back for changes. Change the post before sending it again.", code: "NEEDS_CHANGES" });
    expect(h.submissions).toHaveLength(1);
    expect(h.posts.get("p1")!.approvalStatus).toBe("rejected");
  });
});

describe("the admin's decision is stamped on the snapshot", () => {
  beforeEach(() => {
    h.role = "admin";
    h.userId = "u-admin";
    post({ approvalStatus: "pending" });
    h.submissions.push({ id: "sub-1", postJobId: "p1", number: 1, status: "pending" });
  });

  it("approving marks the waiting snapshot approved and schedules the post", async () => {
    const res = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: new Date(Date.now() + 3_600_000).toISOString() } });
    expect(res.statusCode).toBe(200);
    expect(h.submissions[0]).toMatchObject({ status: "approved", reviewedByUserId: "u-admin" });
    expect(h.submissions[0].reviewedAt).toBeInstanceOf(Date);
    expect(h.scheduled).toHaveLength(1);
  });

  it("sending it back marks the snapshot changes_requested with the note", async () => {
    const res = await app.inject({ method: "POST", url: "/jobs/p1/reject", payload: { note: "Use the new logo" } });
    expect(res.statusCode).toBe(200);
    expect(h.submissions[0]).toMatchObject({ status: "changes_requested", note: "Use the new logo", reviewedByUserId: "u-admin" });
  });
});
