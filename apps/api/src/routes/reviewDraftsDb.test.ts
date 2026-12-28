// Saved Design comment drafts (ReviewCommentDraft) against a REAL PostgreSQL: the migration's CHECKs and scope trigger, the cascades, the shared post lock,
// and the drafts being turned into comments (or deleted) by Reject, Approve and a newer submission in their own transaction. Runs only when TEST_DATABASE_URL is set,
// and only against a database whose name contains "test" (never production). The database must be migrated to the head
// (`prisma migrate deploy`). Same pattern as submitBulkDb.test.ts.
//   TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/posthive_test npx vitest run src/routes/reviewDraftsDb.test.ts
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const URL = process.env.TEST_DATABASE_URL;
  const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
  if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);
  return {
    URL, UNUSED: "postgresql://unused:unused@127.0.0.1:1/unused",
    WS: "t-rd-ws", ADMIN: "t-rd-admin", SENDER: "t-rd-sender", SUBMITTER: "t-rd-submitter", ACCOUNT: "t-rd-account", POST: "t-rd-post", SUB: "t-rd-sub",
    notified: [] as Array<Record<string, unknown>>,
  };
});
const { URL, WS, ADMIN, SENDER, SUBMITTER, ACCOUNT, POST, SUB } = h;

// the REAL client behind the module every route and helper imports
vi.mock("../lib/prisma.js", async () => {
  const { PrismaClient: Client } = await import("@prisma/client");
  return { prisma: new Client({ datasourceUrl: h.URL ?? h.UNUSED }) };
});
// real getWorkspaceAccess / requireManageRole (the seeded admin member); only the request's identity is faked
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return { ...real, withAuth: async () => {}, getUser: () => ({ id: h.ADMIN }), getWorkspaceId: () => h.WS };
});
vi.mock("../lib/notifications.js", async () => {
  const real = await vi.importActual<typeof import("../lib/notifications.js")>("../lib/notifications.js");
  return { ...real, notify: vi.fn(async (rows: Array<Record<string, unknown>>) => void h.notified.push(...rows)), notifyAdmins: vi.fn(async () => {}) };
});
vi.mock("../lib/reviewEmail.js", () => ({ emailAdminsReviewSubmitted: async () => {} }));
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(), postJobQueue: { remove: vi.fn(async () => {}) } }));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));
vi.mock("../lib/templates.js", () => ({ withoutTemplateMedia: async (urls: string[]) => urls }));
vi.mock("../lib/auth/index.js", () => ({ authProvider: {} }));
vi.mock("../adapters/index.js", () => ({ adapters: [] }));

import { jobRoutes } from "./jobs.js";
import { reviewDraftRoutes } from "./reviewDrafts.js";
import { prisma } from "../lib/prisma.js";

const storage = { upload: vi.fn(), delete: vi.fn(async () => {}), list: vi.fn(), isLocal: () => true };
const MEDIA = ["/uploads/a.jpg", "/uploads/b.png", "/uploads/c.png"];
const T = (n: number) => `t-rd-target-${n}`;

/** Safe order: the post's cascade removes its submissions, targets and comments (never a direct delete of those immutable rows). */
async function clean() {
  await prisma.postJob.deleteMany({ where: { OR: [{ id: POST }, { workspaceId: WS }] } });
  await prisma.postActivity.deleteMany({ where: { OR: [{ postJobId: POST }, { workspaceId: WS }] } });
  await prisma.account.deleteMany({ where: { OR: [{ id: ACCOUNT }, { workspaceId: WS }] } });
  await prisma.workspace.deleteMany({ where: { id: WS } });
  await prisma.user.deleteMany({ where: { id: { in: [ADMIN, SENDER, SUBMITTER] } } });
}

/**
 * A post in review (its sender and author are SENDER): one pending submission with three slide targets. `submitter` is who sent the
 * snapshot (default SENDER; a value with no user row, like "deleted-user", is fine: there is no foreign key); `submission: false` is a
 * post that was sent before snapshots existed (no ContentSubmission row at all).
 */
