// Marketing's My Task list: Marketing (member) only, only the person's own posts, the cards' numbers with the page.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "member" as string | null,
  calls: [] as Array<{ fn: string; args: unknown }>,
  /** The answers of the six counts, in the order the route asks: todo, waiting, done, all, sent back, design ready. */
  counts: [] as number[],
  asked: 0,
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
        count: record("count", () => h.counts[h.asked++] ?? 0),
        findMany: record("findMany", () => h.rows),
      },
    },
  };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return { ...real, withAuth: async () => {}, getUser: () => ({ id: "rina" }), getWorkspaceId: () => "ws-1", getWorkspaceRole: async () => h.role };
});

import { myTaskRoutes } from "./myTasks.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(myTaskRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.role = "member";
  h.calls = [];
  h.counts = [23, 4, 12, 41, 2, 3];
  h.asked = 0;
  h.rows = [];
});

const call = (fn: string) => h.calls.filter((c) => c.fn === fn);
const get = (qs = "") => app.inject({ method: "GET", url: `/my-tasks${qs}` });

const row = (id: string) => ({
  id,
  status: "draft",
  approvalStatus: "rejected",
  scheduledFor: new Date("2026-03-07T01:00:00Z"),
  content: JSON.stringify({ title: `Post ${id}`, platforms: ["linkedin"], secret: "never sent" }),
  reviewNote: "Make the timeline readable",
  reviewedBy: { name: "Dian P." },
  targets: [],
  designRequest: null,
});

describe("who may use Marketing's My Task", () => {
  it.each(["owner", "admin", "designer", null])("%s gets 403 and no query runs", async (role) => {
    h.role = role;
    const res = await get();
    expect(res.statusCode).toBe(403);
    expect(h.calls).toEqual([]);
  });

  it("Marketing gets the page", async () => {
    expect((await get()).statusCode).toBe(200);
  });
});

describe("GET /my-tasks", () => {
  it("answers the numbers of the cards and the tabs (All also holds the drafts not due yet), every count the person's own posts of this workspace", async () => {
    const json = (await get()).json();
    expect(json.counts).toEqual({ todo: 23, waiting: 4, done: 12, all: 41, sentBack: 2, designReady: 3 });
    expect(call("count")).toHaveLength(6);
    for (const c of call("count")) {
      const [mine] = (c.args as { where: { AND: Array<Record<string, unknown>> } }).where.AND;
      expect(mine).toMatchObject({ workspaceId: "ws-1", OR: [{ userId: "rina" }, { submittedById: "rina" }, { designRequest: { is: { createdById: "rina" } } }] });
    }
  });

  it("asks only for the tab's rows of this person, in its order", async () => {
    await get("?tab=done");
    const args = call("findMany")[0].args as { where: { AND: [Record<string, unknown>, unknown] }; orderBy: unknown; take: number; skip: number };
    expect(args.where.AND[0]).toMatchObject({ workspaceId: "ws-1", OR: [{ userId: "rina" }, { submittedById: "rina" }, { designRequest: { is: { createdById: "rina" } } }] });
    expect([args.orderBy, args.take, args.skip]).toEqual([[{ scheduledFor: { sort: "desc", nulls: "last" } }, { id: "asc" }], 10, 0]);
  });

  it("starts on To do, and an unknown tab is To do", async () => {
    expect((await get()).json().tab).toBe("todo");
    h.asked = 0;
    expect((await get("?tab=nope")).json().tab).toBe("todo");
  });

  it("pages: the total of the tab decides the page count, and a page past the end answers the last one", async () => {
    const json = (await get("?tab=todo&page=99")).json();
    expect([json.total, json.pageCount, json.page]).toEqual([23, 3, 3]);
    expect(call("findMany")[0].args).toMatchObject({ skip: 20, take: 10 });
    h.asked = 0;
    expect((await get("?page=-4")).json().page).toBe(1);
  });

  it("answers rows as the table's fields, never the content", async () => {
    h.rows = [row("p1"), row("p2")];
    const res = await get();
    expect(res.json().items.map((i: { id: string; title: string; state: string; reviewer: string }) => [i.id, i.title, i.state, i.reviewer])).toEqual([
      ["p1", "Post p1", "sent_back", "Dian P."],
      ["p2", "Post p2", "sent_back", "Dian P."],
    ]);
    expect(res.body).not.toContain("never sent");
  });

  it("a person with no posts is one empty page", async () => {
    h.counts = [0, 0, 0, 0, 0, 0];
    const json = (await get()).json();
    expect([json.total, json.page, json.pageCount, json.items]).toEqual([0, 1, 1, []]);
  });
});
