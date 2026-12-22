// The analytics sync: which published targets are due, what is written, and that a number we hold is never wiped by a run that could
// not read it. Prisma and the adapters are fakes.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  targetWhere: [] as any[],
  targets: [] as any[],
  accounts: [] as any[],
  newest: null as { day: Date } | null,
  statsUpserts: [] as any[],
  dailyUpserts: [] as any[],
  dailyAnswer: { days: [] as any[], notes: [] as string[] },
  postAnswer: { likes: 1, fetchedAt: "2026-12-18T00:00:00.000Z" } as any,
  adapter: { canRead: true, refreshThrows: false },
  dailyCalls: [] as Array<{ id: string; from: string; to: string }>,
  audienceHeld: null as any,
  audienceUpserts: [] as any[],
  audienceAnswer: { followers: 3532, demographics: { age: [{ key: "25-34", label: "25–34", count: 9 }] }, notes: [] } as any,
  audienceCalls: [] as Array<{ id: string; withDemographics: boolean }>,
  audienceThrows: false,
}));

vi.mock("./prisma.js", () => ({
  prisma: {
    postJobTarget: { findMany: vi.fn(async (a: any) => { h.targetWhere.push(a.where); return h.targets.splice(0); }) },
    postStats: { upsert: vi.fn(async (a: any) => void h.statsUpserts.push(a)) },
    account: { findMany: vi.fn(async () => h.accounts.splice(0)) },
    accountDailyStats: {
      findFirst: vi.fn(async () => h.newest),
      upsert: vi.fn(async (a: any) => void h.dailyUpserts.push(a)),
    },
    accountAudience: {
      findUnique: vi.fn(async () => h.audienceHeld),
      upsert: vi.fn(async (a: any) => void h.audienceUpserts.push(a)),
    },
  },
}));
vi.mock("../adapters/index.js", () => {
  const make = (name: string) => ({
    name,
    refreshTokenIfNeeded: vi.fn(async (a: any) => { if (h.adapter.refreshThrows) throw new Error("token dead"); return a; }),
    canReadAnalytics: vi.fn(() => h.adapter.canRead),
    getAnalytics: vi.fn(async () => h.postAnswer),
    getAccountDaily: vi.fn(async (a: any, from: string, to: string) => { h.dailyCalls.push({ id: a.id, from, to }); return h.dailyAnswer; }),
    getAudience: vi.fn(async (a: any, withDemographics: boolean) => {
      h.audienceCalls.push({ id: a.id, withDemographics });
      if (h.audienceThrows) throw new Error("audience down");
      return h.audienceAnswer;
    }),
  });
  return { adapters: [make("instagram"), make("linkedin"), { name: "bluesky", refreshTokenIfNeeded: vi.fn(), getAnalytics: vi.fn() }] };
});
vi.mock("node-cron", () => ({ default: { schedule: vi.fn() } }));

import { dailyWindow, saveAudience, saveDailyStats, syncAccountDaily, syncPostStats } from "./statsCron.js";

const NOW = Date.parse("2026-12-18T10:00:00Z");
const target = (id: string, platform = "instagram") => ({ id, platformPostId: `P-${id}`, account: { id: `acc-${platform}`, platform } });

