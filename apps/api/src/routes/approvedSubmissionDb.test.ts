// The approved-submission reference against a REAL PostgreSQL: what the ContentSubmission delete guard and the two foreign keys
// really do. Runs only when TEST_DATABASE_URL is set, and only against a database whose name contains "test" (never production).
// The database must be migrated to the head (`prisma migrate deploy`), including 20261215150000_postjob_requires_approved_submission.
//   TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/posthive_test npx vitest run src/routes/approvedSubmissionDb.test.ts
//
// A direct DELETE of a submission is refused by its BEFORE DELETE trigger (pg_trigger_depth() < 2) before the SET NULL action of
// PostJob_approvedSubmissionId_fkey can ever run; only deleting the post (a cascade, depth >= 2) removes its submissions.
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const J = (v: unknown) => v as never;
const q = <T>(sql: string, ...args: unknown[]) => db.$queryRawUnsafe<T[]>(sql, ...args);

const WS = "t-asd-ws";
const USER = "t-asd-user";
const POST_KEPT = "t-asd-post-kept";
const POST_GONE = "t-asd-post-gone";

const submission = (id: string, postJobId: string) => ({
  id, workspaceId: WS, postJobId, number: 1, content: J({ text: "Caption", canvasInstanceId: "ci1" }), targets: J([]), artifacts: J([]),
  status: "approved", canvasInstanceId: "ci1", submittedByUserId: USER, reviewedByUserId: USER, reviewedAt: new Date(),
});

