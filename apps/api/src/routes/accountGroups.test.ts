// Account groups of Workspace Settings: everyone reads them, only owner and admin write them, a group is a source plus the accounts it
// is mirrored to, and what the body names must be this workspace's accounts.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "admin" as string | null,
  allGroups: true,
  accounts: new Map<string, { id: string; platform: string; expiresAt: Date | null }>(),
  groups: new Map<string, { id: string; name: string; sourceAccountId: string | null; mirroring: boolean; members: { accountId: string }[] }>(),
  calls: [] as string[],
}));

vi.mock("../lib/prisma.js", () => {
  const rec = (name: string) => void h.calls.push(name);
  const prisma = {
    account: {
      findMany: vi.fn(async () => [...h.accounts.values()]),
      count: vi.fn(async (a: { where: { id: { in: string[] } } }) => a.where.id.in.filter((id) => h.accounts.has(id)).length),
    },
    accountGroup: {
      findMany: vi.fn(async () => [...h.groups.values()]),
      findFirst: vi.fn(async (a: { where: { id: string } }) => h.groups.get(a.where.id) ?? null),
      create: vi.fn(async (a: { data: { name: string; sourceAccountId: string | null; mirroring: boolean; members: { create: { accountId: string }[] } } }) => {
        rec("create");
        const g = { id: `g${h.groups.size + 1}`, name: a.data.name, sourceAccountId: a.data.sourceAccountId, mirroring: a.data.mirroring, members: a.data.members.create };
        h.groups.set(g.id, g);
        return g;
      }),
      update: vi.fn(async (a: { where: { id: string }; data: Record<string, unknown> }) => {
        rec("update");
        const g = h.groups.get(a.where.id)!;
        Object.assign(g, a.data);
        return g;
      }),
      delete: vi.fn(async (a: { where: { id: string } }) => void (rec("delete"), h.groups.delete(a.where.id))),
    },
    accountGroupMember: {
      deleteMany: vi.fn(async (a: { where: { groupId: string } }) => void (rec("members.delete"), (h.groups.get(a.where.groupId)!.members = []))),
      createMany: vi.fn(async (a: { data: { groupId: string; accountId: string }[] }) => {
        rec("members.create");
        h.groups.get(a.data[0].groupId)!.members = a.data.map((d) => ({ accountId: d.accountId }));
      }),
    },
    $transaction: async (ops: unknown[]) => Promise.all(ops),
  };
  return { prisma };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: "dian" }),
    getWorkspaceId: () => "ws-1",
    requireAccountsRole: async () => ((h.role === "owner" || h.role === "admin" || (h.role === "member" && h.allGroups)) ? null : { error: "Only admins and Marketing with access to all groups can manage accounts and groups.", code: "FORBIDDEN" }),
  };
});

import { accountGroupRoutes } from "./accountGroups.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(accountGroupRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.role = "admin";
  h.allGroups = true;
  h.calls = [];
  h.accounts = new Map([
    ["ig", { id: "ig", platform: "instagram", expiresAt: null }],
    ["li", { id: "li", platform: "linkedin", expiresAt: null }],
    ["tt", { id: "tt", platform: "pinterest", expiresAt: new Date(Date.now() - 86_400_000) }],
    ["fb", { id: "fb", platform: "facebook", expiresAt: null }],
  ]);
  h.groups = new Map([["g1", { id: "g1", name: "Braga Geo main", sourceAccountId: "ig", mirroring: true, members: [{ accountId: "ig" }, { accountId: "li" }] }]]);
});

const post = (payload: object) => app.inject({ method: "POST", url: "/account-groups", payload });
const patch = (id: string, payload: object) => app.inject({ method: "PATCH", url: `/account-groups/${id}`, payload });

describe("reading", () => {
  it.each(["admin", "member", "designer"])("%s sees the groups with their state and the cards' numbers", async (role) => {
    h.role = role;
    const res = await app.inject({ method: "GET", url: "/account-groups" });
    expect(res.statusCode).toBe(200);
    expect(res.json().groups[0]).toMatchObject({ id: "g1", state: "mirroring", sourceAccountId: "ig", mirrorAccountIds: ["li"] });
    expect(res.json().stats).toEqual({ groups: 1, mirroring: 1, inGroups: 2, ungrouped: 2 });
  });

  it("a mirror that needs a reconnect shows the group paused, naming the account", async () => {
    h.groups.get("g1")!.members.push({ accountId: "tt" });
    const json = (await app.inject({ method: "GET", url: "/account-groups" })).json();
    expect(json.groups[0]).toMatchObject({ state: "paused", blockedBy: ["tt"] });
    expect(json.stats.mirroring).toBe(0);
  });
});

