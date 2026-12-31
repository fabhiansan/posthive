// PATCH /jobs/:id Content Format vs template format against a REAL PostgreSQL, with real concurrency: two edits that are each compatible with
// the post as they first read it (format -> single, link a carousel template) must never BOTH be saved. The check runs in the write
// transaction under the post's advisory lock, on the row and the template as they are then. The fake-Prisma tests (jobsTeamDrafts.test.ts,
// promoteGates.test.ts) cover the same rule for submit, bulk submit and approve with a scripted "changed since the first read".
// Runs only when TEST_DATABASE_URL is set, and only against a LOCAL database whose name contains "test" (never production); the database
// must be migrated to the head (`prisma migrate deploy`).
//   TEST_DATABASE_URL=postgresql://user:pw@127.0.0.1:55432/posthive_test npx vitest run src/routes/jobsTemplateFormatDb.test.ts
//
// Every race is built, not hoped for: a test holds the post's advisory lock in its own transaction, starts the requests one after the other,
// WAITS until pg_stat_activity / pg_blocking_pids show each request's backend blocked on that lock (the evidence is printed), and only then
// lets the holder go. Advisory-lock waiters are served in arrival order, so "first started = first served".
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
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(), postJobQueue: { remove: vi.fn(async () => {}) } }));
vi.mock("../lib/reviewEmail.js", () => ({ emailAdminsReviewSubmitted: async () => {} }));
vi.mock("../lib/auth/index.js", () => ({ authProvider: {} }));
vi.mock("../adapters/index.js", () => ({ adapters: [] }));

import { prisma as appDb } from "../lib/prisma.js";
import { jobRoutes } from "./jobs.js";

const lockDb = new PrismaClient({ datasourceUrl: pooled(8) }); // the test's own connections: holders, probes, seeding
const q = <T>(sql: string, ...args: unknown[]) => lockDb.$queryRawUnsafe<T[]>(sql, ...args);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ids must look like a cuid (the PATCH schema checks canvasTemplateId): a "c" and letters/digits only, no dash
const P = `ctf${Math.random().toString(36).slice(2, 8)}`;
const USER = `${P}user`; // Marketing: the author
const WS = `${P}ws`;
const POST = `${P}post`;
const CAROUSEL = `${P}tplcarousel`;
const CAROUSEL_2 = `${P}tplcarousel2`;
const SINGLE = `${P}tplsingle`;
const MEDIA = `/uploads/${P}-a.jpg`;
const FRESH = `/uploads/${P}-new.jpg`;

const storage = { upload: vi.fn(), delete: vi.fn(async (_url: string) => {}), list: vi.fn(), isLocal: () => true };
let app: FastifyInstance;
const headers = { "x-test-user": USER, "x-workspace-id": WS };
const patch = (payload: Record<string, unknown>) => app.inject({ method: "PATCH", url: `/jobs/${POST}`, headers, payload });
const code = (res: { json: () => unknown }) => (res.json() as { code?: string }).code;

const content = (extra: Record<string, unknown> = {}) => JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", mediaUrls: [MEDIA], ...extra });
const setPost = (extra: Record<string, unknown>) =>
  lockDb.postJob.update({ where: { id: POST }, data: { status: "draft", approvalStatus: null, content: content(extra) } });
const stored = async () => JSON.parse((await q<{ content: string }>(`SELECT "content" FROM "PostJob" WHERE "id" = $1`, POST))[0].content) as { format?: string; canvasTemplateId?: string; title?: string; mediaUrls?: string[] };
const activityCount = async () => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM "PostActivity" WHERE "postJobId" = $1`, POST))[0].n;
const claimedAt = async (url: string) => (await q<{ claimedAt: Date | null }>(`SELECT "claimedAt" FROM "Upload" WHERE "url" = $1`, url))[0]?.claimedAt ?? null;
/** The one thing that must never be stored: a single/carousel format against a template of the other kind. */
const FORMAT_OF: Record<string, string> = { [CAROUSEL]: "carousel", [CAROUSEL_2]: "carousel", [SINGLE]: "single" };
const expectNoMismatch = (c: { format?: string; canvasTemplateId?: string }) => {
  if (c.format && c.canvasTemplateId && FORMAT_OF[c.canvasTemplateId]) expect(c.format).toBe(FORMAT_OF[c.canvasTemplateId]);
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
/** The post's advisory lock, the one the PATCH takes (`pg_advisory_xact_lock(hashtext(id))`). */
const holdPost = () => hold(async (tx) => { await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${POST}))`; });

