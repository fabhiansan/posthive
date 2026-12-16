// The Studio export on a compose draft (Path A): what it stores, who may store it, the deck metadata, and what a
// re-save releases. Prisma is a small stateful fake; the Upload lock protocol runs on lib/fakeUploads.ts, and the
// atomic jsonb_set is applied to the fake content exactly as the real SQL would.
import { fakeActivity } from "../lib/fakeActivity.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Post = { id: string; workspaceId: string; userId: string; status: string; approvalStatus: string | null; content: string };
type Instance = { id: string; workspaceId: string; kind: string; createdByUserId: string; version: number; overrides: unknown; document?: unknown; baseRevision: { document: unknown }; template?: { id: string } | null };

const h = vi.hoisted(() => ({
  userId: "u-me",
  workspace: "ws-1",
  approval: false, // the workspace needs approval: the approvers (owner/admin) then only review
  role: "member",
  posts: new Map<string, Post>(),
  instances: new Map<string, Instance>(),
  uploads: null as null | ReturnType<typeof import("../lib/fakeUploads.js").fakeUploads>,
  files: new Map<string, Buffer>(),
  deleted: [] as string[],
}));

vi.mock("../lib/prisma.js", () => {
  const tx = () => ({
    $queryRaw: async (...a: [TemplateStringsArray, ...unknown[]]) => h.uploads!.$queryRaw(...a),
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("{canvasPreviews}")) {
        const post = h.posts.get(values[1] as string)!;
        const content = JSON.parse(post.content) as Record<string, unknown>;
        content.canvasPreviews = JSON.parse(values[0] as string);
        post.content = JSON.stringify(content);
        return 1;
      }
      if (sql.includes("jsonb_set")) {
        const post = h.posts.get(values[1] as string)!;
        const content = JSON.parse(post.content) as Record<string, unknown>;
        content.canvasExport = JSON.parse(values[0] as string);
        post.content = JSON.stringify(content);
        return 1;
      }
      if (sql.includes("- 'canvasExport'")) {
        const post = h.posts.get(values[0] as string)!;
        const content = JSON.parse(post.content) as Record<string, unknown>;
        delete content.canvasExport;
        post.content = JSON.stringify(content);
        return 1;
      }
      return 0; // the advisory lock
    },
    upload: {
      updateMany: (a: never) => h.uploads!.upload.updateMany(a),
      deleteMany: (a: never) => h.uploads!.upload.deleteMany(a),
    },
    postJob: {
      findFirst: async ({ where }: { where: { id: string; workspaceId: string } }) => {
        const p = h.posts.get(where.id);
        return p && p.workspaceId === where.workspaceId ? { ...p } : null;
      },
    },
    template: { findMany: async () => [] },
    legacyTemplateMedia: { findMany: async () => [] },
  });
  return {
    prisma: {
    postActivity: fakeActivity.table,
      postJob: {
        findFirst: vi.fn(async ({ where }: { where: { id: string; workspaceId: string } }) => {
          const p = h.posts.get(where.id);
          return p && p.workspaceId === where.workspaceId ? { ...p } : null;
        }),
      },
      design: {
        findFirst: vi.fn(async ({ where }: { where: { id: string; workspaceId: string; kind: string; createdByUserId: string } }) => {
          const i = h.instances.get(where.id);
          return i && i.workspaceId === where.workspaceId && i.kind === where.kind && i.createdByUserId === where.createdByUserId
            ? { version: i.version, overrides: i.overrides, document: i.document, baseRevision: i.baseRevision, template: i.template ?? null }
            : null;
        }),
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
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approval }),
  };
});

import { designExportRoutes } from "./designExport.js";
import { fakeUploads } from "../lib/fakeUploads.js";

const INSTANCE = "ckaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER_INSTANCE = "ckbbbbbbbbbbbbbbbbbbbbbbb";
const WIDTH = 1080;
const HEIGHT = 1350;

const storage = {
  getBuffer: vi.fn(async (url: string) => {
    const file = h.files.get(url);
    if (!file) throw Object.assign(new Error("gone"), { code: "ENOENT" });
    return file;
  }),
  delete: vi.fn(async (url: string) => {
    h.deleted.push(url);
    h.uploads!.rows.delete(url);
  }),
};

