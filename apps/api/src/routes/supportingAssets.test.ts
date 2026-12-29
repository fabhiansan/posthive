// POST /jobs/:id/supporting-assets: the Studio's Photos upload appends to the post's list instead of replacing it. Real role helpers, upload
// protocol and edit rules; prisma is a fake (an in-memory post, Upload table and activity table).
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeActivity } from "../lib/fakeActivity.js";

const h = vi.hoisted(() => ({
  uploads: null as null | ReturnType<typeof import("../lib/fakeUploads.js").fakeUploads>,
  role: "member" as string | null,
  approval: true,
  viewer: "u1",
  job: null as null | Record<string, any>,
  /** what the transaction reads back under the lock (a concurrent append that landed after the first read) */
  fresh: null as null | string,
  /** the guarded write finds no row: someone sent or approved the post meanwhile */
  raced: false,
  writes: [] as Array<Record<string, any>>,
  locks: 0,
}));

vi.mock("../lib/prisma.js", () => {
  const tx = {
    postJob: {
      findFirst: async () => (h.job ? { content: h.fresh ?? h.job.content } : null),
      updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
        if (h.raced || !h.job || where.status !== h.job.status || where.approvalStatus !== h.job.approvalStatus) return { count: 0 };
        h.writes.push(data);
        Object.assign(h.job, data);
        return { count: 1 };
      },
    },
    $executeRaw: async () => {
      h.locks++;
      return 0;
    },
    $queryRaw: (...a: [TemplateStringsArray, ...unknown[]]) => h.uploads!.$queryRaw(...a),
    upload: { updateMany: (args: unknown) => h.uploads!.upload.updateMany(args as never) },
  };
  return {
    prisma: {
      postJob: { findFirst: async ({ where }: { where: Record<string, any> }) => (h.job && h.job.id === where.id && h.job.workspaceId === where.workspaceId ? h.job : null) },
      postActivity: fakeActivity.table,
      $transaction: async (fn: (t: unknown) => unknown) => fn(tx),
    },
  };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return { ...real, withAuth: async () => {}, getUser: () => ({ id: h.viewer }), getWorkspaceId: () => "ws-1", getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approval }) };
});

import { supportingAssetsRoutes } from "./supportingAssets.js";
import { fakeUploads } from "../lib/fakeUploads.js";

const asset = (url: string, over: Record<string, unknown> = {}) => ({ url, name: url.split("/").pop(), size: 1000, type: "image/jpeg", ...over });
const LEGACY_PDF = asset("/uploads/old.pdf", { type: "application/pdf", name: "brief.pdf" });
const KEPT = asset("/uploads/kept.png", { type: "image/png" });
const post = (content: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  id: "p1", workspaceId: "ws-1", status: "draft", approvalStatus: null, approvedSubmissionId: null, publishingSubmissionId: null, userId: "u1", scheduledFor: null,
  content: JSON.stringify(content), ...over,
});
const stored = () => JSON.parse(h.job!.content as string) as Record<string, any>;
const own = (...urls: string[]) => urls.map((url) => ({ url, userId: "u1", claimedAt: null }));

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(supportingAssetsRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.role = "member";
  h.approval = true;
  h.viewer = "u1";
  h.fresh = null;
  h.raced = false;
  h.writes = [];
  h.locks = 0;
  fakeActivity.reset();
  h.uploads = fakeUploads(own("/uploads/s1.jpg", "/uploads/s2.png", "/uploads/s3.jpg"));
  h.job = post({ title: "T", text: "Caption", mediaUrls: ["/uploads/a.jpg"], assetNotes: "https://drive.example/x", format: "single", supportingAssets: [LEGACY_PDF, KEPT] });
});

const append = (assets: unknown, url = "/jobs/p1/supporting-assets") => app.inject({ method: "POST", url, payload: (assets === undefined ? {} : { assets }) as object });
const code = (res: { json: () => unknown }) => (res.json() as { code?: string }).code;

