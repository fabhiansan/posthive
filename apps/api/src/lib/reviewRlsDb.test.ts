// Row Level Security and ownership of the review tables against a REAL PostgreSQL (migrations 20261129200000_content_submissions and
// 20261218120000_review_data_foundation). RLS is enabled with NO policy and not forced, so: the table OWNER (the app's connection role)
// reads and writes as before, while any other non-superuser, non-BYPASSRLS role (Supabase's anon / authenticated / PostgREST) sees no row
// and writes none. Runs only when TEST_DATABASE_URL is set, and only against a database whose name contains "test" (never production).
// The database must be migrated to the head (`prisma migrate deploy`), and TEST_DATABASE_URL must be an admin (superuser) connection that
// may CREATE ROLE and ALTER TABLE ... OWNER TO.
//   TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/posthive_test npx vitest run src/lib/reviewRlsDb.test.ts
//
// The test creates two throwaway NOLOGIN roles (cluster-wide names t_rls_owner / t_rls_app), makes t_rls_owner the owner of the three tables
// for its duration, and in `finally` gives them back to their original owners and drops the roles. Roles are only ever entered with
// SET LOCAL ROLE inside a transaction, so no pooled session keeps one. Fixtures are removed through the post's cascade, never by a direct
// DELETE of an immutable row.
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const J = (v: unknown) => v as never;
const q = <T>(sql: string, ...args: unknown[]) => db.$queryRawUnsafe<T[]>(sql, ...args);

const OWNER = "t_rls_owner";
const APP = "t_rls_app";
const TABLES = ["ContentSubmission", "ReviewSlideTarget", "ReviewComment"] as const;
const WS = "t-rls-ws";
const USER = "t-rls-user";
const POST = "t-rls-post";
const SUB = "t-rls-sub";

const originalOwner = new Map<string, string>();

/** Runs `fn` as `role` for ONE transaction (SET LOCAL ROLE ends with it; a throw rolls everything back). */
const as = <T>(role: string, fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
  db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`);
    return fn(tx);
  }, { timeout: 60_000 });

const count = (tx: Prisma.TransactionClient, table: string) =>
  tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${table}" WHERE "workspaceId" = $1`, WS).then((r) => Number(r[0].n));
const adminCount = (table: string) => q<{ n: bigint }>(`SELECT count(*) AS n FROM "${table}" WHERE "workspaceId" = $1`, WS).then((r) => Number(r[0].n));

/** The SQLSTATE of a refused statement (Prisma carries it in meta.code, or in the message), "none" if it was NOT refused. */
async function refusedWith(role: string, sql: string, ...args: unknown[]) {
  try {
    await as(role, (tx) => tx.$executeRawUnsafe(sql, ...args));
  } catch (err) {
    const meta = (err as { meta?: { code?: string } }).meta;
    return meta?.code ?? (err as Error).message.match(/Code: `(\w{5})`/)?.[1] ?? `unknown: ${(err as Error).message}`;
  }
  return "none";
}

const insertTarget = (id: string, position: number, workspaceId = WS) =>
  [`INSERT INTO "ReviewSlideTarget" ("id","workspaceId","postJobId","submissionId","position","kind","mediaUrl") VALUES ($1,$2,$3,$4,$5,'image','/uploads/x.png')`, id, workspaceId, POST, SUB, position] as const;
const insertComment = (id: string, targetId: string) =>
  [`INSERT INTO "ReviewComment" ("id","workspaceId","submissionId","targetId","authorId","body") VALUES ($1,$2,$3,$4,$5,'Fix this')`, id, WS, SUB, targetId, USER] as const;

