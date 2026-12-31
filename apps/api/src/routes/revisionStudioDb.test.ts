// Revision Studio against a REAL PostgreSQL: the link table (columns, unique keys, cascades, RLS), the hidden base and instance (never in a
// list, never reachable by id), a linked instance that cannot be submitted, the stale-state gate of GET / PUT / save, the clean-up when a
// post goes, and the comment-to-page mapping on real review targets. The fake-Prisma tests (revisionStudio.test.ts, canvas.test.ts,
// lib/revisionStudio.test.ts) cover the same rules without a database.
// Runs only when TEST_DATABASE_URL is set to a LOCAL database whose name contains "test" (otherwise every test is skipped; DATABASE_URL is
// never read), and the database must be migrated to the head (`prisma migrate deploy`). The RLS test also needs a superuser connection
// (it creates one throwaway NOLOGIN role) and is skipped for any other.
//   TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/posthive_test npx vitest run src/routes/revisionStudioDb.test.ts
import os from "node:os";
import Fastify, { type FastifyInstance } from "fastify";
import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL = process.env.TEST_DATABASE_URL;
const parsed = URL ? new globalThis.URL(URL) : null;
const ENABLED = Boolean(parsed && /test/i.test(parsed.pathname.slice(1)) && ["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname));
if (URL && !ENABLED) console.warn("revisionStudioDb.test.ts skipped: TEST_DATABASE_URL must be a local database whose name contains 'test'");
const UNUSED = "postgresql://unused:unused@127.0.0.1:1/unused";
const url = (n: number) => (ENABLED && URL ? `${URL}${URL.includes("?") ? "&" : "?"}connection_limit=${n}` : UNUSED);

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY = "ab".repeat(32);
  process.env.AUTH_PROVIDER = "local";
  process.env.JWT_ACCESS_SECRET = "cd".repeat(32);
  process.env.JWT_REFRESH_SECRET = "ef".repeat(32);
  process.env.REDIS_URL = "redis://127.0.0.1:1"; // never connected
  process.env.DATABASE_URL = "postgresql://unused:unused@127.0.0.1:1/unused"; // the app's own client below is built from TEST_DATABASE_URL
  process.env.DOTENV_CONFIG_PATH = "does-not-exist.env"; // no .env is read
  process.env.AI_GENERATION_ENABLED = "false";
});

vi.mock("../lib/prisma.js", async () => {
  const { PrismaClient: Client } = await import("@prisma/client");
  const u = process.env.TEST_DATABASE_URL;
  const local = u && /test/i.test(new globalThis.URL(u).pathname.slice(1)) && ["127.0.0.1", "localhost", "::1", "[::1]"].includes(new globalThis.URL(u).hostname);
  return { prisma: new Client({ datasourceUrl: local && u ? `${u}${u.includes("?") ? "&" : "?"}connection_limit=5` : "postgresql://unused:unused@127.0.0.1:1/unused" }) };
});
// only the sign-in is replaced (the test names the person in headers); roles, access and team mode are the real ones
vi.mock("../lib/auth/withAuth.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  withAuth: async (req: { headers: Record<string, string | undefined>; user?: unknown; workspaceId?: string | null }, reply: { status: (n: number) => { send: (b: unknown) => unknown } }) => {
    const id = req.headers["x-test-user"];
    if (!id) return reply.status(401).send({ error: "no user" });
    req.user = { id, email: `${id}@test.example`, name: id };
    req.workspaceId = req.headers["x-workspace-id"] ?? null;
  },
}));

import { prisma as appDb } from "../lib/prisma.js";
import { canvasRoutes } from "./canvas.js";
import { revisionStudioRoutes } from "./revisionStudio.js";
import { BLANK_DOCUMENT, buildManifest } from "../lib/canvas.js";
import { LocalDiskStorage } from "../lib/storage.js";
import { deleteRevisionStudioForPosts, mediaHash, removeRevisionStudio, slideByTarget } from "../lib/revisionStudio.js";

const db = new PrismaClient({ datasourceUrl: url(4) }); // the test's own connection: fixtures and probes
const q = <T>(sql: string, ...args: unknown[]) => db.$queryRawUnsafe<T[]>(sql, ...args);
const J = (v: unknown) => v as never;

