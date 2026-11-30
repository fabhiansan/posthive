// The approver's My Task list: owner and admin only, the whole workspace, the cards' numbers with the page.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "admin" as string | null,
  calls: [] as Array<{ fn: string; args: unknown }>,
  groups: [] as unknown[],
  week: 0,
  urgent: 0,
  rows: [] as unknown[],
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
        groupBy: record("groupBy", () => h.groups),
        count: record("count", (args) => ((args as { where: { reviewedAt?: unknown } }).where.reviewedAt ? h.week : h.urgent)),
        findMany: record("findMany", () => h.rows),
      },
    },
  };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: "dian" }),
    getWorkspaceId: () => "ws-1",
    requireManageRole: async () => (real.isManageRole(h.role) ? null : { error: real.MANAGE_FORBIDDEN_MSG, code: "FORBIDDEN" }),
  };
});

import { reviewTaskRoutes } from "./reviewTasks.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(reviewTaskRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.role = "admin";
  h.calls = [];
  h.groups = [
    { status: "draft", approvalStatus: "pending", _count: 23 },
    { status: "draft", approvalStatus: "rejected", _count: 2 },
    { status: "pending", approvalStatus: "approved", _count: 12 },
  ];
  h.week = 4;
  h.urgent = 1;
  h.rows = [];
});

const call = (fn: string) => h.calls.filter((c) => c.fn === fn);
const get = (qs = "") => app.inject({ method: "GET", url: `/review-tasks${qs}` });

const row = (id: string) => ({
  id,
  status: "draft",
  approvalStatus: "pending",
  scheduledFor: new Date("2026-03-07T01:00:00Z"),
  content: JSON.stringify({ title: `Post ${id}`, platforms: ["linkedin"], secret: "never sent" }),
  submitCount: 1,
  reviewNote: null,
  reviewedAt: null,
  submittedBy: { name: "Rina A." },
  reviewedBy: null,
  user: { name: "Rina A." },
  targets: [],
  designRequest: null,
  submissions: [],
});

describe("who may use the approver's My Task", () => {
  it.each(["member", "designer", null])("%s gets 403 and no query runs", async (role) => {
    h.role = role;
    const res = await get();
    expect(res.statusCode).toBe(403);
    expect(h.calls).toEqual([]);
  });

  it.each(["owner", "admin"])("%s gets the page", async (role) => {
    h.role = role;
    expect((await get()).statusCode).toBe(200);
  });
});

describe("GET /review-tasks", () => {
  it("answers the numbers of the cards and the tabs, from the workspace's own posts", async () => {
    const json = (await get()).json();
    expect(json.counts).toEqual({ pending: 23, approved: 12, rejected: 2, all: 37, approvedThisWeek: 4, urgent: 1 });
    expect(call("groupBy")[0].args).toMatchObject({ where: { workspaceId: "ws-1" } });
    expect(call("count").every((c) => (c.args as { where: { workspaceId: string } }).where.workspaceId === "ws-1")).toBe(true);
  });

  it("asks only for the tab's rows, in its order", async () => {
    await get("?tab=approved");
    expect(call("findMany")[0].args).toMatchObject({
      where: { workspaceId: "ws-1", approvalStatus: "approved" },
      orderBy: [{ reviewedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
      take: 10,
      skip: 0,
    });
  });

  it("starts on the pending tab, and an unknown tab is the pending tab", async () => {
    expect((await get()).json().tab).toBe("pending");
    expect((await get("?tab=nope")).json().tab).toBe("pending");
  });

  it("pages: the total of the tab decides the page count, and a page past the end answers the last one", async () => {
    const json = (await get("?tab=pending&page=99")).json();
    expect([json.total, json.pageCount, json.page]).toEqual([23, 3, 3]);
    expect(call("findMany")[0].args).toMatchObject({ skip: 20, take: 10 });
    expect((await get("?page=-4")).json().page).toBe(1);
  });

  it("the week card asks for approvals since Monday 00:00 WIB", async () => {
    await get();
    const week = call("count").find((c) => (c.args as { where: { reviewedAt?: unknown } }).where.reviewedAt);
    const { gte } = (week!.args as { where: { reviewedAt: { gte: Date } } }).where.reviewedAt;
    expect(gte.getUTCHours()).toBe(17); // 00:00 WIB is 17:00 UTC the day before
    expect(gte.getUTCDay()).toBe(0); // so Monday starts on a Sunday in UTC
  });

  it("answers rows as the table's fields, never the content", async () => {
    h.rows = [row("p1"), row("p2")];
    const res = await get();
    expect(res.json().items.map((i: { id: string; title: string }) => [i.id, i.title])).toEqual([["p1", "Post p1"], ["p2", "Post p2"]]);
    expect(res.body).not.toContain("never sent");
  });

  it("an empty workspace is one empty page", async () => {
    h.groups = [];
    h.week = 0;
    h.urgent = 0;
    const json = (await get()).json();
    expect([json.total, json.page, json.pageCount, json.items]).toEqual([0, 1, 1, []]);
  });
});
