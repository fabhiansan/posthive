// An owner or an admin deleting a post tells Marketing: the author and the sender (once each, never the person who deleted it), with
// the reason, and the designer of a request that was still with them. The post is gone, so each row carries its own title.
import { fakeActivity } from "../lib/fakeActivity.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "admin" as string | null,
  viewer: "dian",
  rows: new Map<string, Record<string, unknown>>(),
  deleted: [] as string[],
  notified: [] as Array<Record<string, unknown>>,
  // Revision Studio pages: { id, postJobId, instanceId, baseDesignId }; pinned = instance ids a Canvas submission holds
  links: [] as Array<{ id: string; postJobId: string; instanceId: string; baseDesignId: string }>,
  pinned: [] as string[],
  designOps: [] as string[],
}));

vi.mock("../lib/prisma.js", () => ({
  prisma: {
    postActivity: fakeActivity.table,
    // the REAL notify runs: it drops a row for the person who did it, which is part of what is tested
    notification: { createMany: vi.fn(async (args: { data: Array<Record<string, unknown>> }) => void h.notified.push(...args.data)) },
    revisionStudioLink: { findMany: vi.fn(async (a: { where: { AND: Array<{ postJobId?: { in: string[] }; id?: { gt: string } }> } }) => h.links.filter((l) => (a.where.AND[0].postJobId?.in ?? [l.postJobId]).includes(l.postJobId) && l.id > (a.where.AND[1].id?.gt ?? ''))) },
    designSubmission: { findMany: vi.fn(async () => h.pinned.map((instanceId) => ({ instanceId }))) },
    design: { updateMany: vi.fn(async () => (h.designOps.push('archive'), { count: 1 })), deleteMany: vi.fn(async () => (h.designOps.push('delete'), { count: 1 })) },
    postJob: {
      findFirst: vi.fn(async (args: { where: { id: string } }) => h.rows.get(args.where.id) ?? null),
      findMany: vi.fn(async (args: { where: { id: { in: string[] } } }) => args.where.id.in.flatMap((id) => (h.rows.has(id) ? [h.rows.get(id)] : []))),
      delete: vi.fn(async (args: { where: { id: string } }) => void h.deleted.push(args.where.id)),
      deleteMany: vi.fn(async (args: { where: { id: { in: string[] } } }) => {
        h.deleted.push(...args.where.id.in);
        return { count: args.where.id.in.length };
      }),
    },
  },
}));
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return { ...real, withAuth: async () => {}, getUser: () => ({ id: h.viewer }), getWorkspaceId: () => "ws-1", getWorkspaceRole: async () => h.role, getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: false }) };
});
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(), postJobQueue: { remove: vi.fn(async () => {}) } }));
vi.mock("../lib/mediaDelete.js", async () => {
  const real = await vi.importActual<typeof import("../lib/mediaDelete.js")>("../lib/mediaDelete.js");
  return { ...real, releaseMedia: vi.fn(async () => {}) };
});
vi.mock("../lib/templates.js", () => ({ withoutTemplateMedia: async (urls: string[]) => urls }));
vi.mock("../lib/auth/index.js", () => ({ authProvider: {} }));
vi.mock("../adapters/index.js", () => ({ adapters: [] }));

import { jobRoutes } from "./jobs.js";
import { deletionRows, toNotificationView } from "../lib/notifications.js";

const storage = { upload: vi.fn(), delete: vi.fn(async () => {}), list: vi.fn(), isLocal: () => true };

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(jobRoutes, { storage } as never);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

const post = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  status: "draft",
  approvalStatus: null,
  userId: "marketing-1",
  submittedById: null,
  content: JSON.stringify({ title: `Title ${id}`, text: "Caption" }),
  designRequest: null,
  ...patch,
});
const put = (...rows: Record<string, unknown>[]) => rows.forEach((r) => h.rows.set(r.id as string, r));
const del = (id: string, payload?: object) => app.inject({ method: "DELETE", url: `/jobs/${id}`, ...(payload ? { payload } : {}) });
const bulk = (payload: object) => app.inject({ method: "DELETE", url: "/jobs/bulk", payload });
const ID = (n: number) => `c${String(n).padStart(24, "0")}`;

