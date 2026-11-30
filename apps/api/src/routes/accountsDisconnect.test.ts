// Disconnecting an account: a group that mirrored FROM it loses its source and stops (the column has no foreign key, so the route
// clears it); a group that only mirrored TO it just loses the member (the member row cascades).
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "admin" as string | null,
  groupWrites: [] as Array<Record<string, unknown>>,
  deleted: [] as string[],
}));

vi.mock("../lib/prisma.js", () => ({
  prisma: {
    account: {
      findFirst: vi.fn(async () => ({ id: "ig", avatarUrl: null })),
      delete: vi.fn(async (a: { where: { id: string } }) => void h.deleted.push(a.where.id)),
    },
    postJob: { findMany: vi.fn(async () => []), deleteMany: vi.fn(async () => ({ count: 0 })) },
    postJobTarget: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    accountGroup: { updateMany: vi.fn(async (a: Record<string, unknown>) => void h.groupWrites.push(a)) },
  },
}));
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: "dian" }),
    getWorkspaceId: () => "ws-1",
    requireAdminRole: async () => (h.role === "owner" || h.role === "admin" ? null : { error: "Only workspace admins can perform this action.", code: "FORBIDDEN" }),
  };
});
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));

import { accountRoutes } from "./accounts.js";

const storage = { upload: vi.fn(), delete: vi.fn(async () => {}), list: vi.fn(), isLocal: () => true };
let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(accountRoutes, { storage } as never);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.role = "admin";
  h.groupWrites = [];
  h.deleted = [];
});

describe("DELETE /accounts/:id", () => {
  it("a group whose source it was becomes a plain set, switched off", async () => {
    expect((await app.inject({ method: "DELETE", url: "/accounts/ig" })).statusCode).toBe(204);
    expect(h.groupWrites).toEqual([{ where: { workspaceId: "ws-1", sourceAccountId: "ig" }, data: { sourceAccountId: null, mirroring: false } }]);
    expect(h.deleted).toEqual(["ig"]);
  });

  it("only an admin may disconnect: nothing is touched for anyone else", async () => {
    h.role = "member";
    expect((await app.inject({ method: "DELETE", url: "/accounts/ig" })).statusCode).toBe(403);
    expect(h.groupWrites).toEqual([]);
    expect(h.deleted).toEqual([]);
  });
});
