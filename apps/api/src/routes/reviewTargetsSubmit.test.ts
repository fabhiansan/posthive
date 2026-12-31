// Review slide targets are created INSIDE the transaction that creates a PENDING ContentSubmission (POST /jobs/:id/submit); a publish_ready
// snapshot never gets any. Contradictory design-path signals are refused before anything is written. Prisma is a small stateful fake whose transaction rolls its state back when the callback throws, so "one transaction" is observable.
import { fakeActivity } from "../lib/fakeActivity.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Post = Record<string, unknown> & { id: string; content: string; approvalStatus: string | null; status: string; designSource?: string | null; designRequest: { status: string } | null };
type TargetRow = { workspaceId: string; postJobId: string; position: number; kind: string; mediaUrl: string; posterUrl: string | null; width: number | null; height: number | null; sourceKey: string | null };
type Submission = { id: string; postJobId: string; number: number; status: string; workspaceId: string; canvasInstanceId: string | null; instanceVersion: number | null; reviewTargets?: { create: TargetRow[] }; [k: string]: unknown };

const h = vi.hoisted(() => ({
  posts: new Map<string, unknown>(),
  instances: new Map<string, { id: string; workspaceId: string; version: number; overrides: unknown }>(),
  submissions: [] as unknown[],
  failCreate: false,
  designLookups: 0,
  /** what the transaction reads back over the stored post: a change that landed after the route's first read */
  fresh: null as null | Record<string, unknown>,
  uploads: null as null | ReturnType<typeof import("../lib/fakeUploads.js").fakeUploads>,
}));

vi.mock("../lib/prisma.js", () => {
  const gone = () => Object.assign(new Error("Record to update not found"), { code: "P2025" });
  const tx = () => ({
    reviewCommentDraft: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) }, // the Admin's saved slide comment drafts: none here
    template: { findMany: async () => [] }, // the format/template guard in the write transaction: a template that is not found never blocks
    $queryRaw: async (...a: unknown[]) => h.uploads!.$queryRaw(...(a as [TemplateStringsArray, ...unknown[]])),
    $executeRaw: async () => 0,
    upload: { updateMany: (a: never) => h.uploads!.upload.updateMany(a), deleteMany: (a: never) => h.uploads!.upload.deleteMany(a) },
    postJob: {
      update: async ({ where, data }: { where: { id: string; status?: string }; data: Record<string, unknown> }) => {
        const p = h.posts.get(where.id) as Post | undefined;
        if (!p || (where.status !== undefined && p.status !== where.status)) throw gone();
        if (data.submitCount && typeof data.submitCount === "object") data.submitCount = 1;
        Object.assign(p, data);
        return { ...p };
      },
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => ({ ...(h.posts.get(where.id) as Post), ...(h.fresh ?? {}) }),
    },
    contentSubmission: {
      updateMany: async ({ where, data }: { where: { postJobId: string; status?: string }; data: Record<string, unknown> }) => {
        const rows = (h.submissions as Submission[]).filter((s) => s.postJobId === where.postJobId && (where.status === undefined || s.status === where.status));
        for (const s of rows) Object.assign(s, data);
        return { count: rows.length };
      },
      findFirst: async ({ where }: { where: { postJobId: string } }) => {
        const rows = (h.submissions as Submission[]).filter((s) => s.postJobId === where.postJobId).sort((a, b) => b.number - a.number);
        return rows[0] ? { number: rows[0].number } : null;
      },
      create: async ({ data }: { data: Omit<Submission, "id" | "status"> & { status?: string } }) => {
        // nested rows are part of this one statement: an injected failure in them fails the whole create
        if (h.failCreate && data.reviewTargets) throw new Error("target insert failed");
        const s = { id: `sub-${h.submissions.length + 1}`, ...data, status: data.status ?? "pending" } as Submission;
        h.submissions.push(s);
        // like the real client: a nested create is stored, the returned row holds scalars only
        const { reviewTargets: _nested, ...scalars } = s;
        return scalars;
      },
    },
  });
  return {
    prisma: {
      postActivity: fakeActivity.table,
      workspace: { findUnique: async () => ({ approvalRequired: true }) },
      template: { findMany: async () => [] }, // the format/template guard: a linked template that is not found never blocks
      postJob: { findFirst: async ({ where }: { where: { id: string } }) => (h.posts.has(where.id) ? { ...(h.posts.get(where.id) as object) } : null) },
      design: {
        findFirst: async ({ where }: { where: { id: string } }) => {
          h.designLookups++;
          const i = h.instances.get(where.id);
          return i ? { version: i.version, overrides: i.overrides } : null;
        },
      },
      contentSubmission: { findFirst: async () => null },
      // the fake's rollback: whatever the callback changed is undone when it throws
      $transaction: async (fn: (t: unknown) => unknown) => {
        const posts = new Map([...h.posts].map(([k, v]) => [k, structuredClone(v)]));
        const submissions = structuredClone(h.submissions);
        const uploads = structuredClone([...h.uploads!.rows]);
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
  return { ...real, withAuth: async () => {}, getUser: () => ({ id: "u-me" }), getWorkspaceId: () => "ws-1", getWorkspaceRole: async () => "member", getWorkspaceAccess: async () => ({ role: "member", approvalRequired: true }) };
});
vi.mock("../lib/notifications.js", () => ({ notify: async () => {}, notifyAdmins: async () => {} }));
vi.mock("../lib/queue.js", () => ({ schedulePostJob: async () => {}, postJobQueue: {} }));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));

