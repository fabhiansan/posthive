// Who schedules, deletes and retries, by the workspace's approval switch. With approval ON the approvers only approve or
// reject (the Content List is read-only for them) and Marketing never schedules. With approval OFF there is nobody to
// approve, so Marketing schedules a saved draft itself (the editor's Schedule Post after the Studio).
import { fakeActivity } from "../lib/fakeActivity.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "member" as string | null,
  approval: false,
  rows: new Map<string, Record<string, unknown>>(),
  scheduled: [] as unknown[],
  deleted: [] as unknown[],
  notAllowed: [] as string[],
}));

vi.mock("../lib/prisma.js", () => {
  const tx = {
    postJob: { update: vi.fn(async (args: { where: { id: string }; data: object }) => ({ ...args.data, id: args.where.id })), updateMany: vi.fn(async () => ({ count: 1 })) },
    postJobTarget: { updateMany: vi.fn(async () => ({ count: 1 })), count: vi.fn(async () => 0) },
    contentSubmission: { updateMany: vi.fn(async () => ({ count: 0 })), findMany: vi.fn(async () => []) },
    revisionStudioLink: { findMany: vi.fn(async () => []) },
    reviewCommentDraft: { deleteMany: vi.fn(async () => ({ count: 0 })) }, // approvePost clears the post's saved comment drafts
  };
  return {
    prisma: {
    postActivity: fakeActivity.table,
      postJob: {
        findFirst: vi.fn(async (args: { where: { id: string } }) => h.rows.get(args.where.id) ?? null),
        findMany: vi.fn(async (args: { where: { id: { in: string[] } } }) => args.where.id.in.flatMap((id) => (h.rows.has(id) ? [h.rows.get(id)] : []))),
        delete: vi.fn(async (args: unknown) => void h.deleted.push(args)),
        deleteMany: vi.fn(async (args: unknown) => (h.deleted.push(args), { count: 1 })),
        update: vi.fn(async () => ({})),
      },
      postJobTarget: { updateMany: vi.fn(async () => ({ count: 1 })) },
      revisionStudioLink: { findMany: vi.fn(async () => []) },
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: "rina" }),
    getWorkspaceId: () => "ws-1",
    getWorkspaceRole: async () => h.role,
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approval }),
  };
});
vi.mock("../lib/accountAccess.js", async () => {
  const real = await vi.importActual<typeof import("../lib/accountAccess.js")>("../lib/accountAccess.js");
  return { ...real, accountsNotAllowed: async () => h.notAllowed };
});
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(async (...a: unknown[]) => void h.scheduled.push(a)), postJobQueue: { remove: vi.fn(async () => {}) } }));
vi.mock("../lib/notifications.js", async () => {
  const real = await vi.importActual<typeof import("../lib/notifications.js")>("../lib/notifications.js");
  return { ...real, notify: vi.fn(async () => {}), notifyAdmins: vi.fn(async () => {}) };
});
vi.mock("../lib/mediaDelete.js", async () => {
  const real = await vi.importActual<typeof import("../lib/mediaDelete.js")>("../lib/mediaDelete.js");
  return { ...real, releaseMedia: vi.fn(async () => {}) };
});
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));
vi.mock("../lib/templates.js", () => ({ withoutTemplateMedia: async (urls: string[]) => urls }));
vi.mock("../lib/auth/index.js", () => ({ authProvider: {} }));
vi.mock("../adapters/index.js", () => ({ adapters: [] }));

import { jobRoutes } from "./jobs.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(jobRoutes, { storage: { upload: vi.fn(), delete: vi.fn(async () => {}), list: vi.fn(), isLocal: () => true } } as never);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

const FUTURE = new Date(Date.now() + 5 * 86_400_000);
const draft = (patch: Record<string, unknown> = {}) => ({
  id: "p1",
  status: "draft",
  approvalStatus: null,
  scheduledFor: FUTURE,
  userId: "rina",
  submittedById: null,
  content: JSON.stringify({ title: "T", text: "Caption", category: "Blog Post", format: "single" }),
  targets: [{ id: "t1", status: "post_failed", accountId: "acc-1", account: { platform: "instagram" } }],
  designRequest: null,
  ...patch,
});

const schedule = () => app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString() } });

beforeEach(() => {
  fakeActivity.reset();
  h.role = "member";
  h.approval = false;
  h.rows = new Map([["p1", draft()]]);
  h.scheduled = [];
  h.deleted = [];
  h.notAllowed = [];
});

describe("POST /jobs/:id/schedule by Marketing", () => {
  it("with approval off schedules a saved draft (no dead end after the Studio), and nothing is marked approved", async () => {
    const res = await schedule();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "pending" });
    expect(res.json()).not.toHaveProperty("approvalStatus");
    expect(h.scheduled).toHaveLength(1);
  });

  it("records it as scheduled, not approved: with approval off nobody approved anything", async () => {
    await schedule();
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "scheduled", actorId: "rina" }]);
  });

  it("an admin's approval of a post that was in review is recorded as approved", async () => {
    h.role = "admin";
    h.approval = true;
    h.rows.set("p1", draft({ approvalStatus: "pending", submittedById: "rina" }));
    await schedule();
    expect(fakeActivity.rows).toMatchObject([{ postJobId: "p1", action: "approved", actorId: "rina" }]);
  });

  it("with approval on is refused: Marketing sends for approval, the admin's approval schedules", async () => {
    h.approval = true;
    expect((await schedule()).statusCode).toBe(403);
    expect(h.scheduled).toEqual([]);
    expect(fakeActivity.rows).toHaveLength(0); // a refused approval leaves no history
  });

  it("a post in review is not Marketing's to schedule, even with approval switched off since", async () => {
    h.rows.set("p1", draft({ approvalStatus: "pending" }));
    const res = await schedule();
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("IN_REVIEW");
    expect(h.scheduled).toEqual([]);
  });

  it("never to an account outside the person's groups", async () => {
    h.notAllowed = ["acc-1"];
    const res = await schedule();
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("ACCOUNT_NOT_ALLOWED");
    expect(h.scheduled).toEqual([]);
  });

  it("the design team never schedules", async () => {
    h.role = "designer";
    expect((await schedule()).statusCode).toBe(403);
  });
});

describe("with approval on the Content List is read-only for the approvers", () => {
  beforeEach(() => {
    h.approval = true;
    h.role = "admin";
  });

  it("an admin cannot delete one post, many, or retry a failed one", async () => {
    expect((await app.inject({ method: "DELETE", url: "/jobs/p1" })).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: "/jobs/bulk", payload: { ids: ["ckaaaaaaaaaaaaaaaaaaaaaaa"] } })).statusCode).toBe(403);
    h.rows.set("p1", draft({ status: "failed" }));
    expect((await app.inject({ method: "POST", url: "/jobs/p1/retry-failed" })).statusCode).toBe(403);
    expect(h.deleted).toEqual([]);
    expect(h.scheduled).toEqual([]);
  });

  it("Marketing still deletes and retries its own post", async () => {
    h.role = "member";
    expect((await app.inject({ method: "DELETE", url: "/jobs/p1" })).statusCode).toBe(204);
    h.rows.set("p1", draft({ status: "failed" }));
    expect((await app.inject({ method: "POST", url: "/jobs/p1/retry-failed" })).statusCode).toBe(200);
  });

  it("with approval off the admin deletes as before", async () => {
    h.approval = false;
    expect((await app.inject({ method: "DELETE", url: "/jobs/p1" })).statusCode).toBe(204);
  });
});