async function seed(opts: { submitter?: string; submission?: boolean } = {}) {
  const submitter = opts.submitter ?? SENDER;
  await clean();
  h.notified = [];
  await prisma.user.create({ data: { id: ADMIN, email: `${ADMIN}@test.example`, name: "Reviewer" } });
  await prisma.user.create({ data: { id: SENDER, email: `${SENDER}@test.example`, name: "Sender" } });
  await prisma.user.create({ data: { id: SUBMITTER, email: `${SUBMITTER}@test.example`, name: "Submitter" } });
  await prisma.workspace.create({ data: { id: WS, name: "Drafts DB" } });
  await prisma.workspaceMember.create({ data: { workspaceId: WS, userId: ADMIN, role: "admin" } });
  await prisma.workspaceMember.create({ data: { workspaceId: WS, userId: SENDER, role: "member" } });
  await prisma.account.create({ data: { id: ACCOUNT, platform: "bluesky", displayName: "T Drafts", credentials: "x", userId: SENDER, workspaceId: WS } });
  const content = { title: "T", text: "Caption", category: "Blog Post", format: "carousel", mediaUrls: MEDIA };
  await prisma.postJob.create({
    data: {
      id: POST, userId: SENDER, submittedById: SENDER, workspaceId: WS, status: "draft", approvalStatus: "pending", requiresApprovedSubmission: false,
      designSource: "direct_upload", scheduledFor: new Date("2030-01-01T00:00:00Z"), content: JSON.stringify(content),
      targets: { create: [{ accountId: ACCOUNT }] },
    },
  });
  if (opts.submission === false) return;
  await prisma.contentSubmission.create({
    data: { id: SUB, workspaceId: WS, postJobId: POST, number: 1, status: "pending", content, targets: [], artifacts: [], mediaUrls: MEDIA, submittedByUserId: submitter },
  });
  await prisma.reviewSlideTarget.createMany({
    data: MEDIA.map((mediaUrl, i) => ({ id: T(i + 1), workspaceId: WS, postJobId: POST, submissionId: SUB, position: i + 1, kind: "image", mediaUrl })),
  });
}

const state = async () => ({
  post: await prisma.postJob.findUniqueOrThrow({ where: { id: POST }, select: { approvalStatus: true, reviewNote: true, reviewedByUserId: true } }),
  sub: await prisma.contentSubmission.findUniqueOrThrow({ where: { id: SUB }, select: { status: true, note: true, reviewedByUserId: true, reviewedAt: true, revisionCategories: true, generalNote: true, textSuggestions: true } }),
  comments: await prisma.reviewComment.findMany({ where: { submissionId: SUB }, orderBy: { createdAt: "asc" }, select: { targetId: true, authorId: true, body: true, categories: true, anchorX: true, anchorY: true } }),
});

let app: FastifyInstance;

const refusedWith = async (sql: string, ...args: unknown[]) => {
  try {
    await prisma.$executeRawUnsafe(sql, ...args);
    return null;
  } catch (e) {
    return String((e as { meta?: { code?: string } }).meta?.code ?? (e as Error).message);
  }
};
const INS = `INSERT INTO "ReviewCommentDraft" ("id","workspaceId","postJobId","submissionId","targetId","authorId","clientKey","body","anchorX","anchorY","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())`;
const insert = (id: string, over: { sub?: string; target?: string; ws?: string; post?: string; key?: string; body?: string; x?: number | null; y?: number | null } = {}) =>
  refusedWith(INS, id, over.ws ?? WS, over.post ?? POST, over.sub ?? SUB, over.target ?? T(1), ADMIN, over.key ?? id, over.body ?? "Fix", over.x ?? null, over.y ?? null);
