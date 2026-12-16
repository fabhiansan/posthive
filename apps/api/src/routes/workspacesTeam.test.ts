// Workspace Settings > Team: the member list with team and groups, who may change what, invites that carry groups, resend, and
// the approval rule: it follows the team (a workspace with Marketing needs approval) and is no longer a switch.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "owner" as string,
  members: [] as Array<Record<string, unknown>>,
  target: { id: "m2", role: "member", userId: "putri" } as Record<string, unknown> | null,
  /** How many of the asked group ids exist in this workspace; null = all of them. */
  validGroups: null as number | null,
  invites: [] as Array<Record<string, unknown>>,
  ops: [] as string[],
  created: [] as Array<Record<string, unknown>>,
  wsUpdates: [] as Array<Record<string, unknown>>,
  /** Workspaces that have a Marketing member (what the grouped query answers). */
  marketing: [] as string[],
  memberships: [] as Array<Record<string, unknown>>,
  grouped: [] as unknown[],
  mails: [] as unknown[],
}));

vi.mock("../lib/prisma.js", () => {
  const prisma = {
    workspaceMember: {
      findUnique: vi.fn(async () => ({ id: "m1", role: h.role })),
      findFirst: vi.fn(async () => h.target),
      findMany: vi.fn(async (a: { where?: { userId?: string } }) => (a.where?.userId ? h.memberships : h.members)),
      groupBy: vi.fn(async (a: unknown) => { h.grouped.push(a); return h.marketing.map((workspaceId) => ({ workspaceId })); }),
      update: vi.fn(async () => void h.ops.push("member.update")),
    },
    workspaceMemberGroup: {
      deleteMany: vi.fn(async () => void h.ops.push("groups.delete")),
      createMany: vi.fn(async (a: { data: unknown[] }) => void h.ops.push(`groups.create:${a.data.length}`)),
    },
    accountGroup: { count: vi.fn(async (a: { where: { id: { in: string[] } } }) => h.validGroups ?? a.where.id.in.length) },
    workspace: {
      findUnique: vi.fn(async () => ({ id: "ws-1", name: "Lilt Dev", plan: "team" })),
      update: vi.fn(async (a: { data: Record<string, unknown> }) => { h.wsUpdates.push(a.data); return { id: "ws-1", name: "Lilt Dev" }; }),
    },
    user: { findUnique: vi.fn(async () => null) },
    workspaceInvite: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async (a: { data: Record<string, unknown> }) => { h.created.push(a.data); return { id: "i1", ...a.data }; }),
      findFirst: vi.fn(async () => h.invites[0] ?? null),
      findMany: vi.fn(async () => h.invites),
      update: vi.fn(async () => void h.ops.push("invite.update")),
    },
    $transaction: async (ops: unknown[]) => Promise.all(ops),
  };
  return { prisma };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return { ...real, withAuth: async () => {}, getUser: () => ({ id: "dian", name: "Dian P." }), getWorkspaceId: () => "ws-1" };
});
vi.mock("../lib/mailer.js", () => ({ sendWorkspaceInviteEmail: vi.fn(async (...a: unknown[]) => void h.mails.push(a)) }));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));

import { workspaceRoutes } from "./workspaces.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(workspaceRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.role = "owner";
  h.target = { id: "m2", role: "member", userId: "putri" };
  h.validGroups = null;
  h.invites = [];
  h.ops = [];
  h.created = [];
  h.wsUpdates = [];
  h.marketing = [];
  h.grouped = [];
  h.memberships = [];
  h.mails = [];
  h.members = [
    { id: "m1", userId: "dian", role: "owner", allGroups: false, joinedAt: new Date("2026-01-01"), user: { id: "dian", name: "Dian P.", email: "d@x", avatarUrl: null }, groups: [] },
    { id: "m2", userId: "putri", role: "member", allGroups: false, joinedAt: new Date("2026-01-02"), user: { id: "putri", name: "Putri A.", email: "p@x", avatarUrl: null }, groups: [{ groupId: "g1" }] },
    { id: "m3", userId: "dewi", role: "designer", allGroups: true, joinedAt: new Date("2026-01-03"), user: { id: "dewi", name: "Dewi W.", email: "w@x", avatarUrl: null }, groups: [] },
  ];
  delete process.env.ENABLE_BILLING;
});