import { jobRoutes } from "./jobs.js";
import { fakeUploads } from "../lib/fakeUploads.js";
import { prisma } from "../lib/prisma.js";
import { createSnapshot } from "../lib/canvasSnapshot.js";

const INSTANCE = "ckaaaaaaaaaaaaaaaaaaaaaaa";
const files = new Map<string, Buffer>();
const storage = { getBuffer: vi.fn(async (url: string) => { const f = files.get(url); if (!f) throw new Error("gone"); return f; }), delete: vi.fn(async () => {}) };
let app: FastifyInstance;
let png: Buffer;

const content = (patch: Record<string, unknown> = {}) => JSON.stringify({ title: "T", text: "Caption", category: "Case Study", format: "carousel", ...patch });
const post = (patch: Record<string, unknown> = {}) => {
  const p = {
    id: "p1", workspaceId: "ws-1", userId: "u-me", submittedById: null, status: "draft", approvalStatus: null, reviewNote: null, requiresApprovedSubmission: false,
    scheduledFor: new Date(Date.now() + 86_400_000), content: content(), commentText: null, designSource: null, designRequest: null,
    targets: [{ id: "t2", accountId: "a2", account: { platform: "instagram", displayName: "IG" } }],
    ...patch,
  };
  h.posts.set("p1", p);
  return p;
};
const instance = (overrides: Record<string, unknown> = {}, version = 3) =>
  h.instances.set(INSTANCE, { id: INSTANCE, workspaceId: "ws-1", version, overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []], ...overrides } });
const upload = (url: string, bytes: Buffer) => { files.set(url, bytes); h.uploads!.rows.set(url, { url, userId: "u-me", claimedAt: null }); };
const igPngs = { platform: "instagram", format: "png", slides: 2, width: 1080, height: 1350, files: ["/uploads/s1.png", "/uploads/s2.png"] };
const submit = (payload: unknown = {}) => app.inject({ method: "POST", url: "/jobs/p1/submit", payload: payload as never });
const created = () => (h.submissions as Submission[]).map((s) => s.reviewTargets?.create ?? []);

beforeAll(async () => {
  const sharp = (await import("sharp")).default;
  png = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#fff" } }).png().toBuffer();
  app = Fastify();
  await app.register(jobRoutes, { storage } as never);
  await app.ready();
});
afterAll(async () => void (await app.close()));
beforeEach(() => {
  h.posts.clear(); h.instances.clear(); h.submissions = []; h.failCreate = false; h.fresh = null; h.designLookups = 0; files.clear();
  h.uploads = fakeUploads([], () => []);
});