/** Gives the tables back to their owners, then drops the throwaway roles (also leftovers of a crashed run). Each step runs even if one fails. */
async function teardown() {
  const errors: unknown[] = [];
  const step = async (fn: () => Promise<unknown>) => { try { await fn(); } catch (err) { errors.push(err); } };

  // the post's cascade removes its submissions, targets and comments
  await step(() => db.postJob.deleteMany({ where: { workspaceId: WS } }));
  await step(() => db.workspace.deleteMany({ where: { id: WS } }));
  await step(() => db.user.deleteMany({ where: { id: USER } }));

  for (const t of TABLES) {
    await step(async () => {
      const [row] = await q<{ owner: string }>(`SELECT pg_get_userbyid(relowner) AS owner FROM pg_class WHERE oid = '"${t}"'::regclass`);
      const back = originalOwner.get(t);
      if (back && row.owner !== back) await db.$executeRawUnsafe(`ALTER TABLE "${t}" OWNER TO "${back}"`);
    });
  }
  for (const role of [APP, OWNER]) {
    await step(async () => {
      const [exists] = await q(`SELECT 1 FROM pg_roles WHERE rolname = $1`, role);
      if (!exists) return;
      // DROP OWNED BY would DROP the objects the role owns: only once it owns none
      const [owned] = await q<{ n: bigint }>(`SELECT count(*) AS n FROM pg_class WHERE relowner = (SELECT oid FROM pg_roles WHERE rolname = $1)`, role);
      if (Number(owned.n) > 0) throw new Error(`${role} still owns ${owned.n} relations; not dropping it`);
      await db.$executeRawUnsafe(`DROP OWNED BY "${role}"`); // its privileges
      await db.$executeRawUnsafe(`DROP ROLE "${role}"`);
    });
  }
  if (errors.length > 0) throw errors[0];
}