const patchMember = (payload: object) => app.inject({ method: "PATCH", url: "/workspaces/ws-1/members/m2", payload });

describe("GET /workspaces/:id/members", () => {
  it("answers each member's team and groups: an owner is never limited, whatever the column says", async () => {
    const json = (await app.inject({ method: "GET", url: "/workspaces/ws-1/members" })).json();
    expect(json.members.map((m: { name: string; team: string; allGroups: boolean; groupIds: string[] }) => [m.name, m.team, m.allGroups, m.groupIds])).toEqual([
      ["Dian P.", "Operations", true, []],
      ["Putri A.", "Marketing", false, ["g1"]],
      ["Dewi W.", "Design", true, []],
    ]);
  });

  it("has no seat count when billing is off, and the plan's seats when it is on", async () => {
    expect((await app.inject({ method: "GET", url: "/workspaces/ws-1/members" })).json().seats).toBeNull();
    process.env.ENABLE_BILLING = "true";
    const seats = (await app.inject({ method: "GET", url: "/workspaces/ws-1/members" })).json().seats;
    expect(seats).toEqual({ used: 3, max: 4, available: 1 });
  });

  it.each(["member", "designer"])("%s cannot list members", async (role) => {
    h.role = role;
    expect((await app.inject({ method: "GET", url: "/workspaces/ws-1/members" })).statusCode).toBe(403);
  });
});

describe("PATCH /workspaces/:id/members/:memberId", () => {
  it("an admin sets which groups a member may post to; the role stays the owner's", async () => {
    h.role = "admin";
    expect((await patchMember({ allGroups: false, groupIds: ["g1", "g2"] })).statusCode).toBe(200);
    expect(h.ops).toEqual(["member.update", "groups.delete", "groups.create:2"]);
    h.ops = [];
    const res = await patchMember({ role: "designer" });
    expect(res.statusCode).toBe(403);
    expect(h.ops).toEqual([]);
  });

  it("the owner changes the role and the groups together", async () => {
    expect((await patchMember({ role: "designer", groupIds: ["g1"] })).statusCode).toBe(200);
    expect(h.ops).toEqual(["member.update", "groups.delete", "groups.create:1"]);
  });

  it.each(["member", "designer"])("%s cannot change a member", async (role) => {
    h.role = role;
    expect((await patchMember({ allGroups: true })).statusCode).toBe(403);
    expect(h.ops).toEqual([]);
  });

  it("a group that is not in this workspace is refused", async () => {
    h.validGroups = 1; // only one of the two exists here
    expect((await patchMember({ groupIds: ["g1", "elsewhere"] })).statusCode).toBe(400);
    expect(h.ops).toEqual([]);
  });

  it("an admin is not limited by groups, and the owner cannot be changed", async () => {
    h.target = { id: "m2", role: "admin", userId: "x" };
    expect((await patchMember({ allGroups: false })).statusCode).toBe(400);
    h.target = { id: "m2", role: "owner", userId: "x" };
    expect((await patchMember({ allGroups: false })).statusCode).toBe(400);
    h.target = { id: "m2", role: "member", userId: "x" };
    expect((await patchMember({ role: "admin", groupIds: [] })).statusCode).toBe(400);
    expect(h.ops).toEqual([]);
  });

  it("an empty body is nothing to update, an unknown member is 404", async () => {
    expect((await patchMember({})).statusCode).toBe(400);
    h.target = null;
    expect((await patchMember({ allGroups: true })).statusCode).toBe(404);
  });
});

