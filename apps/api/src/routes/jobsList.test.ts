import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "member" as string | null,
  userId: "user-1",
  calls: [] as Array<{ fn: string; args: unknown }>,
  groups: [] as Array<{ status: string; approvalStatus: string | null; _count: number }>,
  rows: [] as unknown[],
  /** the dates of every post the person sees (the quarter pills are counted from them) */
  dates: [] as Array<Date | null>,
  byPlan: [] as Array<{ planId: string | null; _count: number }>,
  plan: null as unknown,
  planCount: 0,
  job: null as unknown,
  next: null as unknown,
  prev: null as unknown,
  /** the history rows the fake table holds, newest first as the route asks for them */
  history: [] as Array<Record<string, unknown>>,
  users: [] as Array<{ id: string; name: string }>,
}));

vi.mock("../lib/prisma.js", () => {
  const record = (fn: string, result: (args: unknown) => unknown) =>
    vi.fn(async (args: unknown) => {
      h.calls.push({ fn, args });
      return result(args);
    });
  return {
    prisma: {
      postJob: {
        groupBy: record("groupBy", (args) => ((args as { by: string[] }).by.includes("planId") ? h.byPlan : h.groups)),
        // the dates behind the quarter pills ask for nothing else; the rows of the page ask for more
        findMany: vi.fn(async (args: { select?: Record<string, unknown> }) => {
          const dates = Object.keys(args.select ?? {}).join() === "scheduledFor";
          h.calls.push({ fn: dates ? "dates" : "findMany", args });
          return dates ? h.dates.map((scheduledFor) => ({ scheduledFor })) : h.rows;
        }),
        // a calendar's closest post (latest first = the one before the range), else one post by id
        findFirst: record("findFirst", (args) => {
          // only a top-level orderBy marks the calendar's closest post (a select may order its own relations)
          const ordered = (args as { orderBy?: unknown }).orderBy;
          return ordered ? (JSON.stringify(ordered).includes('"desc"') ? h.prev : h.next) : h.job;
        }),
        count: record("count", () => h.planCount),
      },
      contentPlan: { findFirst: record("plan", () => h.plan) },
      postActivity: { findMany: record("history", () => h.history) },
      user: { findMany: record("users", () => h.users) },
    },
  };
});
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async () => {},
  getUser: () => ({ id: h.userId }),
  getWorkspaceId: () => "ws-1",
  getWorkspaceRole: async () => h.role,
  jobVisibilityWhere: (role: string | null, userId: string) => (role === "member" ? {} : { OR: [{ status: { not: "draft" } }, { approvalStatus: "pending" }, { userId }] }),
  isDraftVisibleTo: (role: string | null, viewerId: string, job: { status: string; userId: string; approvalStatus: string | null }) =>
    job.status !== "draft" || job.userId === viewerId || job.approvalStatus === "pending" || role === "member",
}));

import { jobsListRoutes } from "./jobsList.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(jobsListRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.history = [];
  h.users = [];
  h.role = "member";
  h.calls = [];
  h.groups = [];
  h.rows = [];
  h.dates = [];
  h.byPlan = [];
  h.plan = null;
  h.planCount = 0;
  h.job = null;
  h.next = null;
  h.prev = null;
});

const draft = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  status: "draft",
  approvalStatus: null,
  scheduledFor: new Date("2026-03-07T01:00:00Z"),
  content: JSON.stringify({ title: `Post ${id}`, text: "Caption", sourceRow: 1, platforms: ["linkedin"] }),
  targets: [],
  ...patch,
});

const call = (fn: string) => h.calls.filter((c) => c.fn === fn);