describe("targets are created with the submission", () => {
  it("Canvas: image targets from the artifacts, the slide ids of the exact deck version become the internal sourceKey", async () => {
    upload("/uploads/s1.png", png); upload("/uploads/s2.png", png);
    instance({ slideIds: ["slide-a", "slide-b"] });
    post({ content: content({ canvasInstanceId: INSTANCE, mediaUrls: ["/uploads/disposable.png"] }) });
    const res = await submit({ instanceVersion: 3, artifacts: [igPngs] });
    expect(res.statusCode).toBe(200);
    const [rows] = created();
    expect(rows.map((r) => [r.position, r.kind, r.mediaUrl, r.sourceKey, r.width, r.height, r.workspaceId, r.postJobId])).toEqual([
      [1, "image", "/uploads/s1.png", "slide-a", 1080, 1350, "ws-1", "p1"],
      [2, "image", "/uploads/s2.png", "slide-b", 1080, 1350, "ws-1", "p1"],
    ]);
  });

  it("Canvas: a deck saved before slide ids existed gives targets with no sourceKey (the live draft is never read)", async () => {
    upload("/uploads/s1.png", png); upload("/uploads/s2.png", png);
    instance();
    post({ content: content({ canvasInstanceId: INSTANCE }) });
    expect((await submit({ instanceVersion: 3, artifacts: [igPngs] })).statusCode).toBe(200);
    expect(created()[0].map((r) => r.sourceKey)).toEqual([null, null]);
  });

  it("Canvas: a LinkedIn-only PDF carousel gives pdf_page targets", async () => {
    const pdf = Buffer.from(`%PDF-1.4\n3 0 obj << /Type /Page >> endobj\n4 0 obj << /Type /Page >> endobj\n2 0 obj << /Type /Pages >> endobj\n%%EOF\n`);
    upload("/uploads/li.pdf", pdf);
    instance();
    post({ content: content({ canvasInstanceId: INSTANCE }), targets: [{ id: "t1", accountId: "a1", account: { platform: "linkedin", displayName: "Lilt" } }] });
    const res = await submit({ instanceVersion: 3, artifacts: [{ platform: "linkedin", format: "pdf", slides: 2, width: 1080, height: 1350, files: ["/uploads/li.pdf"] }] });
    expect(res.statusCode).toBe(200);
    expect(created()[0].map((r) => [r.position, r.kind, r.mediaUrl])).toEqual([[1, "pdf_page", "/uploads/li.pdf"], [2, "pdf_page", "/uploads/li.pdf"]]);
  });

  it("Direct Upload (the persisted marker): images and videos in saved order, with the stored still and duplicates kept", async () => {
    post({ designSource: "direct_upload", content: content({ mediaUrls: ["/uploads/a.png", "/uploads/v.mp4", "/uploads/a.png"], videoPosters: { "/uploads/v.mp4": "/uploads/p.png" } }) });
    const res = await submit();
    expect(res.statusCode).toBe(200);
    expect(created()[0].map((r) => [r.position, r.kind, r.mediaUrl, r.posterUrl])).toEqual([[1, "image", "/uploads/a.png", null], [2, "video", "/uploads/v.mp4", "/uploads/p.png"], [3, "image", "/uploads/a.png", null]]);
  });

  it("Path B comes from the DesignRequest row: images only, in order", async () => {
    post({ designRequest: { status: "done" }, content: content({ mediaUrls: ["/uploads/a.png", "/uploads/v.mp4", "/uploads/b.png"] }) });
    const res = await submit();
    expect(res.statusCode).toBe(200);
    expect(created()[0].map((r) => [r.kind, r.mediaUrl])).toEqual([["image", "/uploads/a.png"], ["image", "/uploads/b.png"]]);
  });

  it("a submission with nothing targetable (Path B with only a video) has no targets and sends no nested create", async () => {
    post({ designRequest: { status: "done" }, content: content({ mediaUrls: ["/uploads/v.mp4"] }) });
    const res = await submit();
    expect(res.statusCode).toBe(200);
    expect((h.submissions as Submission[])[0].reviewTargets).toBeUndefined();
  });

  it("the response never carries the targets or a sourceKey", async () => {
    post({ designSource: "direct_upload", content: content({ mediaUrls: ["/uploads/a.png"] }) });
    const res = await submit();
    expect(res.body).not.toMatch(/sourceKey/);
  });
});

describe("one transaction", () => {
  it("a failure while writing the targets rolls the submission, the post's review state and the file claim back", async () => {
    upload("/uploads/s1.png", png); upload("/uploads/s2.png", png);
    instance({ slideIds: ["slide-a", "slide-b"] });
    post({ content: content({ canvasInstanceId: INSTANCE }) });
    h.failCreate = true;
    const res = await submit({ instanceVersion: 3, artifacts: [igPngs] });
    expect(res.statusCode).toBe(500);
    expect(h.submissions).toHaveLength(0);
    expect((h.posts.get("p1") as Post).approvalStatus).toBeNull();
    expect([...h.uploads!.rows.values()].every((r) => r.claimedAt === null)).toBe(true);
  });

  it("a resubmission gets brand-new targets; the earlier submission's rows are untouched and nothing is copied", async () => {
    post({ designSource: "direct_upload", content: content({ mediaUrls: ["/uploads/a.png", "/uploads/b.png"] }) });
    expect((await submit()).statusCode).toBe(200);
    const first = structuredClone((h.submissions as Submission[])[0]);
    // the reviewer sent it back; Marketing changes the post and sends it again
    Object.assign(h.posts.get("p1") as Post, { status: "draft", approvalStatus: "rejected" });
    Object.assign((h.submissions as Submission[])[0], { status: "changes_requested" });
    Object.assign(h.posts.get("p1") as Post, { content: content({ mediaUrls: ["/uploads/a.png", "/uploads/c.png", "/uploads/b.png"] }) });
    expect((await submit()).statusCode).toBe(409); // no Canvas correction proves a change by itself; a content edit is what clears the rejection
    Object.assign(h.posts.get("p1") as Post, { approvalStatus: null });
    expect((await submit()).statusCode).toBe(200);
    const subs = h.submissions as Submission[];
    expect(subs).toHaveLength(2);
    expect(subs[1].number).toBe(2);
    expect(subs[1].reviewTargets!.create.map((r) => r.mediaUrl)).toEqual(["/uploads/a.png", "/uploads/c.png", "/uploads/b.png"]);
    // the old row: same targets as when it was written (only the decision moved)
    expect(subs[0].reviewTargets).toEqual(first.reviewTargets);
    expect(subs[0]).not.toBe(subs[1]);
  });
});

