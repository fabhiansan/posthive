// The daily cleanup never deletes a post (or its files) whose outcome a person still has to check.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ calls: [] as Array<{ model: string; fn: string; args: any }> }));

vi.mock("node-cron", () => ({ default: { schedule: vi.fn() } }));
vi.mock("./mailer.js", () => ({ sendCleanupSummaryEmail: vi.fn(async () => {}) }));
vi.mock("./mediaDelete.js", () => ({ releaseMedia: vi.fn(async () => []) }));
vi.mock("./prisma.js", () => ({
  prisma: new Proxy({}, {
    get: (_t, model: string) =>
      new Proxy({}, { get: (_m, fn: string) => async (args: unknown) => (h.calls.push({ model, fn, args }), fn === "deleteMany" ? { count: 0 } : []) }),
  }),
}));

import { runCleanupNow, setCleanupStorage } from "./cleanupCron.js";

beforeEach(() => {
  h.calls = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  setCleanupStorage({ ownsUrl: () => true, listFolder: async () => [], delete: async () => {} } as never);
});

describe("cleanup keeps a post that still needs a check", () => {
  it("never deletes an old done/failed post that has a post_unknown channel", async () => {
    await runCleanupNow();
    const del = h.calls.find((c) => c.model === "postJob" && c.fn === "deleteMany")!;
    expect(del.args.where.targets).toEqual({ none: { status: "post_unknown" } });
  });

  it("never selects such a post for the removal of its files either", async () => {
    await runCleanupNow();
    const find = h.calls.find((c) => c.model === "postJob" && c.fn === "findMany")!;
    expect(find.args.where).toMatchObject({ status: "failed", targets: { none: { status: "post_unknown" } } });
  });
});