describe("GET /jobs/list", () => {
  it("answers a page of rows with the count of every filter and the page it is on", async () => {
    h.groups = [{ status: "draft", approvalStatus: null, _count: 60 }];
    h.rows = [draft("a"), draft("b")];
    const res = await app.inject({ method: "GET", url: "/jobs/list" });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json).toMatchObject({ total: 60, page: 1, pageSize: 10, pageCount: 6 });
    expect(json.counts).toEqual({ all: 60, draft: 60, review: 0, rejected: 0, pending: 0, done: 0, failed: 0 });
    expect(json.items).toHaveLength(2);
    expect(json.items[0]).toMatchObject({ id: "a", title: "Post a", channels: ["linkedin"], sourceRow: 1 });
    expect(json).not.toHaveProperty("quarters");
  });

  it("reads the page asked for: skip and take follow the page and its size", async () => {
    h.groups = [{ status: "draft", approvalStatus: null, _count: 60 }];
    await app.inject({ method: "GET", url: "/jobs/list?page=3" });
    expect(call("findMany")[0].args).toMatchObject({ skip: 20, take: 10 });
    await app.inject({ method: "GET", url: "/jobs/list?page=2&limit=25" });
    expect(call("findMany")[1].args).toMatchObject({ skip: 25, take: 25 });
  });

  it("keeps the page inside the list: past the last it is the last, a page of 0 or text is the first", async () => {
    h.groups = [{ status: "draft", approvalStatus: null, _count: 25 }];
    expect((await app.inject({ method: "GET", url: "/jobs/list?page=99" })).json().page).toBe(3);
    expect((await app.inject({ method: "GET", url: "/jobs/list?page=0" })).json().page).toBe(1);
    expect((await app.inject({ method: "GET", url: "/jobs/list?page=abc" })).json().page).toBe(1);
    expect((await app.inject({ method: "GET", url: "/jobs/list?page=-4" })).json().page).toBe(1);
  });

  it("an empty workspace is one empty page, not page 0", async () => {
    const json = (await app.inject({ method: "GET", url: "/jobs/list?page=5" })).json();
    expect(json).toMatchObject({ total: 0, page: 1, pageCount: 1, items: [] });
  });

  it("caps the page size at 50 and falls back to 10 for nonsense", async () => {
    h.groups = [{ status: "draft", approvalStatus: null, _count: 500 }];
    await app.inject({ method: "GET", url: "/jobs/list?limit=5000" });
    expect(call("findMany")[0].args).toMatchObject({ take: 50 });
    await app.inject({ method: "GET", url: "/jobs/list?limit=abc" });
    expect(call("findMany")[1].args).toMatchObject({ take: 10 });
    await app.inject({ method: "GET", url: "/jobs/list?limit=0" });
    expect(call("findMany")[2].args).toMatchObject({ take: 10 });
  });

  it("a filter totals its own count, and asks the database only for that filter's posts", async () => {
    h.groups = [
      { status: "draft", approvalStatus: null, _count: 40 },
      { status: "draft", approvalStatus: "pending", _count: 7 },
      { status: "done", approvalStatus: null, _count: 3 },
    ];
    const json = (await app.inject({ method: "GET", url: "/jobs/list?filter=review" })).json();
    expect(json).toMatchObject({ total: 7, pageCount: 1 });
    expect(JSON.stringify(call("findMany")[0].args)).toContain('"approvalStatus":"pending"');
  });

  it("an unknown filter is a 400, not an empty list", async () => {
    const res = await app.inject({ method: "GET", url: "/jobs/list?filter=everything" });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("INVALID_FILTER");
    expect(call("findMany")).toHaveLength(0);
  });

  it("a repeated filter (a list, not a word) is a 400 and never reaches the query", async () => {
    expect((await app.inject({ method: "GET", url: "/jobs/list?filter=draft&filter=done" })).statusCode).toBe(400);
    expect(call("findMany")).toHaveLength(0);
  });

  it("soonest first, drafts with no date last, ties by id", async () => {
    await app.inject({ method: "GET", url: "/jobs/list" });
    expect((call("findMany")[0].args as { orderBy: unknown }).orderBy).toEqual([{ scheduledFor: { sort: "asc", nulls: "last" } }, { id: "asc" }]);
  });

  it("a member sees every draft; an admin only own, in-review and sent posts (the Posts page's rule)", async () => {
    h.role = "member";
    await app.inject({ method: "GET", url: "/jobs/list" });
    h.role = "admin";
    await app.inject({ method: "GET", url: "/jobs/list" });
    const member = JSON.stringify(call("groupBy")[0].args);
    const admin = JSON.stringify(call("groupBy")[1].args);
    expect(member).not.toContain('"approvalStatus":"pending"');
    expect(admin).toContain('"status":{"not":"draft"}');
    expect(admin).toContain('"userId":"user-1"');
    // the rows and the counts are cut by the same rule
    expect(JSON.stringify(call("findMany")[1].args)).toContain('"userId":"user-1"');
  });

  it("every query is for the workspace", async () => {
    await app.inject({ method: "GET", url: "/jobs/list?meta=1" });
    for (const c of h.calls) expect(JSON.stringify(c.args), c.fn).toContain('"workspaceId":"ws-1"');
  });

  describe("the quarter and the plan", () => {
    // today is in the fake clock below: Q4 2026
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-13T04:00:00Z"));
    });
    afterAll(() => vi.useRealTimers());

    const whereOf = (fn: string, n = 0) => JSON.stringify((call(fn)[n].args as { where: unknown }).where);

    it("with no quarter it opens the one we are in when it has posts, and counts and lists only that quarter", async () => {
      h.dates = [new Date("2026-11-20T02:00:00Z"), new Date("2026-03-07T01:00:00Z")];
      const json = (await app.inject({ method: "GET", url: "/jobs/list" })).json();
      expect(json.quarter).toBe("2026-Q4");
      // 1 Oct 2026 00:00 WIB .. 1 Jan 2027 00:00 WIB, the undated posts too (they are due now)
      expect(whereOf("groupBy")).toContain("2026-09-30T17:00:00.000Z");
      expect(whereOf("groupBy")).toContain("2026-12-31T17:00:00.000Z");
      expect(whereOf("groupBy")).toContain('"scheduledFor":null');
      expect(whereOf("findMany")).toContain("2026-09-30T17:00:00.000Z");
    });

    it("with no quarter and nothing dated in this one it opens the newest quarter that has posts", async () => {
      h.dates = [new Date("2026-03-07T01:00:00Z"), new Date("2026-06-07T01:00:00Z")];
      // the current quarter is always a pill, but it is empty: the list opens on Q2
      expect((await app.inject({ method: "GET", url: "/jobs/list" })).json().quarter).toBe("2026-Q2");
    });

    it("an older quarter has no undated clause and is asked for by its key; a bad key is a 400", async () => {
      const json = (await app.inject({ method: "GET", url: "/jobs/list?quarter=2026-Q1" })).json();
      expect(json.quarter).toBe("2026-Q1");
      expect(whereOf("groupBy")).toContain("2025-12-31T17:00:00.000Z");
      expect(whereOf("groupBy")).not.toContain('"scheduledFor":null');
      // an asked quarter needs no scan of the dates
      expect(call("dates")).toHaveLength(0);
      expect((await app.inject({ method: "GET", url: "/jobs/list?quarter=2026-Q5" })).statusCode).toBe(400);
      expect((await app.inject({ method: "GET", url: "/jobs/list?quarter=Q1" })).statusCode).toBe(400);
    });

    it("a plan is asked for by id and the quarter is left out", async () => {
      const json = (await app.inject({ method: "GET", url: "/jobs/list?plan=cp1" })).json();
      expect(json.quarter).toBeNull();
      expect(whereOf("groupBy")).toContain('"planId":"cp1"');
      expect(whereOf("groupBy")).not.toContain("2026-09-30");
    });

    it("meta=1 answers the pills (newest first, with counts) and the plan most of the quarter's posts came in with", async () => {
      h.dates = [new Date("2026-11-20T02:00:00Z"), new Date("2026-03-07T01:00:00Z"), new Date("2026-03-09T01:00:00Z"), null];
      h.byPlan = [
        { planId: "cp-small", _count: 1 },
        { planId: "cp-big", _count: 5 },
      ];
      h.plan = { id: "cp-big", name: "Q4 2026 Content Plan", fileName: "plan.csv", importedAt: new Date("2026-11-13T03:42:00.000Z"), importedBy: { name: "Putri Anggraini", avatarUrl: null } };
      h.planCount = 60;
      const json = (await app.inject({ method: "GET", url: "/jobs/list?meta=1" })).json();
      // the undated post is counted in the quarter we are in
      expect(json.quarters).toEqual([
        { key: "2026-Q4", count: 2 },
        { key: "2026-Q1", count: 2 },
      ]);
      expect(json.plan).toEqual({ id: "cp-big", name: "Q4 2026 Content Plan", fileName: "plan.csv", importedAt: "2026-11-13T03:42:00.000Z", importedBy: { name: "Putri Anggraini", avatarUrl: null }, count: 60 });
      expect(JSON.stringify(call("plan")[0].args)).toContain('"id":"cp-big"');
      expect(JSON.stringify(call("plan")[0].args)).toContain('"workspaceId":"ws-1"');
    });

    it("meta=1 on a quarter with no plan says so with null; without meta there are no pills", async () => {
      const json = (await app.inject({ method: "GET", url: "/jobs/list?quarter=2026-Q1&meta=1" })).json();
      expect(json.plan).toBeNull();
      // the quarter asked for is a pill even with no post in it, after the one we are in
      expect(json.quarters).toEqual([{ key: "2026-Q4", count: 0 }, { key: "2026-Q1", count: 0 }]);
      expect(call("plan")).toHaveLength(0);
      expect((await app.inject({ method: "GET", url: "/jobs/list?quarter=2026-Q1" })).json()).not.toHaveProperty("quarters");
    });

    it("a plan of another workspace is no card (the lookup is by workspace)", async () => {
      h.plan = null;
      const json = (await app.inject({ method: "GET", url: "/jobs/list?plan=elsewhere&meta=1" })).json();
      expect(json.plan).toBeNull();
      expect(call("count")).toHaveLength(0);
    });
  });

  it("a row never carries the content JSON: a hostile design copy stays out of the answer", async () => {
    h.groups = [{ status: "draft", approvalStatus: null, _count: 1 }];
    h.rows = [draft("a", { content: JSON.stringify({ title: "T", designCopy: "javascript:alert(1)", assetNotes: "private", importSource: { fileName: "x" } }) })];
    const json = (await app.inject({ method: "GET", url: "/jobs/list" })).json();
    expect(json.items[0].link).toBeNull();
    expect(JSON.stringify(json)).not.toContain("private");
  });
});

