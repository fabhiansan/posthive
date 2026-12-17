import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "member" as string | null,
  plans: [] as unknown[],
  groups: [] as Array<{ planId: string | null; status: string; _count: number }>,
  calls: [] as Array<{ fn: string; args: unknown }>,
}));

vi.mock("../lib/prisma.js", () => ({
  prisma: {
    contentPlan: { findMany: vi.fn(async (args: unknown) => (h.calls.push({ fn: "plans", args }), h.plans)) },
    postJob: { groupBy: vi.fn(async (args: unknown) => (h.calls.push({ fn: "groupBy", args }), h.groups)) },
  },
}));
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async () => {},
  getUser: () => ({ id: "user-1" }),
  getWorkspaceId: () => "ws-1",
  getWorkspaceRole: async () => h.role,
  getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: true }),
  isContentRole: (r: string | null) => r === "owner" || r === "admin" || r === "member",
  jobVisibilityWhere: () => ({}),
}));

import { planRoutes } from "./plans.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(planRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.role = "member";
  h.calls = [];
  h.plans = [
    { id: "p1", name: "Q4 2026 Content Plan", fileName: "q4.csv", importedAt: new Date("2026-11-10T04:00:00Z"), importedBy: { id: "u1", name: "Putri A.", avatarUrl: null } },
    { id: "p2", name: "Q1 2026 Content Plan", fileName: "q1.csv", importedAt: new Date("2026-01-05T04:00:00Z"), importedBy: { id: "u1", name: "Putri A.", avatarUrl: null } },
    { id: "p3", name: "Not mine", fileName: "x.csv", importedAt: new Date("2026-01-01T04:00:00Z"), importedBy: null },
  ];
  h.groups = [
    { planId: "p1", status: "draft", _count: 54 },
    { planId: "p1", status: "done", _count: 5 },
    { planId: "p1", status: "post_done", _count: 1 },
    { planId: "p2", status: "done", _count: 44 },
  ];
});

describe("GET /plans", () => {
  it("lists the plans with the posts the person sees and how many went out; a plan with none of its posts visible is left out", async () => {
    const res = await app.inject({ method: "GET", url: "/plans" });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.items.map((p: { id: string; count: number; published: number }) => [p.id, p.count, p.published])).toEqual([["p1", 60, 6], ["p2", 44, 44]]);
    expect(json).toMatchObject({ total: 2, page: 1, pageCount: 1 });
    expect(json.facets.status).toEqual({ all: 2, full: 1, partial: 1, none: 0 });
  });

  it("filters by status, and the facets still count every plan", async () => {
    const json = (await app.inject({ method: "GET", url: "/plans?status=full" })).json();
    expect(json.items.map((p: { id: string }) => p.id)).toEqual(["p2"]);
    expect(json.facets.status.all).toBe(2);
  });

  it("both queries are for the workspace", async () => {
    await app.inject({ method: "GET", url: "/plans" });
    for (const c of h.calls) expect(JSON.stringify(c.args), c.fn).toContain('"workspaceId":"ws-1"');
  });

  it("is for Marketing and the admins, not the design team", async () => {
    h.role = "designer";
    const refused = await app.inject({ method: "GET", url: "/plans" });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: "Plan Quartal is for Admin and Marketing.", code: "FORBIDDEN" });
    h.role = null;
    expect((await app.inject({ method: "GET", url: "/plans" })).statusCode).toBe(403);
    expect(h.calls).toHaveLength(0);
  });

  it("keeps the page inside the list", async () => {
    expect((await app.inject({ method: "GET", url: "/plans?page=99" })).json().page).toBe(1);
  });
});
