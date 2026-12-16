// Team mode: a workspace is "a team" once it has at least one Marketing member (role "member"). Then approval is mandatory:
// the approvers (owner, admin) only view, approve and reject. It is worked out on every request from the members, never stored,
// so removing the last Marketing person (or deleting their account) puts the workspace back at once.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  membership: null as null | { role: string; workspace: { _count: { members: number } } },
  asked: [] as unknown[],
  apiKey: null as unknown,
  asked2: [] as unknown[],
}));

vi.mock("../prisma.js", () => ({
  prisma: {
    workspaceMember: {
      findUnique: vi.fn(async (args: unknown) => {
        h.asked.push(args);
        return h.membership;
      }),
    },
    apiKey: {
      findUnique: vi.fn(async (args: unknown) => {
        h.asked2.push(args);
        return h.apiKey;
      }),
      update: vi.fn(async () => ({})),
    },
  },
}));

import { inTeamMode, TEAM_SELECT } from "./teamMode.js";
import { getWorkspaceAccess, isContentEditorRole } from "./withAuth.js";
import { withApiKey } from "./withApiKey.js";

beforeEach(() => {
  h.membership = null;
  h.asked = [];
  h.asked2 = [];
  h.apiKey = null;
});

describe("inTeamMode", () => {
  it.each([
    [{ _count: { members: 0 } }, false],
    [{ _count: { members: 1 } }, true],
    [{ _count: { members: 4 } }, true],
    [null, false],
    [undefined, false],
  ] as const)("%j -> %s", (ws, expected) => {
    expect(inTeamMode(ws)).toBe(expected);
  });

  it("counts only Marketing (role member), not the owner, the admins or the design team", () => {
    expect(TEAM_SELECT).toEqual({ _count: { select: { members: { where: { role: "member" } } } } });
  });
});

describe("getWorkspaceAccess: approvalRequired follows the team, not a stored switch", () => {
  it("a workspace with Marketing needs approval: the owner only reviews", async () => {
    h.membership = { role: "owner", workspace: { _count: { members: 1 } } };
    const access = await getWorkspaceAccess("u1", "ws-1");
    expect(access).toEqual({ role: "owner", approvalRequired: true });
    expect(isContentEditorRole(access.role, access.approvalRequired)).toBe(false);
  });

  it("the last Marketing person left: the owner writes again", async () => {
    h.membership = { role: "owner", workspace: { _count: { members: 0 } } };
    const access = await getWorkspaceAccess("u1", "ws-1");
    expect(access.approvalRequired).toBe(false);
    expect(isContentEditorRole(access.role, access.approvalRequired)).toBe(true);
  });

  it("asks for the Marketing count in the same query (no extra round trip)", async () => {
    h.membership = { role: "admin", workspace: { _count: { members: 2 } } };
    await getWorkspaceAccess("u1", "ws-1");
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toMatchObject({ select: { role: true, workspace: { select: TEAM_SELECT } } });
  });

  it("someone who is not a member gets no role and no approval", async () => {
    expect(await getWorkspaceAccess("u1", "ws-1")).toEqual({ role: null, approvalRequired: false });
  });
});

describe("withApiKey: the key carries the same answer", () => {
  const call = async () => {
    const req = { headers: { authorization: "Bearer ph_abc" } } as never as import("fastify").FastifyRequest;
    const reply = { status: () => ({ send: () => undefined }) } as never as import("fastify").FastifyReply;
    await withApiKey(req, reply);
    return req;
  };
  const key = (marketing: number) => ({
    id: "k1",
    revokedAt: null,
    user: { id: "u1" },
    workspace: { id: "ws-1", plan: "team", planStatus: "active", _count: { members: marketing } },
  });

  it("a key of a workspace with Marketing needs approval", async () => {
    h.apiKey = key(1);
    h.membership = { role: "owner", workspace: { _count: { members: 1 } } };
    expect((await call()).apiKeyUser?.approvalRequired).toBe(true);
  });

  it("a key of a workspace without Marketing does not", async () => {
    h.apiKey = key(0);
    h.membership = { role: "owner", workspace: { _count: { members: 0 } } };
    expect((await call()).apiKeyUser?.approvalRequired).toBe(false);
  });

  it("looks the key's workspace up with the Marketing count", async () => {
    h.apiKey = key(1);
    await call();
    expect(h.asked2[0]).toMatchObject({ include: { workspace: { select: { id: true, plan: true, planStatus: true, ...TEAM_SELECT } } } });
  });
});