const pdf = (pages: number) => Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Pages /Kids [] /Count ${pages} >> endobj\n%%EOF\n`);
const upload = (url: string, buffer: Buffer, owner = "u-me") => {
  h.files.set(url, buffer);
  h.uploads!.rows.set(url, { url, userId: owner, claimedAt: null });
};
const overrides = (format: "single" | "carousel" = "carousel", slides = 2) => ({
  schemaVersion: 2,
  format,
  slides,
  fields: Array.from({ length: slides }, () => []),
});
const instance = (patch: Partial<Instance> = {}) => {
  const i: Instance = {
    id: INSTANCE,
    workspaceId: "ws-1",
    kind: "instance",
    createdByUserId: "u-me",
    version: 3,
    overrides: overrides(),
    baseRevision: { document: { width: WIDTH, height: HEIGHT } },
    template: { id: "tpl-a" },
    ...patch,
  };
  h.instances.set(i.id, i);
  return i;
};
const post = (patch: Partial<Post> = {}) => {
  const p: Post = {
    id: "p1",
    workspaceId: "ws-1",
    userId: "u-me",
    status: "draft",
    approvalStatus: null,
    content: JSON.stringify({ text: "Caption", canvasInstanceId: INSTANCE }),
    ...patch,
  };
  h.posts.set(p.id, p);
  return p;
};
const contentOf = (id = "p1") => JSON.parse(h.posts.get(id)!.content) as { canvasExport?: { instanceId: string; version: number; format: string; slides: number; exportVersion?: number; files: Array<{ format: string; mediaUrl: string; slide?: number; slideId?: string; hash?: string }> } };

let app: FastifyInstance;
let png: Buffer;
let jpeg: Buffer;
beforeAll(async () => {
  const sharp = (await import("sharp")).default;
  png = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: "#ffffff" } }).png().toBuffer();
  jpeg = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
  app = Fastify();
  await app.register(designExportRoutes, { storage } as never);
  await app.ready();
});
afterAll(async () => void (await app.close()));

beforeEach(() => {
  fakeActivity.reset();
  h.userId = "u-me";
  h.workspace = "ws-1";
  h.role = "member";
  h.approval = false;
  h.posts.clear();
  h.instances.clear();
  h.files.clear();
  h.deleted = [];
  storage.getBuffer.mockClear();
  storage.delete.mockClear();
  h.uploads = fakeUploads([], () => [...h.uploads!.rows.keys()].filter((u) => [...h.posts.values()].some((p) => p.content.includes(u))));
});

const attach = (body: Record<string, unknown>) => app.inject({ method: "POST", url: "/jobs/p1/design-export", payload: body });
const remove = (target?: { mediaUrl?: string; slideId?: string; expected?: number }) => {
  const query = new URLSearchParams({ expectedExportVersion: String(target?.expected ?? 0) });
  if (target?.mediaUrl) query.set("mediaUrl", target.mediaUrl);
  if (target?.slideId) query.set("slideId", target.slideId);
  return app.inject({ method: "DELETE", url: `/jobs/p1/design-export?${query}` });
};
const bodyOf = (r: { body: string }) => JSON.parse(r.body) as Record<string, unknown>;
const body = (files: Array<{ format: string; mediaUrl: string; slide?: number; slideId?: string; hash?: string }>, format: "single" | "carousel" = "carousel", slides = 2, expectedExportVersion = 0) => ({
  instanceId: INSTANCE,
  version: 3,
  format,
  slides,
  files,
  expectedExportVersion,
});
const imageFiles = () => [
  { format: "png", mediaUrl: "/uploads/s1.png", slide: 1 },
  { format: "png", mediaUrl: "/uploads/s2.png", slide: 2 },
];

describe("POST /jobs/:id/design-export", () => {
  it("stores a Carousel deck's PDF and ordered images in one content key, with the format and slide count", async () => {
    post();
    instance();
    upload("/uploads/a.pdf", pdf(2));
    upload("/uploads/s1.png", png);
    upload("/uploads/s2.png", png);
    const res = await attach(body([{ format: "pdf", mediaUrl: "/uploads/a.pdf" }, ...imageFiles()]));
    expect(res.statusCode).toBe(201);
    expect(contentOf().canvasExport).toEqual({
      instanceId: INSTANCE,
      version: 3,
      format: "carousel",
      slides: 2,
      exportVersion: 1,
      files: [{ format: "pdf", mediaUrl: "/uploads/a.pdf" }, { format: "png", mediaUrl: "/uploads/s1.png", slide: 1 }, { format: "png", mediaUrl: "/uploads/s2.png", slide: 2 }],
    });
    expect(h.uploads!.rows.get("/uploads/s1.png")!.claimedAt).not.toBeNull();
    // the history says who saved the design from the Studio
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "design_saved", actorId: "u-me", workspaceId: "ws-1" }]);
  });

  it("a design that is refused (not a plain draft) leaves no history", async () => {
    post({ status: "pending" });
    instance();
    expect((await attach(body([{ format: "pdf", mediaUrl: "/uploads/a.pdf" }, ...imageFiles()]))).statusCode).toBeGreaterThanOrEqual(400);
    expect(fakeActivity.rows).toHaveLength(0);
  });

  it("keeps the design saved for each template, so saving another template never takes the first card's preview away", async () => {
    post();
    instance();
    upload("/uploads/a1.png", png);
    upload("/uploads/a2.png", png);
    expect(
      (
        await attach(
          body([
            { format: "png", mediaUrl: "/uploads/a1.png", slide: 1 },
            { format: "png", mediaUrl: "/uploads/a2.png", slide: 2 },
          ]),
        )
      ).statusCode,
    ).toBe(201);

    // The person switches to another template and opens its own instance in the Studio, then saves again.
    instance({ id: OTHER_INSTANCE, template: { id: "tpl-b" } });
    h.posts.get("p1")!.content = JSON.stringify({ ...JSON.parse(h.posts.get("p1")!.content), canvasInstanceId: OTHER_INSTANCE });
    upload("/uploads/b1.png", png);
    upload("/uploads/b2.png", png);
    const second = await attach({
      instanceId: OTHER_INSTANCE,
      version: 3,
      format: "carousel",
      slides: 2,
      files: [
        { format: "png", mediaUrl: "/uploads/b1.png", slide: 1 },
        { format: "png", mediaUrl: "/uploads/b2.png", slide: 2 },
      ],
      expectedExportVersion: 1,
    });
    expect(second.statusCode, second.body).toBe(201);

    const previews = (JSON.parse(h.posts.get("p1")!.content) as { canvasPreviews: Record<string, { instanceId: string; files: Array<{ mediaUrl: string }> }> }).canvasPreviews;
    expect(Object.keys(previews).sort()).toEqual(["tpl-a", "tpl-b"]);
    expect(previews["tpl-a"].instanceId).toBe(INSTANCE);
    expect(previews["tpl-a"].files.map((f) => f.mediaUrl)).toEqual(["/uploads/a1.png", "/uploads/a2.png"]);
    expect(previews["tpl-b"].instanceId).toBe(OTHER_INSTANCE);
    // Both designs are still referenced by the draft, so neither file is released.
    expect(h.uploads!.rows.has("/uploads/a1.png")).toBe(true);
    expect(h.deleted).not.toContain("/uploads/a1.png");
  });

  it("reads the dimensions of a Step 2 carousel from its cloned deck, not from the pinned revision (which is a deck too)", async () => {
    const deck = {
      schemaVersion: 2,
      format: "carousel",
      slideIds: ["s1", "s2"],
      slides: [
        { schemaVersion: 1, width: WIDTH, height: HEIGHT, background: { color: "#ffffff" }, nodes: [] },
        { schemaVersion: 1, width: WIDTH, height: HEIGHT, background: { color: "#ffffff" }, nodes: [] },
      ],
    };
    post();
    instance({ document: deck, baseRevision: { document: deck } });
    upload("/uploads/s1.png", png);
    upload("/uploads/s2.png", png);
    expect((await attach(body(imageFiles()))).statusCode).toBe(201);
  });

  it("never touches the rest of the draft content", async () => {
    post({ content: JSON.stringify({ text: "Keep me", title: "T", mediaUrls: ["/uploads/old.png"], canvasInstanceId: INSTANCE }) });
    instance();
    upload("/uploads/s1.png", png);
    upload("/uploads/s2.png", png);
    expect((await attach(body(imageFiles()))).statusCode).toBe(201);
    expect(contentOf()).toMatchObject({ text: "Keep me", title: "T", mediaUrls: ["/uploads/old.png"], canvasInstanceId: INSTANCE });
  });

  it("is for a plain draft only, and for the instance the post still points at", async () => {
    instance();
    upload("/uploads/s1.png", png);
    upload("/uploads/s2.png", png);
    h.role = "admin";
    post({ status: "pending" });
    expect((await attach(body(imageFiles()))).statusCode).toBe(409);
    post({ status: "draft", approvalStatus: "pending" }); // an admin may edit, but a preview needs a plain draft
    expect((await attach(body(imageFiles()))).statusCode).toBe(409);
    h.role = "member"; // Marketing is refused by the Step 5 lock before the draft check
    const inReview = await attach(body(imageFiles()));
    expect(inReview.statusCode).toBe(403);
    expect(bodyOf(inReview).code).toBe("IN_REVIEW");
    post({ content: JSON.stringify({ text: "x", canvasInstanceId: OTHER_INSTANCE }) });
    const stale = await attach(body(imageFiles()));
    expect(stale.statusCode).toBe(409);
    expect(bodyOf(stale).code).toBe("STALE_INSTANCE");
    expect(contentOf().canvasExport).toBeUndefined();
  });

  it("a member cannot attach a preview once the post is approved (Step 5)", async () => {
    instance();
    upload("/uploads/s1.png", png);
    upload("/uploads/s2.png", png);
    post({ status: "pending", approvalStatus: "approved" });
    const locked = await attach(body(imageFiles()));
    expect(locked.statusCode).toBe(403);
    expect(bodyOf(locked)).toEqual({ error: "Approved posts are locked. Ask an admin to change them.", code: "FORBIDDEN" });
    expect(contentOf().canvasExport).toBeUndefined();

    // And the removal path is the same rule, so an approved post's preview cannot be detached by Marketing either.
    const detached = await remove();
    expect(detached.statusCode).toBe(403);
    expect(bodyOf(detached)).toEqual({ error: "Approved posts are locked. Ask an admin to change them.", code: "FORBIDDEN" });
  });

  it("with approval on, an admin or an owner cannot attach a Studio design: Marketing does", async () => {
    h.approval = true;
    for (const role of ["admin", "owner"]) {
      h.role = role;
      post();
      instance();
      expect((await attach(body(imageFiles()))).statusCode).toBe(403);
    }
  });

  it("refuses a designer (not a content editor)", async () => {
    h.role = "designer";
    post();
    instance();
    expect((await attach(body(imageFiles()))).statusCode).toBe(403);
  });

  it("refuses another person's instance, another workspace's, and a design that is not an instance", async () => {
    post();
    instance({ createdByUserId: "u-other" });
    expect((await attach(body(imageFiles()))).statusCode).toBe(404);
    instance({ workspaceId: "ws-2" });
    expect((await attach(body(imageFiles()))).statusCode).toBe(404);
    instance({ kind: "template" });
    expect((await attach(body(imageFiles()))).statusCode).toBe(404);
  });

  it("refuses an export made from a version, format or slide count the design no longer has", async () => {
    post();
    instance({ version: 4 });
    expect((await attach(body(imageFiles()))).statusCode).toBe(409);
    instance({ version: 3 });
    const wrongFormat = await attach({ ...body(imageFiles(), "single", 1) });
    expect(wrongFormat.statusCode).toBe(409);
    expect(bodyOf(wrongFormat).code).toBe("VERSION_CONFLICT");
    expect((await attach(body(imageFiles(), "carousel", 3))).statusCode).toBe(409);
  });

  it("refuses a file that is not the caller's own upload, and a format/extension mismatch", async () => {
    post();
    instance();
    upload("/uploads/s1.png", png, "u-other");
    upload("/uploads/s2.png", png);
    expect((await attach(body(imageFiles()))).statusCode).toBe(409);
    upload("/uploads/s1.png", png);
    upload("/uploads/s2.jpg", jpeg);
    const wrong = await attach(body([{ format: "png", mediaUrl: "/uploads/s1.png", slide: 1 }, { format: "png", mediaUrl: "/uploads/s2.jpg", slide: 2 }]));
    expect(wrong.statusCode).toBe(400);
    expect(bodyOf(wrong).code).toBe("INVALID_DESIGN_EXPORT");
  });

  it("refuses an incomplete slide set, a wrong image size, and a PDF whose page count is not the slide count", async () => {
    post();
    instance();
    upload("/uploads/s1.png", png);
    expect((await attach(body([{ format: "png", mediaUrl: "/uploads/s1.png", slide: 1 }]))).statusCode).toBe(400);

    const small = (await import("sharp")).default;
    upload("/uploads/s1.png", await small({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).png().toBuffer());
    upload("/uploads/s2.png", png);
    const wrongSize = await attach(body(imageFiles()));
    expect(wrongSize.statusCode).toBe(400);
    expect(bodyOf(wrongSize).code).toBe("DESIGN_IMAGE_INVALID");

    upload("/uploads/a.pdf", pdf(1));
    upload("/uploads/s1.png", png);
    const wrongPages = await attach(body([{ format: "pdf", mediaUrl: "/uploads/a.pdf" }, ...imageFiles()]));
    expect(wrongPages.statusCode).toBe(400);
    expect(bodyOf(wrongPages).code).toBe("PDF_PAGE_COUNT");
  });

  it("a re-save replaces the previous export and releases the old files", async () => {
    post({
      content: JSON.stringify({
        text: "x",
        canvasInstanceId: INSTANCE,
        canvasExport: { instanceId: OTHER_INSTANCE, version: 2, format: "carousel", slides: 2, files: [{ format: "png", mediaUrl: "/uploads/old1.png", slide: 1 }, { format: "png", mediaUrl: "/uploads/old2.png", slide: 2 }] },
      }),
    });
    instance();
    upload("/uploads/old1.png", png);
    upload("/uploads/old2.png", png);
    upload("/uploads/s1.png", png);
    upload("/uploads/s2.png", png);
    expect((await attach(body(imageFiles()))).statusCode).toBe(201);
    expect(contentOf().canvasExport!.files).toEqual([
      { format: "png", mediaUrl: "/uploads/s1.png", slide: 1 },
      { format: "png", mediaUrl: "/uploads/s2.png", slide: 2 },
    ]);
    expect(contentOf().canvasExport!.exportVersion).toBe(1);
    expect(h.deleted).toContain("/uploads/old1.png");
    expect(h.deleted).toContain("/uploads/old2.png");
    expect(h.deleted).not.toContain("/uploads/s1.png");
  });

  it("stores one preview identity per Marketing slide and refuses a stale export version", async () => {
    post();
    instance();
    upload("/uploads/s1.png", png);
    upload("/uploads/s2.png", png);
    const first = await attach(body([
      { format: "png", mediaUrl: "/uploads/s1.png", slide: 1, slideId: "slide-a", hash: "0123456789abcdef" },
      { format: "png", mediaUrl: "/uploads/s2.png", slide: 2, slideId: "slide-b", hash: "fedcba9876543210" },
    ]));
    expect(first.statusCode).toBe(201);
    expect(contentOf().canvasExport).toMatchObject({ exportVersion: 1, files: [{ slideId: "slide-a", hash: "0123456789abcdef" }, { slideId: "slide-b", hash: "fedcba9876543210" }] });

    const stale = await attach(body([
      { format: "png", mediaUrl: "/uploads/s1.png", slide: 1, slideId: "slide-a", hash: "0123456789abcdef" },
      { format: "png", mediaUrl: "/uploads/s2.png", slide: 2, slideId: "slide-b", hash: "fedcba9876543210" },
    ]));
    expect(stale.statusCode).toBe(409);
    expect(bodyOf(stale).code).toBe("PREVIEW_CONFLICT");
    expect(contentOf().canvasExport!.exportVersion).toBe(1);
  });

  it("a failed attach keeps the previous preview and does not release or claim its files", async () => {
    const previous = {
      instanceId: INSTANCE,
      version: 3,
      format: "carousel",
      slides: 2,
      exportVersion: 3,
      files: [
        { format: "png", mediaUrl: "/uploads/old1.png", slide: 1, slideId: "a", hash: "0123456789abcdef" },
        { format: "png", mediaUrl: "/uploads/old2.png", slide: 2, slideId: "b", hash: "fedcba9876543210" },
      ],
    };
    post({ content: JSON.stringify({ text: "x", canvasInstanceId: INSTANCE, canvasExport: previous }) });
    instance();
    upload("/uploads/old1.png", png);
    upload("/uploads/old2.png", png);
    const small = (await import("sharp")).default;
    upload("/uploads/s1.png", await small({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).png().toBuffer());
    upload("/uploads/s2.png", png);
    const res = await attach(body(imageFiles(), "carousel", 2, 3));
    expect(res.statusCode).toBe(400);
    expect(contentOf().canvasExport).toEqual(previous);
    expect(h.deleted).toEqual([]);
  });
});

describe("DELETE /jobs/:id/design-export", () => {
  it("removes the export, leaves the rest of the content and releases the files", async () => {
    post({
      content: JSON.stringify({
        text: "Keep",
        mediaUrls: ["/uploads/manual.png"],
        canvasInstanceId: INSTANCE,
        canvasExport: { instanceId: INSTANCE, version: 3, format: "carousel", slides: 2, files: [{ format: "png", mediaUrl: "/uploads/old1.png", slide: 1 }, { format: "png", mediaUrl: "/uploads/old2.png", slide: 2 }] },
      }),
    });
    const deck = instance();
    const deckBefore = JSON.stringify(deck);
    upload("/uploads/manual.png", png);
    upload("/uploads/old1.png", png);
    upload("/uploads/old2.png", png);
    const res = await remove();
    expect(res.statusCode).toBe(200);
    expect(contentOf()).toEqual({ text: "Keep", mediaUrls: ["/uploads/manual.png"], canvasInstanceId: INSTANCE });
    expect(h.deleted).toEqual(expect.arrayContaining(["/uploads/old1.png", "/uploads/old2.png"]));
    expect(h.deleted).not.toContain("/uploads/manual.png");
    // the Canvas design, its deck and its overrides are never written by a preview removal
    expect(JSON.stringify(h.instances.get(INSTANCE))).toBe(deckBefore);
    expect(deck.version).toBe(3);
  });

  it("removes ONE file and keeps the rest, their order and the deck's metadata", async () => {
    const canvasExport = {
      instanceId: INSTANCE,
      version: 3,
      format: "carousel",
      slides: 2,
      files: [{ format: "pdf", mediaUrl: "/uploads/a.pdf" }, { format: "png", mediaUrl: "/uploads/old1.png", slide: 1 }, { format: "png", mediaUrl: "/uploads/old2.png", slide: 2 }],
    };
    post({ content: JSON.stringify({ text: "Keep", mediaUrls: ["/uploads/manual.png"], canvasInstanceId: INSTANCE, canvasExport }) });
    upload("/uploads/a.pdf", pdf(2));
    upload("/uploads/old1.png", png);
    upload("/uploads/old2.png", png);
    const res = await remove({ mediaUrl: "/uploads/old1.png" });
    expect(res.statusCode).toBe(200);
    const expected = { ...canvasExport, exportVersion: 1, files: [canvasExport.files[0], canvasExport.files[2]] };
    expect(bodyOf(res).canvasExport).toEqual(expected);
    expect(contentOf().canvasExport).toEqual(expected);
    expect(contentOf()).toMatchObject({ text: "Keep", mediaUrls: ["/uploads/manual.png"] });
    expect(h.deleted).toEqual(["/uploads/old1.png"]);
  });

  it("removes a PDF as one file and leaves every slide image attached", async () => {
    const canvasExport = {
      instanceId: INSTANCE,
      version: 3,
      format: "carousel",
      slides: 2,
      exportVersion: 2,
      files: [{ format: "pdf", mediaUrl: "/uploads/a.pdf" }, { format: "png", mediaUrl: "/uploads/old1.png", slide: 1 }, { format: "png", mediaUrl: "/uploads/old2.png", slide: 2 }],
    };
    post({ content: JSON.stringify({ text: "Keep", canvasInstanceId: INSTANCE, canvasExport }) });
    upload("/uploads/a.pdf", pdf(2));
    upload("/uploads/old1.png", png);
    upload("/uploads/old2.png", png);
    const res = await remove({ mediaUrl: "/uploads/a.pdf", expected: 2 });
    expect(res.statusCode).toBe(200);
    const expected = { ...canvasExport, exportVersion: 3, files: [canvasExport.files[1], canvasExport.files[2]] };
    expect(contentOf().canvasExport).toEqual(expected);
    expect(h.deleted).toEqual(["/uploads/a.pdf"]);
  });

  it("is refused for a post that is no longer a plain draft", async () => {
    h.role = "admin"; // an admin may edit a scheduled post, so the route's own draft gate is what refuses it
    post({ status: "pending" });
    expect((await remove()).statusCode).toBe(409);
  });

  it("removes one Carousel preview by its Marketing slide id and leaves the deck untouched", async () => {
    const canvasExport = {
      instanceId: INSTANCE,
      version: 3,
      format: "carousel",
      slides: 2,
      exportVersion: 4,
      files: [
        { format: "png", mediaUrl: "/uploads/a.png", slide: 1, slideId: "slide-a", hash: "0123456789abcdef" },
        { format: "png", mediaUrl: "/uploads/b.png", slide: 2, slideId: "slide-b", hash: "fedcba9876543210" },
      ],
    };
    post({ content: JSON.stringify({ text: "Keep", canvasInstanceId: INSTANCE, canvasExport }) });
    upload("/uploads/a.png", png);
    upload("/uploads/b.png", png);
    const res = await remove({ slideId: "slide-a", expected: 4 });
    expect(res.statusCode).toBe(200);
    expect(contentOf().canvasExport).toEqual({ ...canvasExport, exportVersion: 5, files: [canvasExport.files[1]] });
    expect(contentOf()).toMatchObject({ text: "Keep", canvasInstanceId: INSTANCE });
    expect(h.deleted).toEqual(["/uploads/a.png"]);
  });

  it("removes the one preview of a Single Image, leaving no export behind", async () => {
    post({
      content: JSON.stringify({
        text: "Keep",
        canvasInstanceId: INSTANCE,
        canvasExport: { instanceId: INSTANCE, version: 2, format: "single", slides: 1, exportVersion: 2, files: [{ format: "png", mediaUrl: "/uploads/one.png", slide: 1, slideId: "slide-1", hash: "0123456789abcdef" }] },
      }),
    });
    upload("/uploads/one.png", png);
    const res = await remove({ slideId: "slide-1", expected: 2 });
    expect(res.statusCode).toBe(200);
    expect(contentOf().canvasExport).toBeUndefined();
    expect(h.deleted).toEqual(["/uploads/one.png"]);
  });

  it("refuses a removal based on a preview version that is no longer current", async () => {
    const canvasExport = { instanceId: INSTANCE, version: 3, format: "carousel", slides: 2, exportVersion: 7, files: [{ format: "png", mediaUrl: "/uploads/a.png", slide: 1, slideId: "slide-a" }, { format: "png", mediaUrl: "/uploads/b.png", slide: 2, slideId: "slide-b" }] };
    post({ content: JSON.stringify({ text: "Keep", canvasInstanceId: INSTANCE, canvasExport }) });
    upload("/uploads/a.png", png);
    const res = await remove({ slideId: "slide-a", expected: 6 });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res).code).toBe("PREVIEW_CONFLICT");
    expect(contentOf().canvasExport).toEqual(canvasExport);
    expect(h.deleted).toEqual([]);
  });
});