beforeEach(() => {
  fakeActivity.reset();
  h.role = "admin";
  h.viewer = "dian";
  h.rows = new Map();
  h.deleted = [];
  h.notified = [];
  h.links = [];
  h.pinned = [];
  h.designOps = [];
});

describe("deletionRows", () => {
  const base = { userId: "a", submittedById: null, content: JSON.stringify({ title: "Ramadan promo" }), designRequest: null };

  it("tells the author and the sender once each, with the title and the reason on the row", () => {
    const rows = deletionRows("ws", "dian", { ...base, submittedById: "b" }, "  Wrong date  ");
    expect(rows).toEqual([
      { workspaceId: "ws", userId: "a", kind: "post_deleted", actorId: "dian", title: "Ramadan promo", note: "Wrong date" },
      { workspaceId: "ws", userId: "b", kind: "post_deleted", actorId: "dian", title: "Ramadan promo", note: "Wrong date" },
    ]);
  });

  it("an author who is also the sender is told once", () => {
    expect(deletionRows("ws", "dian", { ...base, submittedById: "a" }, null)).toHaveLength(1);
  });

  it("a blank reason is no reason", () => {
    expect(deletionRows("ws", "dian", base, "   ")[0].note).toBeNull();
  });

  it("a request still with the designer cancels their task; a draft or a done request tells nobody else", () => {
    const sent = deletionRows("ws", "dian", { ...base, designRequest: { status: "sent", assigneeId: "d1" } }, null);
    expect(sent.map((r) => [r.userId, r.kind])).toEqual([["a", "post_deleted"], ["d1", "task_cancelled"]]);
    for (const status of ["draft", "done"]) {
      expect(deletionRows("ws", "dian", { ...base, designRequest: { status, assigneeId: "d1" } }, null).map((r) => r.userId)).toEqual(["a"]);
    }
  });

  it("the drawer shows the row's own title and reason once the post is gone", () => {
    const view = toNotificationView({ id: "n1", kind: "post_deleted", postJobId: null, readAt: null, createdAt: new Date(), postJob: null, title: "Ramadan promo", note: "Wrong date", actor: { name: "Dian P." } });
    expect(view).toMatchObject({ title: "Ramadan promo", note: "Wrong date", postId: null, by: "Dian P." });
  });
});

describe("DELETE /jobs/:id by an approver", () => {
  it("tells the author and the sender, with the reason, after the post is gone", async () => {
    put(post(ID(1), { submittedById: "rina", approvalStatus: "approved", status: "pending" }));
    const res = await del(ID(1), { reason: "Wrong brand colours" });
    expect(res.statusCode).toBe(204);
    expect(h.deleted).toEqual([ID(1)]);
    expect(h.notified.map((r) => [r.userId, r.kind, r.title, r.note, r.actorId])).toEqual([
      ["marketing-1", "post_deleted", `Title ${ID(1)}`, "Wrong brand colours", "dian"],
      ["rina", "post_deleted", `Title ${ID(1)}`, "Wrong brand colours", "dian"],
    ]);
  });

  it("keeps a history row of the delete (who, and the reason) after the post is gone", async () => {
    put(post(ID(1)));
    await del(ID(1), { reason: "Wrong brand colours" });
    expect(fakeActivity.rows).toMatchObject([{ postJobId: ID(1), action: "deleted", actorId: "dian", note: "Wrong brand colours" }]);
  });

  it("works with no body at all, and then there is no reason", async () => {
    put(post(ID(1)));
    expect((await del(ID(1))).statusCode).toBe(204);
    expect(h.notified).toHaveLength(1);
    expect(h.notified[0].note).toBeNull();
  });

  it("a reason over 500 characters is refused and nothing is deleted", async () => {
    put(post(ID(1)));
    const res = await del(ID(1), { reason: "x".repeat(501) });
    expect(res.statusCode).toBe(400);
    expect(h.deleted).toEqual([]);
    expect(h.notified).toEqual([]);
  });

  it("an owner deleting their own post tells nobody (an approver who wrote it is not told about themselves)", async () => {
    h.role = "owner";
    put(post(ID(1), { userId: "dian" }));
    await del(ID(1));
    expect(h.deleted).toEqual([ID(1)]);
    expect(h.notified).toEqual([]);
  });

  it("Marketing deleting their own draft tells nobody", async () => {
    h.role = "member";
    h.viewer = "marketing-1";
    put(post(ID(1)));
    expect((await del(ID(1))).statusCode).toBe(204);
    expect(h.notified).toEqual([]);
  });

  it("the designer of a request still with them is told the task is gone", async () => {
    put(post(ID(1), { designRequest: { status: "sent", assigneeId: "d1" } }));
    await del(ID(1));
    expect(h.notified.map((r) => [r.userId, r.kind])).toEqual([["marketing-1", "post_deleted"], ["d1", "task_cancelled"]]);
  });
});

