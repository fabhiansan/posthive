// DELETE and POST /jobs/:id/supporting-assets against a REAL PostgreSQL: the per-post advisory lock, the guarded write and the Upload locks of
// releaseMedia, with real concurrency (the fake-Prisma test supportingAssets.test.ts only simulates them).
// Runs only when TEST_DATABASE_URL is set, and only against a LOCAL database whose name contains "test" (never production); the database
// must be migrated to the head (`prisma migrate deploy`).
//   TEST_DATABASE_URL=postgresql://user:pw@127.0.0.1:55432/posthive_test npx vitest run src/routes/supportingAssetsDb.test.ts
//
// Every race is built, not hoped for: a test holds the post's advisory lock in its own transaction, starts the requests, WAITS until
// pg_stat_activity / pg_blocking_pids show each request's backend blocked on that lock (the evidence is printed), and only then lets the
// holder go. Advisory-lock waiters are served in arrival order, which is what makes "A first, then C" / "C first, then A" deterministic.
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
  process.env.PUBLIC_API_URL = "http://localhost:3001"; // the API-origin spelling of an upload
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
import { supportingAssetsRoutes } from "./supportingAssets.js";

const lockDb = new PrismaClient({ datasourceUrl: pooled(8) }); // the test's own connections: holders, probes, seeding
const q = <T>(sql: string, ...args: unknown[]) => lockDb.$queryRawUnsafe<T[]>(sql, ...args);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const J = (v: unknown) => v as never;

const P = `sadb-${Math.random().toString(36).slice(2, 8)}-`;
const USER = `${P}user`; // Marketing: the author and the uploader
const WS = `${P}ws`;
const POST = `${P}post`;
const OTHER_POST = `${P}other`;
const url = (n: string, ext = "jpg") => `/uploads/${P}${n}.${ext}`;
const [UA, UB, UC, UD] = [url("a"), url("b", "png"), url("c"), url("d")];
const UPDF = url("old", "pdf");
const ORIGIN = "http://localhost:3001";

const asset = (u: string, over: Record<string, unknown> = {}) => ({ url: u, name: u.split("/").pop(), size: 1000, type: u.endsWith(".png") ? "image/png" : "image/jpeg", ...over });
const [A, B, C, D] = [asset(UA), asset(UB), asset(UC), asset(UD)];
const PDF = asset(UPDF, { type: "application/pdf", name: "brief.pdf" });

const storage = { delete: vi.fn(async (_url: string) => {}) };
let app: FastifyInstance;
const headers = { "x-test-user": USER, "x-workspace-id": WS };
const del = (u: string) => app.inject({ method: "DELETE", url: `/jobs/${POST}/supporting-assets`, headers, payload: { url: u } });
const add = (...assets: unknown[]) => app.inject({ method: "POST", url: `/jobs/${POST}/supporting-assets`, headers, payload: { assets } });
const code = (res: { json: () => unknown }) => (res.json() as { code?: string }).code;
const listOf = (res: { json: () => unknown }) => (res.json() as { supportingAssets: { url: string }[] }).supportingAssets.map((a) => a.url);

const postRow = async () => (await q<{ content: string; status: string; approvalStatus: string | null }>(`SELECT "content", "status", "approvalStatus" FROM "PostJob" WHERE "id" = $1`, POST))[0];
const storedUrls = async () => ((JSON.parse((await postRow()).content).supportingAssets ?? []) as { url: string }[]).map((a) => a.url);
const uploadRow = async (u: string) => (await q<{ claimedAt: Date | null }>(`SELECT "claimedAt" FROM "Upload" WHERE "url" = $1`, u))[0] ?? null;
const activity = async () => (await q<{ fields: string[]; changes: any }>(`SELECT "fields", "changes" FROM "PostActivity" WHERE "postJobId" = $1`, POST));
const setPost = (list: unknown[], data: Record<string, unknown> = {}) =>
  lockDb.postJob.update({ where: { id: POST }, data: { status: "draft", approvalStatus: null, content: JSON.stringify({ title: "T", format: "single", supportingAssets: list }), ...data } });
