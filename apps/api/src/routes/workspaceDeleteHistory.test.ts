// Deleting a workspace takes its post history with it: the history has no foreign key (it outlives a deleted POST on purpose),
// so the cascade does not reach it, and it holds the words of the posts (what changed, from and to).
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "owner" as string,
  memberships: 2,
  ops: [] as string[],
  txFails: false,
}));

vi.mock("../lib/prisma.js", () => {
  const prisma = {
    workspaceMember: {
      findUnique: vi.fn(async () => ({ id: "m1", role: h.role })),
      count: vi.fn(async () => h.memberships),
      findFirst: vi.fn(async () => null),
    },
    user: { findMany: vi.fn(async () => []), update: vi.fn(async () => ({})) },
    postActivity: { deleteMany: vi.fn((args: { where: { workspaceId: string } }) => ({ op: `history.deleteMany:${args.where.workspaceId}` })) },
    workspace: { delete: vi.fn((args: { where: { id: string } }) => ({ op: `workspace.delete:${args.where.id}` })) },
    // the array form: both statements in one transaction, in the order they are given
    $transaction: vi.fn(async (ops: Array<{ op: string }>) => {
      if (h.txFails) throw new Error("deadlock detected");
      for (const o of ops) h.ops.push(o.op);
      return ops;
    }),
  };
  return { prisma };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return { ...real, withAuth: async () => {}, getUser: () => ({ id: "dian", name: "Dian P." }), getWorkspaceId: () => "ws-1" };
});
vi.mock("../lib/mailer.js", () => ({ sendWorkspaceInviteEmail: vi.fn(async () => {}) }));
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
  h.memberships = 2;
  h.ops = [];
  h.txFails = false;
});

const del = () => app.inject({ method: "DELETE", url: "/workspaces/ws-9" });

describe("DELETE /workspaces/:id", () => {
  it("removes the history of that workspace and the workspace itself in ONE transaction, the history first", async () => {
    expect((await del()).statusCode).toBe(204);
    expect(h.ops).toEqual(["history.deleteMany:ws-9", "workspace.delete:ws-9"]);
  });

  it("a transaction that fails deletes neither (the history is never lost for a workspace that is still there)", async () => {
    h.txFails = true;
    expect((await del()).statusCode).toBeGreaterThanOrEqual(500);
    expect(h.ops).toEqual([]);
  });

  it("only the owner may, and then nothing is deleted at all", async () => {
    h.role = "admin";
    expect((await del()).statusCode).toBe(403);
    expect(h.ops).toEqual([]);
  });

  it("the only workspace of a person cannot be deleted", async () => {
    h.memberships = 1;
    expect((await del()).statusCode).toBe(400);
    expect(h.ops).toEqual([]);
  });
});
