// The publish_ready snapshot against a REAL PostgreSQL (migration 20261216110000_canvas_publish_ready_snapshot): the new status and its
// null review columns, the "one pointer" CHECK, the triggers (a snapshot is write-once, a direct delete is refused), the SET NULL / cascade
// foreign keys. Runs only when TEST_DATABASE_URL is set, and only against a database whose name contains "test" (never production).
// The database must be migrated to the head (`prisma migrate deploy`).
//   TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/posthive_test npx vitest run src/routes/publishReadyDb.test.ts
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const J = (v: unknown) => v as never;
const q = <T>(sql: string, ...args: unknown[]) => db.$queryRawUnsafe<T[]>(sql, ...args);

const WS = "t-pr-ws";
const USER = "t-pr-user";
const P = (n: string) => `t-pr-post-${n}`;
const S = (n: string) => `t-pr-sub-${n}`;

const sub = (id: string, postJobId: string, patch: Record<string, unknown> = {}) => ({
  id, workspaceId: WS, postJobId, number: 1, content: J({ text: "Caption", canvasInstanceId: "ci1" }), targets: J([]), artifacts: J([]),
  status: "publish_ready", canvasInstanceId: "ci1", submittedByUserId: USER, ...patch,
});
const refusal = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    return [(err as Error).message, JSON.stringify((err as { meta?: unknown }).meta ?? {})].join(" ");
  }
  return null;
};