const seedUploads = async (...urls: string[]) => {
  await lockDb.upload.deleteMany({ where: { url: { in: [UA, UB, UC, UD, UPDF] } } });
  await lockDb.upload.createMany({ data: urls.map((u) => ({ url: u, userId: USER, claimedAt: u === UC || u === UD ? null : new Date() })) });
};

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
/** The post's advisory lock, the one both routes take (`pg_advisory_xact_lock(hashtext(id))`), plus optional extra work under it. */
const holdPost = (extra?: (tx: Tx) => Promise<void>) =>
  hold(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${POST}))`;
    await extra?.(tx);
  });

interface Waiter { pid: number; wait_event_type: string; wait_event: string; state: string; query: string; blockers: number[] }
/** Polls pg_stat_activity until a backend (not one of `except`) is waiting on a lock held by `blockerPid` with a matching statement. */
async function waitBlocked(blockerPid: number, statement: RegExp, label: string, except: number[] = []): Promise<Waiter> {
  const until = Date.now() + 15_000;
  let seen: Waiter[] = [];
  while (Date.now() < until) {
    seen = await q<Waiter>(
      `SELECT a.pid, a.wait_event_type, a.wait_event, a.state, left(regexp_replace(a.query, '\\s+', ' ', 'g'), 150) AS query, pg_blocking_pids(a.pid) AS blockers
         FROM pg_stat_activity a WHERE a.datname = current_database() AND a.wait_event_type = 'Lock' AND $1::int = ANY(pg_blocking_pids(a.pid))`,
      blockerPid,
    );
    const hit = seen.find((w) => statement.test(w.query) && !except.includes(w.pid));
    if (hit) {
      console.log(`EVIDENCE ${label}: backend ${hit.pid} state=${hit.state} wait_event_type=${hit.wait_event_type} wait_event=${hit.wait_event} blocked_by=${JSON.stringify(hit.blockers)} query="${hit.query}"`);
      return hit;
    }
    await sleep(25);
  }
  throw new Error(`${label}: no backend was seen waiting on a lock of ${blockerPid}; saw ${JSON.stringify(seen)}`);
}
const LOCKED = /pg_advisory_xact_lock/;

/**
 * Starts the requests one after the other behind the held advisory lock (each one is seen blocked before the next starts, so the arrival
 * order is the order given), then releases the holder and answers every response.
 */
async function race(holder: ReturnType<typeof holdPost>, label: string, ...starts: (() => ReturnType<typeof del>)[]) {
  const holderPid = await holder.pid;
  const pending: ReturnType<typeof del>[] = [];
  const waiting: number[] = [];
  for (const [i, start] of starts.entries()) {
    pending.push(start());
    waiting.push((await waitBlocked(holderPid, LOCKED, `${label} #${i + 1} waits for the post's lock`, waiting)).pid);
  }
  holder.release();
  await holder.done;
  return Promise.all(pending);
}