describe("contradictory design-path signals are refused (400 DESIGN_PATH_REQUIRED) before any write", () => {
  const dr = { status: "done" };
  const tpl = { canvasTemplateId: "tpl-1" };
  const designs = { canvasDesigns: [{ submissionId: "s1", mediaUrl: "/uploads/canvas-designs/s1/p.png" }] };
  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["canvasInstanceId + direct_upload", { designSource: "direct_upload" }, { canvasInstanceId: INSTANCE }],
    ["canvasInstanceId + a DesignRequest", { designRequest: dr }, { canvasInstanceId: INSTANCE }],
    ["requiresApprovedSubmission + direct_upload", { designSource: "direct_upload", requiresApprovedSubmission: true }, {}],
    ["requiresApprovedSubmission + a DesignRequest", { designRequest: dr, requiresApprovedSubmission: true }, {}],
    ["a template id alone + direct_upload (ambiguous)", { designSource: "direct_upload" }, tpl],
    ["canvasDesigns alone + direct_upload (ambiguous)", { designSource: "direct_upload" }, designs],
    ["a template id + a DesignRequest", { designRequest: dr }, tpl],
    ["canvasDesigns + a DesignRequest", { designRequest: dr }, designs],
    ["direct_upload + a DesignRequest", { designSource: "direct_upload", designRequest: dr }, {}],
    ["canvasInstanceId + direct_upload + a DesignRequest", { designSource: "direct_upload", designRequest: dr }, { canvasInstanceId: INSTANCE }],
  ])("%s", async (_n, row, extra) => {
    upload("/uploads/s1.png", png); upload("/uploads/s2.png", png);
    instance();
    post({ ...row, content: content({ mediaUrls: ["/uploads/a.png"], ...extra }) });
    const res = await submit({ instanceVersion: 3, artifacts: [igPngs] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "DESIGN_PATH_REQUIRED", error: expect.stringContaining("conflicting Path A and Path B") });
    expect(h.submissions).toHaveLength(0);
    expect((h.posts.get("p1") as Post).approvalStatus).toBeNull();
    expect([...h.uploads!.rows.values()].every((r) => r.claimedAt === null)).toBe(true);
  });

  it("a request still with the designer is IN_DESIGN (409) before the conflict is reported", async () => {
    post({ designSource: "direct_upload", designRequest: { status: "sent" }, content: content({ mediaUrls: ["/uploads/a.png"] }) });
    const res = await submit();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "IN_DESIGN" });
  });

  it("the normal Studio pair (canvasInstanceId + canvasTemplateId) is not a conflict and still gets Canvas targets", async () => {
    upload("/uploads/s1.png", png); upload("/uploads/s2.png", png);
    instance();
    post({ content: content({ canvasInstanceId: INSTANCE, canvasTemplateId: "tpl-1" }) });
    expect((await submit({ instanceVersion: 3, artifacts: [igPngs] })).statusCode).toBe(200);
    expect(created()[0].map((r) => r.mediaUrl)).toEqual(["/uploads/s1.png", "/uploads/s2.png"]);
  });

  it("a template id (or designs) with no Canvas link and no other path is sent, with a snapshot and no targets: it is neither direct_upload nor Path B", async () => {
    post({ content: content({ ...tpl, mediaUrls: ["/uploads/a.png"] }) });
    expect((await submit()).statusCode).toBe(200);
    expect(h.submissions).toHaveLength(1);
    expect((h.submissions as Submission[])[0].reviewTargets).toBeUndefined();
  });

  it("requiresApprovedSubmission with no Canvas link stays refused STALE_INSTANCE", async () => {
    post({ requiresApprovedSubmission: true, content: content({ mediaUrls: ["/uploads/a.png"] }) });
    const res = await submit();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "STALE_INSTANCE" });
    expect(h.submissions).toHaveLength(0);
  });

  it("the origin is re-checked on the post as the transaction reads it: a DesignRequest that appeared since rolls the send back (POST_CHANGED)", async () => {
    post({ designSource: "direct_upload", content: content({ mediaUrls: ["/uploads/a.png"] }) });
    h.fresh = { designRequest: { id: "dr-1" } };
    const res = await submit();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "POST_CHANGED" });
    expect(h.submissions).toHaveLength(0);
    expect((h.posts.get("p1") as Post).approvalStatus).toBeNull();
  });
});

