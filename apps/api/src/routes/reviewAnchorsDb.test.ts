// Review comments Phase 2A (migration 20261220120000_review_comment_anchors) against a REAL PostgreSQL: the anchor CHECK, the removed
// Phase 1 target unique indexes and the new non-unique lookup indexes, legacy rows/defaults, many comments per target, ownership triggers/FK,
// anchor immutability and the account-deletion exception. Runs only when TEST_DATABASE_URL is set, and only against a database whose name
// contains "test" (never production). The database must be migrated to the head (`prisma migrate deploy`).
//   TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/posthive_test npx vitest run src/routes/reviewAnchorsDb.test.ts
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const q = <T>(sql: string, ...args: unknown[]) => db.$queryRawUnsafe<T[]>(sql, ...args);

const WS = "t-an-ws";
const WS2 = "t-an-ws2";
const USER = "t-an-user";
const POST = "t-an-post";
const POST2 = "t-an-post2";
const POST3 = "t-an-post3";
const SUB = "t-an-sub";
const SUB2 = "t-an-sub2";
const SUB3 = "t-an-sub3";
const T = (n: number) => `t-an-target-${n}`; // T(1) in SUB/WS, T(2) in SUB2/WS, T(3) in SUB3/WS2

/** The SQLSTATE of a refused statement (Prisma carries it in meta.code, or in the message), "none" if it was NOT refused. */
async function refusedWith(sql: string) {
  try {
    await db.$executeRawUnsafe(sql);
  } catch (err) {
    const meta = (err as { meta?: { code?: string } }).meta;
    const message = (err as Error).message;
    return { code: meta?.code ?? message.match(/Code: `(\w{5})`/)?.[1] ?? `unknown: ${message}`, message };
  }
  return { code: "none", message: "" };
}

/** A row with explicit anchor SQL so NaN / Infinity literals reach PostgreSQL without passing through the Prisma client. */
const commentRow = (
  id: string,
  targetId: string,
  opts: { workspaceId?: string; submissionId?: string; body?: string; authorId?: string; anchorSql?: string } = {},
) => {
  const { workspaceId = WS, submissionId = SUB, body = "Fix", authorId = USER, anchorSql = "NULL, NULL" } = opts;
  return `INSERT INTO "ReviewComment" ("id","workspaceId","submissionId","targetId","authorId","body","anchorX","anchorY") VALUES ('${id}','${workspaceId}','${submissionId}','${targetId}','${authorId}','${body}',${anchorSql})`;
};

/** Safe order: the post's cascade removes submissions, targets and comments (never a direct delete of those immutable rows). */
async function clean() {
  await db.postJob.deleteMany({ where: { workspaceId: { in: [WS, WS2] } } });
  await db.workspace.deleteMany({ where: { id: { in: [WS, WS2] } } });
  await db.user.deleteMany({ where: { id: USER } });
}

async function seed() {
  await clean();
  await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Anchors" } });
  await db.workspace.create({ data: { id: WS, name: "Anchors" } });
  await db.workspace.create({ data: { id: WS2, name: "Anchors 2" } });
  for (const [postId, workspaceId] of [[POST, WS], [POST2, WS], [POST3, WS2]] as const) {
    await db.postJob.create({ data: { id: postId, userId: USER, workspaceId, content: JSON.stringify({ title: "T" }) } });
  }
  const submissions = [
    { id: SUB, postId: POST, workspaceId: WS, target: T(1) },
    { id: SUB2, postId: POST2, workspaceId: WS, target: T(2) },
    { id: SUB3, postId: POST3, workspaceId: WS2, target: T(3) },
  ] as const;
  for (const s of submissions) {
    await db.contentSubmission.create({
      data: { id: s.id, workspaceId: s.workspaceId, postJobId: s.postId, number: 1, status: "pending", content: { title: "T" }, targets: [], artifacts: [], mediaUrls: [], submittedByUserId: USER },
    });
    await db.reviewSlideTarget.createMany({
      data: [{ id: s.target, workspaceId: s.workspaceId, postJobId: s.postId, submissionId: s.id, position: 1, kind: "image", mediaUrl: "/uploads/x.png" }],
    });
  }
}

