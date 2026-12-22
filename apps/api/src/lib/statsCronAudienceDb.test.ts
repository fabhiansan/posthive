// An account's followers (AccountAudience) against a REAL PostgreSQL: the first write creates the row, a later one keeps what did not
// come (the total, the other breakdowns and their dates), and the row goes with its account.
// Runs only when TEST_DATABASE_URL is set and names a test database.
//   TEST_DATABASE_URL=postgresql://postgres:***@127.0.0.1:5432/posthive_test npx vitest run src/lib/statsCronAudienceDb.test.ts
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);
if (URL) process.env.DATABASE_URL = URL; // lib/prisma.js reads this
vi.mock("node-cron", () => ({ default: { schedule: vi.fn() } }));

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const WS = "t-aud-ws", USER = "t-aud-user", ACCT = "t-aud-ig";

describe.skipIf(!URL)("an account's followers on PostgreSQL", () => {
  const cleanup = async () => {
    await db.account.deleteMany({ where: { workspaceId: WS } });
    await db.workspace.deleteMany({ where: { id: WS } });
    await db.user.deleteMany({ where: { id: USER } });
  };
  beforeAll(async () => {
    await cleanup();
    await db.user.create({ data: { id: USER, email: `${USER}@test.example`, name: "Audience" } });
    await db.workspace.create({ data: { id: WS, name: WS } });
    await db.account.create({ data: { id: ACCT, platform: "instagram", displayName: "ig", credentials: "x", userId: USER, workspaceId: WS } });
  });
  afterAll(async () => { await cleanup(); await db.$disconnect(); });

  it("creates, then keeps what a later run did not get, and goes with the account", async () => {
    const { saveAudience } = await import("./statsCron.js");
    const first = new Date("2026-12-21T00:00:00Z"), second = new Date("2026-12-21T12:00:00Z");
    const age = [{ key: "25-34", label: "25–34", count: 460 }];
    const city = [{ key: "Jakarta, Jakarta", label: "Jakarta", count: 310 }];

    await saveAudience(ACCT, { followers: 3532, demographics: { age, city }, notes: [] }, null, first);
    const stored = await db.accountAudience.findUniqueOrThrow({ where: { accountId: ACCT } });
    expect(stored).toMatchObject({ followers: 3532, followersAt: first, demographics: { age, city }, demographicsAt: first });

    const newAge = [{ key: "25-34", label: "25–34", count: 470 }];
    await saveAudience(ACCT, { demographics: { age: newAge }, notes: [] }, stored.demographics as never, second);
    expect(await db.accountAudience.findUniqueOrThrow({ where: { accountId: ACCT } })).toMatchObject({
      followers: 3532, followersAt: first, demographics: { age: newAge, city }, demographicsAt: second,
    });

    await db.account.delete({ where: { id: ACCT } });
    expect(await db.accountAudience.findUnique({ where: { accountId: ACCT } })).toBeNull();
  });
});
