// GET /analytics/audience and PUT /analytics/audience-targets against a REAL PostgreSQL: the days of the month only (a date column), the
// stored followers of the readable accounts only (not a personal profile's, not another workspace's), and the target saved and read back.
// Runs only when TEST_DATABASE_URL is set and names a test database.
//   TEST_DATABASE_URL=postgresql://postgres:***@127.0.0.1:5432/posthive_test npx vitest run src/routes/analyticsAudienceDb.test.ts
import Fastify, { type FastifyInstance } from "fastify";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { encrypt } from "../lib/encryption.js";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);
if (URL) process.env.DATABASE_URL = URL; // lib/prisma.js reads this
process.env.ENCRYPTION_KEY ??= "0".repeat(64);

const h = vi.hoisted(() => ({ role: "owner" }));
vi.mock("../lib/auth/withAuth.js", async () => {
  const actual = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return { ...actual, withAuth: async () => {}, getUser: () => ({ id: "t-au-user" }), getWorkspaceId: () => "t-au-ws", getWorkspaceRole: async () => h.role };
});

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const WS = "t-au-ws", OTHER = "t-au-other", USER = "t-au-user";
let app: FastifyInstance;

describe.skipIf(!URL)("analytics audience on PostgreSQL", () => {
  const cleanup = async () => {
    for (const w of [WS, OTHER]) {
      await db.account.deleteMany({ where: { workspaceId: w } });
      await db.workspace.deleteMany({ where: { id: w } });
    }
    await db.user.deleteMany({ where: { id: USER } });
  };

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T05:00:00Z"));
    await cleanup();
    await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Audience" } });
    for (const w of [WS, OTHER]) await db.workspace.create({ data: { id: w, name: w } });
    const acct = (id: string, platform: string, workspaceId: string, extra: Record<string, unknown> = {}) => db.account.create({ data: { id, platform, displayName: platform, credentials: encrypt(JSON.stringify({ accessToken: "x", userId: "u", ...extra })), userId: USER, workspaceId } });
    await acct("t-au-ig", "instagram", WS);
    await acct("t-au-li", "linkedin", WS, { organizationUrn: "urn:li:organization:1" });
    await acct("t-au-li-me", "linkedin", WS, { personUrn: "urn:li:person:9" });
    await acct("t-au-ig2", "instagram", OTHER);

    const day = (accountId: string, d: string, followersGained: number) => db.accountDailyStats.create({ data: { accountId, day: new Date(`${d}T00:00:00Z`), followersGained, fetchedAt: new Date() } });
    await day("t-au-ig", "2026-11-30", 50); // the month before
    await day("t-au-ig", "2026-12-01", 4);
    await day("t-au-li", "2026-12-01", 6);
    await day("t-au-ig", "2026-12-18", 9); // today: the running month stops here
    await day("t-au-li-me", "2026-12-02", 99); // a personal profile is not read
    await day("t-au-ig2", "2026-12-02", 77); // another workspace

    const aud = (accountId: string, followers: number, demographics: unknown) => db.accountAudience.create({ data: { accountId, followers, followersAt: new Date(), demographics: demographics as never, demographicsAt: new Date("2026-12-18T00:00:00Z") } });
    await aud("t-au-ig", 3532, { gender: [{ key: "M", label: "Men", count: 64 }, { key: "F", label: "Women", count: 36 }] });
    await aud("t-au-li", 3066, { industry: [{ key: "urn:li:industry:56", label: "Mining", count: 53 }, { key: "urn:li:industry:96", label: "IT Services", count: 47 }] });
    await aud("t-au-li-me", 999, {});
    await aud("t-au-ig2", 111, {});

    const { analyticsAudienceRoutes } = await import("./analyticsAudience.js");
    app = Fastify();
    await app.register(analyticsAudienceRoutes);
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    vi.useRealTimers();
    await cleanup();
    await db.$disconnect();
  }, 60_000);

  const get = async (q = "") => (await app.inject({ method: "GET", url: `/analytics/audience${q}` })).json();

  it("the month's days and the followers now of this workspace's readable accounts only", async () => {
    const a = await get();
    expect(a.daily.days).toHaveLength(18);
    expect(a.daily.days[0]).toEqual({ day: "2026-12-01", instagram: 4, linkedin: 6 });
    expect(a.daily.days[1]).toEqual({ day: "2026-12-02", instagram: null, linkedin: null });
    expect(a.followers).toEqual({ instagram: { now: 3532, gained: 13 }, linkedin: { now: 3066, gained: 6 } });
    expect(a.instagram.facets.gender.map((r: { share: number }) => r.share)).toEqual([64, 36]);
  });

  it("the month before is its own", async () => {
    expect((await get("?month=2026-11")).followers.instagram.gained).toBe(50);
  });

  it("a target saved is read back: the rows are marked and the card has its number", async () => {
    const T = { industries: ["urn:li:industry:56"], seniorities: [] };
    expect((await app.inject({ method: "PUT", url: "/analytics/audience-targets", payload: { targets: T } })).statusCode).toBe(200);
    const a = await get();
    expect(a.targets).toEqual(T);
    expect(a.linkedin.targetFit).toEqual({ share: 53, industries: ["Mining"] });
    expect(a.linkedin.facets.industry[0]).toMatchObject({ label: "Mining", target: true });
    await app.inject({ method: "PUT", url: "/analytics/audience-targets", payload: { targets: null } });
    expect((await db.workspace.findUniqueOrThrow({ where: { id: WS } })).audienceTargets).toBeNull();
  });
});
