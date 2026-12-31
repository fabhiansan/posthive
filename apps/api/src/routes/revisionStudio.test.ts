// Revision Studio open + save on a sent-back direct upload. Prisma is a small stateful fake (like designExport.test.ts); the Upload
// lock protocol runs on lib/fakeUploads.ts, the atomic jsonb_set is applied to the fake content as the real SQL would, and the
// private Canvas asset conversion is replaced by a table of ready assets.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeActivity } from "../lib/fakeActivity.js";
import { fakeUploads } from "../lib/fakeUploads.js";

type Post = {
  id: string; workspaceId: string; userId: string; status: string; approvalStatus: string | null; scheduledFor: Date | null; content: string;
  designSource: string | null; requiresApprovedSubmission: boolean; designRequest: { id: string } | null;
};
type Row = Record<string, unknown> & { id: string };

const h = vi.hoisted(() => ({
  userId: "u-me",
  workspace: "ws-1",
  role: "member" as string | null,
  approval: true,
  local: true,
  posts: new Map<string, unknown>(),
  submission: null as null | { id: string; status: string; revisionCategories: string[] },
  targets: [] as Array<{ id: string; position: number; mediaUrl: string }>,
  archived: false,
  pinned: [] as string[], // instances a Canvas submission points at
  released: [] as unknown[][],
  designs: [] as Array<Record<string, unknown>>,
  revisions: [] as Array<Record<string, unknown>>,
  links: [] as Array<Record<string, unknown>>,
  assets: new Map<string, unknown>(),
  assetCalls: [] as string[],
  writes: [] as string[],
  uploads: null as null | ReturnType<typeof import("../lib/fakeUploads.js").fakeUploads>,
  seq: 0,
}));

vi.mock("../lib/prisma.js", () => {
  const next = (p: string) => `${p}${++h.seq}`;
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === "AND") return (v as Record<string, unknown>[]).every((w) => matches(row, w));
      if (v && typeof v === "object") {
        const f = v as { in?: unknown[]; gt?: string };
        return f.in ? f.in.includes(row[k]) : (row[k] as string) > (f.gt as string);
      }
      return row[k] === v;
    });
  // a link as Prisma reads it with the LINK_SELECT relations
  const seen = (l: Record<string, unknown>) => ({ updatedAt: new Date(0), ...l, instance: { archivedAt: h.archived ? new Date() : null }, baseDesign: { workspaceId: l.workspaceId } });
  const db = () => ({
    postJob: {
      findFirst: async ({ where }: { where: { id: string; workspaceId: string } }) => {
        const p = h.posts.get(where.id) as Post | undefined;
        return p && p.workspaceId === where.workspaceId ? { ...p } : null;
      },
    },
    contentSubmission: { findFirst: async () => h.submission },
    reviewSlideTarget: { findMany: async () => [...h.targets].sort((a, b) => a.position - b.position).map((t) => ({ id: t.id, mediaUrl: t.mediaUrl })) },
    designSubmission: { findMany: async ({ where }: { where: { instanceId: { in: string[] } } }) => h.pinned.filter((i) => where.instanceId.in.includes(i)).map((instanceId) => ({ instanceId })) },
    revisionStudioLink: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => h.links.filter((l) => matches(l, where)).map(seen),
      findFirst: async ({ where }: { where: Record<string, unknown> }) => { const l = h.links.find((x) => matches(x, where)); return l ? seen(l) : null; },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        h.writes.push("link.create");
        const row = { id: next("link"), ...data };
        h.links.push(row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        h.writes.push("link.update");
        const row = h.links.find((l) => l.id === where.id)!;
        Object.assign(row, data);
        return row;
      },
    },
    design: {
      deleteMany: async ({ where }: { where: { id: { in: string[] }; kind: string } }) => {
        h.writes.push(`design.delete:${where.kind}`);
        const gone = h.designs.filter((d) => where.id.in.includes(d.id as string) && d.kind === where.kind).map((d) => d.id);
        h.designs = h.designs.filter((d) => !gone.includes(d.id));
        h.links = h.links.filter((l) => !gone.includes(l.instanceId) && !gone.includes(l.baseDesignId)); // the link cascades
        return { count: gone.length };
      },
      updateMany: async () => { h.writes.push("design.archive"); return { count: 1 }; },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        h.writes.push(`design.create:${data.kind}`);
        const row = { id: next("design"), ...data };
        h.designs.push(row);
        return { id: row.id };
      },
    },
    designRevision: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        h.writes.push("revision.create");
        const row = { id: next("rev"), ...data };
        h.revisions.push(row);
        return { id: row.id };
      },
    },
  });
  const tx = () => ({
    ...db(),
    $queryRaw: async (...a: [TemplateStringsArray, ...unknown[]]) => h.uploads!.$queryRaw(...a),
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (!strings.join("?").includes("jsonb_set")) return 0; // the advisory lock
      const post = h.posts.get(values[1] as string) as Post;
      post.content = JSON.stringify({ ...JSON.parse(post.content), mediaUrls: JSON.parse(values[0] as string) });
      h.writes.push("post.mediaUrls");
      return 1;
    },
    upload: { updateMany: (a: never) => h.uploads!.upload.updateMany(a), deleteMany: (a: never) => h.uploads!.upload.deleteMany(a) },
  });
  return { prisma: { ...db(), postActivity: fakeActivity.table, $transaction: async (fn: (t: unknown) => unknown) => fn(tx()) } };
});

vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: h.userId }),
    getWorkspaceId: () => h.workspace,
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approval }),
  };
});

vi.mock("../lib/mediaDelete.js", async () => ({
  ...(await vi.importActual<typeof import("../lib/mediaDelete.js")>("../lib/mediaDelete.js")),
  releaseMedia: vi.fn(async (...a: unknown[]) => void h.released.push(a)), // its own rules are tested in mediaDelete.test.ts
}));
vi.mock("../lib/canvasAssets.js", async () => ({
  ...(await vi.importActual<typeof import("../lib/canvasAssets.js")>("../lib/canvasAssets.js")),
  isPrivateAssetStorage: () => h.local,
}));

vi.mock("../lib/canvasSupportingAsset.js", () => ({
  getOrCreateSupportingCanvasAsset: async (_db: unknown, _storage: unknown, { url }: { url: string }) => {
    h.assetCalls.push(url);
    return h.assets.get(url) ?? { ok: false, reason: "unavailable" };
  },
}));

import { revisionStudioRoutes } from "./revisionStudio.js";

const storage = { delete: vi.fn(async () => {}) };
const ready = (id: string, width = 1080, height = 1350) => ({ ok: true, created: true, asset: { id, width, height } });
const A = "/uploads/a.png";
const B = "/uploads/b.jpg";
const C = "/uploads/c.png";

const post = (patch: Partial<Post> & { media?: string[]; extra?: Record<string, unknown> } = {}) => {
  const { media = [A], extra = {}, ...rest } = patch;
  const p: Post = {
    id: "p1", workspaceId: "ws-1", userId: "u-me", status: "draft", approvalStatus: "rejected", scheduledFor: null,
    content: JSON.stringify({ text: "Caption", title: "T", mediaUrls: media, ...extra }),
    designSource: "direct_upload", requiresApprovedSubmission: false, designRequest: null, ...rest,
  };
  h.posts.set(p.id, p);
  return p;
};
const contentOf = () => JSON.parse((h.posts.get("p1") as Post).content) as Record<string, unknown>;

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(revisionStudioRoutes, { storage } as never);
  await app.ready();
});
afterAll(async () => void (await app.close()));