// the six weeks a month grid shows: Mon 2 Mar – Sun 12 Apr 2026
const RANGE = "from=2026-03-02&to=2026-04-12";

describe("GET /jobs/calendar", () => {
  it("answers the posts of the range as list rows, with the closest posts before and after it", async () => {
    h.rows = [draft("a"), draft("b")];
    h.next = draft("n", { scheduledFor: new Date("2026-05-01T03:00:00Z") });
    h.prev = draft("p", { scheduledFor: new Date("2026-02-01T03:00:00Z") });
    const res = await app.inject({ method: "GET", url: `/jobs/calendar?${RANGE}` });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json).toMatchObject({ from: "2026-03-02", to: "2026-04-12", truncated: false });
    expect(json.items.map((i: { id: string }) => i.id)).toEqual(["a", "b"]);
    expect(json.items[0]).toMatchObject({ title: "Post a", channels: ["linkedin"], sourceRow: 1 });
    expect(json.next).toMatchObject({ id: "n" });
    expect(json.prev).toMatchObject({ id: "p" });
  });

  it("reads the range in WIB days; next starts the day after it and prev ends the day it starts", async () => {
    await app.inject({ method: "GET", url: `/jobs/calendar?${RANGE}` });
    // WIB is UTC+7: 2 Mar 00:00 WIB is 1 Mar 17:00 UTC
    expect(JSON.stringify(call("findMany")[0].args)).toContain('"scheduledFor":{"gte":"2026-03-01T17:00:00.000Z","lt":"2026-04-12T17:00:00.000Z"}');
    const [next, prev] = call("findFirst").map((c) => JSON.stringify(c.args));
    expect(next).toContain('"scheduledFor":{"gte":"2026-04-12T17:00:00.000Z"}');
    expect(prev).toContain('"scheduledFor":{"lt":"2026-03-01T17:00:00.000Z"}');
  });

  it("says so when there is no post before or after: null, not a missing field", async () => {
    const json = (await app.inject({ method: "GET", url: `/jobs/calendar?${RANGE}` })).json();
    expect(json).toMatchObject({ items: [], next: null, prev: null });
  });

  it("cuts at 400 posts and says the range was cut", async () => {
    h.rows = Array.from({ length: 401 }, (_, i) => draft(`p${i}`));
    const json = (await app.inject({ method: "GET", url: `/jobs/calendar?${RANGE}` })).json();
    expect(json.items).toHaveLength(400);
    expect(json.truncated).toBe(true);
  });

  it("is cut by the status filter, in the rows and in the closest posts", async () => {
    await app.inject({ method: "GET", url: `/jobs/calendar?filter=review&${RANGE}` });
    for (const c of [...call("findMany"), ...call("findFirst")]) expect(JSON.stringify(c.args)).toContain('"approvalStatus":"pending"');
  });

  it("an unknown filter is a 400 and reaches no query", async () => {
    const res = await app.inject({ method: "GET", url: `/jobs/calendar?filter=everything&${RANGE}` });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("INVALID_FILTER");
    expect(h.calls).toHaveLength(0);
  });

  it.each([
    ["no range", ""],
    ["a day that is not one", "from=2026-02-31&to=2026-03-05"],
    ["a day that is text", "from=today&to=2026-03-05"],
    ["a range that ends before it starts", "from=2026-03-05&to=2026-03-01"],
    ["more than 42 days", "from=2026-03-01&to=2026-04-12"],
    ["a repeated day", "from=2026-03-01&from=2026-03-02&to=2026-03-05"],
    // Postgres cannot store these: asking for them would be a 500, not a 400
    ["year 0000, which Postgres cannot store", "from=0000-01-01&to=0000-01-02"],
    ["a year before 2000", "from=1999-12-30&to=1999-12-31"],
    ["a year after 2100", "from=2101-01-01&to=2101-01-02"],
  ])("%s is a 400 and reaches no query", async (_name, query) => {
    const res = await app.inject({ method: "GET", url: `/jobs/calendar?${query}` });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("INVALID_RANGE");
    expect(h.calls).toHaveLength(0);
  });

  it("accepts exactly 42 days, a six-week month grid, and refuses one more", async () => {
    const ask = (to: string) => app.inject({ method: "GET", url: `/jobs/calendar?from=2026-10-26&to=${to}` });
    expect((await ask("2026-12-06")).statusCode).toBe(200);
    expect((await ask("2026-12-07")).statusCode).toBe(400);
  });

  it("a day is a range of one", async () => {
    expect((await app.inject({ method: "GET", url: "/jobs/calendar?from=2026-03-07&to=2026-03-07" })).statusCode).toBe(200);
  });

  it("an admin sees only own drafts, drafts in review and sent posts: the rule of the list", async () => {
    h.role = "admin";
    await app.inject({ method: "GET", url: `/jobs/calendar?${RANGE}` });
    for (const c of h.calls) {
      expect(JSON.stringify(c.args), c.fn).toContain('"userId":"user-1"');
      expect(JSON.stringify(c.args), c.fn).toContain('"workspaceId":"ws-1"');
    }
  });

  it("a row never carries the content JSON", async () => {
    h.rows = [draft("a", { content: JSON.stringify({ title: "T", assetNotes: "private" }) })];
    h.next = draft("n", { content: JSON.stringify({ title: "N", assetNotes: "private" }) });
    expect(JSON.stringify((await app.inject({ method: "GET", url: `/jobs/calendar?${RANGE}` })).json())).not.toContain("private");
  });
});