describe("POST /jobs/:id/supporting-assets: the append", () => {
  it("adds after the stored list, keeps the legacy PDF, every other key and the order, and answers the whole stored list", async () => {
    const res = await append([asset("/uploads/s1.jpg"), asset("/uploads/s2.png", { type: "image/png" })]);
    expect(res.statusCode).toBe(201);
    const list = [LEGACY_PDF, KEPT, asset("/uploads/s1.jpg"), asset("/uploads/s2.png", { type: "image/png" })];
    expect((res.json() as any).supportingAssets).toEqual(list);
    expect(stored()).toEqual({ title: "T", text: "Caption", mediaUrls: ["/uploads/a.jpg"], assetNotes: "https://drive.example/x", format: "single", supportingAssets: list });
    expect(h.locks).toBe(1); // the post's advisory lock
  });

  it("claims only the new uploads, in the same transaction as the write", async () => {
    await append([asset("/uploads/s1.jpg")]);
    expect(h.uploads!.calls("updateMany")).toHaveLength(1);
    expect((h.uploads!.calls("updateMany")[0]!.args as any).where.url.in).toEqual(["/uploads/s1.jpg"]);
    expect(h.uploads!.rows.get("/uploads/s1.jpg")!.claimedAt).not.toBeNull();
    expect(h.uploads!.rows.get("/uploads/s2.png")!.claimedAt).toBeNull();
  });

  it("skips a file the post already holds and one sent twice; with nothing new it writes nothing", async () => {
    const res = await append([KEPT, asset("/uploads/s1.jpg"), asset("/uploads/s1.jpg")]);
    expect((res.json() as any).supportingAssets.map((a: any) => a.url)).toEqual(["/uploads/old.pdf", "/uploads/kept.png", "/uploads/s1.jpg"]);
    h.writes = [];
    fakeActivity.reset();
    const same = await append([KEPT]);
    expect([same.statusCode, (same.json() as any).supportingAssets.map((a: any) => a.url)]).toEqual([201, ["/uploads/old.pdf", "/uploads/kept.png", "/uploads/s1.jpg"]]);
    expect(h.writes).toEqual([]);
    expect(fakeActivity.actions()).toEqual([]);
  });

  it("re-reads the post under the lock: a file a concurrent save added is kept, and the new one goes after it", async () => {
    const other = asset("/uploads/s3.jpg");
    h.fresh = JSON.stringify({ ...JSON.parse(h.job!.content), supportingAssets: [LEGACY_PDF, KEPT, other], title: "Changed meanwhile" });
    const res = await append([asset("/uploads/s1.jpg")]);
    expect((res.json() as any).supportingAssets.map((a: any) => a.url)).toEqual(["/uploads/old.pdf", "/uploads/kept.png", "/uploads/s3.jpg", "/uploads/s1.jpg"]);
    expect(stored().title).toBe("Changed meanwhile");
  });

  it("carries over a stored entry it cannot read, untouched", async () => {
    h.job = post({ supportingAssets: [{ broken: true }, KEPT] });
    await append([asset("/uploads/s1.jpg")]);
    expect(stored().supportingAssets).toEqual([{ broken: true }, KEPT, asset("/uploads/s1.jpg")]);
  });

  it("works on a post with no list yet", async () => {
    h.job = post({ title: "T" });
    expect(((await append([asset("/uploads/s1.jpg")])).json() as any).supportingAssets).toEqual([asset("/uploads/s1.jpg")]);
  });

  it("writes the post's history", async () => {
    await append([asset("/uploads/s1.jpg")]);
    expect(fakeActivity.actions("p1")).toEqual(["edited"]);
    expect(fakeActivity.rows[0]).toMatchObject({ actorId: "u1", fields: ["supportingAssets"] });
  });
});