describe.skipIf(!URL)("review comment anchors and many comments per target on PostgreSQL", () => {
  beforeEach(() => seed(), 60_000);

  afterAll(async () => {
    try {
      await clean();
    } finally {
      await db.$disconnect();
    }
  }, 60_000);

  it("the catalogs: the anchor CHECK is present and validated, the old target unique indexes are gone, the new lookup indexes are non-unique, the composite FK remains", async () => {
    const checks = await q<{ conname: string; convalidated: boolean; def: string }>(
      `SELECT conname, convalidated, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = '"ReviewComment"'::regclass AND contype = 'c' ORDER BY conname`);
    const anchor = checks.find((c) => c.conname === "ReviewComment_anchor_check");
    expect(anchor).toBeDefined();
    expect(anchor!.convalidated).toBe(true);
    expect(anchor!.def).toContain('"anchorX"');
    expect(anchor!.def).toContain('"anchorY"');
    expect(checks.map((c) => c.conname)).toEqual(expect.arrayContaining(["ReviewComment_body_check", "ReviewComment_categories_check"]));

    const indexes = await q<{ name: string; unique: boolean; def: string }>(
      `SELECT i.relname AS name, ix.indisunique AS unique, pg_get_indexdef(ix.indexrelid) AS def
       FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid
       WHERE ix.indrelid = '"ReviewComment"'::regclass ORDER BY i.relname`);
    const names = indexes.map((i) => i.name);
    expect(names).not.toContain("ReviewComment_targetId_key");
    expect(names).not.toContain("ReviewComment_targetId_submissionId_key");
    expect(names).not.toContain("ReviewComment_submissionId_idx");
    expect(names).toEqual(expect.arrayContaining([
      "ReviewComment_targetId_submissionId_createdAt_idx", "ReviewComment_submissionId_createdAt_idx", "ReviewComment_workspaceId_createdAt_idx",
    ]));
    for (const name of ["ReviewComment_targetId_submissionId_createdAt_idx", "ReviewComment_submissionId_createdAt_idx", "ReviewComment_workspaceId_createdAt_idx"]) {
      expect(indexes.find((i) => i.name === name)!.unique, name).toBe(false);
    }
    expect(indexes.find((i) => i.name === "ReviewComment_targetId_submissionId_createdAt_idx")!.def).toContain('"targetId", "submissionId", "createdAt"');
    // the only unique index left on ReviewComment is its primary key, so no target can hold only one comment
    expect(indexes.filter((i) => i.unique).map((i) => i.name)).toEqual(["ReviewComment_pkey"]);

    const fk = await q<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = '"ReviewComment"'::regclass AND conname = 'ReviewComment_targetId_submissionId_fkey'`);
    expect(fk).toHaveLength(1);
    expect(fk[0].def).toContain('FOREIGN KEY ("targetId", "submissionId") REFERENCES "ReviewSlideTarget"(id, "submissionId")');
  }, 60_000);

  it("a legacy Phase 1 row (old columns only, anchors never named) is valid and reads back with null anchors and default categories", async () => {
    const id = "t-an-legacy";
    await db.$executeRawUnsafe(
      `INSERT INTO "ReviewComment" ("id","workspaceId","submissionId","targetId","authorId","body") VALUES ('${id}','${WS}','${SUB}','${T(1)}','${USER}','Legacy 🙂 body')`);
    const row = await db.reviewComment.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({
      id, workspaceId: WS, submissionId: SUB, targetId: T(1), authorId: USER, body: "Legacy 🙂 body", categories: ["text_data", "design"], anchorX: null, anchorY: null,
    });
  }, 60_000);

  it("the anchor CHECK accepts both null and the boundaries 0 and 1, and rejects one-sided, NaN, +/-Infinity and out-of-range values with 23514", async () => {
    const valid: Array<[string, string, number | null, number | null]> = [
      ["t-an-ok-null", "NULL, NULL", null, null],
      ["t-an-ok-00", "0, 0", 0, 0],
      ["t-an-ok-11", "1, 1", 1, 1],
      ["t-an-ok-01", "0, 1", 0, 1],
      ["t-an-ok-10", "1, 0", 1, 0],
      ["t-an-ok-mid", "0.5, 0.25", 0.5, 0.25],
    ];
    for (const [id, anchorSql] of valid) {
      expect((await refusedWith(commentRow(id, T(1), { anchorSql }))).code, id).toBe("none");
      const row = await db.reviewComment.findUniqueOrThrow({ where: { id } });
      const [, , x, y] = valid.find((v) => v[0] === id)!;
      expect([row.anchorX, row.anchorY], id).toEqual([x, y]);
    }

    const invalid: Array<[string, string]> = [
      ["x only", "0.5, NULL"],
      ["y only", "NULL, 0.5"],
      ["NaN / NaN", "'NaN'::double precision, 'NaN'::double precision"],
      ["NaN / 0.5", "'NaN'::double precision, 0.5"],
      ["0.5 / NaN", "0.5, 'NaN'::double precision"],
      ["Infinity", "'Infinity'::double precision, 0.5"],
      ["-Infinity", "0.5, '-Infinity'::double precision"],
      ["x < 0", "-0.000001, 0.5"],
      ["y > 1", "0.5, 1.000001"],
      ["both > 1", "2, 2"],
    ];
    for (const [name, anchorSql] of invalid) {
      const id = `t-an-bad-${name.replace(/[^a-z0-9]+/gi, "-")}`;
      const res = await refusedWith(commentRow(id, T(1), { anchorSql }));
      expect(res.code, name).toBe("23514");
      expect(res.message, name).toContain("ReviewComment_anchor_check");
      expect(await q(`SELECT 1 FROM "ReviewComment" WHERE "id" = $1`, id), name).toHaveLength(0);
    }
  }, 60_000);

  it("many comments per target are allowed at the DB level: un-anchored, anchored and identical coordinates all insert", async () => {
    const rows: Array<[string, string]> = [
      ["t-an-m1", "NULL, NULL"],
      ["t-an-m2", "NULL, NULL"],
      ["t-an-m3", "0.25, 0.75"],
      ["t-an-m4", "0.25, 0.75"],
      ["t-an-m5", "0.9, 0.1"],
    ];
    for (const [id, anchorSql] of rows) {
      expect((await refusedWith(commentRow(id, T(1), { anchorSql }))).code, id).toBe("none");
    }
    const stored = await db.reviewComment.findMany({ where: { targetId: T(1) }, orderBy: { id: "asc" }, select: { id: true, anchorX: true, anchorY: true } });
    expect(stored).toEqual([
      { id: "t-an-m1", anchorX: null, anchorY: null },
      { id: "t-an-m2", anchorX: null, anchorY: null },
      { id: "t-an-m3", anchorX: 0.25, anchorY: 0.75 },
      { id: "t-an-m4", anchorX: 0.25, anchorY: 0.75 },
      { id: "t-an-m5", anchorX: 0.9, anchorY: 0.1 },
    ]);
  }, 60_000);

  it("ownership is still enforced: a comment naming a target of another submission or workspace is refused (trigger/FK) and not persisted", async () => {
    // target T(2) lives in SUB2 (same workspace), target T(3) lives in SUB3 in WS2
    const cases = [
      ["t-an-own-sub", { workspaceId: WS, submissionId: SUB, targetId: T(2) }],
      ["t-an-own-ws", { workspaceId: WS, submissionId: SUB, targetId: T(3) }],
      ["t-an-own-ws2", { workspaceId: WS, submissionId: SUB3, targetId: T(3) }], // submission belongs to WS, target to WS2
      ["t-an-own-sub3", { workspaceId: WS2, submissionId: SUB3, targetId: T(1) }], // target belongs to WS
    ] as const;
    for (const [id, opts] of cases) {
      const res = await refusedWith(commentRow(id, opts.targetId, { workspaceId: opts.workspaceId, submissionId: opts.submissionId }));
      expect(res.code, id).toMatch(/^(23000|23503)$/);
      expect(await q(`SELECT 1 FROM "ReviewComment" WHERE "id" = $1`, id), id).toHaveLength(0);
    }
  }, 60_000);

  it("anchors are immutable like every other column; only the account-deletion authorId sentinel is allowed and anchors survive it", async () => {
    const id = "t-an-immut";
    expect((await refusedWith(commentRow(id, T(1), { anchorSql: "0.25, 0.5" }))).code).toBe("none");

    for (const set of [`"anchorX" = 0.9`, `"anchorY" = 0.9`, `"anchorX" = NULL, "anchorY" = NULL`, `"anchorX" = 0.25, "anchorY" = 0.5`]) {
      expect((await refusedWith(`UPDATE "ReviewComment" SET ${set} WHERE "id" = '${id}'`)).code, set).toBe("23000");
    }
    // ...and never together with the author anonymization
    expect((await refusedWith(`UPDATE "ReviewComment" SET "authorId" = 'deleted-user', "anchorX" = 0.9 WHERE "id" = '${id}'`)).code).toBe("23000");

    expect((await refusedWith(`UPDATE "ReviewComment" SET "authorId" = 'deleted-user' WHERE "id" = '${id}'`)).code).toBe("none");
    const row = await db.reviewComment.findUniqueOrThrow({ where: { id }, select: { authorId: true, anchorX: true, anchorY: true, body: true } });
    expect(row).toEqual({ authorId: "deleted-user", anchorX: 0.25, anchorY: 0.5, body: "Fix" });
  }, 60_000);
});
