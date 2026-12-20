// POST /jobs/submit-bulk against a REAL PostgreSQL: concurrent sends of the SAME post. The guarded write (updateMany WHERE approvalStatus
// IS NULL/approved ...) and the immutable snapshot with its review slide targets are one transaction, so exactly one request wins and
// the others are skipped with "It changed while it was being sent". Runs only when TEST_DATABASE_URL is set, and only against a database
// whose name contains "test" (never production). The database must be migrated to the head (`prisma migrate deploy`).
//   TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/posthive_test npx vitest run src/routes/submitBulkDb.test.ts
//
// Deterministic: a second connection holds the post's row lock (SELECT ... FOR UPDATE) until N requests are all blocked on their guarded
// UPDATE (pg_stat_activity wait_event_type = 'Lock'); only then is the lock released.
import Fastify, { type FastifyInstance } from "fastify";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const URL = process.env.TEST_DATABASE_URL;
  const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
  if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);
  return { URL, UNUSED: "postgresql://unused:unused@127.0.0.1:1/unused", WS: "t-sb-ws", USER: "t-sb-user", ACCOUNT: "t-sb-account", POST: "ckaaaaaaaaaaaaaaaaaaaaaaa" };
});
const { URL, UNUSED, WS, USER, ACCOUNT, POST } = h;

// the REAL client, pooled for N concurrent requests, behind the module every route and helper imports
vi.mock("../lib/prisma.js", async () => {
  const { PrismaClient: Client } = await import("@prisma/client");
  const base = h.URL ?? h.UNUSED;
  return { prisma: new Client({ datasourceUrl: `${base}${base.includes("?") ? "&" : "?"}connection_limit=20&pool_timeout=30` }) };
});
// real getWorkspaceAccess / inTeamMode (team mode comes from the seeded Marketing member); only the request's identity is faked
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return { ...real, withAuth: async () => {}, getUser: () => ({ id: h.USER }), getWorkspaceId: () => h.WS };
});
vi.mock("../lib/notifications.js", async () => {
  const real = await vi.importActual<typeof import("../lib/notifications.js")>("../lib/notifications.js");
  return { ...real, notify: vi.fn(async () => {}), notifyAdmins: vi.fn(async () => {}) };
});
vi.mock("../lib/reviewEmail.js", () => ({ emailAdminsReviewSubmitted: async () => {} }));
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(), postJobQueue: { remove: vi.fn(async () => {}) } }));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));
vi.mock("../lib/templates.js", () => ({ withoutTemplateMedia: async (urls: string[]) => urls }));
vi.mock("../lib/auth/index.js", () => ({ authProvider: {} }));
vi.mock("../adapters/index.js", () => ({ adapters: [] }));

import { jobRoutes } from "./jobs.js";
import { prisma } from "../lib/prisma.js";

const lockClient = new PrismaClient({ datasourceUrl: URL ?? UNUSED });
const storage = { upload: vi.fn(), delete: vi.fn(async () => {}), list: vi.fn(), isLocal: () => true };
const CHANGED = "It changed while it was being sent. Open it and try again.";
const MEDIA = ["/uploads/a.jpg", "/uploads/b.png"];

/** Safe order: the post's cascade removes its submissions, targets and comments (never a direct delete of those immutable rows). */
async function clean() {
  await prisma.postJob.deleteMany({ where: { OR: [{ id: POST }, { workspaceId: WS }] } });
  await prisma.postActivity.deleteMany({ where: { OR: [{ postJobId: POST }, { workspaceId: WS }] } });
  await prisma.account.deleteMany({ where: { OR: [{ id: ACCOUNT }, { workspaceId: WS }] } });
  await prisma.workspace.deleteMany({ where: { id: WS } });
  await prisma.user.deleteMany({ where: { id: USER } });
}

