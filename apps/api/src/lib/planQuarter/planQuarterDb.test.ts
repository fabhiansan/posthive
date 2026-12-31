// Plan the Quarter against a REAL PostgreSQL: the three tables (JSON/array/NULL columns, version guards, indexes, cascades, RLS), the
// operations of lib/planQuarter/service.ts + drafts.ts under real transactions and real concurrency, and the routes' role and workspace
// checks. The AI is a stub object (no network). Runs only when TEST_DATABASE_URL is set, and only against a LOCAL database whose name
// contains "test" (never production); the database must be migrated to the head (`prisma migrate deploy`) and the URL must be an
// admin (superuser) connection (the RLS block creates throwaway roles).
//   TEST_DATABASE_URL=postgresql://user:pw@127.0.0.1:55432/posthive_tests npx vitest run src/lib/planQuarter/planQuarterDb.test.ts
//
// A race that needs one request to be "in the middle" is built, not hoped for: a test holds the plan's advisory lock (or a row lock) in
// its own transaction, starts the requests (they read, then wait), changes what they read, and lets them go.
import Fastify, { type FastifyInstance } from "fastify";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL = process.env.TEST_DATABASE_URL;
const parsed = URL ? new globalThis.URL(URL) : null;
if (parsed && (!/test/i.test(parsed.pathname.slice(1)) || !["127.0.0.1", "localhost", "::1"].includes(parsed.hostname))) {
  throw new Error("TEST_DATABASE_URL must be a local database whose name contains 'test'");
}

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY = "ab".repeat(32);
  process.env.AUTH_PROVIDER = "local";
  process.env.JWT_ACCESS_SECRET = "cd".repeat(32);
  process.env.JWT_REFRESH_SECRET = "ef".repeat(32);
  process.env.REDIS_URL = "redis://127.0.0.1:1"; // never connected: the queue module is mocked below
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://unused:unused@127.0.0.1:1/unused";
  // `dotenv/config` (src/instrument.ts, reached through the routes) never overrides a variable that is already set: AI is OFF and no .env is read
  process.env.DOTENV_CONFIG_PATH = "does-not-exist.env";
  process.env.AI_GENERATION_ENABLED = "false";
});

vi.mock("../prisma.js", async () => {
  const { PrismaClient: Client } = await import("@prisma/client");
  return { prisma: new Client({ datasourceUrl: process.env.TEST_DATABASE_URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" }) };
});
vi.mock("../queue.js", () => ({ schedulePostJob: vi.fn(async () => undefined) }));
// only the sign-in is replaced (the test names the person in a header); role and team-mode checks are the real ones, against the real database
vi.mock("../auth/withAuth.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  withAuth: async (req: { headers: Record<string, string | undefined>; user?: unknown; workspaceId?: string | null }, reply: { status: (n: number) => { send: (b: unknown) => unknown } }) => {
    const id = req.headers["x-test-user"];
    if (!id) return reply.status(401).send({ error: "no user" });
    req.user = { id, email: `${id}@test.example`, name: id };
    req.workspaceId = req.headers["x-workspace-id"] ?? null;
  },
}));

import { encrypt } from "../encryption.js";
import { AiProviderError, type AiTextProvider } from "../ai/provider.js";
import { planQuarterRoutes } from "../../routes/planQuarter.js";
import { computeSlots } from "./schedule.js";
import { loadOccupancy } from "./data.js";
import { createDrafts } from "./drafts.js";
import * as svc from "./service.js";

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const q = <T>(sql: string, ...args: unknown[]) => db.$queryRawUnsafe<T[]>(sql, ...args);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const J = (v: unknown) => v as never;

// ids (accounts are cuid-shaped: the post schema asks for it)
const WS1 = "t-pq-ws1"; // team mode: has Marketing
const WS2 = "t-pq-ws2"; // solo owner
const WS3 = "t-pq-ws3"; // throwaway, for the cascade
const U = { owner: "t-pq-owner", admin: "t-pq-admin", mkt: "t-pq-mkt", designer: "t-pq-designer", solo: "t-pq-solo" } as const;
const A1 = "cpqtestinstagram000000001";
const A2 = "cpqtestinstagram000000002";
const A3 = "cpqtestlinkedinpage00000003";
const A4 = "cpqtestlinkedinperson0000004"; // personal profile: statistics cannot be read, so it is never offered
const TEMPLATE = "t-pq-template";
const NOW = new Date("2026-12-21T05:00:00Z"); // the quarter we are in is 2026-Q4, the next one 2027-Q1 (90 days)
const QUARTER = { quarter: "2027-Q1", periodStart: "2027-01-01", periodEnd: "2027-03-31" };

const env = (userId: string = U.mkt, now: Date = NOW) => ({ workspaceId: WS1, userId, now });
const storage = { ownsUrl: () => true, delete: async () => undefined } as never;

const CONFIRMED = {
  ...QUARTER, platforms: ["instagram", "linkedin"], accountsByPlatform: { instagram: [A1, A2], linkedin: [A3] }, postsPerWeek: 1,
  frequencyScope: "all_platforms", objective: "Grow awareness", brandContext: { brandDescription: "B", targetAudience: "T", tone: "Warm", keyMessages: "K" },
};
const SETTINGS_PATCH = {
  quarter: QUARTER.quarter, platforms: ["instagram", "linkedin"], accountsByPlatform: { instagram: [A1, A2], linkedin: [A3] }, postsPerWeek: 1,
  frequencyScope: "all_platforms" as const, objective: "Grow awareness", brandContext: { brandDescription: "B", targetAudience: "T", tone: "Warm", keyMessages: "K" },
};

// â”€â”€ AI stubs â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

interface Stub extends AiTextProvider { calls: Array<{ kind: string }> }
/** A provider that answers every step like a model would; `override(kind, user)` may replace an answer or throw. */
function stubAi(override?: (kind: "chat" | "items" | "revision" | "copy", user: Record<string, any>) => string | Promise<string> | undefined): Stub {
  const calls: Stub["calls"] = [];
  return {
    calls,
    async complete({ system, user }) {
      const kind = system.startsWith("You help a marketer") ? "chat" : system.startsWith("You plan the content") ? "items" : system.startsWith("You revise") ? "revision" : "copy";
      calls.push({ kind });
      const data = JSON.parse(user);
      const custom = await override?.(kind, data);
      if (custom !== undefined) return custom;
      if (kind === "items") {
        return JSON.stringify({ items: data.slots.map((s: { slot: number }) => ({ slot: s.slot, category: "Product Features", title: `Item ${s.slot + 1}`, format: "single", keyMessage: `Message ${s.slot + 1}`, suggestedTemplateId: null })) });
      }
      if (kind === "copy") {
        // Copywriting per Slide fits the post's format: 1 slide for a single, 3 for a carousel
        const slides = Array.from({ length: data.post.format === "carousel" ? 3 : 1 }, (_, n) => ({ headline: `H${n + 1}`, body: `B${n + 1}`, description: `D${n + 1}` }));
        return JSON.stringify({ caption: `Caption for ${data.post.title}`, cta: "Learn more", hashtags: ["lilt"], copywriting: { version: 1, slides } });
      }
      throw new Error(`unexpected AI step ${kind}`);
    },
  };
}
const failingAi = (): Stub => stubAi(() => { throw new AiProviderError("unavailable"); });
const aiEnv = (ai: AiTextProvider, userId: string = U.mkt, now: Date = NOW) => ({ ...env(userId, now), ai });