describe.skipIf(!URL)("approved submission reference on PostgreSQL", () => {
  beforeAll(async () => {
    // a clean slate for this test's own ids (a failed earlier run); the workspace delete cascades to posts and their submissions
    await db.workspace.deleteMany({ where: { id: WS } });
    await db.user.deleteMany({ where: { id: USER } });
    await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Approved Sub" } });
    await db.workspace.create({ data: { id: WS, name: "Approved submission" } });
    for (const [id, sub] of [[POST_KEPT, "t-asd-sub-kept"], [POST_GONE, "t-asd-sub-gone"]]) {
      await db.postJob.create({ data: { id, content: J(JSON.stringify({ text: "Caption", canvasInstanceId: "ci1" })), userId: USER, workspaceId: WS } });
      await db.contentSubmission.create({ data: submission(sub, id) });
      await db.postJob.update({ where: { id }, data: { approvedSubmissionId: sub, requiresApprovedSubmission: true } });
    }
  }, 60_000);

  afterAll(async () => {
    // never a direct contentSubmission delete: the workspace's cascade removes posts and their submissions
    await db.workspace.deleteMany({ where: { id: WS } });
    await db.user.deleteMany({ where: { id: USER } });
    await db.$disconnect();
  }, 60_000);

  it("a direct DELETE of the bound submission is refused by the trigger, and the post keeps its reference and flag", async () => {
    let error: unknown = null;
    try {
      await db.$executeRawUnsafe(`DELETE FROM "ContentSubmission" WHERE "id" = $1`, "t-asd-sub-kept");
    } catch (err) {
      error = err;
    }
    expect(error).not.toBeNull();
    const text = [(error as Error).message, JSON.stringify((error as { meta?: unknown }).meta ?? {})].join(" ");
    expect(text).toMatch(/A submission cannot be deleted \(submission/);
    // the SQLSTATE is carried when Prisma exposes it (integrity_constraint_violation = 23000)
    const meta = (error as { meta?: { code?: string } }).meta;
    if (meta?.code) expect(meta.code).toBe("23000");

    expect(await q(`SELECT 1 FROM "ContentSubmission" WHERE "id" = $1`, "t-asd-sub-kept")).toHaveLength(1);
    expect(await db.postJob.findUnique({ where: { id: POST_KEPT }, select: { approvedSubmissionId: true, requiresApprovedSubmission: true } }))
      .toEqual({ approvedSubmissionId: "t-asd-sub-kept", requiresApprovedSubmission: true });
  }, 60_000);

  it("the delete guard is a BEFORE DELETE row trigger, and the foreign keys have the documented actions", async () => {
    // tgtype bits: 1 = ROW, 2 = BEFORE, 8 = DELETE
    const [trigger] = await q<{ tgtype: number; enabled: string }>(
      `SELECT tgtype::int AS tgtype, tgenabled AS enabled FROM pg_trigger WHERE tgname = 'ContentSubmission_immutable_delete' AND tgrelid = '"ContentSubmission"'::regclass`);
    expect(trigger).toBeDefined();
    expect(trigger.enabled).not.toBe("D");
    expect(trigger.tgtype & 1).toBe(1);
    expect(trigger.tgtype & 2).toBe(2);
    expect(trigger.tgtype & 8).toBe(8);

    const fk = async (name: string) => (await q<{ del: string; upd: string; valid: boolean }>(
      `SELECT confdeltype::text AS del, confupdtype::text AS upd, convalidated AS valid FROM pg_constraint WHERE conname = $1`, name))[0];
    expect(await fk("PostJob_approvedSubmissionId_fkey")).toEqual({ del: "n", upd: "c", valid: true }); // SET NULL / CASCADE
    expect(await fk("ContentSubmission_postJobId_fkey")).toMatchObject({ del: "c", valid: true }); // CASCADE
  }, 60_000);

  it("deleting the post removes its submissions with it, even while one is bound as its approved reference", async () => {
    await db.postJob.delete({ where: { id: POST_GONE } });
    expect(await db.postJob.findUnique({ where: { id: POST_GONE } })).toBeNull();
    expect(await q(`SELECT 1 FROM "ContentSubmission" WHERE "postJobId" = $1 OR "id" = $2`, POST_GONE, "t-asd-sub-gone")).toHaveLength(0);
    // the other post is untouched
    expect(await q(`SELECT 1 FROM "ContentSubmission" WHERE "id" = $1`, "t-asd-sub-kept")).toHaveLength(1);
  }, 60_000);
});

// Phase 3 publish recovery on the same real database: the new column's default, the claim's compare-and-set under real concurrency,
// and the audit table that must outlive the post (it has no foreign keys on purpose).
const WS3 = "t-p3-ws";
const USER3 = "t-p3-user";
const ACC3 = "t-p3-acc";

describe.skipIf(!URL)("publish recovery on PostgreSQL", () => {
  const cleanup = async () => {
    await db.publishReconciliation.deleteMany({ where: { workspaceId: WS3 } });
    // posts (and their targets) first: a target's account FK is RESTRICT, so the workspace cascade could not delete the account under it
    await db.postJob.deleteMany({ where: { workspaceId: WS3 } });
    await db.workspace.deleteMany({ where: { id: WS3 } });
    await db.account.deleteMany({ where: { id: ACC3 } });
    await db.user.deleteMany({ where: { id: USER3 } });
  };
  const newPost = (id: string) => db.postJob.create({ data: { id, content: J(JSON.stringify({ text: "Caption" })), userId: USER3, workspaceId: WS3 } });

  beforeAll(async () => {
    await cleanup();
    await db.user.create({ data: { id: USER3, email: `${USER3}@test.example`, name: "Phase 3" } });
    await db.workspace.create({ data: { id: WS3, name: "Phase 3 recovery" } });
    await db.account.create({ data: { id: ACC3, platform: "linkedin", displayName: "Lilt", credentials: "x", userId: USER3, workspaceId: WS3 } });
  }, 60_000);

  afterAll(async () => {
    await cleanup();
  }, 60_000);

  it("a new target has no request marker, starts pending at attempts 0, and a target written before the column keeps its data", async () => {
    await newPost("t-p3-post-a");
    const target = await db.postJobTarget.create({ data: { postJobId: "t-p3-post-a", accountId: ACC3 } });
    expect(target).toMatchObject({ status: "pending", attempts: 0, postRequestAt: null, platformPostId: null });
    // an existing row (what the migration's ADD COLUMN leaves) reads as "no marker" and its other columns are intact
    await db.postJobTarget.update({ where: { id: target.id }, data: { status: "post_done", platformPostId: "ext-1" } });
    expect(await db.postJobTarget.findUnique({ where: { id: target.id } })).toMatchObject({ status: "post_done", platformPostId: "ext-1", postRequestAt: null });
  }, 60_000);

  it("two concurrent claims of the same target (the runner's compare-and-set) have exactly one winner and raise the fence once", async () => {
    await newPost("t-p3-post-b");
    const { id } = await db.postJobTarget.create({ data: { postJobId: "t-p3-post-b", accountId: ACC3 } });
    const claim = () => db.postJobTarget.updateMany({ where: { id, status: "pending", attempts: 0 }, data: { status: "posting", attempts: { increment: 1 } } });
    const results = await Promise.all([claim(), claim(), claim()]);
    expect(results.map((r) => r.count).sort()).toEqual([0, 0, 1]);
    expect(await db.postJobTarget.findUnique({ where: { id }, select: { status: true, attempts: true } })).toEqual({ status: "posting", attempts: 1 });
    // a worker holding the old fence cannot write the result
    const stale = await db.postJobTarget.updateMany({ where: { id, status: "posting", attempts: 0 }, data: { status: "post_done" } });
    expect(stale.count).toBe(0);
  }, 60_000);

  it("a reconciliation row survives the deletion of its post (no foreign keys) and stays queryable", async () => {
    await newPost("t-p3-post-c");
    const target = await db.postJobTarget.create({ data: { postJobId: "t-p3-post-c", accountId: ACC3, status: "post_unknown" } });
    await db.publishReconciliation.create({ data: { workspaceId: WS3, postJobId: "t-p3-post-c", targetId: target.id, platform: "linkedin", action: "published", externalId: "urn:li:share:1", previousError: "lost", byUserId: USER3 } });
    await db.postJob.delete({ where: { id: "t-p3-post-c" } });
    expect(await db.postJobTarget.findUnique({ where: { id: target.id } })).toBeNull(); // the target went with the post...
    const rows = await db.publishReconciliation.findMany({ where: { postJobId: "t-p3-post-c" } });
    expect(rows).toEqual([expect.objectContaining({ targetId: target.id, action: "published", externalId: "urn:li:share:1", byUserId: USER3 })]); // ...the audit did not
    expect(await q(`SELECT 1 FROM pg_constraint WHERE conrelid = '"PublishReconciliation"'::regclass AND contype = 'f'`)).toHaveLength(0);
  }, 60_000);
});
