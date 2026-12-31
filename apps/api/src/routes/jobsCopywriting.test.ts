// PATCH /jobs/:id and `copywriting` (Generate Design): validated, saved whole, the legacy designCopy untouched, a damaged value refused.
// Same fake database as jobsDesignRequest.test.ts.
import { fakeActivity } from "../lib/fakeActivity.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ job: null as null | Record<string, unknown>, calls: [] as Array<{ fn: string; args: unknown }> }));

vi.mock("../lib/prisma.js", () => {
  const record = (fn: string, result: (args: unknown) => unknown) =>
    vi.fn(async (args: unknown) => {
      h.calls.push({ fn, args });
      return result(args);
    });
  return {
    prisma: {
      postActivity: fakeActivity.table,
      postJob: {
        findFirst: record("findFirst", () => h.job),
        updateMany: record("updateMany", () => ({ count: 1 })),
        findUniqueOrThrow: async () => ({ ...h.job }),
      },
      workspace: { findUnique: record("workspace.findUnique", () => ({ approvalRequired: false, plan: "pro" })) },
      account: { findMany: record("account.findMany", () => []) },
      $transaction: async (fn: (tx: unknown) => unknown) =>
        fn({
          postJob: {
            updateMany: record("updateMany", () => ({ count: 1 })),
            findUniqueOrThrow: async () => {
              const wrote = h.calls.filter((c) => c.fn === "updateMany").at(-1)?.args as { data?: object } | undefined;
              return { ...h.job, ...(wrote?.data ?? {}), targets: [] };
            },
            findFirst: async () => (h.job ? { content: h.job.content } : null),
          },
          postJobTarget: { findMany: async () => [], deleteMany: record("target.deleteMany", () => ({})), createMany: record("target.createMany", () => ({})) },
          $queryRaw: async () => [],
          $executeRaw: async () => 0,
          upload: { updateMany: async () => ({ count: 0 }), deleteMany: async () => ({ count: 0 }) },
        }),
      upload: { deleteMany: record("upload.deleteMany", () => ({ count: 1 })), updateMany: record("upload.updateMany", () => ({ count: 1 })) },
    },
  };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: "colleague" }),
    getWorkspaceId: () => "ws-1",
    getWorkspaceRole: async () => "member",
    getWorkspaceAccess: async () => ({ role: "member", approvalRequired: false }),
  };
});
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(), postJobQueue: { remove: vi.fn(async () => {}) } }));
vi.mock("../lib/notifications.js", () => ({ notify: vi.fn(async () => {}), notifyAdmins: vi.fn(async () => {}) }));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));
vi.mock("../lib/templates.js", () => ({ withoutTemplateMedia: async (urls: string[]) => urls }));
vi.mock("../lib/auth/index.js", () => ({ authProvider: {} }));
vi.mock("../adapters/index.js", () => ({ adapters: [] }));

import { jobRoutes } from "./jobs.js";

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
beforeEach(() => {
  h.job = null;
  h.calls = [];
  fakeActivity.reset();
});

const STORED = { title: "T", text: "Caption", designCopy: "https://docs.google.com/legacy", format: "carousel" };
const draft = (content: object = STORED) => ({
  id: "p1",
  status: "draft",
  approvalStatus: null,
  userId: "colleague",
  scheduledFor: new Date("2030-03-07T01:00:00Z"),
  commentText: null,
  content: JSON.stringify(content),
  targets: [],
  designRequest: null,
});
const patchJob = (body: object) => app.inject({ method: "PATCH", url: "/jobs/p1", payload: body });
const saved = () => JSON.parse((h.calls.find((c) => c.fn === "updateMany")!.args as { data: { content: string } }).data.content) as Record<string, unknown>;
const slide = (over: Record<string, string> = {}) => ({ headline: "H", body: "B", description: "D", ...over });

describe("PATCH /jobs/:id copywriting", () => {
  it("saves the whole value, empty fields included, and keeps the legacy designCopy and every other key", async () => {
    h.job = draft();
    const copywriting = { version: 1, slides: [slide({ body: "" }), slide({ headline: "" })] };
    expect((await patchJob({ copywriting })).statusCode).toBe(200);
    expect(saved()).toEqual({ ...STORED, copywriting });
  });

  it("a request without copywriting keeps the stored one, and without touching designCopy", async () => {
    const copywriting = { version: 1, slides: [slide()] };
    h.job = draft({ ...STORED, copywriting });
    await patchJob({ text: "New caption" });
    expect(saved()).toMatchObject({ copywriting, designCopy: STORED.designCopy, text: "New caption" });
  });

  it("refuses a malformed or oversized copywriting and writes nothing", async () => {
    h.job = draft();
    for (const copywriting of [{ version: 1, slides: [] }, { version: 1, slides: [slide({ body: "x".repeat(5001) })] }, { version: 2, slides: [slide()] }, { version: 1, slides: [{ headline: "H" }] }, "text"]) {
      expect((await patchJob({ copywriting })).statusCode).toBe(400);
    }
    expect(h.calls.filter((c) => c.fn === "updateMany")).toHaveLength(0);
  });
});

describe("GET /jobs/:id on an imported post", () => {
  it("returns the imported format and Copywriting in the content, as Edit Content reads them", async () => {
    const copywriting = { version: 1, slides: [slide(), slide({ headline: "  H2\n", body: "" })] };
    h.job = draft({ ...STORED, format: "carousel", postKey: "PK-1", sourceRows: [2, 3], copywriting });
    const res = await app.inject({ method: "GET", url: "/jobs/p1" });
    expect(res.statusCode).toBe(200);
    const content = JSON.parse(res.json().content);
    expect(content).toMatchObject({ format: "carousel", copywriting, designCopy: STORED.designCopy });
  });
});