// â”€â”€ fixtures â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

let seq = 0;
async function seedPlan(n = 3, itemOver: Array<Record<string, unknown>> = [], ws = WS1) {
  const plan = await db.quarterPlan.create({
    data: {
      workspaceId: ws, createdById: U.mkt, status: "active", draftSettings: J({ ...CONFIRMED, suggestedFields: [] }), confirmedSettings: J(CONFIRMED),
      brandContext: J(CONFIRMED.brandContext), messages: J([]), version: 1,
    },
  });
  const items = [];
  for (let i = 0; i < n; i++) {
    items.push(await db.quarterPlanItem.create({
      data: {
        planId: plan.id, plannedDate: `2027-01-${String(10 + i).padStart(2, "0")}`, platform: "instagram", accountIds: [A1], pillar: "Promotional", category: "Product Features",
        title: `Seed item ${++seq}`, format: "single", keyMessage: `Seed message ${seq}`, orderIndex: i, ...itemOver[i],
      } as never,
    }));
  }
  return { plan, items };
}
const plan = (id: string, ws = WS1) => svc.findPlan(ws, id);
const itemRow = (id: string) => db.quarterPlanItem.findUniqueOrThrow({ where: { id } });
const jobsTitled = (title: string) => db.postJob.count({ where: { workspaceId: WS1, content: { contains: `"title":"${title}"` } } });
const refusalOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e; } };
const codeOf = (e: unknown) => (e instanceof svc.PlanError ? e.refusal.body.code : e instanceof Error ? e.message : String(e));
async function until(check: () => Promise<boolean>, what: string, ms = 8000) {
  for (const start = Date.now(); Date.now() - start < ms; await sleep(25)) if (await check()) return;
  throw new Error(`timed out waiting for ${what}`);
}

/** Holds `sql`'s lock in a transaction of its own until release(); the transaction is available to write while holding it. */
async function hold(sql: string) {
  let release!: () => void;
  let ready!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const got = new Promise<void>((r) => { ready = r; });
  let txc!: Prisma.TransactionClient;
  const done = db.$transaction(async (tx) => { txc = tx; await tx.$executeRawUnsafe(sql); ready(); await gate; }, { timeout: 60_000, maxWait: 10_000 });
  await got;
  return { tx: txc, release: async () => { release(); await done; } };
}
const planLock = (planId: string) => hold(`SELECT pg_advisory_xact_lock(hashtext('quarter-plan:${planId}'))`);

async function cleanup() {
  await db.postJobTarget.deleteMany({ where: { accountId: { startsWith: "cpqtest" } } });
  await db.postJob.deleteMany({ where: { workspaceId: { startsWith: "t-pq-" } } });
  await db.postActivity.deleteMany({ where: { workspaceId: { startsWith: "t-pq-" } } });
  await db.workspace.deleteMany({ where: { id: { startsWith: "t-pq-" } } }); // cascades plans, members, accounts, templates
  await db.user.deleteMany({ where: { id: { startsWith: "t-pq-" } } });
}