beforeEach(() => {
  fakeActivity.reset();
  Object.assign(h, { userId: "u-me", workspace: "ws-1", role: "member", approval: true, local: true, seq: 0 });
  h.posts.clear();
  h.designs = [];
  h.revisions = [];
  h.links = [];
  h.assets.clear();
  h.assetCalls = [];
  h.writes = [];
  h.submission = { id: "s1", status: "changes_requested", revisionCategories: ["design"] };
  h.targets = [{ id: "t1", position: 1, mediaUrl: A }, { id: "t2", position: 2, mediaUrl: B }];
  h.archived = false;
  h.pinned = [];
  h.released = [];
  h.uploads = fakeUploads([], () => []);
  h.assets.set(A, ready("asset-a"));
  h.assets.set(B, ready("asset-b", 1080, 1080));
  h.assets.set(C, ready("asset-c", 1350, 1080));
  storage.delete.mockClear();
});

const open = () => app.inject({ method: "POST", url: "/jobs/p1/revision-studio" });
const save = (body: unknown) => app.inject({ method: "POST", url: "/jobs/p1/revision-studio/save", payload: body as object });
const json = (r: { body: string }) => JSON.parse(r.body) as Record<string, unknown>;
const NEW1 = "/uploads/new1.png";
const NEW2 = "/uploads/new2.png";
const upload = (url: string, owner = "u-me") => void h.uploads!.rows.set(url, { url, userId: owner, claimedAt: null });

