// POST /jobs/:id/reject with slide comments against a REAL PostgreSQL: the one transaction (post + submission + comments), the body CHECK
// (1..2000 characters, counted in code points) and the rollback when the comment insert fails. Runs only when TEST_DATABASE_URL is set,
// and only against a database whose name contains "test" (never production). The database must be migrated to the head
// (`prisma migrate deploy`). Same pattern as submitBulkDb.test.ts.
//   TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/posthive_test npx vitest run src/routes/reviewRejectDb.test.ts
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const URL = process.env.TEST_DATABASE_URL;
  const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
  if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);
  return {
    URL, UNUSED: "postgresql://unused:unused@127.0.0.1:1/unused",
    WS: "t-rr-ws", ADMIN: "t-rr-admin", SENDER: "t-rr-sender", SUBMITTER: "t-rr-submitter", ACCOUNT: "t-rr-account", POST: "t-rr-post", SUB: "t-rr-sub",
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
import { prisma } from "../lib/prisma.js";

const storage = { upload: vi.fn(), delete: vi.fn(async () => {}), list: vi.fn(), isLocal: () => true };
const MEDIA = ["/uploads/a.jpg", "/uploads/b.png", "/uploads/c.png"];
const T = (n: number) => `t-rr-target-${n}`;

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
  await prisma.workspace.create({ data: { id: WS, name: "Reject DB" } });
  await prisma.workspaceMember.create({ data: { workspaceId: WS, userId: ADMIN, role: "admin" } });
  await prisma.workspaceMember.create({ data: { workspaceId: WS, userId: SENDER, role: "member" } });
  await prisma.account.create({ data: { id: ACCOUNT, platform: "bluesky", displayName: "T Reject", credentials: "x", userId: SENDER, workspaceId: WS } });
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

describe.skipIf(!URL)("POST /jobs/:id/reject with slide comments, on PostgreSQL", () => {
  beforeAll(async () => {
    app = Fastify();
    await app.register(jobRoutes, { storage } as never);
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
  const send = (body: object) => app.inject({ method: "POST", url: `/jobs/${POST}/reject`, payload: { submissionId: SUB, ...body } });
  const reject = (comments: Array<{ targetId: string; body: string; anchorX?: number | null; anchorY?: number | null }>, extra: object = {}) => send({ revisionCategories: ["design"], comments, ...extra });
  const pending = async () => {
    const s = await state();
    expect(s.post).toEqual({ approvalStatus: "pending", reviewNote: null, reviewedByUserId: null });
    expect(s.sub).toEqual({ status: "pending", note: null, reviewedByUserId: null, reviewedAt: null, revisionCategories: [], generalNote: null, textSuggestions: null });
    expect(s.comments).toEqual([]);
    expect(h.notified).toEqual([]);
  };

  it("Design, multi-slide: one transaction writes both statuses, both notes (the rollup in slide order), the category and a comment row per commented slide", async () => {
    const res = await reject([{ targetId: T(3), body: "  Text is too small " }, { targetId: T(1), body: "Logo is off" }]);
    expect(res.statusCode).toBe(200);
    const rollup = "Slide 1 [Design]: Logo is off\nSlide 3 [Design]: Text is too small";
    const s = await state();
    expect(s.post).toEqual({ approvalStatus: "rejected", reviewNote: rollup, reviewedByUserId: ADMIN });
    expect(s.sub).toMatchObject({ status: "changes_requested", note: rollup, reviewedByUserId: ADMIN, revisionCategories: ["design"], generalNote: null, textSuggestions: null });
    expect(s.sub.reviewedAt).toBeInstanceOf(Date);
    expect([...s.comments].sort((a, b) => a.targetId.localeCompare(b.targetId))).toEqual([
      { targetId: T(1), authorId: ADMIN, body: "Logo is off", categories: ["design"], anchorX: null, anchorY: null },
      { targetId: T(3), authorId: ADMIN, body: "Text is too small", categories: ["design"], anchorX: null, anchorY: null },
    ]);
    expect(h.notified).toEqual([expect.objectContaining({ userId: SENDER, kind: "post_sent_back", postJobId: POST, note: rollup })]);
  }, 60_000);

  it("Text / Data: the changed suggestions (and only those) are stored as JSONB, the summary is the legacy note, the post's content is untouched", async () => {
    const res = await send({ revisionCategories: ["text_data"], textSuggestions: { title: "T", text: " Better caption " } }); // the snapshot title is already "T"
    expect(res.statusCode).toBe(200);
    const s = await state();
    expect(s.sub).toMatchObject({ status: "changes_requested", note: "Text / Data suggestions: Caption.", revisionCategories: ["text_data"], generalNote: null, textSuggestions: { text: "Better caption" } });
    expect(s.post.reviewNote).toBe("Text / Data suggestions: Caption.");
    expect(s.comments).toEqual([]);
    const { content } = await prisma.postJob.findUniqueOrThrow({ where: { id: POST }, select: { content: true } });
    expect(JSON.parse(content)).toMatchObject({ title: "T", text: "Caption" });
  }, 60_000);

  it("both categories with a General Note, a suggestion and a slide comment: every field is stored, the General Note is the legacy note", async () => {
    const res = await send({ revisionCategories: ["design", "text_data"], generalNote: "  Please redo  ", textSuggestions: { title: "New title" }, comments: [{ targetId: T(2), body: "Crop" }] });
    expect(res.statusCode).toBe(200);
    const s = await state();
    expect(s.sub).toMatchObject({ note: "Please redo", generalNote: "Please redo", revisionCategories: ["text_data", "design"], textSuggestions: { title: "New title" } });
    expect(s.post.reviewNote).toBe("Please redo");
    expect(s.comments).toEqual([{ targetId: T(2), authorId: ADMIN, body: "Crop", categories: ["design"], anchorX: null, anchorY: null }]);
  }, 60_000);

  it("a General Note or a comment of 2000 emoji (4000 UTF-16 units) passes the code-point validation and the CHECKs; 2001 is refused before any write", async () => {
    const tooLong = await reject([{ targetId: T(1), body: "😀".repeat(2001) }]);
    expect([tooLong.statusCode, tooLong.json().code]).toEqual([400, "COMMENT_TOO_LONG"]);
    const noteTooLong = await send({ revisionCategories: ["text_data"], generalNote: "😀".repeat(2001) });
    expect([noteTooLong.statusCode, noteTooLong.json().code]).toEqual([400, "NOTE_TOO_LONG"]);
    expect((await state()).sub.status).toBe("pending");

    expect((await reject([{ targetId: T(1), body: "😀".repeat(2000) }], { revisionCategories: ["text_data", "design"], generalNote: "😀".repeat(2000) })).statusCode).toBe(200);
    const [row] = await prisma.$queryRaw<{ n: number; g: number }[]>`SELECT char_length(c."body")::int AS n, char_length(s."generalNote")::int AS g FROM "ReviewComment" c JOIN "ContentSubmission" s ON s."id" = c."submissionId" WHERE c."targetId" = ${T(1)}`;
    expect(row).toEqual({ n: 2000, g: 2000 });
  }, 60_000);

  it("a comment insert the database refuses rolls back the statuses, every feedback field, the notes and the other comments", async () => {
    // Phase 2A allows many comments per target, so no unique index can fail; a temporary trigger makes the SECOND insert fail at the database.
    const fn = "t_rr_fail_comment";
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION "${fn}"() RETURNS trigger AS $$ BEGIN IF NEW."body" = 'db-fail' THEN RAISE EXCEPTION 'forced failure' USING ERRCODE = 'check_violation'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER "${fn}" BEFORE INSERT ON "ReviewComment" FOR EACH ROW EXECUTE FUNCTION "${fn}"()`);
    try {
      // a valid row the reject does not know about (the trigger accepts it: same submission and workspace), so only the forced failure trips
      await prisma.reviewComment.create({ data: { workspaceId: WS, submissionId: SUB, targetId: T(2), authorId: SENDER, body: "already here" } });
      const res = await send({ revisionCategories: ["text_data", "design"], generalNote: "n", textSuggestions: { title: "X" }, comments: [{ targetId: T(1), body: "first" }, { targetId: T(2), body: "db-fail" }] });
      expect(res.statusCode).toBe(500);
      const s = await state();
      expect(s.post).toEqual({ approvalStatus: "pending", reviewNote: null, reviewedByUserId: null });
      expect(s.sub).toEqual({ status: "pending", note: null, reviewedByUserId: null, reviewedAt: null, revisionCategories: [], generalNote: null, textSuggestions: null });
      expect(s.comments).toEqual([{ targetId: T(2), authorId: SENDER, body: "already here", categories: ["text_data", "design"], anchorX: null, anchorY: null }]); // the legacy default
      expect(h.notified).toEqual([]);
      expect(await prisma.postActivity.count({ where: { postJobId: POST, action: "rejected" } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${fn}" ON "ReviewComment"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fn}"()`);
    }
  }, 60_000);

  it("many comments on the SAME target persist with their anchors: distinct, identical and non-spatial together, in one transaction", async () => {
    const res = await reject([
      { targetId: T(1), body: "Logo is off", anchorX: 0.25, anchorY: 0.75 },
      { targetId: T(1), body: "Text is too small", anchorX: 0.25, anchorY: 0.75 }, // identical coordinates
      { targetId: T(1), body: "General on slide 1" }, // non-spatial (both absent)
      { targetId: T(1), body: "Explicit nulls", anchorX: null, anchorY: null },
      { targetId: T(3), body: "Corner", anchorX: 0, anchorY: 1 }, // boundaries
    ]);
    expect(res.statusCode).toBe(200);
    const s = await state();
    expect(s.post).toMatchObject({ approvalStatus: "rejected", reviewedByUserId: ADMIN });
    expect(s.sub).toMatchObject({ status: "changes_requested", revisionCategories: ["design"] });
    // createdAt is identical within one transaction, so compare without depending on the tie order
    const key = (c: (typeof s.comments)[number]) => `${c.targetId}|${c.body}|${c.anchorX}|${c.anchorY}`;
    expect(s.comments.map(key).sort()).toEqual([
      `${T(1)}|Explicit nulls|null|null`,
      `${T(1)}|General on slide 1|null|null`,
      `${T(1)}|Logo is off|0.25|0.75`,
      `${T(1)}|Text is too small|0.25|0.75`,
      `${T(3)}|Corner|0|1`,
    ].sort());
    expect(s.comments.every((c) => c.authorId === ADMIN && c.categories.join(",") === "design")).toBe(true);
    // the rollup keeps every comment (slide order, input order within a slide)
    const rollup = "Slide 1 [Design]: Logo is off\nSlide 1 [Design]: Text is too small\nSlide 1 [Design]: General on slide 1\nSlide 1 [Design]: Explicit nulls\nSlide 3 [Design]: Corner";
    expect(s.post.reviewNote).toBe(rollup);
    expect(s.sub.note).toBe(rollup);
  }, 60_000);

  it.each([
    ["x out of range", { anchorX: 1.5, anchorY: 0.5 }],
    ["y negative", { anchorX: 0.5, anchorY: -0.1 }],
    ["x only (one-sided)", { anchorX: 0.5 }],
    ["y only (one-sided)", { anchorY: 0.5 }],
    ["x null, y present", { anchorX: null, anchorY: 0.5 }],
  ])("an invalid anchor (%s) in one comment is 400 INVALID_ANCHOR and writes nothing, not even the valid comments", async (_n, anchors) => {
    const res = await reject([{ targetId: T(1), body: "valid first" }, { targetId: T(2), body: "bad anchor", ...anchors }]);
    expect([res.statusCode, res.json().code]).toEqual([400, "INVALID_ANCHOR"]);
    await pending();
    expect(await prisma.postActivity.count({ where: { postJobId: POST } })).toBe(0);
  }, 60_000);

  it("a non-number anchor is 400 INVALID_ANCHOR at the schema boundary and writes nothing", async () => {
    const res = await send({ submissionId: SUB, revisionCategories: ["design"], comments: [{ targetId: T(1), body: "x", anchorX: "0.5", anchorY: 0.5 }] });
    expect([res.statusCode, res.json().code]).toEqual([400, "INVALID_ANCHOR"]);
    await pending();
  }, 60_000);

  it("boundary anchors 0 and 1 pass validation and the DB CHECK; anchors are stored as sent", async () => {
    const res = await reject([
      { targetId: T(1), body: "a", anchorX: 0, anchorY: 0 },
      { targetId: T(2), body: "b", anchorX: 1, anchorY: 1 },
      { targetId: T(3), body: "c", anchorX: 0, anchorY: 1 },
    ]);
    expect(res.statusCode).toBe(200);
    const { comments } = await state();
    expect(comments.map((c) => [c.body, c.anchorX, c.anchorY])).toEqual([["a", 0, 0], ["b", 1, 1], ["c", 0, 1]]);
  }, 60_000);

  it("a second reject of the same submission is a 409 and leaves the first decision and its feedback untouched", async () => {
    expect((await send({ revisionCategories: ["text_data"], generalNote: "once", textSuggestions: { title: "One" } })).statusCode).toBe(200);
    const again = await send({ revisionCategories: ["design"], generalNote: "twice", comments: [{ targetId: T(2), body: "twice" }] });
    expect(again.statusCode).toBe(409);
    const s = await state();
    expect(s.comments).toEqual([]);
    expect(s.sub).toMatchObject({ note: "once", generalNote: "once", revisionCategories: ["text_data"], textSuggestions: { title: "One" } });
  }, 60_000);

  it.each([
    ["no categories", { generalNote: "n" }, "CATEGORY_REQUIRED"],
    ["an unknown category", { revisionCategories: ["colour"] }, "INVALID_CATEGORY"],
    ["a repeated category", { revisionCategories: ["design", "design"] }, "INVALID_CATEGORY"],
    ["Design without a comment", { revisionCategories: ["design"], generalNote: "n" }, "COMMENT_REQUIRED"],
    ["Text / Data with nothing to change", { revisionCategories: ["text_data"] }, "TEXT_DATA_REQUIRED"],
    ["Design comments with Design unselected", { revisionCategories: ["text_data"], generalNote: "n", comments: [{ targetId: T(1), body: "x" }] }, "INVALID_CATEGORY"],
    ["a foreign target", { revisionCategories: ["design"], comments: [{ targetId: "t-rr-nope", body: "x" }] }, "INVALID_TARGET"],
  ])("%s: 400, and not one row, status or notification is written", async (_n, body, code) => {
    const res = await send(body);
    expect([res.statusCode, res.json().code]).toEqual([400, code]);
    await pending();
  }, 60_000);

  it("the feedback columns: CHECKs refuse bad values, the guard refuses a change after the decision, and nothing but a send-back may carry feedback", async () => {
    const refused = (sql: string) => prisma.$executeRawUnsafe(sql).then(() => false, () => true);
    // while pending: only the default; a raw update that sets feedback without the status change is refused (a pending row can only be decided)
    expect(await refused(`UPDATE "ContentSubmission" SET "generalNote" = 'x' WHERE "id" = '${SUB}'`)).toBe(true);
    expect(await refused(`UPDATE "ContentSubmission" SET "status" = 'approved', "reviewedByUserId" = '${ADMIN}', "reviewedAt" = now(), "generalNote" = 'x' WHERE "id" = '${SUB}'`)).toBe(true);
    expect(await refused(`UPDATE "ContentSubmission" SET "status" = 'approved', "reviewedByUserId" = '${ADMIN}', "reviewedAt" = now(), "revisionCategories" = ARRAY['design']::text[] WHERE "id" = '${SUB}'`)).toBe(true);
    // CHECKs at the decision itself
    for (const bad of [
      `"revisionCategories" = ARRAY['design','text_data']::text[]`, `"revisionCategories" = ARRAY['colour']::text[]`, `"revisionCategories" = ARRAY['design','design']::text[]`,
      `"generalNote" = ''`, `"generalNote" = ' padded '`, `"generalNote" = repeat('a', 2001)`,
      `"textSuggestions" = '[]'::jsonb`, `"textSuggestions" = '{}'::jsonb`, `"textSuggestions" = '{"caption":"x"}'::jsonb`, `"textSuggestions" = '{"title":1}'::jsonb`, `"textSuggestions" = '"x"'::jsonb`, `"textSuggestions" = jsonb_build_object('title', repeat('a', 201))`,
    ]) {
      expect(await refused(`UPDATE "ContentSubmission" SET "status" = 'changes_requested', "note" = 'n', "reviewedByUserId" = '${ADMIN}', "reviewedAt" = now(), ${bad} WHERE "id" = '${SUB}'`), bad).toBe(true);
    }
    await pending();
    // a valid decision, then every feedback column is frozen (even to another valid value)
    expect((await send({ revisionCategories: ["text_data"], generalNote: "Fix", textSuggestions: { text: "c" } })).statusCode).toBe(200);
    for (const set of [`"generalNote" = 'Other'`, `"generalNote" = NULL`, `"revisionCategories" = ARRAY['design']::text[]`, `"textSuggestions" = '{"title":"x"}'::jsonb`, `"textSuggestions" = NULL`]) {
      expect(await refused(`UPDATE "ContentSubmission" SET ${set} WHERE "id" = '${SUB}'`), set).toBe(true);
    }
    expect((await state()).sub).toMatchObject({ generalNote: "Fix", revisionCategories: ["text_data"], textSuggestions: { text: "c" } });
  }, 60_000);

  // --- who is told: only the submitter of the rejected snapshot, never the post's sender or author ---
  const bulkReject = (note: string) => app.inject({ method: "POST", url: "/jobs/review-bulk", payload: { ids: [POST], action: "reject", note } });
  const legacyReject = (note: string) => app.inject({ method: "POST", url: `/jobs/${POST}/reject`, payload: { note } });
  const activity = () => prisma.postActivity.findMany({ where: { postJobId: POST, action: "rejected" }, select: { actorId: true, workspaceId: true, note: true } });
  /** The decision is committed whoever (nobody) is told. */
  const rejectedWith = async (note: string, comments: number) => {
    const s = await state();
    expect(s.post).toEqual({ approvalStatus: "rejected", reviewNote: note, reviewedByUserId: ADMIN });
    expect(s.sub).toMatchObject({ status: "changes_requested", note, reviewedByUserId: ADMIN });
    expect(s.comments).toHaveLength(comments);
    expect(await activity()).toEqual([{ actorId: ADMIN, workspaceId: WS, note }]);
  };
  const legacyFields = { revisionCategories: [], generalNote: null, textSuggestions: null };

  it("recipient: a submission sent by SUBMITTER (the post's sender is SENDER) tells exactly SUBMITTER, with the stored excerpt, and not SENDER", async () => {
    await seed({ submitter: SUBMITTER });
    const res = await reject([{ targetId: T(2), body: "Crop it" }]);
    expect(res.statusCode).toBe(200);
    await rejectedWith("Slide 2 [Design]: Crop it", 1);
    expect(h.notified).toEqual([{ workspaceId: WS, userId: SUBMITTER, kind: "post_sent_back", postJobId: POST, actorId: ADMIN, note: "Slide 2 [Design]: Crop it" }]);
    expect(h.notified.some((n) => n.userId === SENDER)).toBe(false);
  }, 60_000);

  // (the column is NOT NULL, so "no submitter" is only reachable as deleted-user; a null one is covered with the fake DB in reviewComments.test.ts)
  it("recipient: a submitter that is deleted-user is told nobody (not the post's sender): structured reject succeeds, with its comments and history", async () => {
    await seed({ submitter: "deleted-user" });
    const res = await reject([{ targetId: T(1), body: "Logo" }, { targetId: T(3), body: "Text" }]);
    expect(res.statusCode).toBe(200);
    await rejectedWith("Slide 1 [Design]: Logo\nSlide 3 [Design]: Text", 2);
    expect((await state()).sub).toMatchObject({ revisionCategories: ["design"] });
    expect(h.notified).toEqual([]);
  }, 60_000);

  it("recipient: a legacy { note } reject with a deleted-user submitter also succeeds and tells nobody", async () => {
    await seed({ submitter: "deleted-user" });
    const res = await legacyReject("  Fix it  ");
    expect(res.statusCode).toBe(200);
    await rejectedWith("Fix it", 0);
    expect(h.notified).toEqual([]);
  }, 60_000);

  it("legacy { note }: both notes are the trimmed text, the structured fields stay [] / null / null, no comment rows, and only SUBMITTER is told (no stored note)", async () => {
    await seed({ submitter: SUBMITTER });
    const res = await legacyReject("  Use the new logo  ");
    expect(res.statusCode).toBe(200);
    await rejectedWith("Use the new logo", 0);
    expect((await state()).sub).toMatchObject(legacyFields);
    expect(h.notified).toEqual([{ workspaceId: WS, userId: SUBMITTER, kind: "post_sent_back", postJobId: POST, actorId: ADMIN }]);
    expect(h.notified[0]).not.toHaveProperty("note");
  }, 60_000);

  it("review-bulk reject: { done, skipped } 200, the legacy notes, no comments, structured fields untouched, and only SUBMITTER is told", async () => {
    await seed({ submitter: SUBMITTER });
    const res = await bulkReject(" Fix the timeline ");
    expect([res.statusCode, res.json()]).toEqual([200, { done: [POST], skipped: [] }]);
    await rejectedWith("Fix the timeline", 0);
    expect((await state()).sub).toMatchObject(legacyFields);
    expect(h.notified).toEqual([{ workspaceId: WS, userId: SUBMITTER, kind: "post_sent_back", postJobId: POST, actorId: ADMIN }]);
  }, 60_000);

  it("review-bulk reject with a deleted-user submitter: done, committed, and nobody is told", async () => {
    await seed({ submitter: "deleted-user" });
    const res = await bulkReject("Fix the timeline");
    expect([res.statusCode, res.json()]).toEqual([200, { done: [POST], skipped: [] }]);
    await rejectedWith("Fix the timeline", 0);
    expect(h.notified).toEqual([]);
  }, 60_000);

  it("a post with no submission row at all (sent before snapshots existed) keeps the legacy fallback: the post's sender is told, by bulk and by the single route", async () => {
    await seed({ submission: false });
    const res = await bulkReject("Old post");
    expect([res.statusCode, res.json()]).toEqual([200, { done: [POST], skipped: [] }]);
    expect(await prisma.postJob.findUniqueOrThrow({ where: { id: POST }, select: { approvalStatus: true, reviewNote: true } })).toEqual({ approvalStatus: "rejected", reviewNote: "Old post" });
    expect(h.notified).toEqual([{ workspaceId: WS, userId: SENDER, kind: "post_sent_back", postJobId: POST, actorId: ADMIN }]);

    await seed({ submission: false });
    expect((await legacyReject("Old post")).statusCode).toBe(200);
    expect(h.notified).toEqual([{ workspaceId: WS, userId: SENDER, kind: "post_sent_back", postJobId: POST, actorId: ADMIN }]);
  }, 60_000);
});