describe("only a pending snapshot gets review targets", () => {
  const snap = (status: "pending" | "publish_ready") =>
    prisma.$transaction((tx) => createSnapshot(tx, { workspaceId: "ws-1", postJobId: "p1", userId: "u-me", status, instanceId: null, platforms: new Set(["instagram"]), deck: null, artifacts: [], reviewOrigin: "direct_upload" }));

  it("a pending snapshot of a Direct Upload post has targets; a publish_ready one of the same post has none", async () => {
    post({ designSource: "direct_upload", content: content({ mediaUrls: ["/uploads/a.png", "/uploads/b.png"] }) });
    await snap("pending");
    await snap("publish_ready");
    const subs = h.submissions as Submission[];
    expect(subs.map((s) => [s.status, s.reviewTargets?.create.length ?? 0])).toEqual([["superseded", 2], ["publish_ready", 0]]);
    expect("reviewTargets" in subs[1]).toBe(false);
  });

  it("publish_ready ignores the origin guard (approval-off scheduling is unchanged): a mismatching origin still writes the snapshot", async () => {
    post({ designSource: "direct_upload", content: content({ mediaUrls: ["/uploads/a.png"] }) });
    await prisma.$transaction((tx) => createSnapshot(tx, { workspaceId: "ws-1", postJobId: "p1", userId: "u-me", status: "publish_ready", instanceId: null, platforms: new Set(["instagram"]), deck: null, artifacts: [], reviewOrigin: "canvas" }));
    expect((h.submissions as Submission[]).map((s) => s.status)).toEqual(["publish_ready"]);
  });
});
describe("a blank (legacy whitespace) Canvas link is no link, in every reader", () => {
  it.each(["", "  ", "\t "])("Direct Upload with canvasInstanceId %j is sent: snapshot has no Canvas link and gets the Direct Upload targets, no design lookup", async (blank) => {
    post({ designSource: "direct_upload", content: content({ canvasInstanceId: blank, mediaUrls: ["/uploads/a.png", "/uploads/b.png"] }) });
    const res = await submit();
    expect(res.statusCode).toBe(200);
    const [sub] = h.submissions as Submission[];
    expect(sub).toMatchObject({ canvasInstanceId: null, instanceVersion: null, status: "pending" });
    expect(sub.reviewTargets!.create.map((r) => [r.position, r.kind, r.mediaUrl, r.sourceKey])).toEqual([[1, "image", "/uploads/a.png", null], [2, "image", "/uploads/b.png", null]]);
    expect(h.designLookups).toBe(0);
  });

  it("a whitespace-only link and no other path is DESIGN_PATH_REQUIRED (missing), not a Canvas post", async () => {
    post({ content: content({ canvasInstanceId: "   ", mediaUrls: ["/uploads/a.png"] }) });
    const res = await submit();
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "DESIGN_PATH_REQUIRED", error: "Select a Design Path before sending for approval." });
    expect(h.submissions).toHaveLength(0);
  });

  it("requiresApprovedSubmission with a whitespace-only link is STALE_INSTANCE without any design lookup", async () => {
    post({ requiresApprovedSubmission: true, content: content({ canvasInstanceId: "   ", mediaUrls: ["/uploads/a.png"] }) });
    const res = await submit({ instanceVersion: 3, artifacts: [igPngs] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "STALE_INSTANCE" });
    expect(h.designLookups).toBe(0);
    expect(h.submissions).toHaveLength(0);
  });

  it("a padded link is kept as is and fails closed (STALE_INSTANCE: no design has that id)", async () => {
    post({ requiresApprovedSubmission: true, content: content({ canvasInstanceId: ` ${INSTANCE} ` }) });
    const res = await submit({ instanceVersion: 3, artifacts: [igPngs] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "STALE_INSTANCE" });
    expect(h.submissions).toHaveLength(0);
  });
});