describe("POST /jobs/:id/revision-studio", () => {
  it("builds hidden single-image pages once: base template, revision, instance and link, and never touches the post", async () => {
    const before = (h.posts.get("p1") as Post | undefined) ?? post();
    const content = before.content;
    const res = await open();
    expect(res.statusCode).toBe(200);
    const { instanceId } = json(res) as { instanceId: string };

    const [base, instance] = h.designs;
    expect(base).toMatchObject({ kind: "template", workspaceId: "ws-1", createdByUserId: "u-me", document: { schemaVersion: 1, width: 1080, height: 1350 } });
    expect(base).not.toHaveProperty("baseRevisionId");
    expect(base).not.toHaveProperty("overrides");
    expect(h.revisions).toHaveLength(1);
    expect(h.revisions[0]).toMatchObject({ designId: base.id, number: 1, designVersion: 1, manifest: { schemaVersion: 1, fields: [{ nodeId: "page-image", kind: "image" }] } });
    expect(instance).toMatchObject({ id: instanceId, kind: "instance", baseRevisionId: h.revisions[0].id, overrides: { schemaVersion: 1, fields: [] }, createdByUserId: "u-me" });
    expect(instance).not.toHaveProperty("document");
    expect(h.links).toHaveLength(1);
    expect(h.links[0]).toMatchObject({ postJobId: "p1", submissionId: "s1", instanceId, baseDesignId: base.id, createdByUserId: "u-me", mediaUrls: [A], slideByTargetId: { t1: "slide-1" } });

    // the post is exactly as it was: no Canvas link keys, nothing written but the hidden rows
    expect((h.posts.get("p1") as Post).content).toBe(content);
    expect(contentOf()).not.toHaveProperty("canvasInstanceId");
    expect(contentOf()).not.toHaveProperty("canvasTemplateId");
    expect(h.writes.filter((w) => !w.startsWith("design.") && w !== "revision.create" && w !== "link.create")).toEqual([]);
    expect(fakeActivity.rows).toEqual([]);
  });

  it("builds a deck in picture order (a repeat is its own page) and maps targets to slides by position", async () => {
    post({ media: [B, A, B] });
    h.targets = [{ id: "t3", position: 3, mediaUrl: B }, { id: "t1", position: 1, mediaUrl: B }, { id: "t2", position: 2, mediaUrl: A }, { id: "t4", position: 4, mediaUrl: C }];
    expect((await open()).statusCode).toBe(200);
    const [base, instance] = h.designs as Array<{ document: { slides: Array<{ width: number; height: number; nodes: Array<{ assetId: string; fit: string }> }>; slideIds: string[] } }>;
    expect(base.document.slides.map((s) => s.nodes[0].assetId)).toEqual(["asset-b", "asset-a", "asset-b"]);
    expect(base.document.slideIds).toEqual(["slide-1", "slide-2", "slide-3"]);
    // mixed sizes: one common artboard, each picture contained
    for (const s of base.document.slides) expect([s.width, s.height, s.nodes[0].fit]).toEqual([1080, 1350, "contain"]);
    expect(instance).toMatchObject({ overrides: { schemaVersion: 2, format: "carousel", slides: 3, slideIds: ["slide-1", "slide-2", "slide-3"], baseSlideIds: ["slide-1", "slide-2", "slide-3"] }, document: base.document });
    expect(h.revisions[0].manifest).toMatchObject({ schemaVersion: 2, slideIds: ["slide-1", "slide-2", "slide-3"] });
    expect(h.links[0].slideByTargetId).toEqual({ t1: "slide-1", t2: "slide-2", t3: "slide-3" }); // the 4th target has no page
    expect(h.assetCalls).toEqual([B, A]); // a repeated picture is converted once
  });

  it("is idempotent: opening again creates nothing, also after a Save moved the link's pictures", async () => {
    post();
    const first = json(await open()).instanceId;
    const writes = h.writes.length;
    expect(json(await open()).instanceId).toBe(first);
    expect(h.designs).toHaveLength(2);
    expect(h.links).toHaveLength(1);
    expect(h.writes).toHaveLength(writes);

    upload(NEW1);
    expect((await save({ instanceId: first, mediaUrls: [NEW1] })).statusCode).toBe(200);
    expect(json(await open()).instanceId).toBe(first); // the post now holds the link's pictures
    expect(h.designs).toHaveLength(2);
  });

  it("gives each person their own pages", async () => {
    post();
    const mine = json(await open()).instanceId;
    h.userId = "u-other";
    const theirs = json(await open()).instanceId;
    expect(theirs).not.toBe(mine);
    expect(h.links.map((l) => l.createdByUserId)).toEqual(["u-me", "u-other"]);
  });

  it.each([
    ["an unknown post", () => h.posts.clear(), 404, undefined],
    ["another workspace's post", () => void (h.workspace = "ws-2"), 404, undefined],
    ["the design team", () => void (h.role = "designer"), 403, undefined],
    ["an approver while approval is on", () => void (h.role = "admin"), 403, undefined],
    ["a post in review", () => void post({ approvalStatus: "pending" }), 403, "IN_REVIEW"],
    ["a post in a past quarter", () => void post({ scheduledFor: new Date("2020-01-15T00:00:00Z") }), 409, "PAST_QUARTER"],
    ["a scheduled post", () => void post({ status: "pending", approvalStatus: "approved" }), 403, undefined],
    ["storage that is not local", () => void (h.local = false), 501, "CANVAS_STORAGE_UNSUPPORTED"],
    ["a post that is not a direct upload", () => void post({ designSource: null }), 409, "NOT_DIRECT_UPLOAD"],
    ["a Path B post", () => void post({ designRequest: { id: "dr1" } }), 409, "NOT_DIRECT_UPLOAD"],
    ["a post linked to a Canvas design", () => void post({ extra: { canvasInstanceId: "ckaaaaaaaaaaaaaaaaaaaaaaa" } }), 409, "NOT_DIRECT_UPLOAD"],
    ["a post with a template link", () => void post({ extra: { canvasTemplateId: "tpl" } }), 409, "NOT_DIRECT_UPLOAD"],
    ["a post with the Studio gate", () => void post({ requiresApprovedSubmission: true }), 409, "NOT_DIRECT_UPLOAD"],
    ["a draft that was never sent back", () => void post({ approvalStatus: null }), 409, "NOT_REJECTED"],
    ["a sent-back post whose latest submission was not sent back", () => void (h.submission = { id: "s1", status: "pending", revisionCategories: [] }), 409, "NOT_REJECTED"],
    ["a post with no submission", () => void (h.submission = null), 409, "NOT_REJECTED"],
    ["a revision that asked for text only", () => void (h.submission = { id: "s1", status: "changes_requested", revisionCategories: ["text_data"] }), 409, "NOT_DESIGN_REVISION"],
  ])("refuses %s and creates nothing", async (_label, arrange, status, code) => {
    post();
    arrange();
    const res = await open();
    expect(res.statusCode).toBe(status);
    if (code) expect(json(res).code).toBe(code);
    expect(h.designs).toEqual([]);
    expect(h.links).toEqual([]);
    expect(h.assetCalls).toEqual([]);
  });

  it.each([[[]], [["design"]], [["text_data", "design"]]])("opens when the revision asked for %j", async (categories) => {
    post();
    h.submission = { id: "s1", status: "changes_requested", revisionCategories: categories };
    expect((await open()).statusCode).toBe(200);
  });

  it.each([
    ["a video", [A, "/uploads/v.mp4"]],
    ["a PDF", ["/uploads/a.pdf"]],
    ["an outside link", ["https://example.com/a.png"]],
    ["21 files", Array.from({ length: 21 }, (_, i) => `/uploads/${i}.png`)],
    ["no pictures", []],
  ])("answers 422 REVISION_STUDIO_UNSUPPORTED for %s", async (_label, media) => {
    post({ media });
    const res = await open();
    expect(res.statusCode).toBe(422);
    expect(json(res).code).toBe("REVISION_STUDIO_UNSUPPORTED");
    expect(h.designs).toEqual([]);
    expect(h.assetCalls).toEqual([]);
  });

  it("answers 422 when a picture is gone or the converter refuses it, and creates nothing", async () => {
    post({ media: [A, "/uploads/gone.png"] });
    expect((await open()).statusCode).toBe(422);
    post({ media: [A] });
    h.assets.set(A, { ok: false, reason: "rejected", message: "That image is too large.", cause: null });
    const res = await open();
    expect(res.statusCode).toBe(422);
    expect(json(res)).toEqual({ error: "That image is too large.", code: "REVISION_STUDIO_UNSUPPORTED" });
    expect(h.designs).toEqual([]);
    expect(h.links).toEqual([]);
  });
});