const detailRow = (patch: Record<string, unknown> = {}) => ({
  id: "p1",
  status: "draft",
  approvalStatus: null,
  scheduledFor: new Date("2026-03-07T01:00:00Z"),
  content: JSON.stringify({ title: "T", text: "A caption", designCopy: "https://docs.google.com/x", sourceRow: 1, importSource: { fileName: "plan.xlsx", importedAt: "2026-11-13T03:42:00.000Z" } }),
  commentText: null,
  createdAt: new Date("2026-11-13T03:00:00Z"),
  userId: "user-2",
  reviewNote: null,
  reviewedAt: null,
  reviewedBy: null,
  user: { name: "Putri" },
  targets: [],
  ...patch,
});

describe("GET /jobs/:id/detail: the history of the post", () => {
  const row = (patch: Record<string, unknown> = {}) => ({ id: "h1", action: "edited", actorId: "user-2", fields: ["title"], changes: { title: { from: "a", to: "b" } }, note: null, createdAt: new Date("2030-03-01T02:00:00Z"), ...patch });
  const detail = async () => (await app.inject({ method: "GET", url: "/jobs/p1/detail" })).json();

  it("is oldest first, names who did it, and says what an edit changed", async () => {
    h.job = detailRow();
    h.users = [{ id: "user-2", name: "Dewi Kusuma" }];
    h.history = [row({ id: "h2", action: "submitted", fields: [], changes: null, createdAt: new Date("2030-03-02T02:00:00Z") }), row()]; // newest first, as asked
    expect((await detail()).history).toEqual([
      { id: "h1", action: "edited", by: "Dewi Kusuma", at: "2030-03-01T02:00:00.000Z", fields: ["title"], changes: { title: { from: "a", to: "b" } }, note: null },
      { id: "h2", action: "submitted", by: "Dewi Kusuma", at: "2030-03-02T02:00:00.000Z", fields: [], changes: null, note: null },
    ]);
  });

  it("is asked for this post in this workspace only, newest 100", async () => {
    h.job = detailRow();
    await detail();
    expect(call("history")[0].args).toMatchObject({ where: { postJobId: "p1", workspaceId: "ws-1" }, orderBy: { createdAt: "desc" }, take: 100 });
  });

  it.each(["owner", "admin", "member"])("%s sees it", async (role) => {
    h.role = role;
    h.job = detailRow({ userId: "user-1" });
    expect(Array.isArray((await detail()).history)).toBe(true);
  });

  it("the design team does not get it, and nothing is read for them (G9)", async () => {
    h.role = "designer";
    h.job = detailRow({ status: "pending" });
    const json = await detail();
    expect(json).not.toHaveProperty("history");
    expect(call("history")).toHaveLength(0);
    expect(call("users")).toHaveLength(0);
  });

  it("a person who has left shows as a name that is no longer found, not as an error", async () => {
    h.job = detailRow();
    h.users = [];
    h.history = [row({ actorId: "gone" }), row({ id: "h3", actorId: null, action: "approved", fields: [], changes: null })];
    expect((await detail()).history.map((e: { by: string | null }) => e.by)).toEqual([null, null]);
  });

  it("a history that cannot be read does not break the drawer", async () => {
    h.job = detailRow();
    const { prisma } = await import("../lib/prisma.js");
    vi.mocked(prisma.postActivity.findMany).mockRejectedValueOnce(new Error("db down"));
    const res = await app.inject({ method: "GET", url: "/jobs/p1/detail" });
    expect(res.statusCode).toBe(200);
    expect(res.json().history).toEqual([]);
  });
});