describe.skipIf(!URL)("supporting assets on a real PostgreSQL", () => {
  beforeAll(async () => {
    await lockDb.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Marketing" } });
    await lockDb.workspace.create({ data: { id: WS, name: "Supporting assets test" } });
    await lockDb.workspaceMember.create({ data: { workspaceId: WS, userId: USER, role: "member" } });
    await lockDb.postJob.create({ data: { id: POST, userId: USER, workspaceId: WS, status: "draft", content: "{}" } });
    await lockDb.postJob.create({ data: { id: OTHER_POST, userId: USER, workspaceId: WS, status: "draft", content: "{}" } });
    app = Fastify();
    await app.register(supportingAssetsRoutes, { storage });
    await app.ready();
  });

  afterAll(async () => {
    try {
      await app?.close();
      await lockDb.postActivity.deleteMany({ where: { workspaceId: WS } });
      await lockDb.postJob.deleteMany({ where: { workspaceId: WS } });
      await lockDb.designAsset.deleteMany({ where: { workspaceId: WS } });
      await lockDb.legacyTemplateMedia.deleteMany({ where: { url: { startsWith: `/uploads/${P}` } } });
      await lockDb.upload.deleteMany({ where: { url: { startsWith: `/uploads/${P}` } } });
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
    storage.delete.mockClear();
    await lockDb.postActivity.deleteMany({ where: { workspaceId: WS } });
    await lockDb.designAsset.deleteMany({ where: { workspaceId: WS } });
    await lockDb.legacyTemplateMedia.deleteMany({ where: { url: { startsWith: `/uploads/${P}` } } });
    await lockDb.postJob.update({ where: { id: OTHER_POST }, data: { content: "{}" } });
    await seedUploads(UA, UB, UC, UD);
    await setPost([A, B]);
  });
  afterEach(async () => {
    // nothing may be left open by a test: no idle-in-transaction backend
    const open = await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'`);
    expect(open[0].n).toBe(0);
  });

  it("1. remove A, then a concurrent append of C: both land, the stored list is B and C, A's row and file go once, C stays claimed", async () => {
    const [removed, appended] = await race(holdPost(), "1", () => del(UA), () => add(C));
    expect([removed.statusCode, appended.statusCode]).toEqual([200, 201]);
    expect(listOf(removed)).toEqual([UB]); // the remove committed before the append: it answers the list it left
    expect(listOf(appended)).toEqual([UB, UC]);
    expect(await storedUrls()).toEqual([UB, UC]);
    expect(await uploadRow(UA)).toBeNull();
    expect(storage.delete.mock.calls).toEqual([[UA]]);
    expect((await uploadRow(UC))?.claimedAt).not.toBeNull();
    expect(await uploadRow(UB)).not.toBeNull();
    const rows = await activity();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.fields.join() === "supportingAssets")).toBe(true);
  });

  it("2. a concurrent append of C first, then the remove of A: the remove does not overwrite it (B and C stay, C untouched)", async () => {
    const [appended, removed] = await race(holdPost(), "2", () => add(C), () => del(UA));
    expect([appended.statusCode, removed.statusCode]).toEqual([201, 200]);
    expect(listOf(appended)).toEqual([UA, UB, UC]);
    expect(listOf(removed)).toEqual([UB, UC]); // the remove answers the whole stored list, the concurrent addition included
    expect(await storedUrls()).toEqual([UB, UC]);
    expect(await uploadRow(UA)).toBeNull();
    expect(storage.delete.mock.calls).toEqual([[UA]]); // exactly once, and never C
    expect((await uploadRow(UC))?.claimedAt).not.toBeNull();
    const after = (await activity()).map((r) => r.changes.supportingAssets.to.map((a: { url: string }) => a.url));
    expect(after).toContainEqual([UA, UB, UC]);
    expect(after).toContainEqual([UB, UC]);
  });

  it("3. two appends at once, distinct (C, D): both are kept, nothing lost; the same file twice at once is kept once", async () => {
    const [c, d] = await race(holdPost(), "3", () => add(C), () => add(D));
    expect([c!.statusCode, d!.statusCode]).toEqual([201, 201]);
    expect(await storedUrls()).toEqual([UA, UB, UC, UD]);
    expect(listOf(d!)).toEqual([UA, UB, UC, UD]);
    await setPost([A, B]);
    // the same file: the second append waits on the first one's Upload row lock, so this pair is not ordered by the post's lock
    const both = await Promise.all([add(C), add(C)]);
    expect(both.map((r) => r.statusCode)).toEqual([201, 201]);
    expect(await storedUrls()).toEqual([UA, UB, UC]);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("4. two removes of the same file at once: one removes it, the other is a no-op 200; the file goes once", async () => {
    const [first, second] = await race(holdPost(), "4", () => del(UA), () => del(UA));
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(await storedUrls()).toEqual([UB]);
    expect(storage.delete.mock.calls).toEqual([[UA]]);
    expect(await activity()).toHaveLength(1); // the no-op wrote no history
  });

  it("5. the post goes to review while the remove waits for the lock: 409 POST_CHANGED, nothing written, no file removed, no history", async () => {
    const holder = holdPost(async (tx) => {
      await tx.$executeRaw`UPDATE "PostJob" SET "approvalStatus" = 'pending' WHERE "id" = ${POST}`;
    });
    const [res] = await race(holder, "5", () => del(UA));
    expect([res.statusCode, code(res)]).toEqual([409, "POST_CHANGED"]);
    expect(await storedUrls()).toEqual([UA, UB]);
    expect((await postRow()).approvalStatus).toBe("pending");
    expect(await uploadRow(UA)).not.toBeNull();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(await activity()).toEqual([]);
  });

  it("6. a post that is deleted while the remove waits: 409 POST_CHANGED", async () => {
    await lockDb.postJob.create({ data: { id: `${POST}-gone`, userId: USER, workspaceId: WS, status: "draft", content: JSON.stringify({ supportingAssets: [A] }) } });
    const gone = `${POST}-gone`;
    const holder = hold(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${gone}))`;
      await tx.$executeRaw`DELETE FROM "PostJob" WHERE "id" = ${gone}`;
    });
    const holderPid = await holder.pid;
    const pending = app.inject({ method: "DELETE", url: `/jobs/${gone}/supporting-assets`, headers, payload: { url: UA } });
    await waitBlocked(holderPid, LOCKED, "6 remove waits while the post is deleted");
    holder.release();
    await holder.done;
    const res = await pending;
    expect([res.statusCode, code(res)]).toEqual([409, "POST_CHANGED"]);
    expect(storage.delete).not.toHaveBeenCalled();
    expect(await uploadRow(UA)).not.toBeNull();
  });

  it("7. a file another post still holds keeps its Upload row and its stored file; the removing post loses its reference all the same", async () => {
    await lockDb.postJob.update({ where: { id: OTHER_POST }, data: { content: JSON.stringify({ supportingAssets: [A] }) } });
    const res = await del(UA);
    expect(res.statusCode).toBe(200);
    expect(await storedUrls()).toEqual([UB]);
    expect(await uploadRow(UA)).not.toBeNull();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("8. a Canvas asset made from the file, or a legacy template kit, also keeps it", async () => {
    await lockDb.designAsset.create({ data: { workspaceId: WS, storageRef: `${P}asset`, width: 10, height: 10, bytes: 10, sourceFormat: "png", sourceUploadUrl: UA } });
    expect((await del(UA)).statusCode).toBe(200);
    expect(await uploadRow(UA)).not.toBeNull();
    await lockDb.legacyTemplateMedia.create({ data: { url: UB } });
    expect((await del(UB)).statusCode).toBe(200);
    expect(await uploadRow(UB)).not.toBeNull();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(await storedUrls()).toEqual([]);
  });

  it("9. a legacy PDF (no Upload row) leaves the list with no file deleted; a PDF-sized list keeps its other entries and an unreadable one", async () => {
    const odd = { broken: true };
    await setPost([PDF, odd, A]);
    const res = await del(UPDF);
    expect([res.statusCode, listOf(res)]).toEqual([200, [UA]]);
    expect(JSON.parse((await postRow()).content).supportingAssets).toEqual([odd, A]);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("10. the API-origin spelling of a file: stored under it, or sent with it, it is the same file", async () => {
    await setPost([asset(`${ORIGIN}${UA}`), B]);
    const res = await del(`${ORIGIN}${UA}`);
    expect([res.statusCode, listOf(res)]).toEqual([200, [UB]]);
    expect(await uploadRow(UA)).toBeNull();
    expect(storage.delete.mock.calls).toEqual([[UA]]);
  });

  it("11. a file that is not on the post is a no-op 200: no write, no history, the Upload row and the file are left alone", async () => {
    const before = await postRow();
    const res = await del(UC);
    expect([res.statusCode, listOf(res)]).toEqual([200, [UA, UB]]);
    expect(await postRow()).toEqual(before);
    expect(await uploadRow(UC)).not.toBeNull();
    expect(await activity()).toEqual([]);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("12. a sent-back post of Marketing stays rejected when a file is removed (like the Studio append)", async () => {
    await setPost([A, B], { approvalStatus: "rejected" });
    const res = await del(UA);
    expect(res.statusCode).toBe(200);
    const row = await postRow();
    expect(row.approvalStatus).toBe("rejected");
    expect(await storedUrls()).toEqual([UB]);
  });
});