describe("POST /jobs/:id/revision-studio/save", () => {
  const opened = async (media = [A, B]) => {
    post({ media });
    return json(await open()).instanceId as string;
  };

  it("puts the exported pictures into mediaUrls and the link, claims them, and changes nothing else", async () => {
    const instanceId = await opened();
    upload(NEW1);
    upload(NEW2);
    const res = await save({ instanceId, mediaUrls: [NEW1, NEW2] });
    expect(res.statusCode).toBe(200);
    expect(json(res)).toEqual({ mediaUrls: [NEW1, NEW2] });
    expect(contentOf()).toEqual({ text: "Caption", title: "T", mediaUrls: [NEW1, NEW2] });
    expect(h.links[0]).toMatchObject({ mediaUrls: [NEW1, NEW2], baseMediaHash: expect.any(String) });
    expect(h.uploads!.rows.get(NEW1)!.claimedAt).toBeInstanceOf(Date);
    expect(h.uploads!.rows.get(NEW2)!.claimedAt).toBeInstanceOf(Date);
    // still sent back: the review state is the post's own and only a Submit changes it
    expect(h.posts.get("p1")).toMatchObject({ status: "draft", approvalStatus: "rejected", designSource: "direct_upload" });
    expect(storage.delete).not.toHaveBeenCalled(); // the uploaded originals are never deleted
    expect(h.uploads!.log.filter((l) => l.fn === "deleteMany")).toEqual([]);
    expect(fakeActivity.actions("p1")).toEqual(["edited"]);
    expect(fakeActivity.rows[0]).toMatchObject({ fields: ["mediaUrls"] });
    expect(h.writes.filter((w) => w.startsWith("post.") || w.startsWith("link."))).toEqual(["link.create", "post.mediaUrls", "link.update"]);
  });

  it("is idempotent when the post already holds those pictures", async () => {
    const instanceId = await opened([A]);
    upload(NEW1);
    await save({ instanceId, mediaUrls: [NEW1] });
    const writes = h.writes.length;
    const again = await save({ instanceId, mediaUrls: [NEW1] });
    expect(again.statusCode).toBe(200);
    expect(json(again)).toEqual({ mediaUrls: [NEW1] });
    expect(h.writes).toHaveLength(writes);
    expect(fakeActivity.actions("p1")).toEqual(["edited"]);
  });

  it("answers 409 REVISION_STUDIO_STALE when the post's pictures moved on since the pages were built", async () => {
    const instanceId = await opened([A]);
    post({ media: [C] }); // edited elsewhere
    upload(NEW1);
    const res = await save({ instanceId, mediaUrls: [NEW1] });
    expect(res.statusCode).toBe(409);
    expect(json(res).code).toBe("REVISION_STUDIO_STALE");
    expect(contentOf().mediaUrls).toEqual([C]);
    expect(h.links[0].mediaUrls).toEqual([A]);
  });

  it("answers 409 REVISION_STUDIO_STALE when the link belongs to an older sent-back submission", async () => {
    const instanceId = await opened([A]);
    h.submission = { id: "s2", status: "changes_requested", revisionCategories: ["design"] };
    upload(NEW1);
    const res = await save({ instanceId, mediaUrls: [NEW1] });
    expect([res.statusCode, json(res).code]).toEqual([409, "REVISION_STUDIO_STALE"]);
  });

  it("answers 404 for another person's instance, another post's instance and an unknown one", async () => {
    const instanceId = await opened([A]);
    upload(NEW1);
    h.userId = "u-other";
    expect((await save({ instanceId, mediaUrls: [NEW1] })).statusCode).toBe(404);
    h.userId = "u-me";
    expect((await save({ instanceId: "ckzzzzzzzzzzzzzzzzzzzzzzz", mediaUrls: [NEW1] })).statusCode).toBe(404);
    h.links[0].postJobId = "p2";
    expect((await save({ instanceId, mediaUrls: [NEW1] })).statusCode).toBe(404);
    expect(contentOf().mediaUrls).toEqual([A]);
  });

  it.each([
    ["a post in review", () => void post({ media: [A], approvalStatus: "pending" }), 403, "IN_REVIEW"],
    ["a post in a past quarter", () => void post({ media: [A], scheduledFor: new Date("2020-01-15T00:00:00Z") }), 409, "PAST_QUARTER"],
    ["a scheduled post", () => void post({ media: [A], status: "pending", approvalStatus: "approved" }), 403, undefined],
    ["the design team", () => void (h.role = "designer"), 403, undefined],
    ["storage that is not local", () => void (h.local = false), 501, "CANVAS_STORAGE_UNSUPPORTED"],
  ])("refuses %s and writes nothing", async (_label, arrange, status, code) => {
    const instanceId = await opened([A]);
    upload(NEW1);
    const writes = h.writes.length;
    arrange();
    const res = await save({ instanceId, mediaUrls: [NEW1] });
    expect(res.statusCode).toBe(status);
    if (code) expect(json(res).code).toBe(code);
    expect(h.writes).toHaveLength(writes);
    expect(h.uploads!.rows.get(NEW1)!.claimedAt).toBeNull();
  });

  it("refuses a picture that is not the caller's upload, and writes nothing", async () => {
    const instanceId = await opened([A]);
    upload(NEW1, "u-other");
    const writes = h.writes.length;
    const res = await save({ instanceId, mediaUrls: [NEW1] });
    expect(res.statusCode).toBe(409);
    expect(h.writes).toHaveLength(writes);
    expect(contentOf().mediaUrls).toEqual([A]);
    expect(h.links[0].mediaUrls).toEqual([A]);
  });

  it.each([
    ["no pictures", { mediaUrls: [] }, 400],
    ["too many pictures", { mediaUrls: Array.from({ length: 21 }, (_, i) => `/uploads/${i}.png`) }, 400],
    ["an unknown key", { mediaUrls: [NEW1], canvasInstanceId: "x" }, 400],
    ["a video", { mediaUrls: ["/uploads/v.mp4"] }, 422],
    ["an outside link", { mediaUrls: ["https://example.com/a.png"] }, 422],
  ])("refuses %s", async (_label, extra, status) => {
    const instanceId = await opened([A]);
    upload(NEW1);
    const writes = h.writes.length;
    const res = await save({ instanceId, ...extra });
    expect(res.statusCode).toBe(status);
    expect(h.writes).toHaveLength(writes);
  });

  it("never writes a Canvas link, a comment, a submission or a review request", async () => {
    const instanceId = await opened([A]);
    upload(NEW1);
    await save({ instanceId, mediaUrls: [NEW1] });
    expect(contentOf()).not.toHaveProperty("canvasInstanceId");
    expect(contentOf()).not.toHaveProperty("canvasTemplateId");
    expect(contentOf()).not.toHaveProperty("canvasExport");
    // the fake prisma has no reviewComment, designReviewRequest or contentSubmission write: any such call would be a 500
    expect(h.writes.every((w) => !/comment|submission|review/i.test(w))).toBe(true);
  });
});

