// PUT /canvas/instances/:id with `copyApply` (Generate Design, Keep) against a REAL PostgreSQL: the post's row lock, the transaction of the
// design write and the version guard, with real concurrency. The fake-Prisma test (canvasCopyApply.test.ts) only simulates the lock.
// Runs only when TEST_DATABASE_URL is set, and only against a LOCAL database whose name contains "test" (never production); the database
// must be migrated to the head (`prisma migrate deploy`) and the URL must be an admin connection (a throwaway trigger is created).
//   TEST_DATABASE_URL=postgresql://user:pw@127.0.0.1:55432/posthive_test npx vitest run src/routes/canvasCopyApplyDb.test.ts
//
// Every race is built, not hoped for: a test holds a row lock in its own transaction, starts the Keep, WAITS until pg_stat_activity /
// pg_blocking_pids show the Keep's backend blocked on that lock (the evidence is printed), and only then lets the holder go.
import Fastify, { type FastifyInstance } from "fastify";
import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const URL = process.env.TEST_DATABASE_URL;
const parsed = URL ? new globalThis.URL(URL) : null;
if (parsed && (!/test/i.test(parsed.pathname.slice(1)) || !["127.0.0.1", "localhost", "::1"].includes(parsed.hostname))) {
  throw new Error("TEST_DATABASE_URL must be a local database whose name contains 'test'");
}
const UNUSED = "postgresql://unused:unused@127.0.0.1:1/unused";
const pooled = (n: number) => (URL ? `${URL}${URL.includes("?") ? "&" : "?"}connection_limit=${n}` : UNUSED);

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY = "ab".repeat(32);
  process.env.AUTH_PROVIDER = "local";
  process.env.JWT_ACCESS_SECRET = "cd".repeat(32);
  process.env.JWT_REFRESH_SECRET = "ef".repeat(32);
  process.env.REDIS_URL = "redis://127.0.0.1:1"; // never connected
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://unused:unused@127.0.0.1:1/unused";
  process.env.DOTENV_CONFIG_PATH = "does-not-exist.env"; // no .env is read
  process.env.AI_GENERATION_ENABLED = "false";
});

vi.mock("../lib/prisma.js", async () => {
  const { PrismaClient: Client } = await import("@prisma/client");
  const u = process.env.TEST_DATABASE_URL;
  return { prisma: new Client({ datasourceUrl: u ? `${u}${u.includes("?") ? "&" : "?"}connection_limit=10` : "postgresql://unused:unused@127.0.0.1:1/unused" }) };
});
// only the sign-in is replaced (the test names the person in a header); role, access and team-mode checks are the real ones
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
import { addNode, createDocument, createText, updateNode, type NodePatch } from "../../../canvas/src/document";
import { buildManifest, canvasDocument } from "../lib/canvas.js";
import { copywritingVersion, type PostCopywriting } from "../lib/copywriting.js";

const lockDb = new PrismaClient({ datasourceUrl: pooled(8) }); // the test's own connections: holders, probes
const q = <T>(sql: string, ...args: unknown[]) => lockDb.$queryRawUnsafe<T[]>(sql, ...args);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const J = (v: unknown) => v as never;

const P = `cpdb-${Math.random().toString(36).slice(2, 8)}-`;
const USER = `${P}user`;
const WS = `${P}ws`;
const TEMPLATE = `${P}template`;
const REVISION = `${P}rev`;
const INST = `${P}inst`;
const POST = `${P}post`;

const copy = (headline: string): PostCopywriting => ({ version: 1, slides: [{ headline, body: "", description: "" }] });
const OLD = copy("Hello");
const NEWER = copy("Edited meanwhile");
const content = (c: PostCopywriting) => JSON.stringify({ canvasInstanceId: INST, format: "single", copywriting: c });