interface Waiter { pid: number; wait_event_type: string; wait_event: string; state: string; query: string; blockers: number[] }
/** Polls pg_stat_activity until a backend (not one of `except`) is waiting on a lock held by `blockerPid` with a matching statement. */
async function waitBlocked(blockerPid: number, label: string, except: number[] = []): Promise<Waiter> {
  const until = Date.now() + 15_000;
  let seen: Waiter[] = [];
  while (Date.now() < until) {
    seen = await q<Waiter>(
      `SELECT a.pid, a.wait_event_type, a.wait_event, a.state, left(regexp_replace(a.query, '\\s+', ' ', 'g'), 150) AS query, pg_blocking_pids(a.pid) AS blockers
         FROM pg_stat_activity a WHERE a.datname = current_database() AND a.wait_event_type = 'Lock' AND $1::int = ANY(pg_blocking_pids(a.pid))`,
      blockerPid,
    );
    const hit = seen.find((w) => /pg_advisory_xact_lock/.test(w.query) && !except.includes(w.pid));
    if (hit) {
      console.log(`EVIDENCE ${label}: backend ${hit.pid} state=${hit.state} wait_event_type=${hit.wait_event_type} wait_event=${hit.wait_event} blocked_by=${JSON.stringify(hit.blockers)} query="${hit.query}"`);
      return hit;
    }
    await sleep(25);
  }
  throw new Error(`${label}: no backend was seen waiting on a lock of ${blockerPid}; saw ${JSON.stringify(seen)}`);
}

/** Starts the requests one after the other behind the held lock (each seen blocked before the next starts), then lets the holder go. */
async function race(label: string, beforeRelease: (() => Promise<void>) | null, ...starts: (() => ReturnType<typeof patch>)[]) {
  const holder = holdPost();
  const holderPid = await holder.pid;
  const pending: ReturnType<typeof patch>[] = [];
  const waiting: number[] = [];
  for (const [i, start] of starts.entries()) {
    pending.push(start());
    waiting.push((await waitBlocked(holderPid, `${label} #${i + 1} waits for the post's lock`, waiting)).pid);
  }
  await beforeRelease?.();
  holder.release();
  await holder.done;
  return Promise.all(pending);
}

