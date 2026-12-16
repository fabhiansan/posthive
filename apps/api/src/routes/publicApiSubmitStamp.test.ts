// A post that a Marketing key makes through the public API in a workspace with approval goes straight to review. The
// design team's dashboard reads "who sent it, when, which round" from the post, so these two routes must stamp it the way
// the web app's own send does. A key that may schedule on its own (admin) sends nothing for review and gets no stamp.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StorageAdapter } from "../lib/storage.js";
import { fakeActivity } from "../lib/fakeActivity.js";

const h = vi.hoisted(() => ({
  role: "member" as string,
  approval: true,
  created: [] as Array<Record<string, any>>,
}));

// who may post to which account is tested in lib/accountAccess.test.ts; here nobody is limited to a group
vi.mock("../lib/accountAccess.js", () => ({ accountsNotAllowed: async () => [], ACCOUNT_NOT_ALLOWED: { error: "not allowed", code: "ACCOUNT_NOT_ALLOWED" } }));
vi.mock("../lib/prisma.js", () => ({
  prisma: {
    template: {
      findFirst: vi.fn(async () => ({ id: "t1", name: "Case Study", pillar: "Promotional", category: "Case Study", linkUrl: null, previewUrl: null })),
    },
    account: { findMany: vi.fn(async () => [{ id: "acc-1" }]) },
    postJob: {
      create: vi.fn(async (args: { data: Record<string, any> }) => {
        h.created.push(args.data);
        return { id: "new", status: args.data.status, scheduledFor: args.data.scheduledFor, targets: [] };
      }),
    },
    postActivity: fakeActivity.table,
  },
}));
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(async () => {}), postJobQueue: {} }));
vi.mock("../lib/auth/withApiKey.js", () => ({
  withApiKey: async (req: { apiKeyUser?: unknown }) => {
    req.apiKeyUser = { id: "putri", workspaceId: "ws-1", role: h.role, approvalRequired: h.approval, plan: "pro", planStatus: "active" };
  },
  canUseApi: () => true,
}));

import { publicApiRoutes } from "./publicApi.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(publicApiRoutes, { storage: {} as StorageAdapter });
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.role = "member";
  h.approval = true;
  h.created = [];
  fakeActivity.reset();
});

const FUTURE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

const post = () =>
  app.inject({ method: "POST", url: "/api/v1/posts", payload: { content: "A caption", accountIds: ["acc-1"], scheduledFor: FUTURE } });
const useTemplate = () =>
  app.inject({ method: "POST", url: "/api/v1/templates/t1/use", payload: { accountIds: ["acc-1"], contentOverride: "A caption", draft: false, scheduledFor: FUTURE } });

describe("the history of a post made through the public API", () => {
  it("POST /api/v1/posts records who created it (the person behind the key)", async () => {
    expect((await post()).statusCode).toBe(201);
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "new", action: "created", actorId: "putri", workspaceId: "ws-1" }]);
  });

  it("a template post records it too", async () => {
    expect((await useTemplate()).statusCode).toBe(201);
    expect(fakeActivity.actions()).toEqual(["created"]);
  });

  it("a refused create (an admin key under approval) records nothing", async () => {
    h.role = "admin";
    expect((await post()).statusCode).toBe(403);
    expect(fakeActivity.rows).toHaveLength(0);
  });
});

describe.each([
  ["POST /api/v1/posts", post],
  ["POST /api/v1/templates/:id/use", useTemplate],
])("%s: a Marketing key in an approval workspace", (_name, send) => {
  it("makes a draft in review, stamped with who sent it, when, and that it is the first send", async () => {
    const res = await send();
    expect(res.statusCode).toBe(201);
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({ status: "draft", approvalStatus: "pending", submittedById: "putri", submitCount: 1 });
    expect(h.created[0].submittedAt).toBeInstanceOf(Date);
  });

  it("with approval on, an admin key cannot create a post at all: it only reviews", async () => {
    h.role = "admin";
    const res = await send();
    expect(res.statusCode).toBe(403);
    expect(h.created).toHaveLength(0);
  });

  it("an admin key schedules on its own when the workspace has no approval: no review, so no stamp", async () => {
    h.role = "admin";
    h.approval = false;
    const res = await send();
    expect(res.statusCode).toBe(201);
    expect(h.created[0]).toMatchObject({ status: "pending", approvalStatus: null });
    expect(h.created[0]).not.toHaveProperty("submittedAt");
    expect(h.created[0]).not.toHaveProperty("submitCount");
  });
});