describe("DELETE /jobs/bulk by an approver", () => {
  it("keeps one history row for each post that was deleted", async () => {
    put(post(ID(1)), post(ID(2)));
    await bulk({ ids: [ID(1), ID(2)], reason: "Campaign cancelled" });
    expect(fakeActivity.rows.map((r) => [r.postJobId, r.action, r.note])).toEqual([[ID(1), "deleted", "Campaign cancelled"], [ID(2), "deleted", "Campaign cancelled"]]);
    expect(fakeActivity.inserts).toBe(1); // one insert for the whole batch, not one per post
  });

  it("one row per post and person, with the one shared reason; a running post is neither deleted nor announced", async () => {
    put(post(ID(1)), post(ID(2), { userId: "marketing-2", submittedById: "rina" }), post(ID(3), { status: "running" }));
    const res = await bulk({ ids: [ID(1), ID(2), ID(3)], reason: "Campaign cancelled" });
    expect(res.json()).toEqual({ deleted: 2 });
    expect(h.deleted).toEqual([ID(1), ID(2)]);
    expect(h.notified.map((r) => [r.userId, r.title, r.note])).toEqual([
      ["marketing-1", `Title ${ID(1)}`, "Campaign cancelled"],
      ["marketing-2", `Title ${ID(2)}`, "Campaign cancelled"],
      ["rina", `Title ${ID(2)}`, "Campaign cancelled"],
    ]);
  });

  it("Marketing's bulk delete of its own drafts tells nobody", async () => {
    h.role = "member";
    h.viewer = "marketing-1";
    put(post(ID(1)));
    expect((await bulk({ ids: [ID(1)] })).json()).toEqual({ deleted: 1 });
    expect(h.notified).toEqual([]);
  });
});

describe("a post with Revision Studio pages", () => {
  const link = (n: number) => ({ id: `l${n}`, postJobId: ID(n), instanceId: `i${n}`, baseDesignId: `b${n}` });

  it("single delete removes the hidden instance and base first, then the post", async () => {
    put(post(ID(1)));
    h.links = [link(1)];
    expect((await del(ID(1))).statusCode).toBe(204);
    expect(h.designOps).toEqual(["delete", "delete"]);
    expect(h.deleted).toEqual([ID(1)]);
  });

  it("single delete is refused (409 REVISION_STUDIO_PINNED) when a Canvas submission pins the instance: it is archived, the post stays", async () => {
    put(post(ID(1)));
    h.links = [link(1)];
    h.pinned = ["i1"];
    const res = await del(ID(1));
    expect([res.statusCode, res.json().code]).toEqual([409, "REVISION_STUDIO_PINNED"]);
    expect(h.designOps).toEqual(["archive"]);
    expect(h.deleted).toEqual([]);
  });

  it("bulk delete skips the pinned post and deletes the others", async () => {
    put(post(ID(1)), post(ID(2)));
    h.links = [link(1)];
    h.pinned = ["i1"];
    expect((await bulk({ ids: [ID(1), ID(2)] })).json()).toEqual({ deleted: 1 });
    expect(h.deleted).toEqual([ID(2)]);
  });
});