describe.skipIf(!URL)("publish_ready snapshot on PostgreSQL", () => {
  beforeAll(async () => {
    await db.workspace.deleteMany({ where: { id: WS } });
    await db.user.deleteMany({ where: { id: USER } });
    await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Publish Ready" } });
    await db.workspace.create({ data: { id: WS, name: "Publish ready" } });
    for (const n of ["a", "b", "c", "d"]) {
      await db.postJob.create({ data: { id: P(n), content: J(JSON.stringify({ text: "Caption", canvasInstanceId: "ci1" })), userId: USER, workspaceId: WS, requiresApprovedSubmission: true } });
    }
  }, 60_000);

  afterAll(async () => {
    // never a direct contentSubmission delete: the workspace's cascade removes posts and their submissions
    await db.workspace.deleteMany({ where: { id: WS } });
    await db.user.deleteMany({ where: { id: USER } });
    await db.$disconnect();
  }, 60_000);

  it("a publish_ready row with null review columns is accepted and bound by its own pointer", async () => {
    await db.contentSubmission.create({ data: sub(S("a"), P("a")) });
    await db.postJob.update({ where: { id: P("a") }, data: { publishingSubmissionId: S("a") } });
    expect(await db.postJob.findUnique({ where: { id: P("a") }, select: { publishingSubmissionId: true, approvedSubmissionId: true, approvalStatus: true } }))
      .toEqual({ publishingSubmissionId: S("a"), approvedSubmissionId: null, approvalStatus: null });
  }, 60_000);

  it("a publish_ready row with a reviewer, a review time or a note is rejected by the CHECK", async () => {
    for (const [n, patch] of [["r1", { reviewedByUserId: USER }], ["r2", { reviewedAt: new Date() }], ["r3", { note: "ok" }]] as const) {
      const text = await refusal(() => db.contentSubmission.create({ data: sub(S(n), P("b"), { number: 9, ...patch }) }));
      expect(text, n).toMatch(/ContentSubmission_reviewed_check/);
    }
    expect(await q(`SELECT 1 FROM "ContentSubmission" WHERE "postJobId" = $1`, P("b"))).toHaveLength(0);
  }, 60_000);

  it("an unknown status is still rejected, and the other statuses keep their rules", async () => {
    // an unknown status breaks BOTH exhaustive CHECKs (status list and reviewed rules); Postgres may report either first
    const unknown = await refusal(() => db.contentSubmission.create({ data: sub(S("x"), P("b"), { status: "published" }) }));
    expect(unknown).toMatch(/23514/);
    expect(unknown).toMatch(/ContentSubmission_(status|reviewed)_check/);
    expect(await refusal(() => db.contentSubmission.create({ data: sub(S("y"), P("b"), { status: "approved" }) }))).toMatch(/ContentSubmission_reviewed_check/);
    await db.contentSubmission.create({ data: sub(S("ok"), P("b"), { status: "approved", reviewedAt: new Date(), reviewedByUserId: USER }) });
  }, 60_000);

  it("a post cannot point at an approved AND a publish_ready snapshot (CHECK)", async () => {
    await db.contentSubmission.create({ data: sub(S("c1"), P("c"), { number: 1 }) });
    await db.contentSubmission.create({ data: sub(S("c2"), P("c"), { number: 2, status: "approved", reviewedAt: new Date(), reviewedByUserId: USER }) });
    await db.postJob.update({ where: { id: P("c") }, data: { approvedSubmissionId: S("c2") } });
    expect(await refusal(() => db.postJob.update({ where: { id: P("c") }, data: { publishingSubmissionId: S("c1") } }))).toMatch(/PostJob_one_submission_pointer_check/);
    expect(await db.postJob.findUnique({ where: { id: P("c") }, select: { approvedSubmissionId: true, publishingSubmissionId: true } })).toEqual({ approvedSubmissionId: S("c2"), publishingSubmissionId: null });
  }, 60_000);

  it("a publish_ready row is immutable: no content, artifact, status or reviewer change", async () => {
    for (const data of [{ content: J({ text: "Edited" }) }, { artifacts: J([{ x: 1 }]) }, { status: "approved" }, { commentText: "new" }, { reviewedByUserId: USER, reviewedAt: new Date() }]) {
      expect(await refusal(() => db.contentSubmission.update({ where: { id: S("a") }, data: data as never })), JSON.stringify(Object.keys(data))).toMatch(/cannot be changed/);
    }
    expect(await db.contentSubmission.findUnique({ where: { id: S("a") }, select: { status: true, commentText: true } })).toEqual({ status: "publish_ready", commentText: null });
  }, 60_000);

  it("a direct DELETE is refused and the post keeps its pointer; the guard and foreign keys are as documented", async () => {
    expect(await refusal(() => db.$executeRawUnsafe(`DELETE FROM "ContentSubmission" WHERE "id" = $1`, S("a")))).toMatch(/A submission cannot be deleted/);
    expect(await db.postJob.findUnique({ where: { id: P("a") }, select: { publishingSubmissionId: true } })).toEqual({ publishingSubmissionId: S("a") });

    const fk = async (name: string) => (await q<{ del: string; upd: string; valid: boolean }>(
      `SELECT confdeltype::text AS del, confupdtype::text AS upd, convalidated AS valid FROM pg_constraint WHERE conname = $1`, name))[0];
    expect(await fk("PostJob_publishingSubmissionId_fkey")).toEqual({ del: "n", upd: "c", valid: true }); // SET NULL / CASCADE
    const checks = await q<{ conname: string; valid: boolean }>(
      `SELECT conname, convalidated AS valid FROM pg_constraint WHERE conname IN ('PostJob_one_submission_pointer_check','ContentSubmission_status_check','ContentSubmission_reviewed_check')`);
    expect(checks).toHaveLength(3);
    expect(checks.every((c) => c.valid)).toBe(true);
    expect(await q(`SELECT 1 FROM pg_indexes WHERE indexname = 'PostJob_publishingSubmissionId_idx'`)).toHaveLength(1);
  }, 60_000);

  it("anonymizing the submitter (account deletion) still passes the immutability guard", async () => {
    await db.contentSubmission.update({ where: { id: S("a") }, data: { submittedByUserId: "deleted-user" } }); // the sentinel account deletion writes
    expect(await db.contentSubmission.findUnique({ where: { id: S("a") }, select: { submittedByUserId: true, status: true } })).toEqual({ submittedByUserId: "deleted-user", status: "publish_ready" });
  }, 60_000);

  it("deleting the post removes its publish_ready snapshot with it, even while it is the bound pointer", async () => {
    await db.contentSubmission.create({ data: sub(S("d"), P("d")) });
    await db.postJob.update({ where: { id: P("d") }, data: { publishingSubmissionId: S("d") } });
    await db.postJob.delete({ where: { id: P("d") } });
    expect(await q(`SELECT 1 FROM "ContentSubmission" WHERE "id" = $1`, S("d"))).toHaveLength(0);
    expect(await q(`SELECT 1 FROM "ContentSubmission" WHERE "id" = $1`, S("a"))).toHaveLength(1); // the other post is untouched
  }, 60_000);
});