const P = `rsdb-${Math.random().toString(36).slice(2, 8)}-`;
const WS = `${P}ws`;
const MARKETING = `${P}marketing`;
const OTHER = `${P}other`; // another Marketing person
const DESIGNER = `${P}designer`;
const ADMIN = `${P}admin`;
const ROLE = "t_rsdb_app";
const A = "/uploads/rsdb-a.png";
const B = "/uploads/rsdb-b.png";
const NEW = "/uploads/rsdb-new.png";
const STALE = "REVISION_STUDIO_STALE";

const NONE = { schemaVersion: 1, fields: [] };
const content = (mediaUrls: string[]) => JSON.stringify({ title: "T", text: "Caption", mediaUrls });

let app: FastifyInstance;
let seq = 0;

/** One sent-back direct upload with its hidden Revision Studio rows, built the way the open route builds them (ids are unique per call). */
async function fixture() {
  const n = `${P}f${++seq}`;
  const ids = { post: `${n}-post`, sub: `${n}-sub`, t1: `${n}-t1`, t2: `${n}-t2`, base: `${n}-base`, rev: `${n}-rev`, inst: `${n}-inst`, link: `${n}-link` };
  await db.postJob.create({ data: { id: ids.post, userId: MARKETING, workspaceId: WS, status: "draft", approvalStatus: "rejected", designSource: "direct_upload", content: content([A, B]) } });
  await db.contentSubmission.create({
    data: {
      id: ids.sub, workspaceId: WS, postJobId: ids.post, number: 1, content: J({ title: "T" }), targets: J([]), artifacts: J([]), status: "pending", submittedByUserId: MARKETING,
      reviewTargets: { create: [{ id: ids.t1, workspaceId: WS, postJobId: ids.post, position: 1, kind: "image", mediaUrl: A }, { id: ids.t2, workspaceId: WS, postJobId: ids.post, position: 2, kind: "image", mediaUrl: B }] },
    },
  });
  await sendBack(ids.sub, ["design"]);
  await db.design.create({ data: { id: ids.base, workspaceId: WS, kind: "template", name: "Revision pages", document: J(BLANK_DOCUMENT), createdByUserId: MARKETING } });
  await db.designRevision.create({ data: { id: ids.rev, designId: ids.base, number: 1, designVersion: 1, document: J(BLANK_DOCUMENT), manifest: J(buildManifest(BLANK_DOCUMENT).manifest), createdByUserId: MARKETING } });
  await db.design.create({ data: { id: ids.inst, workspaceId: WS, kind: "instance", name: "Revision pages", baseRevisionId: ids.rev, overrides: J(NONE), version: 1, createdByUserId: MARKETING } });
  await db.revisionStudioLink.create({
    data: {
      id: ids.link, workspaceId: WS, postJobId: ids.post, submissionId: ids.sub, instanceId: ids.inst, baseDesignId: ids.base, createdByUserId: MARKETING,
      baseMediaHash: mediaHash([A, B]), mediaUrls: J([A, B]), slideByTargetId: J({ [ids.t1]: "slide-1", [ids.t2]: "slide-2" }),
    },
  });
  return ids;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** The admin's decision on a pending submission: the one update the database allows (the feedback is written once, with the status). */
const sendBack = (submissionId: string, revisionCategories: string[]) =>
  db.contentSubmission.update({ where: { id: submissionId }, data: { status: "changes_requested", reviewedByUserId: ADMIN, reviewedAt: new Date(), note: "Please fix", revisionCategories } });

const call = (method: "GET" | "PUT" | "POST" | "DELETE", urlPath: string, user: string, payload?: object) =>
  app.inject({ method, url: urlPath, headers: { "x-test-user": user, "x-workspace-id": WS }, ...(payload ? { payload } : {}) });
const codeOf = (res: { json: () => unknown }) => (res.json() as { code?: string }).code;
const refused = (res: { statusCode: number; json: () => unknown }) => [res.statusCode, codeOf(res)];
const getInstance = (f: Fixture, user = MARKETING) => call("GET", `/canvas/instances/${f.inst}`, user);
const putInstance = (f: Fixture, user = MARKETING) => call("PUT", `/canvas/instances/${f.inst}`, user, { version: 1, overrides: [] });
const saveStudio = (f: Fixture, mediaUrls = [NEW]) => call("POST", `/jobs/${f.post}/revision-studio/save`, MARKETING, { instanceId: f.inst, mediaUrls });
const exists = async (table: string, id: string) => (await q(`SELECT 1 FROM "${table}" WHERE "id" = $1`, id)).length > 0;
const idsOf = (res: { json: () => unknown }, key: string) => ((res.json() as Record<string, Array<{ id: string }>>)[key] ?? []).map((x) => x.id);

describe.skipIf(!ENABLED)("Revision Studio on a real PostgreSQL", () => {
  beforeAll(async () => {
    for (const [id, name] of [[MARKETING, "Marketing"], [OTHER, "Other"], [DESIGNER, "Designer"], [ADMIN, "Admin"]] as const) await db.user.create({ data: { id, email: `${id}@test.example`, name } });
    await db.workspace.create({ data: { id: WS, name: "Revision Studio test" } });
    for (const [userId, role] of [[MARKETING, "member"], [OTHER, "member"], [DESIGNER, "designer"], [ADMIN, "admin"]] as const) await db.workspaceMember.create({ data: { workspaceId: WS, userId, role } });
    app = Fastify();
    const storage = new LocalDiskStorage(os.tmpdir()); // the Studio needs local storage; nothing here reads or writes a file
    await app.register(canvasRoutes, { storage, gate: false } as never);
    await app.register(revisionStudioRoutes, { storage } as never);
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    try {
      await app?.close();
      await db.$executeRawUnsafe(`DROP OWNED BY "${ROLE}"`).catch(() => {});
      await db.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => {});
      // the workspace's cascade removes the posts, submissions, designs and links (the database is disposable anyway)
      await db.workspace.deleteMany({ where: { id: WS } });
      await db.user.deleteMany({ where: { id: { in: [MARKETING, OTHER, DESIGNER, ADMIN] } } });
    } catch (e) {
      console.warn("cleanup:", (e as Error).message);
    } finally {
      await db.$disconnect();
      await appDb.$disconnect();
    }
  });

  describe("the link table", () => {
    it("has its columns, the two unique keys and the lookup indexes", async () => {
      const cols = (await q<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'RevisionStudioLink'`)).map((c) => c.column_name);
      expect(cols.sort()).toEqual(["baseDesignId", "baseMediaHash", "createdAt", "createdByUserId", "id", "instanceId", "mediaUrls", "postJobId", "slideByTargetId", "submissionId", "updatedAt", "workspaceId"]);
      const idx = await q<{ indexname: string; indexdef: string }>(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'RevisionStudioLink'`);
      const unique = idx.filter((i) => /UNIQUE/.test(i.indexdef)).map((i) => i.indexdef);
      expect(unique.some((d) => /\("instanceId"\)/.test(d))).toBe(true);
      expect(unique.some((d) => /\("postJobId", "submissionId", "createdByUserId", "baseMediaHash"\)/.test(d))).toBe(true);
      for (const col of ["baseDesignId", "submissionId"]) expect(idx.some((i) => i.indexdef.includes(`("${col}")`))).toBe(true);
      expect(idx.some((i) => i.indexdef.includes(`("workspaceId", "postJobId")`))).toBe(true);
    });

    it("refuses a second link for one instance, and a second one for the same post, submission, person and pictures", async () => {
      const f = await fixture();
      const second = (over: Record<string, unknown>) =>
        db.revisionStudioLink.create({ data: { workspaceId: WS, postJobId: f.post, submissionId: f.sub, instanceId: f.inst, baseDesignId: f.base, createdByUserId: MARKETING, baseMediaHash: mediaHash([A, B]), mediaUrls: J([A, B]), slideByTargetId: J({}), ...over } });
      await expect(second({})).rejects.toMatchObject({ code: "P2002" }); // same instance
      const other = await db.design.create({ data: { workspaceId: WS, kind: "instance", name: "x", baseRevisionId: f.rev, overrides: J(NONE), version: 1, createdByUserId: MARKETING } });
      await expect(second({ instanceId: other.id })).rejects.toMatchObject({ code: "P2002" }); // same (post, submission, person, hash)
      await expect(second({ instanceId: other.id, baseMediaHash: mediaHash([B]) })).resolves.toBeTruthy(); // other pictures: allowed
    });

    it("cascades: the post takes its links, an instance takes its link (the base stays)", async () => {
      const [a, b] = [await fixture(), await fixture()];
      await db.postJob.delete({ where: { id: a.post } });
      expect(await exists("RevisionStudioLink", a.link)).toBe(false);
      await db.design.delete({ where: { id: b.inst } });
      expect(await exists("RevisionStudioLink", b.link)).toBe(false);
      expect(await exists("Design", b.base)).toBe(true); // only the link goes
      const fks = await q<{ conname: string; confdeltype: string }>(`SELECT conname, confdeltype FROM pg_constraint WHERE conrelid = '"RevisionStudioLink"'::regclass AND contype = 'f'`);
      expect(fks).toHaveLength(5);
      expect(fks.every((k) => k.confdeltype === "c")).toBe(true); // ON DELETE CASCADE
    });

    it("has row level security on, with no policy, and a role that is not the owner sees and writes nothing", async () => {
      const [rls] = await q<{ relrowsecurity: boolean }>(`SELECT relrowsecurity FROM pg_class WHERE oid = '"RevisionStudioLink"'::regclass`);
      expect(rls.relrowsecurity).toBe(true);
      expect(await q(`SELECT 1 FROM pg_policies WHERE tablename = 'RevisionStudioLink'`)).toHaveLength(0);

      const [me] = await q<{ rolsuper: boolean }>(`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`);
      if (!me.rolsuper) return console.warn("RLS role check skipped: TEST_DATABASE_URL is not a superuser connection");
      const f = await fixture();
      await db.$executeRawUnsafe(`DROP OWNED BY "${ROLE}"`).catch(() => {});
      await db.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`);
      await db.$executeRawUnsafe(`CREATE ROLE "${ROLE}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      await db.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${ROLE}"`);
      await db.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "RevisionStudioLink" TO "${ROLE}"`);
      const as = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => db.$transaction(async (tx) => { await tx.$executeRawUnsafe(`SET LOCAL ROLE "${ROLE}"`); return fn(tx); });
      expect(Number((await as((tx) => tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "RevisionStudioLink" WHERE "id" = $1`, f.link)))[0].n)).toBe(0);
      expect(await as((tx) => tx.$executeRawUnsafe(`UPDATE "RevisionStudioLink" SET "baseMediaHash" = 'x' WHERE "id" = $1`, f.link))).toBe(0);
      expect(await as((tx) => tx.$executeRawUnsafe(`DELETE FROM "RevisionStudioLink" WHERE "id" = $1`, f.link))).toBe(0);
      await expect(as((tx) => tx.$executeRawUnsafe(`INSERT INTO "RevisionStudioLink" ("id","workspaceId","postJobId","submissionId","instanceId","baseDesignId","createdByUserId","baseMediaHash","mediaUrls","slideByTargetId","updatedAt") VALUES ('x',$1,$2,$3,'x','x','x','x','[]','{}',now())`, WS, f.post, f.sub))).rejects.toThrow();
      expect(await exists("RevisionStudioLink", f.link)).toBe(true); // the owner's connection still sees it untouched
    });
  });

  describe("hidden designs", () => {
    it("the hidden base is in no designer list and has no read or delete by id; the hidden instance is in no list of its owner", async () => {
      const f = await fixture();
      expect(idsOf(await call("GET", "/canvas/designs", DESIGNER), "designs")).not.toContain(f.base);
      expect(refused(await call("GET", `/canvas/designs/${f.base}`, DESIGNER))[0]).toBe(404);
      expect(refused(await call("DELETE", `/canvas/designs/${f.base}`, DESIGNER))[0]).toBe(404);
      expect(await exists("Design", f.base)).toBe(true);
      expect(idsOf(await call("GET", "/canvas/instances", MARKETING), "instances")).not.toContain(f.inst);
      expect(idsOf(await call("GET", "/canvas/instances?archived=1", MARKETING), "instances")).not.toContain(f.inst);
    });

    it("the owner reads the instance by id with its link and the saved flag; another person gets a 404; a linked instance cannot be deleted from Canvas", async () => {
      const f = await fixture();
      const mine = await getInstance(f);
      expect(mine.statusCode).toBe(200);
      const { revisionStudio } = (mine.json() as { instance: { revisionStudio: Record<string, unknown> } }).instance;
      expect(revisionStudio).toMatchObject({ postJobId: f.post, submissionId: f.sub, saved: true });
      expect(revisionStudio).not.toHaveProperty("createdByUserId");
      await db.$executeRawUnsafe(`UPDATE "Design" SET "updatedAt" = now() + interval '1 minute' WHERE "id" = $1`, f.inst);
      expect(((await getInstance(f)).json() as { instance: { revisionStudio: { saved: boolean } } }).instance.revisionStudio.saved).toBe(false); // edited after the post's pictures were saved
      expect((await getInstance(f, OTHER)).statusCode).toBe(404);
      expect((await call("DELETE", `/canvas/instances/${f.inst}`, MARKETING)).statusCode).toBe(404);
      expect(await exists("Design", f.inst)).toBe(true);
    });

    it("a linked instance cannot be submitted to the design review, and has no submission history", async () => {
      const f = await fixture();
      expect((await call("POST", `/canvas/instances/${f.inst}/submit`, MARKETING, { version: 1 })).statusCode).toBe(404);
      expect((await call("GET", `/canvas/instances/${f.inst}/submissions`, MARKETING)).statusCode).toBe(404);
      expect((await call("GET", `/canvas/instances/${f.inst}/submissions/1`, MARKETING)).statusCode).toBe(404);
      expect(await q(`SELECT 1 FROM "DesignSubmission" WHERE "instanceId" = $1`, f.inst)).toHaveLength(0);
      expect(await q(`SELECT 1 FROM "DesignReviewRequest" WHERE "workspaceId" = $1`, WS)).toHaveLength(0);
      const queue = await call("GET", "/canvas/reviews", DESIGNER);
      expect(JSON.stringify(queue.json())).not.toContain(f.inst);
    });
  });

  describe("stale state (GET, PUT and the Studio save)", () => {
    it("a link that still matches the post: GET and PUT work", async () => {
      const f = await fixture();
      expect((await getInstance(f)).statusCode).toBe(200);
      expect((await putInstance(f)).statusCode).toBe(200);
    });

    it("the post's pictures changed outside the Studio", async () => {
      const f = await fixture();
      await db.postJob.update({ where: { id: f.post }, data: { content: content([B, A]) } });
      expect(refused(await getInstance(f))).toEqual([409, STALE]);
      expect(refused(await putInstance(f))).toEqual([409, STALE]);
      expect(refused(await saveStudio(f))).toEqual([409, STALE]);
      expect(JSON.parse((await db.postJob.findUniqueOrThrow({ where: { id: f.post } })).content).mediaUrls).toEqual([B, A]);
    });

    it("a newer sent-back submission (stale), and one that asked for text only", async () => {
      const f = await fixture();
      await db.contentSubmission.create({ data: { id: `${f.sub}-2`, workspaceId: WS, postJobId: f.post, number: 2, content: J({ title: "T" }), targets: J([]), artifacts: J([]), status: "pending", submittedByUserId: MARKETING } });
      await sendBack(`${f.sub}-2`, ["design"]);
      expect(refused(await getInstance(f))).toEqual([409, STALE]);
      expect(refused(await putInstance(f))).toEqual([409, STALE]);
      expect(refused(await saveStudio(f))).toEqual([409, STALE]);

      const g = await fixture();
      await db.contentSubmission.create({ data: { id: `${g.sub}-2`, workspaceId: WS, postJobId: g.post, number: 2, content: J({ title: "T" }), targets: J([]), artifacts: J([]), status: "pending", submittedByUserId: MARKETING } });
      await sendBack(`${g.sub}-2`, ["text_data"]);
      expect(refused(await getInstance(g))[1]).toBe("NOT_DESIGN_REVISION");
      expect(refused(await putInstance(g))[1]).toBe("NOT_DESIGN_REVISION");
    });

    it("an archived instance cannot be written or saved to", async () => {
      const f = await fixture();
      await db.design.update({ where: { id: f.inst }, data: { archivedAt: new Date() } });
      expect(refused(await putInstance(f))).toEqual([404, "DESIGN_ARCHIVED"]);
      expect(refused(await saveStudio(f))[0]).toBe(404);
    });

    it("a post that is in review is read-only for the Studio", async () => {
      const f = await fixture();
      await db.postJob.update({ where: { id: f.post }, data: { approvalStatus: "pending" } });
      expect(refused(await putInstance(f))).toEqual([403, "IN_REVIEW"]);
      expect(refused(await saveStudio(f))).toEqual([403, "IN_REVIEW"]);
    });

    it("another workspace or person cannot use the link", async () => {
      const f = await fixture();
      expect((await call("POST", `/jobs/${f.post}/revision-studio/save`, OTHER, { instanceId: f.inst, mediaUrls: [NEW] })).statusCode).toBe(404);
      expect((await putInstance(f, OTHER)).statusCode).toBe(404);
    });
  });

  describe("clean-up when the post goes", () => {
    it("removes the hidden base, instance and link, and leaves nothing in the lists", async () => {
      const f = await fixture();
      const keptOther = await fixture(); // another post's pages stay
      expect([...(await deleteRevisionStudioForPosts(appDb, [f.post]))]).toEqual([]);
      for (const [table, id] of [["Design", f.inst], ["Design", f.base], ["RevisionStudioLink", f.link], ["DesignRevision", f.rev]] as const) expect(await exists(table, id)).toBe(false);
      expect(await exists("RevisionStudioLink", keptOther.link)).toBe(true);
      expect(idsOf(await call("GET", "/canvas/designs", DESIGNER), "designs")).not.toContain(f.base);
      await db.postJob.delete({ where: { id: f.post } });
    });

    it("a Canvas submission that pins the instance archives it (base and link stay hidden) and reports the post", async () => {
      const f = await fixture();
      await db.designSubmission.create({ data: { workspaceId: WS, instanceId: f.inst, number: 1, instanceVersion: 1, name: "Legacy", baseRevisionId: f.rev, overrides: J(NONE), document: J(BLANK_DOCUMENT), submittedByUserId: MARKETING } });
      expect([...(await deleteRevisionStudioForPosts(appDb, [f.post]))]).toEqual([f.post]);
      expect((await db.design.findUniqueOrThrow({ where: { id: f.inst } })).archivedAt).not.toBeNull();
      expect(await exists("Design", f.base)).toBe(true);
      expect(idsOf(await call("GET", "/canvas/designs", DESIGNER), "designs")).not.toContain(f.base);
      expect(idsOf(await call("GET", "/canvas/instances?archived=1", MARKETING), "instances")).not.toContain(f.inst);
    });

    it("pages for a person's own account deletion: matched by creator, in one call", async () => {
      const f = await fixture();
      await appDb.$transaction(async (tx) => {
        await removeRevisionStudio(tx, { createdByUserId: MARKETING, postJobId: f.post });
      });
      expect(await exists("Design", f.base)).toBe(false);
      expect(await exists("Design", f.inst)).toBe(false);
    });
  });

  describe("comment mapping", () => {
    it("maps a review target to a page only when it holds the same picture at that position (real targets)", async () => {
      const f = await fixture();
      const targets = await db.reviewSlideTarget.findMany({ where: { submissionId: f.sub, workspaceId: WS }, orderBy: { position: "asc" }, select: { id: true, mediaUrl: true } });
      const slides = ["slide-1", "slide-2"];
      expect(slideByTarget(targets, slides, [A, B])).toEqual({ [f.t1]: "slide-1", [f.t2]: "slide-2" });
      expect(slideByTarget(targets, slides, [A, NEW])).toEqual({ [f.t1]: "slide-1" }); // replaced
      expect(slideByTarget(targets, slides, [B, A])).toEqual({}); // reordered
      const link = await db.revisionStudioLink.findUniqueOrThrow({ where: { id: f.link } });
      expect(link.slideByTargetId).toEqual({ [f.t1]: "slide-1", [f.t2]: "slide-2" });
    });

    it("a pinned submission comment exists once, and an old link maps none of a newer submission's targets", async () => {
      const f = await fixture();
      await db.reviewComment.create({ data: { workspaceId: WS, submissionId: f.sub, targetId: f.t1, authorId: ADMIN, body: "Move the logo" } });
      expect(await db.reviewComment.count({ where: { submissionId: f.sub, targetId: f.t1, body: "Move the logo" } })).toBe(1);

      await db.contentSubmission.create({
        data: {
          id: `${f.sub}-2`, workspaceId: WS, postJobId: f.post, number: 2, content: J({ title: "T" }), targets: J([]), artifacts: J([]), status: "pending", submittedByUserId: MARKETING,
          reviewTargets: { create: [{ id: `${f.t1}-n`, workspaceId: WS, postJobId: f.post, position: 1, kind: "image", mediaUrl: A }] },
        },
      });
      const link = await db.revisionStudioLink.findUniqueOrThrow({ where: { id: f.link } });
      const newer = await db.reviewSlideTarget.findMany({ where: { submissionId: `${f.sub}-2` }, select: { id: true } });
      expect(newer.map((t) => t.id)).toEqual([`${f.t1}-n`]);
      expect(Object.keys(link.slideByTargetId as object).filter((k) => newer.some((t) => t.id === k))).toEqual([]);
    });
  });
});