beforeEach(() => {
  h.targetWhere = []; h.targets = []; h.accounts = []; h.newest = null; h.statsUpserts = []; h.dailyUpserts = []; h.dailyCalls = [];
  h.dailyAnswer = { days: [], notes: [] };
  h.audienceHeld = null; h.audienceUpserts = []; h.audienceCalls = []; h.audienceThrows = false;
  h.audienceAnswer = { followers: 3532, demographics: { age: [{ key: "25-34", label: "25–34", count: 9 }] }, notes: [] };
  h.postAnswer = { likes: 1, fetchedAt: "2026-12-18T00:00:00.000Z" };
  h.adapter = { canRead: true, refreshThrows: false };
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("which posts are due", () => {
  it("only Instagram and LinkedIn, only published, with a post id; a post with no numbers yet within 90 days, a post with numbers older than 11 hours within 30 days", async () => {
    await syncPostStats(NOW);
    const w = h.targetWhere[0];
    expect(w.account).toEqual({ platform: { in: ["instagram", "linkedin"] } });
    expect(w.status.in).toEqual(["post_done", "comment_done", "comment_failed"]);
    expect(w.platformPostId).toEqual({ not: null });
    expect(w.postJob).toEqual({ dryRun: false }); // a dry run has a made-up post id the platform would be asked about for 90 days
    const [first, again] = w.OR;
    expect(first.stats).toBeNull();
    expect(first.publishedAt.gte.toISOString()).toBe("2026-09-19T10:00:00.000Z"); // 90 days
    expect(again.stats.fetchedAt.lt.toISOString()).toBe("2026-12-17T23:00:00.000Z"); // 11 hours
    expect(again.publishedAt.gte.toISOString()).toBe("2026-11-18T10:00:00.000Z"); // 30 days
  });
});

describe("what is written for a post", () => {
  it("all the numbers; what the platform did not give is null, never 0", async () => {
    h.targets = [target("t1")];
    h.postAnswer = { likes: 5, replies: 1, reposts: 2, views: 100, reach: 80, saves: 3, fetchedAt: "2026-12-18T01:00:00.000Z" };
    const r = await syncPostStats(NOW);
    expect(r).toEqual({ ok: 1, fail: 0, total: 1 });
    expect(h.statsUpserts[0].create).toMatchObject({ targetId: "t1", likes: 5, replies: 1, reposts: 2, views: 100, reach: 80, saves: 3, clicks: null });
    expect(h.statsUpserts[0].update).toMatchObject({ clicks: null, saves: 3 });
  });

  it("a platform that gives no saves (LinkedIn) and no clicks (Instagram) leaves them null, even beside real numbers", async () => {
    h.targets = [target("t1", "linkedin"), target("t2")];
    h.postAnswer = { views: 10, reach: 8, likes: 2, clicks: 4, fetchedAt: "2026-12-18T01:00:00.000Z" };
    await syncPostStats(NOW);
    expect(h.statsUpserts[0].update).toMatchObject({ clicks: 4, saves: null });
    h.targets = [target("t3")];
    h.postAnswer = { views: 10, saves: 2, fetchedAt: "2026-12-18T01:00:00.000Z" };
    await syncPostStats(NOW);
    expect(h.statsUpserts[2].update).toMatchObject({ saves: 2, clicks: null });
  });

  it("Instagram's profile visits and follows are written; a run that could not read them keeps the stored ones (the key is left out of the update)", async () => {
    h.targets = [target("t1"), target("t2")];
    h.postAnswer = { views: 10, profileVisits: 31, follows: 0, fetchedAt: "2026-12-18T01:00:00.000Z" };
    await syncPostStats(NOW);
    expect(h.statsUpserts[0].create).toMatchObject({ profileVisits: 31, follows: 0 });
    expect(h.statsUpserts[0].update).toMatchObject({ profileVisits: 31, follows: 0 });
    h.targets = [target("t3")];
    h.postAnswer = { views: 12, fetchedAt: "2026-12-18T02:00:00.000Z" }; // Meta did not give them this time
    await syncPostStats(NOW);
    expect(h.statsUpserts[2].update).not.toHaveProperty("profileVisits");
    expect(h.statsUpserts[2].update).not.toHaveProperty("follows");
    expect(h.statsUpserts[2].create).not.toHaveProperty("profileVisits"); // a new row has them empty (the column's default), never 0
    expect(h.statsUpserts[2].create).not.toHaveProperty("follows");
  });

  it("a real zero is written as 0", async () => {
    h.targets = [target("t1", "linkedin")];
    h.postAnswer = { views: 0, reach: 0, clicks: 0, likes: 0, fetchedAt: "2026-12-18T01:00:00.000Z" };
    await syncPostStats(NOW);
    expect(h.statsUpserts[0].update).toMatchObject({ views: 0, reach: 0, clicks: 0 });
  });

  it("a personal LinkedIn profile is skipped without a request", async () => {
    h.targets = [target("t1", "linkedin")];
    h.adapter.canRead = false;
    const r = await syncPostStats(NOW);
    expect(h.statsUpserts).toHaveLength(0);
    expect(r.fail).toBe(0);
  });

  it("a token that cannot be renewed fails that post only and the others still go", async () => {
    h.targets = [target("t1"), target("t2", "linkedin")];
    let n = 0;
    const adapters = (await import("../adapters/index.js")).adapters as any[];
    adapters[0].refreshTokenIfNeeded.mockImplementationOnce(async () => { n++; throw new Error("token dead"); });
    const r = await syncPostStats(NOW);
    expect(n).toBe(1);
    expect(r).toEqual({ ok: 1, fail: 1, total: 2 });
    expect(h.statsUpserts.map((u) => u.create.targetId)).toEqual(["t2"]);
  });
});

describe("the window of days read for an account", () => {
  const TODAY = "2026-12-18";
  it("a new account gets its whole history: 30 days for Instagram, 90 for LinkedIn", () => {
    expect(dailyWindow("instagram", null, TODAY)).toEqual({ from: "2026-11-18", to: TODAY });
    expect(dailyWindow("linkedin", null, TODAY)).toEqual({ from: "2026-09-19", to: TODAY });
  });
  it("later runs read again from 3 days before the newest stored day, because the last days get corrected", () => {
    expect(dailyWindow("instagram", "2026-12-16", TODAY)).toEqual({ from: "2026-12-13", to: TODAY });
  });
  it("an account that was silent for months is not read further back than its history limit", () => {
    expect(dailyWindow("instagram", "2026-06-01", TODAY).from).toBe("2026-11-18");
  });
});

describe("what is written for an account's days", () => {
  it("only the fields the platform gave, so an older number is never wiped; a day with nothing is skipped", async () => {
    const n = await saveDailyStats("a1", [{ day: "2026-12-10", views: 7 }, { day: "2026-12-11" }, { day: "2026-12-12", views: 0, reach: 0, followersGained: 0 }], new Date(NOW));
    expect(n).toBe(2);
    expect(h.dailyUpserts[0].update).toEqual({ views: 7, fetchedAt: new Date(NOW) });
    expect(h.dailyUpserts[0].where).toEqual({ accountId_day: { accountId: "a1", day: new Date("2026-12-10T00:00:00Z") } });
    expect(h.dailyUpserts[1].update).toMatchObject({ views: 0, reach: 0, followersGained: 0 }); // zeros are written
  });
});

describe("syncing the accounts", () => {
  it("reads the window per account from its newest stored day and saves what came", async () => {
    h.accounts = [{ id: "ig1", platform: "instagram", workspaceId: "w" }];
    h.newest = { day: new Date("2026-12-15T00:00:00Z") };
    h.dailyAnswer = { days: [{ day: "2026-12-16", views: 5 }], notes: [] };
    const r = await syncAccountDaily(NOW);
    expect(h.dailyCalls).toEqual([{ id: "ig1", from: "2026-12-12", to: "2026-12-18" }]);
    expect(h.dailyUpserts).toHaveLength(1);
    expect(r).toEqual({ ok: 1, fail: 0 });
  });

  it("an account that gave nothing and said why counts as failed; one with nothing new does not", async () => {
    h.accounts = [{ id: "ig1", platform: "instagram", workspaceId: "w" }];
    h.dailyAnswer = { days: [], notes: ["views: refused"] };
    expect(await syncAccountDaily(NOW)).toEqual({ ok: 0, fail: 1 });
    h.accounts = [{ id: "ig1", platform: "instagram", workspaceId: "w" }];
    h.dailyAnswer = { days: [], notes: [] };
    expect(await syncAccountDaily(NOW)).toEqual({ ok: 1, fail: 0 });
  });

  it("a dead token fails that account and the next one is still read", async () => {
    h.accounts = [{ id: "ig1", platform: "instagram", workspaceId: "w" }, { id: "li1", platform: "linkedin", workspaceId: "w" }];
    const adapters = (await import("../adapters/index.js")).adapters as any[];
    adapters[0].refreshTokenIfNeeded.mockImplementationOnce(async () => { throw new Error("token dead"); });
    const r = await syncAccountDaily(NOW);
    expect(r).toEqual({ ok: 1, fail: 1 });
    expect(h.dailyCalls.map((c) => c.id)).toEqual(["li1"]);
  });

  it("an account whose credentials cannot be opened fails alone: the accounts after it are still read", async () => {
    h.accounts = [{ id: "li1", platform: "linkedin", workspaceId: "w" }, { id: "ig1", platform: "instagram", workspaceId: "w" }];
    const adapters = (await import("../adapters/index.js")).adapters as any[];
    adapters[1].canReadAnalytics.mockImplementationOnce(() => { throw new Error("bad credentials"); });
    const r = await syncAccountDaily(NOW);
    expect(r).toEqual({ ok: 1, fail: 1 });
    expect(h.dailyCalls.map((c) => c.id)).toEqual(["ig1"]);
  });

  it("a personal LinkedIn profile is skipped", async () => {
    h.accounts = [{ id: "li1", platform: "linkedin", workspaceId: "w" }];
    h.adapter.canRead = false;
    expect(await syncAccountDaily(NOW)).toEqual({ ok: 0, fail: 0 });
    expect(h.dailyCalls).toEqual([]);
  });
});

describe("an account's followers and who they are", () => {
  const ig = () => [{ id: "ig1", platform: "instagram", workspaceId: "w" }];
  const HOUR = 3_600_000;

  it("an account never read gets its total and its breakdowns, both written with the time", async () => {
    h.accounts = ig();
    await syncAccountDaily(NOW);
    expect(h.audienceCalls).toEqual([{ id: "ig1", withDemographics: true }]);
    expect(h.audienceUpserts[0].where).toEqual({ accountId: "ig1" });
    expect(h.audienceUpserts[0].create).toEqual({
      accountId: "ig1", followers: 3532, followersAt: new Date(NOW),
      demographics: { age: [{ key: "25-34", label: "25–34", count: 9 }] }, demographicsAt: new Date(NOW),
    });
  });

  it("the breakdowns once a day: read less than 20 hours ago only the total is asked; 20 hours or more, both", async () => {
    h.accounts = ig();
    h.audienceHeld = { demographics: {}, demographicsAt: new Date(NOW - 20 * HOUR + 1) };
    await syncAccountDaily(NOW);
    h.accounts = ig();
    h.audienceHeld = { demographics: {}, demographicsAt: new Date(NOW - 20 * HOUR) };
    await syncAccountDaily(NOW);
    console.error("DBG", JSON.stringify((console.warn as any).mock.calls));
    expect(h.audienceCalls.map((c) => c.withDemographics)).toEqual([false, true]);
  });

  it("a part that did not come keeps what is stored: no total, no total written; a breakdown that came replaces its old one, the others stay", async () => {
    await saveAudience("a1", { demographics: { age: [{ key: "18-24", label: "18–24", count: 4 }] }, notes: [] }, { age: [{ key: "x", label: "x", count: 1 }], city: [{ key: "J", label: "J", count: 2 }] }, new Date(NOW));
    expect(h.audienceUpserts[0].update).toEqual({
      demographics: { age: [{ key: "18-24", label: "18–24", count: 4 }], city: [{ key: "J", label: "J", count: 2 }] },
      demographicsAt: new Date(NOW),
    });
  });

  it("a real zero total is written; an answer with nothing in it writes nothing (the date of the old breakdowns stays true)", async () => {
    await saveAudience("a1", { followers: 0, demographics: {}, notes: [] }, null, new Date(NOW));
    expect(h.audienceUpserts[0].update).toEqual({ followers: 0, followersAt: new Date(NOW) });
    await saveAudience("a1", { demographics: {}, notes: ["Instagram gives follower demographics from 100 followers"] }, null, new Date(NOW));
    expect(h.audienceUpserts).toHaveLength(1);
  });

  it("a failure here never fails the account's days, and the next account is still read", async () => {
    h.accounts = [...ig(), { id: "li1", platform: "linkedin", workspaceId: "w" }];
    h.audienceThrows = true;
    expect(await syncAccountDaily(NOW)).toEqual({ ok: 2, fail: 0 });
    expect(h.audienceCalls.map((c) => c.id)).toEqual(["ig1", "li1"]);
    expect(h.dailyCalls.map((c) => c.id)).toEqual(["ig1", "li1"]);
  });

  it("a personal LinkedIn profile is not asked", async () => {
    h.accounts = [{ id: "li1", platform: "linkedin", workspaceId: "w" }];
    h.adapter.canRead = false;
    await syncAccountDaily(NOW);
    expect(h.audienceCalls).toEqual([]);
  });
});