describe("POST /workspaces/:id/invite", () => {
  const invite = (payload: object) => app.inject({ method: "POST", url: "/workspaces/ws-1/invite", payload });

  it("keeps the groups the person will be limited to", async () => {
    expect((await invite({ email: "rani@x.com", role: "designer", allGroups: false, groupIds: ["g1"] })).statusCode).toBe(201);
    expect(h.created[0]).toMatchObject({ email: "rani@x.com", role: "designer", allGroups: false, groupIds: ["g1"] });
  });

  it("an invite for all groups stores none, and an admin invite is never limited", async () => {
    await invite({ email: "a@x.com", role: "member", allGroups: true, groupIds: ["g1"] });
    expect(h.created[0]).toMatchObject({ allGroups: true, groupIds: [] });
    await invite({ email: "b@x.com", role: "admin", allGroups: false, groupIds: ["g1"] });
    expect(h.created[1]).toMatchObject({ allGroups: true, groupIds: [] });
  });

  it("a group that is not in this workspace is refused and nothing is sent", async () => {
    h.validGroups = 0;
    expect((await invite({ email: "a@x.com", role: "member", allGroups: false, groupIds: ["elsewhere"] })).statusCode).toBe(400);
    expect(h.created).toEqual([]);
    expect(h.mails).toEqual([]);
  });
});

describe("POST /workspaces/:id/invites/:inviteId/resend", () => {
  const resend = () => app.inject({ method: "POST", url: "/workspaces/ws-1/invites/i1/resend" });

  it("a new link, valid for a week again, is sent to the same address", async () => {
    h.invites = [{ id: "i1", email: "rani@x.com", role: "designer", createdAt: new Date("2026-11-12"), workspace: { name: "Lilt Dev" } }];
    const res = await resend();
    expect(res.statusCode).toBe(200);
    expect(h.ops).toEqual(["invite.update"]);
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]).toMatchObject(["rani@x.com", "Dian P.", "Lilt Dev", "designer", expect.stringMatching(/\/invite\?token=[0-9a-f]{64}$/)]);
  });

  it("an invite that does not exist, or was accepted, is 404 and nothing is sent", async () => {
    expect((await resend()).statusCode).toBe(404);
    expect(h.mails).toEqual([]);
  });

  it.each(["member", "designer"])("%s cannot resend", async (role) => {
    h.role = role;
    h.invites = [{ id: "i1", email: "x@x.com", role: "member", createdAt: new Date(), workspace: { name: "W" } }];
    expect((await resend()).statusCode).toBe(403);
    expect(h.mails).toEqual([]);
  });
});

describe("approval follows the team", () => {
  const patchWs = (payload: object) => app.inject({ method: "PATCH", url: "/workspaces/ws-1", payload });
  const membership = (id: string) => ({ role: "owner", allGroups: true, joinedAt: new Date("2026-01-01"), workspace: { id, name: id, plan: "team", planStatus: "active", trialEndsAt: null, createdAt: new Date("2026-01-01"), _count: { members: 2 } } });
  const list = async () => (await app.inject({ method: "GET", url: "/workspaces" })).json().workspaces as Array<{ id: string; approvalRequired: boolean; memberCount: number }>;

  it("GET /workspaces: a workspace with Marketing needs approval, one without does not", async () => {
    h.memberships = [membership("ws-team"), membership("ws-solo")];
    h.marketing = ["ws-team"];
    expect((await list()).map((w) => [w.id, w.approvalRequired, w.memberCount])).toEqual([["ws-team", true, 2], ["ws-solo", false, 2]]);
  });

  it("GET /workspaces: the last Marketing person left, so the owner is not read-only any more", async () => {
    h.memberships = [membership("ws-team")];
    h.marketing = [];
    expect((await list())[0].approvalRequired).toBe(false);
  });

  it("GET /workspaces: asks for Marketing of all the person's workspaces in ONE query", async () => {
    h.memberships = [membership("a"), membership("b"), membership("c")];
    await list();
    expect(h.grouped).toEqual([{ by: ["workspaceId"], where: { workspaceId: { in: ["a", "b", "c"] }, role: "member" } }]);
  });

  it("there is no switch: PATCH ignores approvalRequired, and a body with only that is 'nothing to update'", async () => {
    expect((await patchWs({ approvalRequired: false })).statusCode).toBe(400);
    expect(h.wsUpdates).toEqual([]);
    expect((await patchWs({ name: "Braga", approvalRequired: false })).statusCode).toBe(200);
    expect(h.wsUpdates).toEqual([{ name: "Braga" }]);
  });

  it("the name can still be changed, and an empty body is still nothing to update", async () => {
    expect((await patchWs({ name: "Braga" })).statusCode).toBe(200);
    expect(h.wsUpdates).toEqual([{ name: "Braga" }]);
    expect((await patchWs({})).statusCode).toBe(400);
  });
});