describe("stale links and replaced pictures", () => {
  it.each([
    ["an older sent-back submission", () => void (h.submission = { id: "s2", status: "changes_requested", revisionCategories: ["design"] })],
    ["pictures changed outside the Studio", () => void post({ media: [C] })],
    ["an archived instance", () => void (h.archived = true)],
  ])("opening again after %s removes the old hidden pages and builds new ones", async (_label, change) => {
    post();
    const first = json(await open()).instanceId as string;
    change();
    const second = json(await open()).instanceId as string;
    expect(second).not.toBe(first);
    expect(h.designs.map((d) => d.id)).not.toContain(first);
    expect(h.designs).toHaveLength(2); // the old pair is gone, one new pair
    expect(h.links).toHaveLength(1);
    expect(h.links[0]).toMatchObject({ instanceId: second });
  });

  it("refuses a save on an archived instance", async () => {
    post({ media: [A] });
    const instanceId = json(await open()).instanceId as string;
    h.archived = true;
    upload(NEW1);
    const res = await save({ instanceId, mediaUrls: [NEW1] });
    expect([res.statusCode, json(res).code]).toEqual([404, "DESIGN_ARCHIVED"]);
    expect(contentOf().mediaUrls).toEqual([A]);
  });

  it("refuses a save once the newest revision asked for text only", async () => {
    post({ media: [A] });
    const instanceId = json(await open()).instanceId as string;
    h.submission = { id: "s1", status: "changes_requested", revisionCategories: ["text_data"] };
    upload(NEW1);
    const res = await save({ instanceId, mediaUrls: [NEW1] });
    expect([res.statusCode, json(res).code]).toEqual([409, "NOT_DESIGN_REVISION"]);
    expect(contentOf().mediaUrls).toEqual([A]);
  });

  it("releases the pictures a CHANGED save replaced (after the commit, for the caller), and nothing for a repeat of the same save", async () => {
    post({ media: [A, B] });
    const instanceId = json(await open()).instanceId as string;
    upload(NEW1);
    upload(NEW2);
    expect((await save({ instanceId, mediaUrls: [NEW1, NEW2] })).statusCode).toBe(200);
    expect(h.released).toEqual([[storage, [A, B], ["u-me"]]]);
    expect((await save({ instanceId, mediaUrls: [NEW1, NEW2] })).statusCode).toBe(200); // idempotent
    expect(h.released).toHaveLength(1);
  });

  it("releases only the pictures that left the post (a kept one stays)", async () => {
    post({ media: [A, B] });
    const instanceId = json(await open()).instanceId as string;
    upload(NEW1);
    await save({ instanceId, mediaUrls: [A, NEW1] });
    expect(h.released).toEqual([[storage, [B], ["u-me"]]]);
  });

  it("releases nothing when the save is refused", async () => {
    post({ media: [A] });
    const instanceId = json(await open()).instanceId as string;
    upload(NEW1, "u-other");
    expect((await save({ instanceId, mediaUrls: [NEW1] })).statusCode).toBe(409);
    expect(h.released).toEqual([]);
  });
});