const drafts = () => prisma.reviewCommentDraft.findMany({ where: { workspaceId: WS }, orderBy: { id: "asc" } });

describe.skipIf(!URL)("ReviewCommentDraft on PostgreSQL", () => {
  beforeAll(async () => {
    app = Fastify();
    await app.register(jobRoutes, { storage } as never);
    await app.register(reviewDraftRoutes);
    await app.ready();
  }, 60_000);
  beforeEach(() => seed(), 60_000);
  afterAll(async () => {
    try {
      await app.close();
      await clean();
    } finally {
      await prisma.$disconnect();
    }
  }, 60_000);

  const save = (body: object) => app.inject({ method: "POST", url: `/jobs/${POST}/review/drafts`, payload: { submissionId: SUB, targetId: T(1), clientKey: "k1", body: "Saved", ...body } });
  const reject = (comments: object[] = [], extra: object = {}) => app.inject({ method: "POST", url: `/jobs/${POST}/reject`, payload: { submissionId: SUB, revisionCategories: ["design"], comments, ...extra } });

  it("accepts a plain and an anchored draft; the CHECKs refuse an empty or blank or 2001-character body, half an anchor and an anchor outside 0..1", async () => {
    expect(await insert("d1")).toBeNull();
    expect(await insert("d2", { x: 0, y: 1 })).toBeNull();
    expect(await insert("d3", { body: "\u{1F600}".repeat(2000) })).toBeNull();
    for (const bad of [{ body: "" }, { body: "   " }, { body: "x".repeat(2001) }, { x: 0.5 }, { x: 1.1, y: 0.5 }, { x: 0.5, y: -0.1 }]) expect(await insert("bad", bad)).not.toBeNull();
    expect((await drafts()).map((d) => d.id)).toEqual(["d1", "d2", "d3"]);
  }, 60_000);

  it("the scope trigger: a target of another submission, another workspace or another post is refused, and so is a second draft with the same clientKey", async () => {
    expect(await insert("a", { ws: "t-rd-other" })).not.toBeNull();
    expect(await insert("b", { post: "t-rd-other" })).not.toBeNull();
    expect(await insert("c", { target: "t-rd-missing" })).not.toBeNull();
    expect(await insert("e", { key: "same" })).toBeNull();
    expect(await insert("f", { key: "same" })).not.toBeNull();
    expect(await drafts()).toHaveLength(1);
  }, 60_000);

  it("the scope of a draft never changes and the text does; a draft of a submission that is not pending is refused", async () => {
    expect(await insert("u1")).toBeNull();
    for (const col of ["workspaceId", "postJobId", "submissionId", "targetId", "clientKey"]) expect(await refusedWith(`UPDATE "ReviewCommentDraft" SET "${col}" = 'x' WHERE "id" = 'u1'`)).not.toBeNull();
    expect(await refusedWith(`UPDATE "ReviewCommentDraft" SET "body" = 'Changed', "version" = 2, "updatedAt" = now() WHERE "id" = 'u1'`)).toBeNull();
    await prisma.$executeRawUnsafe(`UPDATE "ContentSubmission" SET "status" = 'superseded' WHERE "id" = $1`, SUB);
    expect(await insert("u2")).not.toBeNull();
    expect(await refusedWith(`UPDATE "ReviewCommentDraft" SET "body" = 'Late' WHERE "id" = 'u1'`)).not.toBeNull();
  }, 60_000);

  it("account deletion's UPDATE (author -> deleted-user) is allowed and changes nothing else", async () => {
    expect(await insert("x1")).toBeNull();
    expect(await refusedWith(`UPDATE "ReviewCommentDraft" SET "authorId" = 'deleted-user' WHERE "authorId" = $1`, ADMIN)).toBeNull();
    expect(await drafts()).toEqual([expect.objectContaining({ id: "x1", authorId: "deleted-user", body: "Fix", version: 1 })]);
  }, 60_000);

  it("deleting the post (cascade) removes its drafts; a draft can also be deleted directly", async () => {
    expect(await insert("g1")).toBeNull();
    expect(await insert("g2")).toBeNull();
    expect(await refusedWith(`DELETE FROM "ReviewCommentDraft" WHERE "id" = 'g1'`)).toBeNull();
    await prisma.postJob.delete({ where: { id: POST } });
    expect(await drafts()).toEqual([]);
  }, 60_000);

  it("the routes: save (idempotent on the key), change with the version, a stale version, delete", async () => {
    const first = await save({});
    expect(first.statusCode).toBe(201);
    expect((await save({ body: "retry" })).json().draft.id).toBe(first.json().draft.id);
    const id = first.json().draft.id as string;
    const url = `/jobs/${POST}/review/drafts/${id}`;
    expect((await app.inject({ method: "PATCH", url, payload: { submissionId: SUB, version: 1, body: "Second", anchorX: 0.2, anchorY: 0.3 } })).json().draft).toMatchObject({ version: 2, body: "Second", anchorX: 0.2 });
    expect((await app.inject({ method: "PATCH", url, payload: { submissionId: SUB, version: 1, body: "Late" } })).json().code).toBe("STALE_DRAFT");
    expect((await app.inject({ method: "DELETE", url: `${url}?submissionId=${SUB}` })).json()).toEqual({ deleted: true });
    expect((await app.inject({ method: "DELETE", url: `${url}?submissionId=${SUB}` })).json().code).toBe("DRAFT_NOT_FOUND");
  }, 60_000);

  it("Reject: a named draft takes the request's text, an unnamed one its stored text, each exactly once, and every draft is gone afterwards", async () => {
    const a = (await save({ clientKey: "a", body: "Saved A" })).json().draft.id;
    await save({ clientKey: "b", targetId: T(2), body: "Saved B", anchorX: 0.3, anchorY: 0.4 });
    const res = await reject([{ targetId: T(1), body: "Edited A", draftId: a }, { targetId: T(3), body: "Brand new" }]);
    expect(res.statusCode).toBe(200);
    const s = await state();
    expect(s.comments.map((x) => [x.targetId, x.body, x.anchorX, x.authorId]).sort()).toEqual([[T(1), "Edited A", null, ADMIN], [T(2), "Saved B", 0.3, ADMIN], [T(3), "Brand new", null, ADMIN]]);
    expect(await drafts()).toEqual([]);
  }, 60_000);

  it("Reject refused for a bad draftId, or failing on the comment CHECK, keeps every draft and every status", async () => {
    const a = (await save({})).json().draft.id;
    expect((await reject([{ targetId: T(2), body: "x", draftId: a }])).json().code).toBe("INVALID_DRAFT");
    expect((await reject([{ targetId: T(1), body: "x".repeat(2001), draftId: a }])).statusCode).toBe(400);
    expect(await drafts()).toHaveLength(1);
    expect((await state()).sub.status).toBe("pending");
    expect((await state()).comments).toEqual([]);
  }, 60_000);

  it("the note-only reject keeps the saved drafts as comments; Approve and a newer submission delete them", async () => {
    await save({});
    expect((await app.inject({ method: "POST", url: `/jobs/${POST}/reject`, payload: { note: "See slides" } })).statusCode).toBe(200);
    expect((await state()).comments).toEqual([expect.objectContaining({ targetId: T(1), body: "Saved", authorId: ADMIN, categories: ["design"] })]);
    expect(await drafts()).toEqual([]);

    await seed();
    await save({});
    const approved = await app.inject({ method: "POST", url: `/jobs/${POST}/schedule`, payload: { scheduledFor: new Date(Date.now() + 86_400_000).toISOString() } });
    expect(approved.statusCode).toBe(200);
    expect(await drafts()).toEqual([]);
    expect((await state()).comments).toEqual([]);
  }, 60_000);
});