async function seed() {
  await clean();
  await prisma.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Submit Bulk" } });
  await prisma.workspace.create({ data: { id: WS, name: "Submit bulk" } });
  await prisma.workspaceMember.create({ data: { workspaceId: WS, userId: USER, role: "member" } }); // Marketing: approval is on
  await prisma.account.create({ data: { id: ACCOUNT, platform: "bluesky", displayName: "T Bulk", credentials: "x", userId: USER, workspaceId: WS } });
  await prisma.postJob.create({
    data: {
      id: POST, userId: USER, workspaceId: WS, status: "draft", approvalStatus: null, requiresApprovedSubmission: false,
      designSource: "direct_upload", scheduledFor: new Date("2030-01-01T00:00:00Z"),
      content: JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", format: "single", mediaUrls: MEDIA }),
      targets: { create: [{ accountId: ACCOUNT }] },
    },
  });
}

/** Waits (bounded) until `n` guarded UPDATEs of a post are blocked on a row lock. */
async function waitForBlocked(n: number) {
  let seen = 0;
  for (let i = 0; i < 300; i++) {
    const [row] = await lockClient.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query ILIKE 'UPDATE%PostJob%'`;
    seen = Number(row.n);
    if (seen >= n) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`only ${seen} of ${n} requests reached the row lock within 30 s`);
}

let app: FastifyInstance;

describe.skipIf(!URL)("POST /jobs/submit-bulk: the same post sent concurrently, on PostgreSQL", () => {
  beforeAll(async () => {
    app = Fastify();
    await app.register(jobRoutes, { storage } as never);
    await app.ready();
  }, 60_000);

  beforeEach(seed, 60_000);

  afterAll(async () => {
    try {
      await app.close();
      await clean();
    } finally {
      await prisma.$disconnect();
      await lockClient.$disconnect();
    }
  }, 60_000);

  it.each([2, 3])("%i simultaneous sends: exactly one wins, one pending snapshot with its slide targets, the rest are skipped", async (n) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const lockedP = new Promise<void>((r) => { locked = r; });
    const holder = lockClient.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "PostJob" WHERE id = ${POST} FOR UPDATE`;
      locked();
      await gate;
    }, { timeout: 90_000, maxWait: 30_000 });
    await Promise.race([lockedP, holder]); // a holder that failed to lock rejects here instead of hanging

    const sends = Array.from({ length: n }, () => app.inject({ method: "POST", url: "/jobs/submit-bulk", payload: { ids: [POST] } }));
    try {
      await waitForBlocked(n);
    } finally {
      release();
    }
    await holder;
    const responses = await Promise.all(sends);

    expect(responses.map((r) => r.statusCode)).toEqual(Array(n).fill(200));
    const bodies = responses.map((r) => r.json() as { submitted: string[]; skipped: { id: string; reason: string }[] });
    expect(bodies.flatMap((b) => b.submitted)).toEqual([POST]);
    const skipped = bodies.flatMap((b) => b.skipped);
    expect(skipped).toHaveLength(n - 1);
    for (const s of skipped) expect(s).toMatchObject({ id: POST, reason: CHANGED });

    const submissions = await prisma.contentSubmission.findMany({
      where: { postJobId: POST },
      include: { reviewTargets: { orderBy: { position: "asc" } }, reviewComments: true },
    });
    expect(submissions).toHaveLength(1);
    const [sub] = submissions;
    expect(sub).toMatchObject({ number: 1, status: "pending", workspaceId: WS, submittedByUserId: USER });
    expect(sub.reviewTargets.map((t) => [t.position, t.kind, t.mediaUrl])).toEqual([[1, "image", MEDIA[0]], [2, "image", MEDIA[1]]]);
    for (const t of sub.reviewTargets) expect(t).toMatchObject({ submissionId: sub.id, workspaceId: WS, postJobId: POST });
    expect(sub.reviewComments).toHaveLength(0);
    expect(await prisma.reviewComment.count({ where: { workspaceId: WS } })).toBe(0);

    expect(await prisma.postJob.findUnique({ where: { id: POST }, select: { approvalStatus: true, submittedById: true, submitCount: true } }))
      .toEqual({ approvalStatus: "pending", submittedById: USER, submitCount: 1 });
  }, 120_000);
});