describe.skipIf(!URL)("PATCH /jobs/:id Content Format vs template format on a real PostgreSQL", () => {
  beforeAll(async () => {
    await lockDb.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Marketing" } });
    await lockDb.workspace.create({ data: { id: WS, name: "Template format test" } });
    await lockDb.workspaceMember.create({ data: { workspaceId: WS, userId: USER, role: "member" } }); // Marketing: team mode, may edit drafts
    const tpl = (id: string, category: string, format: string) => ({ id, userId: USER, workspaceId: WS, name: category, category, format, published: true });
    await lockDb.template.createMany({ data: [tpl(CAROUSEL, `${P} carousel`, "carousel"), tpl(CAROUSEL_2, `${P} carousel two`, "carousel"), tpl(SINGLE, `${P} single`, "single")] });
    await lockDb.postJob.create({ data: { id: POST, userId: USER, workspaceId: WS, status: "draft", content: "{}" } });
    app = Fastify();
    await app.register(jobRoutes, { storage } as never);
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    try {
      await app?.close();
      await lockDb.postActivity.deleteMany({ where: { workspaceId: WS } });
      await lockDb.postJob.deleteMany({ where: { workspaceId: WS } });
      await lockDb.template.deleteMany({ where: { workspaceId: WS } });
      await lockDb.upload.deleteMany({ where: { url: { startsWith: `/uploads/${P}` } } });
      await lockDb.workspace.deleteMany({ where: { id: WS } });
      await lockDb.user.deleteMany({ where: { id: USER } });
    } catch (e) {
      console.warn("cleanup:", (e as Error).message);
    } finally {
      await lockDb.$disconnect();
      await appDb.$disconnect();
    }
  }, 60_000);

  beforeEach(async () => {
    storage.delete.mockClear();
    await lockDb.postActivity.deleteMany({ where: { workspaceId: WS } });
    await lockDb.template.updateMany({ where: { id: { in: [CAROUSEL, CAROUSEL_2] } }, data: { format: "carousel" } });
    await lockDb.template.updateMany({ where: { id: SINGLE }, data: { format: "single" } });
    await lockDb.upload.deleteMany({ where: { url: { startsWith: `/uploads/${P}` } } });
    await lockDb.upload.createMany({ data: [{ url: MEDIA, userId: USER, claimedAt: new Date() }, { url: FRESH, userId: USER, claimedAt: null }] });
    await setPost({ format: "carousel" });
  });
  afterEach(async () => {
    // nothing may be left open by a test: no idle-in-transaction backend
    const open = await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'`);
    expect(open[0].n).toBe(0);
  });

  it("1. {format: single} and {link the carousel template}, each fine against the first read: the first served wins, the second is 422, the pair is never stored", async () => {
    const [format, link] = await race("1", null, () => patch({ format: "single" }), () => patch({ canvasTemplateId: CAROUSEL }));
    expect([format.statusCode, link.statusCode]).toEqual([200, 422]);
    expect(code(link)).toBe("FORMAT_MISMATCH");
    const now = await stored();
    expect(now).toMatchObject({ format: "single" });
    expect(now.canvasTemplateId).toBeUndefined();
    expectNoMismatch(now);
    expect(await activityCount()).toBe(1); // the refused edit wrote no history
  });

  it("2. the same two edits, served the other way round: the link wins, the format change is 422", async () => {
    const [link, format] = await race("2", null, () => patch({ canvasTemplateId: CAROUSEL }), () => patch({ format: "single" }));
    expect([link.statusCode, format.statusCode]).toEqual([200, 422]);
    expect(code(format)).toBe("FORMAT_MISMATCH");
    const now = await stored();
    expect(now).toMatchObject({ format: "carousel", canvasTemplateId: CAROUSEL });
    expectNoMismatch(now);
    expect(await activityCount()).toBe(0); // linking a template is a canvas key (CANVAS_KEYS): saving it is not an edit, so the winner logs nothing either, and the refused format change wrote none
  });

  it("3. a template whose format changed while the edit waited for the lock is judged as it is NOW", async () => {
    await setPost({ format: "single" });
    // linking the carousel template is wrong against the single post... unless the template became a single-image one before the lock was granted
    const [link] = await race("3", async () => { await lockDb.template.update({ where: { id: CAROUSEL }, data: { format: "single" } }); }, () => patch({ canvasTemplateId: CAROUSEL }));
    expect(link.statusCode).toBe(200);
    expect(await stored()).toMatchObject({ format: "single", canvasTemplateId: CAROUSEL });
    // and the other way: the template turned into a carousel while the edit waited, so the link is refused
    await setPost({ format: "single" });
    await lockDb.template.update({ where: { id: SINGLE }, data: { format: "single" } });
    const [refused] = await race("3b", async () => { await lockDb.template.update({ where: { id: SINGLE }, data: { format: "carousel" } }); }, () => patch({ canvasTemplateId: SINGLE }));
    expect([refused.statusCode, code(refused)]).toEqual([422, "FORMAT_MISMATCH"]);
    expect((await stored()).canvasTemplateId).toBeUndefined();
  });

  it("4. a refused edit that also attached a new upload rolls the claim back: no write, no history, the file is still unclaimed", async () => {
    await setPost({ format: "single" });
    const res = await patch({ canvasTemplateId: CAROUSEL, mediaUrls: [MEDIA, FRESH] });
    expect([res.statusCode, code(res)]).toEqual([422, "FORMAT_MISMATCH"]);
    expect(await claimedAt(FRESH)).toBeNull();
    const now = await stored();
    expect(now.canvasTemplateId).toBeUndefined();
    expect(now.mediaUrls).toEqual([MEDIA]);
    expect(await activityCount()).toBe(0);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("5. a legacy mismatch (single post, carousel template) takes unrelated edits, can be fixed, and is never moved to another mismatch", async () => {
    await setPost({ format: "single", canvasTemplateId: CAROUSEL });
    const unrelated = await patch({ title: "Edited title", text: "New caption" });
    expect(unrelated.statusCode).toBe(200);
    expect(await stored()).toMatchObject({ title: "Edited title", format: "single", canvasTemplateId: CAROUSEL });

    const moved = await patch({ canvasTemplateId: CAROUSEL_2 }); // another carousel template for a single post: a NEW mismatch
    expect([moved.statusCode, code(moved)]).toEqual([422, "FORMAT_MISMATCH"]);
    expect(await stored()).toMatchObject({ format: "single", canvasTemplateId: CAROUSEL });

    const fixed = await patch({ format: "carousel" });
    expect(fixed.statusCode).toBe(200);
    expectNoMismatch(await stored());
    expect(await stored()).toMatchObject({ format: "carousel", canvasTemplateId: CAROUSEL });
  });

  it("6. a post that holds a mismatch stays editable concurrently, while a concurrent edit that would create a new one loses", async () => {
    await setPost({ format: "single", canvasTemplateId: CAROUSEL });
    const [title, other] = await race("6", null, () => patch({ title: "Concurrent title" }), () => patch({ canvasTemplateId: CAROUSEL_2 }));
    expect([title.statusCode, other.statusCode]).toEqual([200, 422]);
    expect(await stored()).toMatchObject({ title: "Concurrent title", format: "single", canvasTemplateId: CAROUSEL });
  });
});