const PAGE = (() => {
  let doc = createDocument();
  for (const l of [{ id: "h", binding: "field_headline", max: 30 }, { id: "b", binding: "field_body", max: undefined }]) {
    doc = addNode(doc, { ...createText(doc), id: l.id, name: `Layer ${l.id}`, permission: "text", text: `orig-${l.id}` });
    doc = updateNode(doc, l.id, { marketingBinding: l.binding, maxChars: l.max } as NodePatch);
  }
  return canvasDocument.parse(JSON.parse(JSON.stringify(doc)));
})();
const NONE = { schemaVersion: 2, format: "single", slides: 1, fields: [[]] };
const TARGETS = [{ slide: 1, nodeId: "h", fromText: "orig-h", toText: "Hello" }, { slide: 1, nodeId: "b", fromText: "orig-b", toText: "" }];
const APPLIED = { schemaVersion: 1, fields: [{ nodeId: "h", text: "Hello" }, { nodeId: "b", text: "" }] };
const TYPED = { schemaVersion: 1, fields: [{ nodeId: "h", text: "Typed elsewhere" }] };

let app: FastifyInstance;
const keep = (version = 1, copywritingVersionOf: PostCopywriting = OLD) =>
  Promise.resolve(
    app.inject({
      method: "PUT",
      url: `/canvas/instances/${INST}`,
      headers: { "x-test-user": USER, "x-workspace-id": WS },
      payload: { version, overrides: NONE, copyApply: { postId: POST, copywritingVersion: copywritingVersion(copywritingVersionOf), targets: TARGETS } },
    }),
  );
const code = (res: { json: () => unknown }) => (res.json() as { code?: string }).code;
const design = async () => (await q<{ version: number; overrides: unknown }>(`SELECT "version", "overrides" FROM "Design" WHERE "id" = $1`, INST))[0];
const postContent = async () => (await q<{ content: string }>(`SELECT "content" FROM "PostJob" WHERE "id" = $1`, POST))[0].content;