describe.skipIf(!URL)("review tables: RLS and ownership on PostgreSQL", () => {
  beforeAll(async () => {
    const [me] = await q<{ rolsuper: boolean; name: string }>(`SELECT rolsuper, current_user AS name FROM pg_roles WHERE rolname = current_user`);
    if (!me.rolsuper) throw new Error("TEST_DATABASE_URL must be a superuser connection (it creates roles and changes table owners)");
    for (const t of TABLES) {
      const [row] = await q<{ owner: string }>(`SELECT pg_get_userbyid(relowner) AS owner FROM pg_class WHERE oid = '"${t}"'::regclass`);
      // a table still owned by the throwaway role (a crashed run) goes back to the admin connection's role
      originalOwner.set(t, row.owner === OWNER ? me.name : row.owner);
    }
    try {
      await teardown(); // leftovers of a crashed run (also a clean slate for the fixtures)

      await db.$executeRawUnsafe(`CREATE ROLE "${OWNER}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      await db.$executeRawUnsafe(`CREATE ROLE "${APP}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      await db.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${OWNER}", "${APP}"`);
      // ContentSubmission too: the insert triggers of the other two read it as the invoker
      for (const t of TABLES) await db.$executeRawUnsafe(`ALTER TABLE "${t}" OWNER TO "${OWNER}"`);
      await db.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "ContentSubmission", "ReviewSlideTarget", "ReviewComment" TO "${APP}"`);

      // fixtures, written by the admin connection
      await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "RLS" } });
      await db.workspace.create({ data: { id: WS, name: "RLS" } });
      await db.postJob.create({ data: { id: POST, content: JSON.stringify({ title: "T" }), userId: USER, workspaceId: WS } });
      await db.contentSubmission.create({
        data: {
          id: SUB, workspaceId: WS, postJobId: POST, number: 1, content: J({ title: "T" }), targets: J([]), artifacts: J([]), status: "pending", submittedByUserId: USER,
          reviewTargets: {
            create: [1, 2, 3].map((position) => ({ id: `t-rls-target-${position}`, workspaceId: WS, postJobId: POST, position, kind: "image", mediaUrl: `/uploads/${position}.png` })),
          },
        },
      });
      await db.reviewComment.create({ data: { id: "t-rls-comment-1", workspaceId: WS, submissionId: SUB, targetId: "t-rls-target-1", authorId: USER, body: "Seed" } });
    } catch (err) {
      await teardown().catch(() => {}); // never leave the roles or the owners behind
      throw err;
    }
  }, 60_000);

  afterAll(async () => {
    try {
      await teardown();
    } finally {
      await db.$disconnect();
    }
  }, 60_000);

  it("the catalogs: RLS enabled and not forced, no policy, trigger functions are SECURITY INVOKER", async () => {
    const flags = await q<{ relname: string; rls: boolean; forced: boolean }>(
      `SELECT relname, relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class WHERE oid = ANY (ARRAY['"ContentSubmission"'::regclass, '"ReviewSlideTarget"'::regclass, '"ReviewComment"'::regclass]) ORDER BY relname`);
    expect(flags).toEqual([
      { relname: "ContentSubmission", rls: true, forced: false },
      { relname: "ReviewComment", rls: true, forced: false },
      { relname: "ReviewSlideTarget", rls: true, forced: false },
    ]);
    expect(await q(`SELECT 1 FROM pg_policies WHERE tablename IN ('ContentSubmission','ReviewSlideTarget','ReviewComment')`)).toHaveLength(0);

    const fns = await q<{ proname: string; prosecdef: boolean }>(
      `SELECT proname, prosecdef FROM pg_proc WHERE proname LIKE 'ReviewSlideTarget\\_%' OR proname LIKE 'ReviewComment\\_%' ORDER BY proname`);
    expect(fns.map((f) => f.proname)).toEqual(expect.arrayContaining([
      "ReviewComment_check_insert", "ReviewComment_refuse_delete", "ReviewComment_refuse_update",
      "ReviewSlideTarget_check_insert", "ReviewSlideTarget_refuse_delete", "ReviewSlideTarget_refuse_update",
    ]));
    expect(fns.filter((f) => f.prosecdef)).toEqual([]);
  }, 60_000);

  it("the throwaway roles are ordinary: not superuser, not BYPASSRLS, no login; the owner role owns the tables", async () => {
    const roles = await q<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean }>(
      `SELECT rolname, rolsuper, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname IN ($1, $2) ORDER BY rolname`, OWNER, APP);
    expect(roles).toEqual([
      { rolname: APP, rolsuper: false, rolbypassrls: false, rolcanlogin: false },
      { rolname: OWNER, rolsuper: false, rolbypassrls: false, rolcanlogin: false },
    ]);
    for (const t of TABLES) {
      const [row] = await q<{ owner: string }>(`SELECT pg_get_userbyid(relowner) AS owner FROM pg_class WHERE oid = '"${t}"'::regclass`);
      expect(row.owner, t).toBe(OWNER);
    }
  }, 60_000);

  it("the owner is not subject to RLS: it sees every row, and a valid insert succeeds", async () => {
    const before = { targets: await adminCount("ReviewSlideTarget"), comments: await adminCount("ReviewComment") };
    const seen = await as(OWNER, async (tx) => ({ submissions: await count(tx, "ContentSubmission"), targets: await count(tx, "ReviewSlideTarget"), comments: await count(tx, "ReviewComment") }));
    expect(seen).toEqual({ submissions: 1, targets: before.targets, comments: before.comments });
    expect(seen.targets).toBeGreaterThanOrEqual(3);

    await as(OWNER, async (tx) => {
      await tx.$executeRawUnsafe(...insertTarget("t-rls-target-owner", 4));
      await tx.$executeRawUnsafe(...insertComment("t-rls-comment-owner", "t-rls-target-2"));
    });
    expect(await adminCount("ReviewSlideTarget")).toBe(before.targets + 1);
    expect(await adminCount("ReviewComment")).toBe(before.comments + 1);
  }, 60_000);

  it("the owner is still held by the integrity triggers: a target of another workspace is refused (23000)", async () => {
    expect(await refusedWith(OWNER, ...insertTarget("t-rls-target-wrong", 9, "t-rls-other-ws"))).toBe("23000");
    expect(await q(`SELECT 1 FROM "ReviewSlideTarget" WHERE "id" = 't-rls-target-wrong'`)).toHaveLength(0);
  }, 60_000);

  it("a non-owner role sees no row of any of the three tables", async () => {
    const seen = await as(APP, async (tx) => ({ submissions: await count(tx, "ContentSubmission"), targets: await count(tx, "ReviewSlideTarget"), comments: await count(tx, "ReviewComment") }));
    expect(seen).toEqual({ submissions: 0, targets: 0, comments: 0 });
  }, 60_000);

  it("a non-owner role cannot insert a target or a comment (refused; the SQLSTATE is recorded)", async () => {
    const before = { targets: await adminCount("ReviewSlideTarget"), comments: await adminCount("ReviewComment") };
    const target = await refusedWith(APP, ...insertTarget("t-rls-target-app", 5));
    const comment = await refusedWith(APP, ...insertComment("t-rls-comment-app", "t-rls-target-3"));
    console.info(`[reviewRlsDb] non-owner INSERT refused with SQLSTATE: ReviewSlideTarget=${target}, ReviewComment=${comment}`);
    // 42501 = RLS / privilege refusal; 23000 = the invoker insert trigger, which cannot see the submission through RLS
    expect(target).toMatch(/^(42501|23000)$/);
    expect(comment).toMatch(/^(42501|23000)$/);
    expect(await adminCount("ReviewSlideTarget")).toBe(before.targets);
    expect(await adminCount("ReviewComment")).toBe(before.comments);
  }, 60_000);

  it("a non-owner role's UPDATE and DELETE match no row, and nothing changed", async () => {
    const before = { submissions: await adminCount("ContentSubmission"), targets: await adminCount("ReviewSlideTarget"), comments: await adminCount("ReviewComment") };
    const affected = await as(APP, async (tx) => [
      await tx.$executeRawUnsafe(`UPDATE "ContentSubmission" SET "note" = 'x' WHERE "workspaceId" = $1`, WS),
      await tx.$executeRawUnsafe(`UPDATE "ReviewSlideTarget" SET "width" = 1 WHERE "workspaceId" = $1`, WS),
      await tx.$executeRawUnsafe(`UPDATE "ReviewComment" SET "body" = 'x' WHERE "workspaceId" = $1`, WS),
      await tx.$executeRawUnsafe(`DELETE FROM "ReviewComment" WHERE "workspaceId" = $1`, WS),
      await tx.$executeRawUnsafe(`DELETE FROM "ReviewSlideTarget" WHERE "workspaceId" = $1`, WS),
      await tx.$executeRawUnsafe(`DELETE FROM "ContentSubmission" WHERE "workspaceId" = $1`, WS),
    ]);
    expect(affected).toEqual([0, 0, 0, 0, 0, 0]);
    expect({ submissions: await adminCount("ContentSubmission"), targets: await adminCount("ReviewSlideTarget"), comments: await adminCount("ReviewComment") }).toEqual(before);
    expect(await q(`SELECT 1 FROM "ReviewSlideTarget" WHERE "workspaceId" = $1 AND "width" IS NOT NULL`, WS)).toHaveLength(0);
    expect(await q(`SELECT 1 FROM "ReviewComment" WHERE "workspaceId" = $1 AND "body" = 'x'`, WS)).toHaveLength(0);
  }, 60_000);

  it("categories (20261219120000): legacy rows default to both, only the three canonical arrays are accepted, a change is refused, account deletion keeps them", async () => {
    const [legacy] = await q<{ categories: string[] }>(`SELECT "categories" FROM "ReviewComment" WHERE "id" = 't-rls-comment-1'`);
    expect(legacy.categories).toEqual(["text_data", "design"]); // inserted with no categories at all
    const withCategories = (id: string, targetId: string, categories: string) =>
      `INSERT INTO "ReviewComment" ("id","workspaceId","submissionId","targetId","authorId","body","categories") VALUES ('${id}','${WS}','${SUB}','${targetId}','${USER}','x',${categories})`;

    const valid = [["text_data"], ["design"], ["text_data", "design"]];
    await as(OWNER, async (tx) => {
      for (const [i, cats] of valid.entries()) {
        await tx.$executeRawUnsafe(...insertTarget(`t-rls-cat-${i}`, 10 + i));
        await tx.$executeRawUnsafe(withCategories(`t-rls-cat-c${i}`, `t-rls-cat-${i}`, `ARRAY[${cats.map((c) => `'${c}'`).join(",")}]::text[]`));
      }
    });
    const stored = await q<{ id: string; categories: string[] }>(`SELECT "id", "categories" FROM "ReviewComment" WHERE "id" LIKE 't-rls-cat-c%' ORDER BY "id"`);
    expect(stored.map((r) => r.categories)).toEqual(valid);

    // every other array is refused by the CHECK (empty, unknown, duplicate, too many, wrong order) and so is NULL (NOT NULL)
    await as(OWNER, (tx) => tx.$executeRawUnsafe(...insertTarget("t-rls-cat-bad", 20)));
    for (const bad of ["ARRAY[]::text[]", "ARRAY['colour']::text[]", "ARRAY['Design']::text[]", "ARRAY['design','design']::text[]", "ARRAY['design','text_data']::text[]", "ARRAY['text_data','design','design']::text[]", "ARRAY[NULL]::text[]", "NULL"]) {
      expect(await refusedWith(OWNER, withCategories("t-rls-cat-bad-c", "t-rls-cat-bad", bad)), bad).not.toBe("none");
    }
    expect(await q(`SELECT 1 FROM "ReviewComment" WHERE "id" = 't-rls-cat-bad-c'`)).toHaveLength(0);

    // a comment never changes, categories included (even to another VALID choice)
    expect(await refusedWith(OWNER, `UPDATE "ReviewComment" SET "categories" = ARRAY['design']::text[] WHERE "id" = 't-rls-cat-c0'`)).toBe("23000");
    // account deletion (accountDeletion.ts): only the author becomes 'deleted-user'; the categories stay
    await as(OWNER, (tx) => tx.$executeRawUnsafe(`UPDATE "ReviewComment" SET "authorId" = 'deleted-user' WHERE "id" = 't-rls-cat-c2'`));
    const [anon] = await q<{ authorId: string; categories: string[] }>(`SELECT "authorId", "categories" FROM "ReviewComment" WHERE "id" = 't-rls-cat-c2'`);
    expect(anon).toEqual({ authorId: "deleted-user", categories: ["text_data", "design"] });
    // ...and never together with a change of the categories
    expect(await refusedWith(OWNER, `UPDATE "ReviewComment" SET "authorId" = 'deleted-user', "categories" = ARRAY['text_data']::text[] WHERE "id" = 't-rls-cat-c1'`)).toBe("23000");
    expect((await q<{ authorId: string; categories: string[] }>(`SELECT "authorId", "categories" FROM "ReviewComment" WHERE "id" = 't-rls-cat-c1'`))[0]).toEqual({ authorId: USER, categories: ["design"] });
  }, 60_000);

  it("the admin connection still cleans up through the post's cascade (a direct delete stays refused)", async () => {
    const direct = await refusedWith(OWNER, `DELETE FROM "ReviewSlideTarget" WHERE "id" = 't-rls-target-3'`);
    expect(direct).toBe("23000"); // the owner is held by the immutability trigger too
    await db.postJob.deleteMany({ where: { id: POST } });
    expect(await adminCount("ContentSubmission")).toBe(0);
    expect(await adminCount("ReviewSlideTarget")).toBe(0);
    expect(await adminCount("ReviewComment")).toBe(0);
  }, 60_000);
});