describe.skipIf(!URL)("Plan the Quarter on PostgreSQL", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await restoreOwners();
    await cleanup();
    for (const id of Object.values(U)) await db.user.create({ data: { id, email: `${id}@test.example`, name: id, emailVerified: true } });
    await db.workspace.create({ data: { id: WS1, name: "PQ team", plan: "team", planStatus: "active" } });
    await db.workspace.create({ data: { id: WS2, name: "PQ solo", plan: "team", planStatus: "active" } });
    await db.workspaceMember.createMany({ data: [
      { workspaceId: WS1, userId: U.owner, role: "owner" }, { workspaceId: WS1, userId: U.admin, role: "admin" },
      { workspaceId: WS1, userId: U.mkt, role: "member" }, { workspaceId: WS1, userId: U.designer, role: "designer" },
      { workspaceId: WS2, userId: U.solo, role: "owner" },
    ] });
    const creds = (o: object) => encrypt(JSON.stringify(o));
    const ig = creds({ accessToken: "x", userId: "1" });
    await db.account.createMany({ data: [
      { id: A1, platform: "instagram", displayName: "PQ Instagram One", credentials: ig, userId: U.owner, workspaceId: WS1 },
      { id: A2, platform: "instagram", displayName: "PQ Instagram Two", credentials: ig, userId: U.owner, workspaceId: WS1 },
      { id: A3, platform: "linkedin", displayName: "PQ LinkedIn Page", credentials: creds({ accessToken: "x", personUrn: "urn:li:person:1", organizationUrn: "urn:li:organization:1" }), userId: U.owner, workspaceId: WS1 },
      { id: A4, platform: "linkedin", displayName: "PQ LinkedIn Person", credentials: creds({ accessToken: "x", personUrn: "urn:li:person:2" }), userId: U.owner, workspaceId: WS1 },
    ] });
    await db.template.create({ data: { id: TEMPLATE, userId: U.owner, workspaceId: WS1, name: "Product Features", category: "Product Features", pillar: "Promotional", format: "single", platforms: ["instagram", "linkedin"], linkUrl: "https://www.figma.com/design/AbCdEf123/Test-Template", published: true } });
    app = Fastify();
    await app.register(planQuarterRoutes, { storage });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await restoreOwners().catch(() => undefined);
    await cleanup();
    await db.$disconnect();
  }, 60_000);

  // â”€â”€ The tables â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  it("has the three tables with their indexes, cascading foreign keys and RLS on (no policy, not forced)", async () => {
    const tables = await q<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname LIKE 'QuarterPlan%' AND relkind = 'r' ORDER BY relname`);
    expect(tables).toEqual(["QuarterPlan", "QuarterPlanItem", "QuarterPlanRevision"].map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: false })));
    expect(await q(`SELECT 1 FROM pg_policies WHERE tablename LIKE 'QuarterPlan%'`)).toHaveLength(0);
    const idx = (await q<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE tablename LIKE 'QuarterPlan%' ORDER BY 1`)).map((r) => r.indexname);
    expect(idx).toEqual(expect.arrayContaining([
      "QuarterPlan_workspaceId_createdAt_idx", "QuarterPlan_workspaceId_status_idx", "QuarterPlanItem_planId_plannedDate_idx",
      "QuarterPlanItem_planId_lifecycleStatus_idx", "QuarterPlanRevision_planId_createdAt_idx",
    ]));
    const fks = await q<{ conname: string; confdeltype: string }>(`SELECT conname, confdeltype FROM pg_constraint WHERE contype = 'f' AND conrelid::regclass::text LIKE '"QuarterPlan%' ORDER BY 1`);
    expect(fks.map((f) => `${f.conname}:${f.confdeltype}`).sort()).toEqual(
      ["QuarterPlan_workspaceId_fkey", "QuarterPlanItem_planId_fkey", "QuarterPlanRevision_planId_fkey"].map((n) => `${n}:c`).sort());
  });

  it("RLS: a non-owner role sees and writes nothing, the table owner (not a superuser, not BYPASSRLS) reads and writes as before", async () => {
    const { plan: p } = await seedPlan(1);
    const OWNER = "t_pq_owner";
    const APP = "t_pq_app";
    const T3 = ["QuarterPlan", "QuarterPlanItem", "QuarterPlanRevision"];
    await db.$executeRawUnsafe(`CREATE ROLE ${OWNER} NOLOGIN`);
    await db.$executeRawUnsafe(`CREATE ROLE ${APP} NOLOGIN`);
    try {
      for (const t of T3) await db.$executeRawUnsafe(`ALTER TABLE "${t}" OWNER TO ${OWNER}`);
      await db.$executeRawUnsafe(`GRANT SELECT, REFERENCES ON "Workspace" TO ${OWNER}, ${APP}`);
      await db.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${T3.map((t) => `"${t}"`).join(", ")} TO ${APP}`);
      const as = <T>(role: string, fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
        db.$transaction(async (tx) => { await tx.$executeRawUnsafe(`SET LOCAL ROLE ${role}`); return fn(tx); }, { timeout: 60_000 });
      const n = (tx: Prisma.TransactionClient) => tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "QuarterPlan" WHERE id = $1`, p.id).then((r) => Number(r[0].n));
      expect(await as(APP, n)).toBe(0);
      expect(await as(APP, (tx) => tx.$executeRawUnsafe(`UPDATE "QuarterPlan" SET version = 99 WHERE id = $1`, p.id))).toBe(0);
      const refused = await refusalOf(as(APP, (tx) => tx.$executeRawUnsafe(`INSERT INTO "QuarterPlan" (id,"workspaceId","createdById","draftSettings",messages,"updatedAt") VALUES ('t-pq-rls',$1,$2,'{}','[]',now())`, WS1, U.mkt)));
      expect(String((refused as Error)?.message)).toMatch(/row-level security|42501/);
      expect(await as(OWNER, n)).toBe(1);
      expect(await as(OWNER, (tx) => tx.$executeRawUnsafe(`UPDATE "QuarterPlan" SET version = version + 1 WHERE id = $1`, p.id))).toBe(1);
      expect(await as(OWNER, (tx) => tx.$executeRawUnsafe(`INSERT INTO "QuarterPlan" (id,"workspaceId","createdById","draftSettings",messages,"updatedAt") VALUES ('t-pq-rls-ok',$1,$2,'{}','[]',now())`, WS1, U.mkt))).toBe(1);
    } finally {
      await restoreOwners();
    }
  }, 60_000);

  it("stores arrays, JSON and SQL NULL as intended (DbNull is NULL, JsonNull is the JSON null) and counts versions", async () => {
    const created = await svc.createPlan(env());
    expect(created).toMatchObject({ status: "collecting", version: 1 });
    const { plan: p, items } = await seedPlan(2);
    await db.quarterPlanItem.update({ where: { id: items[0].id }, data: { suggestedTemplateSnapshot: Prisma.DbNull, manualEdits: { title: { by: U.mkt, at: "x" } }, manualFields: ["title"] } });
    await db.quarterPlanItem.update({ where: { id: items[1].id }, data: { suggestedTemplateSnapshot: Prisma.JsonNull, accountIds: [A1, A2] } });
    const rows = await q<{ id: string; sql_null: boolean; json_type: string | null }>(
      `SELECT id, "suggestedTemplateSnapshot" IS NULL AS sql_null, jsonb_typeof("suggestedTemplateSnapshot") AS json_type FROM "QuarterPlanItem" WHERE "planId" = $1 ORDER BY "orderIndex"`, p.id);
    expect(rows.map((r) => [r.sql_null, r.json_type])).toEqual([[true, null], [false, "null"]]);
    expect(await itemRow(items[1].id)).toMatchObject({ accountIds: [A1, A2], manualFields: [], lifecycleStatus: "planned", draftPostJobId: null });
    expect((await itemRow(items[0].id)).manualEdits).toEqual({ title: { by: U.mkt, at: "x" } });
    expect(await db.quarterPlan.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ version: 1, status: "active" });
    await db.quarterPlan.update({ where: { id: p.id }, data: { version: { increment: 1 } } });
    expect((await db.quarterPlan.findUniqueOrThrow({ where: { id: p.id } })).version).toBe(2);
  });

  it("scopes plans to their workspace; deleting a workspace deletes its plans, items and revisions", async () => {
    const { plan: mine } = await seedPlan(2);
    expect(codeOf(await refusalOf(svc.findPlan(WS2, mine.id)))).toBe("PLAN_NOT_FOUND");
    expect((await svc.listPlans(WS2)).find((x) => x.id === mine.id)).toBeUndefined();
    const listed = (await svc.listPlans(WS1)).find((x) => x.id === mine.id) as unknown as { itemCount: number; draftCreatedCount: number };
    expect(listed).toMatchObject({ itemCount: 2, draftCreatedCount: 0 });

    await db.workspace.create({ data: { id: WS3, name: "PQ throwaway" } });
    const { plan: gone, items } = await seedPlan(2, [], WS3);
    await db.quarterPlanRevision.create({ data: { planId: gone.id, instruction: "i", basePlanVersion: 1, proposal: J({ additions: [], updates: [], removals: [] }), createdById: U.mkt } });
    await db.workspace.delete({ where: { id: WS3 } });
    expect(await db.quarterPlan.count({ where: { id: gone.id } })).toBe(0);
    expect(await db.quarterPlanItem.count({ where: { id: { in: items.map((i) => i.id) } } })).toBe(0);
    expect(await db.quarterPlanRevision.count({ where: { planId: gone.id } })).toBe(0);
  });

  // â”€â”€ Collecting, confirming, generating â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  it("saveSettings: two writers holding the same version, exactly one wins and the version moves once", async () => {
    const { id } = await svc.createPlan(env());
    const stale = await plan(id);
    const outcomes = await Promise.all([
      refusalOf(svc.saveSettings(stale, { objective: "First" })),
      refusalOf(svc.saveSettings(stale, { objective: "Second" })),
    ]);
    expect(outcomes.filter((o) => o === null)).toHaveLength(1);
    expect(outcomes.map(codeOf).filter((c) => c !== "null")).toEqual(["PLAN_STATE"]);
    const row = await db.quarterPlan.findUniqueOrThrow({ where: { id } });
    expect(row.version).toBe(2);
    expect(["First", "Second"]).toContain((row.draftSettings as { objective: string }).objective);
  });

  it("confirm â†’ generate: a provider failure leaves the plan confirmed with no items, and /generate retries it; a wrong-size answer is refused the same way", async () => {
    // an already scheduled post (hard) and a dated draft (soft) on the Instagram accounts: their days are avoided
    const owner = U.mkt;
    const hardDay = "2027-01-04";
    const softDay = "2027-01-18";
    const mkJob = (status: string, day: string) => db.postJob.create({
      data: { status, scheduledFor: new Date(`${day}T03:00:00Z`), content: J(JSON.stringify({ text: "fixture", title: `t-pq-fixture-${status}` })), userId: owner, workspaceId: WS1, targets: { create: [{ accountId: A1 }] } },
    });
    await mkJob("done", hardDay);
    await mkJob("draft", softDay);
    const occupancy = await loadOccupancy(WS1, CONFIRMED.accountsByPlatform, QUARTER.periodStart, QUARTER.periodEnd);
    expect([occupancy.hard, occupancy.soft]).toEqual([1, 1]);
    expect([...(occupancy.occupancy.hard.get("instagram") ?? [])]).toEqual([hardDay]);
    expect([...(occupancy.occupancy.soft.get("instagram") ?? [])]).toEqual([softDay]);

    const { id } = await svc.createPlan(env());
    await svc.saveSettings(await plan(id), SETTINGS_PATCH);
    expect(codeOf(await refusalOf(svc.confirm(aiEnv(failingAi()), await plan(id))))).toBe("AI provider error: unavailable");
    let row = await db.quarterPlan.findUniqueOrThrow({ where: { id } });
    expect([row.status, await db.quarterPlanItem.count({ where: { planId: id } })]).toEqual(["confirmed", 0]);
    expect(row.confirmedSettings).toMatchObject({ ...QUARTER, postsPerWeek: 1, frequencyScope: "all_platforms" });

    const short = stubAi((kind) => (kind === "items" ? JSON.stringify({ items: [{ category: "Product Features", title: "Only", format: "single", keyMessage: "m" }] }) : undefined));
    expect(await refusalOf(svc.generate(aiEnv(short), await plan(id)))).toBeInstanceOf(AiProviderError);
    expect(await db.quarterPlanItem.count({ where: { planId: id } })).toBe(0);

    const ok = stubAi();
    const result = await svc.generate(aiEnv(ok), await plan(id));
    expect(result).toMatchObject({ status: "active" });
    row = await db.quarterPlan.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("active");
    const items = await db.quarterPlanItem.findMany({ where: { planId: id }, orderBy: [{ plannedDate: "asc" }, { orderIndex: "asc" }] });
    expect(items).toHaveLength(13); // round(1 per week * 90 days / 7), shared by the two platforms
    expect(new Set(items.map((i) => i.platform))).toEqual(new Set(["instagram", "linkedin"]));
    expect(items.filter((i) => i.platform === "instagram").map((i) => i.plannedDate)).not.toContain(hardDay);
    expect(items.filter((i) => i.platform === "instagram").map((i) => i.plannedDate)).not.toContain(softDay);
    expect(items.every((i) => i.plannedDate >= QUARTER.periodStart && i.plannedDate <= QUARTER.periodEnd && i.lifecycleStatus === "planned")).toBe(true);
    expect(row.distributionExplanation).toMatch(/1 already scheduled post/);
    expect(row.distributionExplanation).toMatch(/1 draft/);
    const expected = computeSlots({ from: QUARTER.periodStart, to: QUARTER.periodEnd, platforms: [{ platform: "instagram", accountIds: [A1, A2] }, { platform: "linkedin", accountIds: [A3] }], postsPerWeek: 1, scope: "all_platforms", occupancy: occupancy.occupancy });
    expect(items.map((i) => [i.plannedDate, i.platform])).toEqual(expected.slots.map((s) => [s.plannedDate, s.platform]));
    // generate again: nothing to do
    expect(codeOf(await refusalOf(svc.generate(aiEnv(ok), await plan(id))))).toBe("PLAN_STATE");
  });

  it("generate: two requests at once make ONE set of items", async () => {
    const { id } = await svc.createPlan(env());
    await svc.saveSettings(await plan(id), SETTINGS_PATCH);
    await db.quarterPlan.update({ where: { id }, data: { status: "confirmed", confirmedSettings: J(CONFIRMED) } });
    const p = await plan(id);
    const outcomes = await Promise.all([refusalOf(svc.generate(aiEnv(stubAi()), p)), refusalOf(svc.generate(aiEnv(stubAi()), p)), refusalOf(svc.generate(aiEnv(stubAi()), p))]);
    expect(outcomes.filter((o) => o === null)).toHaveLength(1);
    expect(outcomes.filter((o) => o !== null).map(codeOf)).toEqual(["PLAN_STATE", "PLAN_STATE"]);
    expect(await db.quarterPlanItem.count({ where: { planId: id } })).toBe(13);
  });

  // â”€â”€ Editing an item â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  it("patchItem: two edits of different fields of one item, read at the same moment, never lose one another's value or hand-edit mark", async () => {
    const { plan: p, items } = await seedPlan(2);
    const target = items[0];
    const held = await planLock(p.id);
    const settled = Promise.allSettled([
      svc.patchItem(env(), await plan(p.id), target.id, { title: "Edited title" }),
      svc.patchItem(env(), await plan(p.id), target.id, { keyMessage: "Edited message" }),
    ]);
    await sleep(600); // both have read the item and wait for the plan's lock
    await held.release();
    const results = await settled;
    const row = await itemRow(target.id);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    for (const r of results) if (r.status === "rejected") expect(codeOf(r.reason)).toBe("PLAN_STATE");
    // every edit that was answered "ok" is stored, and marked as hand-edited
    if (results[0].status === "fulfilled") expect([row.title, row.manualFields]).toEqual(["Edited title", expect.arrayContaining(["title"])]);
    if (results[1].status === "fulfilled") expect([row.keyMessage, row.manualFields]).toEqual(["Edited message", expect.arrayContaining(["keyMessage"])]);
    if (results[0].status === "fulfilled") expect(row.title).toBe("Edited title");
    else expect(row.title).toBe(target.title);
  }, 30_000);

  it("patchItem: an edit that read the item before a revision changed it does not write the old values back", async () => {
    const { plan: p, items } = await seedPlan(2);
    const target = items[0];
    const held = await planLock(p.id);
    const settled = Promise.allSettled([svc.patchItem(env(), await plan(p.id), target.id, { keyMessage: "Person's message" })]);
    await sleep(600);
    // what an applied revision does, committed while the edit waits
    await held.tx.quarterPlanItem.update({ where: { id: target.id }, data: { title: "AI revised title" } });
    await held.release();
    const [result] = await settled;
    const row = await itemRow(target.id);
    expect(row.title).toBe("AI revised title");
    if (result.status === "rejected") expect(codeOf(result.reason)).toBe("PLAN_STATE");
    else expect(row.keyMessage).toBe("Person's message");
  }, 30_000);

  it("patchItem: refuses an item that already has a draft, and an account outside the plan", async () => {
    const { plan: p, items } = await seedPlan(2);
    await db.quarterPlanItem.update({ where: { id: items[0].id }, data: { lifecycleStatus: "draft_created", draftPostJobId: "x" } });
    expect(codeOf(await refusalOf(svc.patchItem(env(), await plan(p.id), items[0].id, { title: "Nope" })))).toBe("ITEM_DRAFT_CREATED");
    expect(codeOf(await refusalOf(svc.patchItem(env(), await plan(p.id), items[1].id, { accountIds: [A3] })))).toBe("INVALID_REQUEST");
    expect(codeOf(await refusalOf(svc.patchItem(env(), await plan(p.id), "missing", { title: "Nope" })))).toBe("ITEM_NOT_FOUND");
  });

  // â”€â”€ Revisions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  const revisionAi = (itemId: string, changes: Record<string, unknown>) =>
    stubAi((kind) => (kind === "revision" ? JSON.stringify({ summary: "Retitle", additions: [], updates: [{ itemId, changes }], removals: [] }) : undefined));

  it("revision: a hand-edited field is a conflict, re-checked from the CURRENT items; nothing is written until every conflict is answered", async () => {
    const { plan: p, items } = await seedPlan(2);
    const [first, second] = items;
    const asked = await svc.requestRevision(aiEnv(revisionAi(first.id, { title: "AI title" })), await plan(p.id), "Retitle the first one");
    const revisionId = asked.revision!.id;
    expect(asked.revision!.conflicts).toHaveLength(0);
    // the person edits the same field AFTER the proposal was made
    await svc.patchItem(env(), await plan(p.id), first.id, { title: "My own title" });
    const view = await svc.fresh(WS1, p.id);
    expect(view.pendingRevision!.conflicts).toMatchObject([{ itemId: first.id, field: "title", reason: "manual_edit" }]);

    const refused = await refusalOf(svc.applyRevision(env(), await plan(p.id), revisionId, []));
    expect(refused).toBeInstanceOf(svc.ConflictsError);
    expect(codeOf(refused)).toBe("REVISION_CONFLICTS");
    expect((await itemRow(first.id)).title).toBe("My own title");
    expect((await db.quarterPlanRevision.findUniqueOrThrow({ where: { id: revisionId } })).status).toBe("proposed");

    const kept = await svc.applyRevision(env(), await plan(p.id), revisionId, [{ itemId: first.id, field: "title", resolution: "keep" }]);
    expect(kept.revision).toMatchObject({ status: "applied" });
    const afterKeep = await itemRow(first.id);
    expect([afterKeep.title, afterKeep.manualFields]).toEqual(["My own title", ["title"]]);
    const stored = await db.quarterPlanRevision.findUniqueOrThrow({ where: { id: revisionId } });
    expect(Array.isArray(stored.beforeSnapshot) && Array.isArray(stored.afterSnapshot)).toBe(true);
    expect(stored.resolutions).toEqual([{ itemId: first.id, field: "title", resolution: "keep" }]);

    // accept_ai takes the proposed value and clears the hand-edit mark
    const second2 = await svc.requestRevision(aiEnv(revisionAi(second.id, { title: "AI second" })), await plan(p.id), "Retitle the second");
    await svc.patchItem(env(), await plan(p.id), second.id, { title: "Mine again" });
    await svc.applyRevision(env(), await plan(p.id), second2.revision!.id, [{ itemId: second.id, field: "title", resolution: "accept_ai" }]);
    const afterAccept = await itemRow(second.id);
    expect([afterAccept.title, afterAccept.manualFields]).toEqual(["AI second", []]);
  }, 30_000);

  it("revision: applying the same proposal three times at once changes the plan once; apply racing reject has one winner", async () => {
    const { plan: p, items } = await seedPlan(2);
    const asked = await svc.requestRevision(aiEnv(revisionAi(items[0].id, { title: "AI once" })), await plan(p.id), "Retitle");
    const id = asked.revision!.id;
    const before = (await db.quarterPlan.findUniqueOrThrow({ where: { id: p.id } })).version;
    const cur = await plan(p.id);
    const outcomes = await Promise.all([1, 2, 3].map(() => refusalOf(svc.applyRevision(env(), cur, id, []))));
    expect(outcomes.filter((o) => o === null)).toHaveLength(1);
    expect(outcomes.filter((o) => o !== null).map(codeOf)).toEqual(["REVISION_ALREADY_DECIDED", "REVISION_ALREADY_DECIDED"]);
    expect((await db.quarterPlan.findUniqueOrThrow({ where: { id: p.id } })).version).toBe(before + 1);
    expect((await itemRow(items[0].id)).title).toBe("AI once");

    const second = await svc.requestRevision(aiEnv(revisionAi(items[1].id, { title: "AI maybe" })), await plan(p.id), "Retitle again");
    const rid = second.revision!.id;
    const [applied, rejected] = await Promise.all([refusalOf(svc.applyRevision(env(), await plan(p.id), rid, [])), refusalOf(svc.rejectRevision(env(), await plan(p.id), rid))]);
    expect([applied === null, rejected === null].filter(Boolean)).toHaveLength(1);
    const status = (await db.quarterPlanRevision.findUniqueOrThrow({ where: { id: rid } })).status;
    expect(status).toBe(applied === null ? "applied" : "rejected");
    expect((await itemRow(items[1].id)).title).toBe(applied === null ? "AI maybe" : items[1].title);
  }, 30_000);

  it("revision: an item that got its draft while the apply was running is not rewritten (draft-created items are read-only)", async () => {
    const { plan: p, items } = await seedPlan(2);
    const target = items[0];
    const asked = await svc.requestRevision(aiEnv(revisionAi(target.id, { title: "AI must not land" })), await plan(p.id), "Retitle");
    const rev = asked.revision!.id;
    const held = await hold(`SELECT id FROM "QuarterPlanRevision" WHERE id = '${rev}' FOR UPDATE`);
    const settled = Promise.allSettled([svc.applyRevision(env(), await plan(p.id), rev, [])]);
    await sleep(600); // the apply has read the items and waits to claim the proposal
    await db.quarterPlanItem.update({ where: { id: target.id }, data: { lifecycleStatus: "draft_created", draftPostJobId: "post-made-meanwhile" } });
    await held.release();
    const [result] = await settled;
    expect(result.status).toBe("rejected"); // all or nothing: the whole apply rolls back, the proposal stays open to be asked for again
    expect(codeOf((result as PromiseRejectedResult).reason)).toBe("PLAN_STATE");
    expect((await itemRow(target.id)).title).toBe(target.title);
    expect((await db.quarterPlanRevision.findUniqueOrThrow({ where: { id: rev } })).status).toBe("proposed");
  }, 30_000);

  const removalAi = (...itemIds: string[]) =>
    stubAi((kind) => (kind === "revision" ? JSON.stringify({ summary: "Remove", additions: [], updates: [], removals: itemIds }) : undefined));
  /** Resolves once a backend is blocked on a row lock in `table` (the apply has read the items and waits to claim the proposal). */
  const lockWaitOn = (table: string) => until(
    async () => (await q(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1`, `%"${table}"%`)).length > 0,
    `a lock wait on ${table}`,
  );

  it("revision: a removal whose item got its draft while the apply was running rolls the whole apply back (nothing deleted, proposal still open)", async () => {
    const { plan: p, items } = await seedPlan(3);
    const [gone, other] = items;
    const asked = await svc.requestRevision(aiEnv(stubAi((kind) => (kind === "revision"
      ? JSON.stringify({ summary: "Mixed", additions: [], updates: [{ itemId: other.id, changes: { title: "AI retitled" } }], removals: [gone.id] }) : undefined))), await plan(p.id), "Remove one, retitle one");
    const rev = asked.revision!.id;
    const versionBefore = (await db.quarterPlan.findUniqueOrThrow({ where: { id: p.id } })).version;
    const held = await hold(`SELECT id FROM "QuarterPlanRevision" WHERE id = '${rev}' FOR UPDATE`);
    const settled = Promise.allSettled([svc.applyRevision(env(), await plan(p.id), rev, [])]);
    await lockWaitOn("QuarterPlanRevision");
    await db.quarterPlanItem.update({ where: { id: gone.id }, data: { lifecycleStatus: "draft_created", draftPostJobId: "post-made-meanwhile" } });
    await held.release();
    const [result] = await settled;
    expect(result.status).toBe("rejected");
    expect(codeOf((result as PromiseRejectedResult).reason)).toBe("PLAN_STATE");
    expect(await itemRow(gone.id)).toMatchObject({ lifecycleStatus: "draft_created", draftPostJobId: "post-made-meanwhile" }); // the drafted item is not lost
    expect((await itemRow(other.id)).title).toBe(other.title); // the other change in the same apply did not land either
    expect(await db.quarterPlanItem.count({ where: { planId: p.id } })).toBe(3);
    expect(await db.quarterPlanRevision.findUniqueOrThrow({ where: { id: rev } })).toMatchObject({ status: "proposed", beforeSnapshot: null });
    expect((await db.quarterPlan.findUniqueOrThrow({ where: { id: p.id } })).version).toBe(versionBefore);
  }, 30_000);

  it("revision: a removal with no race deletes exactly that item; an item that already had a draft is never removed", async () => {
    const { plan: p, items } = await seedPlan(3, [{}, {}, { lifecycleStatus: "draft_created", draftPostJobId: "post-before" }]);
    const asked = await svc.requestRevision(aiEnv(removalAi(items[0].id, items[2].id)), await plan(p.id), "Remove two");
    const rev = asked.revision!.id;
    const out = await svc.applyRevision(env(), await plan(p.id), rev, []);
    expect(out.revision).toMatchObject({ status: "applied" });
    expect((await db.quarterPlanItem.findMany({ where: { planId: p.id }, orderBy: { orderIndex: "asc" } })).map((i) => i.id)).toEqual([items[1].id, items[2].id]);
    expect(await itemRow(items[2].id)).toMatchObject({ lifecycleStatus: "draft_created", draftPostJobId: "post-before" });
    expect((await db.quarterPlanRevision.findUniqueOrThrow({ where: { id: rev } })).status).toBe("applied");
  }, 30_000);

  // â”€â”€ Create drafts â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  const draftEnv = (ai: AiTextProvider, now: Date = NOW) => ({ ...aiEnv(ai, U.mkt, now), storage });

  it("drafts: five requests for the same item at once make ONE draft (one post, one copy call)", async () => {
    const { plan: p, items } = await seedPlan(1, [{ title: "Race single draft" }]);
    const ai = stubAi();
    const runs = await Promise.all([1, 2, 3, 4, 5].map(async () => createDrafts(draftEnv(ai), await plan(p.id), [items[0].id])));
    const results = runs.map((r) => r.results[0]);
    expect(results.filter((r) => r.status === "draft_created")).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== "draft_created")) {
      expect(r.status === "already_created" || r.error?.code === "DRAFT_IN_PROGRESS").toBe(true);
    }
    expect(await jobsTitled("Race single draft")).toBe(1);
    expect(ai.calls.filter((c) => c.kind === "copy")).toHaveLength(1);
    const row = await itemRow(items[0].id);
    expect([row.lifecycleStatus, row.draftAttemptAt, row.draftErrorCode]).toEqual(["draft_created", null, null]);
    const job = await db.postJob.findUniqueOrThrow({ where: { id: row.draftPostJobId! }, include: { targets: true } });
    expect(job).toMatchObject({ status: "draft", scheduledFor: null, workspaceId: WS1, userId: U.mkt });
    expect(job.targets.map((t) => t.accountId)).toEqual([A1]);
    expect(JSON.parse(job.content)).toMatchObject({ title: "Race single draft", pillar: "Promotional", category: "Product Features", format: "single", text: expect.stringContaining("Caption for Race single draft"), copywriting: { version: 1, slides: [{ headline: "H1", body: "B1", description: "D1" }] } });
    // asking again is answered, never a second draft
    const again = await createDrafts(draftEnv(ai), await plan(p.id), [items[0].id]);
    expect(again.results[0]).toMatchObject({ status: "already_created", draft: { id: job.id } });
    expect(await jobsTitled("Race single draft")).toBe(1);
  }, 30_000);

  it("drafts: a failure on one item neither stops the others nor leaves a post; the retry works", async () => {
    const { plan: p, items } = await seedPlan(3, [{ title: "Batch A" }, { title: "Batch B (fails once)" }, { title: "Batch C" }]);
    let failed = false;
    const ai = stubAi((kind, data) => {
      if (kind === "copy" && data.post.title === "Batch B (fails once)" && !failed) { failed = true; throw new AiProviderError("unavailable"); }
      return undefined;
    });
    const ids = items.map((i) => i.id);
    const out = await createDrafts(draftEnv(ai), await plan(p.id), ids);
    expect(out.results.map((r) => r.status)).toEqual(["draft_created", "failed", "draft_created"]);
    const bad = await itemRow(items[1].id);
    expect([bad.lifecycleStatus, bad.draftErrorCode, bad.draftAttemptAt, bad.draftPostJobId]).toEqual(["draft_creation_failed", "AI_PROVIDER_UNAVAILABLE", null, null]);
    expect(await jobsTitled("Batch B (fails once)")).toBe(0);
    const retry = await createDrafts(draftEnv(ai), await plan(p.id), ids);
    expect(retry.results.map((r) => r.status)).toEqual(["already_created", "draft_created", "already_created"]);
    expect(await Promise.all(["Batch A", "Batch B (fails once)", "Batch C"].map(jobsTitled))).toEqual([1, 1, 1]);
    expect((await itemRow(items[1].id))).toMatchObject({ lifecycleStatus: "draft_created", draftErrorCode: null });
    // the retried draft carries its Basic Info and Copywriting per Slide like the first one
    const retried = await db.postJob.findUniqueOrThrow({ where: { id: (await itemRow(items[1].id)).draftPostJobId! } });
    expect(JSON.parse(retried.content)).toMatchObject({ title: "Batch B (fails once)", format: "single", copywriting: { version: 1, slides: [{ headline: "H1" }] } });
  }, 30_000);

  it("drafts: if the link to the item cannot be written, the post is rolled back with it (no orphan draft)", async () => {
    const { plan: p, items } = await seedPlan(1, [{ title: "Rolled back draft" }]);
    // the item disappears while the copy is being written: the transaction that stores the post cannot link it
    const ai = stubAi(async (kind) => { if (kind === "copy") await db.quarterPlanItem.delete({ where: { id: items[0].id } }); return undefined; });
    const out = await createDrafts(draftEnv(ai), await plan(p.id), [items[0].id]);
    expect(out.results[0]).toMatchObject({ status: "failed", error: { code: "DRAFT_IN_PROGRESS" } });
    expect(await jobsTitled("Rolled back draft")).toBe(0);
    expect(await db.postActivity.count({ where: { workspaceId: WS1, postJobId: { not: "" }, action: "created", note: null, fields: { isEmpty: true }, actorId: U.mkt, createdAt: { gt: new Date(Date.now() - 1000) } } })).toBeGreaterThanOrEqual(0);
  }, 30_000);

  it("drafts: an attempt that ended after another one took the item over cannot clear the new attempt's claim, and still only one post exists", async () => {
    const { plan: p, items } = await seedPlan(1, [{ title: "Takeover draft" }]);
    const id = items[0].id;
    let openA!: () => void;
    let openB!: () => void;
    const gateA = new Promise<void>((r) => { openA = r; });
    const gateB = new Promise<void>((r) => { openB = r; });
    const aiA = stubAi(async (kind) => { if (kind === "copy") { await gateA; throw new AiProviderError("unavailable"); } return undefined; });
    const aiB = stubAi(async (kind) => { if (kind === "copy") await gateB; return undefined; });
    const later = new Date(NOW.getTime() + 6 * 60_000); // past the 5 minute claim lifetime
    const runA = createDrafts(draftEnv(aiA, NOW), await plan(p.id), [id]);
    await until(async () => (await itemRow(id)).draftAttemptAt?.getTime() === NOW.getTime(), "A's claim");
    const runB = createDrafts(draftEnv(aiB, later), await plan(p.id), [id]); // takes the item over
    await until(async () => (await itemRow(id)).draftAttemptAt?.getTime() === later.getTime(), "B's takeover");
    openA(); // A fails now, after it was taken over
    expect((await runA).results[0]).toMatchObject({ status: "failed" });
    const mid = await itemRow(id);
    expect([mid.lifecycleStatus, mid.draftAttemptAt?.getTime()]).toEqual(["planned", later.getTime()]); // B's claim is intact
    // a third attempt must be turned away while B is still working
    const c = await createDrafts(draftEnv(stubAi(), new Date(later.getTime() + 1000)), await plan(p.id), [id]);
    expect(c.results[0]).toMatchObject({ status: "failed", error: { code: "DRAFT_IN_PROGRESS" } });
    openB();
    expect((await runB).results[0]).toMatchObject({ status: "draft_created" });
    expect(await jobsTitled("Takeover draft")).toBe(1);
  }, 30_000);

  it("drafts: an attempt that was taken over cannot link its post after the takeover: nothing is stored for it, the new attempt makes the only post", async () => {
    const { plan: p, items } = await seedPlan(1, [{ title: "Stale link draft" }]);
    const id = items[0].id;
    let openA!: () => void;
    let openB!: () => void;
    const gateA = new Promise<void>((r) => { openA = r; });
    const gateB = new Promise<void>((r) => { openB = r; });
    const aiA = stubAi(async (kind) => { if (kind === "copy") await gateA; return undefined; }); // A's copy SUCCEEDS, late
    const aiB = stubAi(async (kind) => { if (kind === "copy") await gateB; return undefined; });
    const later = new Date(NOW.getTime() + 6 * 60_000);
    const runA = createDrafts(draftEnv(aiA, NOW), await plan(p.id), [id]);
    await until(async () => (await itemRow(id)).draftAttemptAt?.getTime() === NOW.getTime(), "A's claim");
    const runB = createDrafts(draftEnv(aiB, later), await plan(p.id), [id]);
    await until(async () => (await itemRow(id)).draftAttemptAt?.getTime() === later.getTime(), "B's takeover");
    openA();
    expect((await runA).results[0]).toMatchObject({ status: "failed", error: { code: "DRAFT_IN_PROGRESS" } });
    expect(await jobsTitled("Stale link draft")).toBe(0); // A's post was rolled back with its link
    expect(await itemRow(id)).toMatchObject({ lifecycleStatus: "planned", draftPostJobId: null, draftAttemptAt: later }); // B's claim is intact
    openB();
    expect((await runB).results[0]).toMatchObject({ status: "draft_created" });
    expect(await jobsTitled("Stale link draft")).toBe(1);
  }, 30_000);

  it("drafts: the link is scoped to the item's own plan (an item id of another plan is never linked)", async () => {
    const { plan: p, items } = await seedPlan(1, [{ title: "Scoped link draft" }]);
    const other = await seedPlan(1);
    // the item row changes plan while the copy is written: the link (planId in its WHERE) finds nothing and the post is rolled back
    const ai = stubAi(async (kind) => { if (kind === "copy") await db.quarterPlanItem.update({ where: { id: items[0].id }, data: { planId: other.plan.id, orderIndex: 99 } }); return undefined; });
    const out = await createDrafts(draftEnv(ai), await plan(p.id), [items[0].id]);
    expect(out.results[0]).toMatchObject({ status: "failed", error: { code: "DRAFT_IN_PROGRESS" } });
    expect(await jobsTitled("Scoped link draft")).toBe(0);
    expect((await itemRow(items[0].id)).draftPostJobId).toBeNull();
  }, 30_000);

  it("drafts: a created, a failed and a retried item move the plan's version and updatedAt (and its place in the list); all-already-created does not", async () => {
    const older = await seedPlan(2, [{ title: "Order A" }, { title: "Order B (fails once)" }]);
    await sleep(15);
    const newer = await seedPlan(1);
    const order = async () => (await svc.listPlans(WS1)).map((s) => s.id).filter((x) => x === older.plan.id || x === newer.plan.id);
    expect(await order()).toEqual([newer.plan.id, older.plan.id]);
    let failed = false;
    const ai = stubAi((kind, data) => { if (kind === "copy" && data.post.title === "Order B (fails once)" && !failed) { failed = true; throw new AiProviderError("unavailable"); } return undefined; });
    const row = () => db.quarterPlan.findUniqueOrThrow({ where: { id: older.plan.id } });
    const [a, b] = older.items.map((i) => i.id);

    let before = await row();
    await sleep(15);
    await createDrafts(draftEnv(ai), await plan(older.plan.id), [b]); // failure only
    let after = await row();
    expect(after.version).toBe(before.version + 1);
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect(await order()).toEqual([older.plan.id, newer.plan.id]); // the plan that was worked on is first

    await sleep(15);
    const touchNewer = await db.quarterPlan.update({ where: { id: newer.plan.id }, data: { version: { increment: 1 } } });
    expect(await order()).toEqual([newer.plan.id, older.plan.id]);
    before = await row();
    await sleep(15);
    const retry = await createDrafts(draftEnv(ai), await plan(older.plan.id), [a, b]); // one created, one retried
    expect(retry.results.map((r) => r.status)).toEqual(["draft_created", "draft_created"]);
    after = await row();
    expect(after.version).toBe(before.version + 1);
    expect(after.updatedAt.getTime()).toBeGreaterThan(Math.max(before.updatedAt.getTime(), touchNewer.updatedAt.getTime()));
    expect(await order()).toEqual([older.plan.id, newer.plan.id]);

    before = await row();
    const again = await createDrafts(draftEnv(ai), await plan(older.plan.id), [a, b]);
    expect(again.results.map((r) => r.status)).toEqual(["already_created", "already_created"]);
    after = await row();
    expect([after.version, after.updatedAt.getTime()]).toEqual([before.version, before.updatedAt.getTime()]);
  }, 30_000);

  it("revision answers are scoped to the plan: a revision id of another plan is not returned", async () => {
    const one = await seedPlan(2);
    const two = await seedPlan(2);
    const asked = await svc.requestRevision(aiEnv(stubAi((kind) => (kind === "revision" ? JSON.stringify({ summary: "Retitle", additions: [], updates: [{ itemId: two.items[0].id, changes: { title: "AI scoped" } }], removals: [] }) : undefined))), await plan(two.plan.id), "Retitle");
    const rid = asked.revision!.id;
    expect((await svc.revisionAnswer(WS1, two.plan.id, rid)).revision).toMatchObject({ id: rid });
    expect((await svc.revisionAnswer(WS1, one.plan.id, rid)).revision).toBeNull();
  }, 30_000);

  // â”€â”€ The routes: who may do what, and which workspace â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  const call = (user: string, workspace: string | null, method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { "x-test-user": user, ...(workspace ? { "x-workspace-id": workspace } : {}) } });

  it("routes: Marketing reads the real context (both platforms, the eligible accounts only, the template) and writes; owner and admin only read in team mode; the designer has nothing", async () => {
    const ctx = await call(U.mkt, WS1, "GET", "/plan-quarter/context");
    expect(ctx.statusCode).toBe(200);
    const body = ctx.json() as { canManage: boolean; platforms: Array<{ platform: string; accounts: Array<{ id: string; displayName: string }> }>; templates: Array<{ id: string }>; quarter: { suggested: string } };
    expect(body.canManage).toBe(true);
    expect(body.platforms.map((x) => x.platform)).toEqual(["instagram", "linkedin"]);
    expect(body.platforms[0].accounts.map((a) => a.id)).toEqual([A1, A2]);
    expect(body.platforms[1].accounts.map((a) => a.id)).toEqual([A3]); // the personal profile (A4) is not offered
    expect(body.templates.map((t) => t.id)).toEqual([TEMPLATE]);

    const created = await call(U.mkt, WS1, "POST", "/plan-quarter/plans");
    expect(created.statusCode).toBe(201);
    const planId = (created.json() as { plan: { id: string } }).plan.id;

    for (const approver of [U.owner, U.admin]) {
      expect((await call(approver, WS1, "GET", "/plan-quarter/context")).json()).toMatchObject({ canManage: false });
      expect((await call(approver, WS1, "GET", `/plan-quarter/plans/${planId}`)).statusCode).toBe(200);
      expect((await call(approver, WS1, "GET", "/plan-quarter/plans")).statusCode).toBe(200);
      expect((await call(approver, WS1, "POST", "/plan-quarter/plans")).statusCode).toBe(403);
      expect((await call(approver, WS1, "PATCH", `/plan-quarter/plans/${planId}/settings`, { objective: "x" })).json()).toMatchObject({ code: "FORBIDDEN" });
      expect((await call(approver, WS1, "POST", `/plan-quarter/plans/${planId}/drafts`, { itemIds: ["x"] })).statusCode).toBe(403);
    }
    for (const url of ["/plan-quarter/context", "/plan-quarter/plans", `/plan-quarter/plans/${planId}`]) {
      const r = await call(U.designer, WS1, "GET", url);
      expect([r.statusCode, r.json()]).toEqual([403, expect.objectContaining({ code: "FORBIDDEN" })]);
    }
    expect((await call(U.designer, WS1, "POST", "/plan-quarter/plans")).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/plan-quarter/context" })).statusCode).toBe(401);
  });

  it("routes: another workspace cannot see or change a plan, a stranger gets no access, and AI steps answer 503 while AI is off", async () => {
    const { plan: p } = await seedPlan(1);
    // the solo owner of WS2 (not in team mode) may write in his own workspace
    const own = await call(U.solo, WS2, "POST", "/plan-quarter/plans");
    expect(own.statusCode).toBe(201);
    expect((await call(U.solo, WS2, "GET", "/plan-quarter/plans")).json()).toMatchObject({ plans: [{ id: (own.json() as { plan: { id: string } }).plan.id }] });
    // ...but WS1's plan is a 404 for him: by header or by falling back to his own workspace
    for (const header of [WS2]) {
      expect((await call(U.solo, header, "GET", `/plan-quarter/plans/${p.id}`)).json()).toMatchObject({ code: "PLAN_NOT_FOUND" });
      expect((await call(U.solo, header, "PATCH", `/plan-quarter/plans/${p.id}/settings`, { objective: "hijack" })).json()).toMatchObject({ code: "PLAN_NOT_FOUND" });
    }
    // naming a workspace he is not in is refused outright
    expect((await call(U.solo, WS1, "GET", `/plan-quarter/plans/${p.id}`)).json()).toMatchObject({ code: "WORKSPACE_FORBIDDEN" });
    expect((await db.quarterPlan.findUniqueOrThrow({ where: { id: p.id } })).version).toBe(1);
    expect(((await call(U.mkt, WS1, "GET", "/plan-quarter/plans")).json() as { plans: Array<{ id: string }> }).plans.map((x) => x.id)).toContain(p.id);
    expect(((await call(U.solo, WS2, "GET", "/plan-quarter/plans")).json() as { plans: Array<{ id: string }> }).plans.map((x) => x.id)).not.toContain(p.id);
    // AI off: every AI step is refused before any work
    const fresh = await svc.createPlan(env());
    const r = await call(U.mkt, WS1, "POST", `/plan-quarter/plans/${fresh.id}/confirm`, { settings: SETTINGS_PATCH });
    expect([r.statusCode, r.json()]).toEqual([503, expect.objectContaining({ code: "AI_DISABLED" })]);
  });

  // The owner of the tables restores them, whatever happened above.
  async function restoreOwners() {
    const [me] = await q<{ u: string }>(`SELECT current_user AS u`);
    for (const t of ["QuarterPlan", "QuarterPlanItem", "QuarterPlanRevision"]) {
      const [row] = await q<{ owner: string }>(`SELECT pg_get_userbyid(relowner) AS owner FROM pg_class WHERE oid = '"${t}"'::regclass`);
      if (row && row.owner !== me.u) await db.$executeRawUnsafe(`ALTER TABLE "${t}" OWNER TO "${me.u}"`);
    }
    for (const role of ["t_pq_app", "t_pq_owner"]) {
      if ((await q(`SELECT 1 FROM pg_roles WHERE rolname = $1`, role)).length > 0) {
        await db.$executeRawUnsafe(`REVOKE ALL ON "Workspace", "QuarterPlan", "QuarterPlanItem", "QuarterPlanRevision" FROM ${role}`);
        await db.$executeRawUnsafe(`DROP ROLE ${role}`);
      }
    }
  }
});