describe("POST /jobs/:id/supporting-assets: what is refused", () => {
  const nothingWritten = () => {
    expect(h.writes).toEqual([]);
    expect(h.uploads!.calls("updateMany")).toEqual([]);
  };

  it("400 for a PDF (even beside a good file), keeping the legacy one only on the post", async () => {
    for (const list of [[LEGACY_PDF], [asset("/uploads/s1.jpg"), asset("/uploads/new.pdf", { type: "application/pdf" })]]) {
      const res = await append(list);
      expect([res.statusCode, code(res)]).toEqual([400, "SUPPORTING_ASSET_PDF"]);
    }
    nothingWritten();
  });

  it("400 for a body that is not a non-empty list of PNG/JPEG files of at most 10 MB, with no unknown keys", async () => {
    const good = asset("/uploads/s1.jpg");
    for (const body of [undefined, [], "x", [{ ...good, size: 10_000_001 }], [{ ...good, type: "image/webp" }], [{ ...good, extra: 1 }], [{ ...good, name: " " }], [{ url: "/uploads/s1.jpg" }], [{ ...good, size: -1 }]]) {
      const res = await append(body);
      expect([res.statusCode, code(res)], JSON.stringify(body)?.slice(0, 50)).toEqual([400, "INVALID_SUPPORTING_ASSETS"]);
    }
    const unknownKey = await app.inject({ method: "POST", url: "/jobs/p1/supporting-assets", payload: { assets: [good], extra: 1 } });
    expect(unknownKey.statusCode).toBe(400);
    expect((await append([{ ...good, size: 10_000_000 }])).statusCode).toBe(201); // the limit itself is fine
    h.writes = [];
  });

  it("400 for an outside address; 409 for an upload that is somebody else's or does not exist; nothing is claimed or written", async () => {
    const external = await append([asset("https://example.com/a.png", { type: "image/png" })]);
    expect([external.statusCode, code(external)]).toEqual([400, "INVALID_MEDIA_URL"]);
    h.uploads!.rows.set("/uploads/theirs.jpg", { url: "/uploads/theirs.jpg", userId: "someone-else", claimedAt: null });
    for (const url of ["/uploads/theirs.jpg", "/uploads/gone.jpg"]) {
      const res = await append([asset("/uploads/s1.jpg"), asset(url)]);
      expect([res.statusCode, code(res)], url).toEqual([409, "MEDIA_UNAVAILABLE"]);
    }
    nothingWritten();
  });

  it("404 for a post that is not in this workspace or does not exist", async () => {
    h.job = post({}, { workspaceId: "ws-other" });
    expect((await append([asset("/uploads/s1.jpg")])).statusCode).toBe(404);
    expect((await append([asset("/uploads/s1.jpg")], "/jobs/nope/supporting-assets")).statusCode).toBe(404);
  });

  it("403 for the design team, an approver in team mode and a non-member", async () => {
    for (const [role, approval] of [["designer", true], ["owner", true], ["admin", true], [null, true]] as const) {
      h.role = role;
      h.approval = approval;
      expect((await append([asset("/uploads/s1.jpg")])).statusCode, String(role)).toBe(403);
    }
    nothingWritten();
  });

  it("a solo owner (no Marketing) may add; Marketing may add to a colleague's draft", async () => {
    h.role = "owner";
    h.approval = false;
    expect((await append([asset("/uploads/s1.jpg")])).statusCode).toBe(201);
    h.role = "member";
    h.approval = true;
    h.viewer = "colleague";
    h.uploads!.rows.set("/uploads/c1.png", { url: "/uploads/c1.png", userId: "colleague", claimedAt: null });
    expect((await append([asset("/uploads/c1.png", { type: "image/png" })])).statusCode).toBe(201);
  });

  it("403 IN_REVIEW, 403 once approved, 409 for a past quarter and for a post that is not a draft", async () => {
    h.job = post({}, { approvalStatus: "pending" });
    expect([(await append([asset("/uploads/s1.jpg")])).statusCode, code(await append([asset("/uploads/s1.jpg")]))]).toEqual([403, "IN_REVIEW"]);
    h.job = post({}, { status: "pending", approvalStatus: "approved" });
    expect((await append([asset("/uploads/s1.jpg")])).statusCode).toBe(403);
    h.job = post({}, { scheduledFor: new Date("2020-02-01T00:00:00Z") });
    expect([(await append([asset("/uploads/s1.jpg")])).statusCode, code(await append([asset("/uploads/s1.jpg")]))]).toEqual([409, "PAST_QUARTER"]);
    h.role = "owner";
    h.approval = false;
    h.job = post({}, { status: "pending" });
    expect(code(await append([asset("/uploads/s1.jpg")]))).toBe("NOT_A_DRAFT");
    nothingWritten();
  });

  it("409 POST_CHANGED when the post was sent or approved between the read and the write; the claim goes with the rolled-back transaction", async () => {
    h.raced = true;
    const res = await append([asset("/uploads/s1.jpg")]);
    expect([res.statusCode, code(res)]).toEqual([409, "POST_CHANGED"]);
    expect(h.writes).toEqual([]);
    expect(fakeActivity.actions()).toEqual([]);
  });
});

describe("POST /jobs/:id/supporting-assets: review state", () => {
  it("a sent-back post of Marketing stays rejected (the note and decision are kept), but its approved snapshot pointers are cleared", async () => {
    h.job = post({ title: "T" }, { approvalStatus: "rejected", approvedSubmissionId: "s-1", publishingSubmissionId: "s-2" });
    await append([asset("/uploads/s1.jpg")]);
    expect(h.job).toMatchObject({ approvalStatus: "rejected", approvedSubmissionId: null, publishingSubmissionId: null });
  });

  it("a plain draft has no review state to touch", async () => {
    await append([asset("/uploads/s1.jpg")]);
    expect(Object.keys(h.writes[0]!)).toEqual(["content"]);
  });

  it("without team mode a stale decision is cleared, like any content edit", async () => {
    h.role = "owner";
    h.approval = false;
    h.job = post({ title: "T" }, { approvalStatus: "rejected", reviewNote: "fix" });
    await append([asset("/uploads/s1.jpg")]);
    expect(h.job).toMatchObject({ approvalStatus: null, reviewNote: null });
  });
});