type Tx = Prisma.TransactionClient;
/** Runs `work` in a transaction on its own connection and keeps it OPEN (locks held) until `release()`. */
function hold(work: (tx: Tx) => Promise<void>) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let ready!: (pid: number) => void;
  let failed!: (e: unknown) => void;
  const pid = new Promise<number>((res, rej) => ((ready = res), (failed = rej)));
  const done = lockDb.$transaction(
    async (tx) => {
      try {
        const [{ pid: backend }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await work(tx);
        ready(backend);
      } catch (e) {
        failed(e);
        throw e;
      }
      await gate;
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
  return { pid, release, done };
}

interface Waiter { pid: number; wait_event_type: string; wait_event: string; state: string; query: string; blockers: number[]; locks: Array<{ locktype: string; mode: string; granted: boolean }> }
/** Polls pg_stat_activity until a backend is waiting on a lock held by `blockerPid` and its statement matches; returns what was seen. */
async function waitBlocked(blockerPid: number, statement: RegExp, label: string): Promise<Waiter> {
  const until = Date.now() + 15_000;
  let seen: Waiter[] = [];
  while (Date.now() < until) {
    seen = await q<Waiter>(
      `SELECT a.pid, a.wait_event_type, a.wait_event, a.state, left(regexp_replace(a.query, '\\s+', ' ', 'g'), 150) AS query, pg_blocking_pids(a.pid) AS blockers
         FROM pg_stat_activity a WHERE a.datname = current_database() AND a.wait_event_type = 'Lock' AND $1::int = ANY(pg_blocking_pids(a.pid))`,
      blockerPid,
    );
    const hit = seen.find((w) => statement.test(w.query));
    if (hit) {
      hit.locks = await q(`SELECT locktype, mode, granted FROM pg_locks WHERE pid = $1::int AND NOT granted`, hit.pid);
      console.log(`EVIDENCE ${label}: backend ${hit.pid} state=${hit.state} wait_event_type=${hit.wait_event_type} wait_event=${hit.wait_event} blocked_by=${JSON.stringify(hit.blockers)} ungranted_locks=${JSON.stringify(hit.locks)} query="${hit.query}"`);
      return hit;
    }
    await sleep(25);
  }
  throw new Error(`${label}: no backend was seen waiting on a lock of ${blockerPid}; saw ${JSON.stringify(seen)}`);
}
const postRowLocked = async () => (await q(`SELECT "id" FROM "PostJob" WHERE "id" = $1 FOR UPDATE SKIP LOCKED`, POST)).length === 0;

describe.skipIf(!URL)("PUT /canvas/instances/:id copyApply on a real PostgreSQL", () => {
  beforeAll(async () => {
    await lockDb.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Marketing" } });
    await lockDb.workspace.create({ data: { id: WS, name: "CopyApply test" } });
    await lockDb.workspaceMember.create({ data: { workspaceId: WS, userId: USER, role: "member" } });
    await lockDb.design.create({ data: { id: TEMPLATE, workspaceId: WS, kind: "template", name: "Template", document: J(PAGE), createdByUserId: USER } });
    await lockDb.designRevision.create({ data: { id: REVISION, designId: TEMPLATE, number: 1, designVersion: 1, document: J(PAGE), manifest: J(buildManifest(PAGE).manifest), createdByUserId: USER } });
    await lockDb.design.create({ data: { id: INST, workspaceId: WS, kind: "instance", name: "Mine", baseRevisionId: REVISION, overrides: J(NONE), version: 1, createdByUserId: USER } });
    await lockDb.postJob.create({ data: { id: POST, userId: USER, workspaceId: WS, status: "draft", content: content(OLD) } });
    app = Fastify();
    await app.register(canvasRoutes, { storage: {}, gate: false } as never);
    await app.ready();
  });

  afterAll(async () => {
    try {
      await app?.close();
      await lockDb.$executeRawUnsafe(`DROP TRIGGER IF EXISTS cpdb_fail_trg ON "Design"`);
      await lockDb.$executeRawUnsafe(`DROP FUNCTION IF EXISTS cpdb_fail()`);
      // best effort: the revision's immutability triggers may refuse the cascade, and the database is disposable anyway
      await lockDb.postJob.deleteMany({ where: { workspaceId: WS } });
      await lockDb.design.deleteMany({ where: { id: INST } });
      await lockDb.workspace.deleteMany({ where: { id: WS } });
      await lockDb.user.deleteMany({ where: { id: USER } });
    } catch (e) {
      console.warn("cleanup:", (e as Error).message);
    } finally {
      await lockDb.$disconnect();
      await appDb.$disconnect();
    }
  });

  beforeEach(async () => {
    await lockDb.design.update({ where: { id: INST }, data: { version: 1, overrides: J(NONE) } });
    await lockDb.postJob.update({ where: { id: POST }, data: { content: content(OLD) } });
  });
  afterEach(async () => {
    // nothing may be left open by a test: no idle-in-transaction backend and no row still locked
    const open = await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'`);
    expect(open[0].n).toBe(0);
    expect(await postRowLocked()).toBe(false);
  });

  it("1. a Copywriting save that commits first: the waiting Keep reads the new text and answers 422 COPYWRITING_CHANGED, writing nothing", async () => {
    const saving = hold(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PostJob" WHERE "id" = ${POST} FOR UPDATE`;
      await tx.$executeRaw`UPDATE "PostJob" SET "content" = ${content(NEWER)} WHERE "id" = ${POST}`;
    });
    const savingPid = await saving.pid;
    const pending = keep(); // made from the OLD Copywriting
    const waiter = await waitBlocked(savingPid, /"PostJob".*FOR UPDATE/, "1 Keep waits for the Copywriting save");
    expect([waiter.wait_event_type, waiter.blockers]).toEqual(["Lock", [savingPid]]);
    expect(waiter.locks.some((l) => !l.granted)).toBe(true);
    expect(await design()).toEqual({ version: 1, overrides: NONE }); // not answered, nothing written while it waits

    saving.release();
    await saving.done;
    const res = await pending;
    expect([res.statusCode, code(res)]).toEqual([422, "COPYWRITING_CHANGED"]);
    expect(await design()).toEqual({ version: 1, overrides: NONE });
    expect(JSON.parse(await postContent()).copywriting).toEqual(NEWER); // the save is the one that stands
  });

  it("2. a Keep that locked the post first: a Copywriting save waits for its commit; the Keep validated the old text and writes it", async () => {
    // a control transaction holds the DESIGN row, so the Keep (post lock first, design write last) stops with the post lock in hand
    const control = hold(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Design" WHERE "id" = ${INST} FOR UPDATE`;
    });
    const controlPid = await control.pid;
    const pending = keep();
    const keepWait = await waitBlocked(controlPid, /UPDATE .*"Design"/, "2 Keep (holding the post lock) waits on the design row");
    expect(await postRowLocked()).toBe(true); // the Keep's transaction holds the post row (SKIP LOCKED finds nothing)

    let updated = false;
    const saving = lockDb
      .$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE "PostJob" SET "content" = ${content(NEWER)} WHERE "id" = ${POST}`;
      })
      .then(() => (updated = true));
    const saveWait = await waitBlocked(keepWait.pid, /UPDATE .*"PostJob"/, "2 Copywriting save waits on the Keep's post lock");
    expect([saveWait.wait_event_type, saveWait.blockers]).toEqual(["Lock", [keepWait.pid]]);
    expect(updated).toBe(false);
    expect(JSON.parse(await postContent()).copywriting).toEqual(OLD);

    control.release();
    await control.done;
    const res = await pending;
    expect([res.statusCode, res.json()]).toEqual([200, { version: 2 }]); // no deadlock, no timeout
    await saving;
    expect(updated).toBe(true);
    expect(await design()).toEqual({ version: 2, overrides: APPLIED });
    expect(JSON.parse(await postContent()).copywriting).toEqual(NEWER); // the save went through AFTER the Keep committed
  });

  it("3. a design save that commits while the Keep waits: 409 VERSION_CONFLICT, the other save is kept and not overwritten", async () => {
    const other = hold(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PostJob" WHERE "id" = ${POST} FOR UPDATE`;
      await tx.$executeRaw`UPDATE "Design" SET "version" = 2, "overrides" = ${JSON.stringify(TYPED)}::jsonb WHERE "id" = ${INST}`;
    });
    const otherPid = await other.pid;
    const pending = keep(1);
    await waitBlocked(otherPid, /"PostJob".*FOR UPDATE/, "3 Keep waits while another save holds the post and the design");
    other.release();
    await other.done;
    const res = await pending;
    expect([res.statusCode, code(res)]).toEqual([409, "VERSION_CONFLICT"]);
    expect(await design()).toEqual({ version: 2, overrides: TYPED });
  });

  it("4. a database failure during the design update rolls the whole Keep back and frees the post lock", async () => {
    await lockDb.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION cpdb_fail() RETURNS trigger AS $$ BEGIN IF NEW."id" = '${INST}' AND NEW."version" > OLD."version" THEN RAISE EXCEPTION 'cpdb forced failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await lockDb.$executeRawUnsafe(`CREATE TRIGGER cpdb_fail_trg BEFORE UPDATE ON "Design" FOR EACH ROW EXECUTE FUNCTION cpdb_fail()`);
    try {
      const res = await keep();
      expect(res.statusCode).toBe(500);
      expect(await design()).toEqual({ version: 1, overrides: NONE });
      expect(JSON.parse(await postContent()).copywriting).toEqual(OLD);
      expect(await postRowLocked()).toBe(false);
      console.log(`EVIDENCE 4: forced DB error in the design update -> HTTP ${res.statusCode}; design stays version 1 with its overrides; post row lock released`);
    } finally {
      await lockDb.$executeRawUnsafe(`DROP TRIGGER IF EXISTS cpdb_fail_trg ON "Design"`);
      await lockDb.$executeRawUnsafe(`DROP FUNCTION IF EXISTS cpdb_fail()`);
    }
    expect((await keep()).statusCode).toBe(200); // and the same Keep works once the failure is gone
  });

  it("5. two Keeps of the same version at once: exactly one writes, the other is a 409", async () => {
    const results = await Promise.all([keep(), keep()]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await design()).toEqual({ version: 2, overrides: APPLIED });
  });
});