describe("writing", () => {
  it.each([
    ["a designer", "designer", true],
    ["no role", null, true],
    ["Marketing limited to some groups", "member", false],
  ] as const)("%s cannot create, change or delete: 403 and nothing is written", async (_who, role, allGroups) => {
    h.role = role;
    h.allGroups = allGroups;
    expect((await post({ name: "G", sourceAccountId: "ig", mirrorAccountIds: ["li"] })).statusCode).toBe(403);
    expect((await patch("g1", { mirroring: false })).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: "/account-groups/g1" })).statusCode).toBe(403);
    expect(h.calls).toEqual([]);
  });

  it("Marketing with access to all groups writes like an admin", async () => {
    h.role = "member";
    h.allGroups = true;
    expect((await post({ name: "G", sourceAccountId: "ig", mirrorAccountIds: ["li"] })).statusCode).toBe(201);
    expect((await patch("g1", { mirroring: false })).statusCode).toBe(200);
    expect((await app.inject({ method: "DELETE", url: "/account-groups/g1" })).statusCode).toBe(204);
  });

  it("creates a group: the source is also a member, and mirroring is on by default", async () => {
    const res = await post({ name: "  Event highlights ", sourceAccountId: "ig", mirrorAccountIds: ["li", "fb"] });
    expect(res.statusCode).toBe(201);
    expect(res.json().group).toMatchObject({ name: "Event highlights", sourceAccountId: "ig", mirrorAccountIds: ["li", "fb"], accountIds: ["ig", "li", "fb"], state: "mirroring" });
  });

  it("a new group may start paused", async () => {
    const res = await post({ name: "G", sourceAccountId: "ig", mirrorAccountIds: ["li"], mirroring: false });
    expect(res.json().group.state).toBe("paused");
  });

  it.each([
    ["no name", { name: "  ", sourceAccountId: "ig", mirrorAccountIds: ["li"] }],
    ["a name over 80 characters", { name: "x".repeat(81), sourceAccountId: "ig", mirrorAccountIds: ["li"] }],
    ["a source with nothing to mirror to", { name: "G", sourceAccountId: "ig", mirrorAccountIds: [] }],
    ["mirrors with no source", { name: "G", mirrorAccountIds: ["li"] }],
    ["the source as its own mirror", { name: "G", sourceAccountId: "ig", mirrorAccountIds: ["ig"] }],
    ["an account that is not in this workspace", { name: "G", sourceAccountId: "ig", mirrorAccountIds: ["other-ws"] }],
  ])("refuses %s with 400 and writes nothing", async (_n, body) => {
    expect((await post(body)).statusCode).toBe(400);
    expect(h.calls).toEqual([]);
  });

  it("pausing is a switch: only the flag changes, the accounts are not touched", async () => {
    const res = await patch("g1", { mirroring: false });
    expect(res.json().group).toMatchObject({ state: "paused", accountIds: ["ig", "li"] });
    expect(h.calls).toEqual(["update"]);
  });

  it("changing the mirrors replaces the members and keeps the source", async () => {
    const res = await patch("g1", { mirrorAccountIds: ["fb"] });
    expect(res.json().group).toMatchObject({ sourceAccountId: "ig", mirrorAccountIds: ["fb"], accountIds: ["ig", "fb"] });
    expect(h.calls).toEqual(["members.delete", "members.create", "update"]);
  });

  it("changing only the source keeps the mirrors", async () => {
    const res = await patch("g1", { sourceAccountId: "li", mirrorAccountIds: ["ig"] });
    expect(res.json().group).toMatchObject({ sourceAccountId: "li", mirrorAccountIds: ["ig"] });
  });

  it("another workspace's or a missing group is 404", async () => {
    expect((await patch("nope", { mirroring: false })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: "/account-groups/nope" })).statusCode).toBe(404);
  });

  it("deletes a group", async () => {
    expect((await app.inject({ method: "DELETE", url: "/account-groups/g1" })).statusCode).toBe(204);
    expect(h.groups.has("g1")).toBe(false);
  });
});