describe("GET /jobs/:id/detail", () => {
  it("answers the whole post of the drawer", async () => {
    h.job = detailRow();
    const res = await app.inject({ method: "GET", url: "/jobs/p1/detail" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: "p1",
      title: "T",
      caption: "A caption",
      captionLength: 9,
      link: "https://docs.google.com/x",
      source: { fileName: "plan.xlsx", importedAt: "2026-11-13T03:42:00.000Z" },
    });
    expect(res.json().activity[0]).toMatchObject({ kind: "imported", by: "Putri" });
  });

  it("lists what the post still lacks before review, from the content and the accounts it has", async () => {
    h.job = detailRow({ content: JSON.stringify({ title: "T", text: "C", category: "Blog Post", format: "single" }), targets: [] });
    expect((await app.inject({ method: "GET", url: "/jobs/p1/detail" })).json().missing).toEqual(["accounts", "media"]);
    h.job = detailRow({ content: JSON.stringify({ title: "T", text: "C", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.png"] }), targets: [{ status: "pending", error: null, account: { platform: "instagram", displayName: "@a" } }] });
    expect((await app.inject({ method: "GET", url: "/jobs/p1/detail" })).json().missing).toEqual([]);
  });

  it("says whether the post is the viewer's own: the drawer offers Submit only on those", async () => {
    h.job = detailRow({ userId: "user-1" });
    expect((await app.inject({ method: "GET", url: "/jobs/p1/detail" })).json().mine).toBe(true);
    h.job = detailRow({ userId: "user-2" });
    expect((await app.inject({ method: "GET", url: "/jobs/p1/detail" })).json().mine).toBe(false);
  });

  it("looks the post up in this workspace only", async () => {
    h.job = detailRow();
    await app.inject({ method: "GET", url: "/jobs/p1/detail" });
    expect(call("findFirst")[0].args).toMatchObject({ where: { id: "p1", workspaceId: "ws-1" } });
  });

  it("a post that is not there is a 404", async () => {
    expect((await app.inject({ method: "GET", url: "/jobs/nope/detail" })).statusCode).toBe(404);
  });

  it("a plain draft of someone else is a 404 for an admin, the same answer as a post that does not exist", async () => {
    h.role = "admin";
    h.job = detailRow({ userId: "user-2" });
    const hidden = await app.inject({ method: "GET", url: "/jobs/p1/detail" });
    h.job = null;
    const missing = await app.inject({ method: "GET", url: "/jobs/p1/detail" });
    expect(hidden.statusCode).toBe(404);
    expect(hidden.json()).toEqual(missing.json());
  });

  it("an admin sees a draft in review, and their own", async () => {
    h.role = "admin";
    h.job = detailRow({ approvalStatus: "pending", userId: "user-2" });
    expect((await app.inject({ method: "GET", url: "/jobs/p1/detail" })).statusCode).toBe(200);
    h.job = detailRow({ userId: "user-1" });
    expect((await app.inject({ method: "GET", url: "/jobs/p1/detail" })).statusCode).toBe(200);
  });

  it("a published post is visible to everyone", async () => {
    h.role = "designer";
    h.job = detailRow({ status: "done", userId: "user-2" });
    expect((await app.inject({ method: "GET", url: "/jobs/p1/detail" })).statusCode).toBe(200);
  });

  it("a design copy that is script is not an address in the answer", async () => {
    h.job = detailRow({ content: JSON.stringify({ title: "T", designCopy: "javascript:alert(document.cookie)" }) });
    const json = (await app.inject({ method: "GET", url: "/jobs/p1/detail" })).json();
    expect(json.link).toBeNull();
  });
});

describe("GET /jobs/:id/detail: the files of the submission", () => {
  it("asks for the newest submission that is still alive (pending or approved), one row, files only", async () => {
    h.job = detailRow();
    await app.inject({ method: "GET", url: "/jobs/p1/detail" });
    const select = (call("findFirst")[0].args as { select: { submissions?: unknown } }).select;
    expect(select.submissions).toEqual({ where: { status: { in: ["pending", "approved"] } }, orderBy: { number: "desc" }, take: 1, select: { artifacts: true } });
  });

  it("answers the approved picture, not the older upload of the post", async () => {
    h.job = detailRow({
      content: JSON.stringify({ title: "T", mediaUrls: ["/uploads/old-character.jpg"], canvasInstanceId: "ckcccccccccccccccccccccc" }),
      submissions: [{ artifacts: [{ platform: "instagram", format: "png", slides: 1, width: 1080, height: 1080, files: ["/uploads/approved.png"] }] }],
    });
    const json = (await app.inject({ method: "GET", url: "/jobs/p1/detail" })).json();
    expect(json.media).toEqual(["/uploads/approved.png"]);
  });
});
