// The edit history of a post: the diff of an edit (what changed, from and to) and the writer that never fails its action.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], createError: null as Error | null, old: [] as { id: string }[][], deleted: [] as string[][], purgeError: null as Error | null, askedBefore: [] as Date[] }));
vi.mock("./prisma.js", () => ({
  prisma: {
    postActivity: {
      findMany: vi.fn(async ({ where }: { where: { createdAt: { lt: Date } } }) => {
        if (h.purgeError) throw h.purgeError;
        h.askedBefore.push(where.createdAt.lt);
        return h.old.shift() ?? [];
      }),
      deleteMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => (h.deleted.push(where.id.in), { count: where.id.in.length })),
      createMany: vi.fn(async ({ data }: { data: Record<string, unknown>[] }) => {
        if (h.createError) throw h.createError;
        h.rows.push(...data);
        return { count: data.length };
      }),
    },
  },
}));

import { changesOf, editEntry, logActivity, logActivityFor, promotionAction, purgeOldActivity, ACTIVITY_TEXT_MAX, ACTIVITY_RETENTION_DAYS } from "./postActivity.js";

beforeEach(() => {
  h.rows = [];
  h.createError = null;
  h.old = [];
  h.deleted = [];
  h.purgeError = null;
  h.askedBefore = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("changesOf: what an edit changed", () => {
  const before = { title: "Old title", text: "Caption", format: "single", mediaUrls: ["/uploads/a.png"], canvasInstanceId: "x" };

  it("lists only the fields whose value differs, with the value before and after", () => {
    const { fields, changes } = changesOf(before, { title: "New title", text: "Caption", mediaUrls: ["/uploads/a.png"] });
    expect(fields).toEqual(["title"]);
    expect(changes).toEqual({ title: { from: "Old title", to: "New title" } });
  });

  it("a field sent with the value it already has is not a change (a re-save of the same page)", () => {
    expect(changesOf(before, { title: "Old title", text: "Caption", mediaUrls: ["/uploads/a.png"], format: "single" })).toEqual({ fields: [], changes: {} });
  });

  it("compares lists and nested values by content, not by reference", () => {
    expect(changesOf(before, { mediaUrls: ["/uploads/a.png"] }).fields).toEqual([]);
    expect(changesOf(before, { mediaUrls: ["/uploads/a.png", "/uploads/b.png"] }).fields).toEqual(["mediaUrls"]);
  });

  it("a field that was not there before is a change from nothing (from: null)", () => {
    expect(changesOf(before, { designFigmaUrl: "https://figma.com/x" }).changes).toEqual({ designFigmaUrl: { from: null, to: "https://figma.com/x" } });
  });

  it("long text is cut to the limit, so one caption cannot make the history huge", () => {
    const long = "x".repeat(ACTIVITY_TEXT_MAX + 300);
    const { changes } = changesOf({ text: "short" }, { text: long });
    const to = (changes.text as { to: string }).to;
    expect(to.length).toBeLessThanOrEqual(ACTIVITY_TEXT_MAX + 1); // the limit plus the ellipsis
    expect(to.endsWith("…")).toBe(true);
  });

  it("the Studio link is bookkeeping, not an edit: it is never listed", () => {
    expect(changesOf(before, { canvasInstanceId: "y", canvasTemplateId: "z" }).fields).toEqual([]);
  });

  it("a list of many items keeps its first ones and says how many there are", () => {
    const { changes } = changesOf({ mediaUrls: [] }, { mediaUrls: Array.from({ length: 30 }, (_, i) => `/uploads/${i}.png`) });
    const to = (changes.mediaUrls as { to: unknown[] }).to;
    expect(to.length).toBeLessThanOrEqual(11);
    expect(String(to.at(-1))).toMatch(/20 more/);
  });
});

describe("logActivity", () => {
  it("writes one row per entry, stamped with the workspace, the post and the person", async () => {
    await logActivity({ workspaceId: "ws-1", postJobId: "p1", actorId: "u1", entries: [{ action: "edited", fields: ["title"], changes: { title: { from: "a", to: "b" } } }, { action: "submitted" }] });
    expect(h.rows).toMatchObject([
      { workspaceId: "ws-1", postJobId: "p1", actorId: "u1", action: "edited", fields: ["title"] },
      { workspaceId: "ws-1", postJobId: "p1", actorId: "u1", action: "submitted", fields: [] },
    ]);
  });

  it("an edit with no changed field writes nothing", async () => {
    await logActivity({ workspaceId: "ws-1", postJobId: "p1", actorId: "u1", entries: [{ action: "edited", fields: [], changes: {} }] });
    expect(h.rows).toHaveLength(0);
  });

  it("never throws: a broken write is logged, the action it describes goes on", async () => {
    h.createError = new Error("db down");
    await expect(logActivity({ workspaceId: "ws-1", postJobId: "p1", actorId: "u1", entries: [{ action: "submitted" }] })).resolves.toBeUndefined();
  });

  it("the note (a send-back reason, a delete reason) is cut to 500 characters", async () => {
    await logActivity({ workspaceId: "ws-1", postJobId: "p1", actorId: "u1", entries: [{ action: "rejected", note: "n".repeat(900) }] });
    expect((h.rows[0].note as string).length).toBeLessThanOrEqual(ACTIVITY_TEXT_MAX + 1);
  });
});

describe("logActivityFor: many posts, one insert", () => {
  it("writes the same entry for every post in a single createMany", async () => {
    const { prisma } = await import("./prisma.js");
    vi.mocked(prisma.postActivity.createMany).mockClear();
    await logActivityFor({ workspaceId: "ws-1", postJobIds: ["p1", "p2", "p3"], actorId: "u1", entries: [{ action: "deleted", note: "Campaign cancelled" }] });
    expect(vi.mocked(prisma.postActivity.createMany)).toHaveBeenCalledTimes(1);
    expect(h.rows.map((r) => [r.postJobId, r.action, r.note])).toEqual([["p1", "deleted", "Campaign cancelled"], ["p2", "deleted", "Campaign cancelled"], ["p3", "deleted", "Campaign cancelled"]]);
  });

  it("with no post it writes nothing, and never throws on a broken write", async () => {
    await logActivityFor({ workspaceId: "ws-1", postJobIds: [], actorId: "u1", entries: [{ action: "deleted" }] });
    expect(h.rows).toHaveLength(0);
    h.createError = new Error("db down");
    await expect(logActivityFor({ workspaceId: "ws-1", postJobIds: ["p1"], actorId: "u1", entries: [{ action: "deleted" }] })).resolves.toBeUndefined();
  });
});

describe("purgeOldActivity: a year, then gone", () => {
  const NOW = Date.parse("2030-06-01T00:00:00Z");

  it("asks for rows older than 365 days and deletes exactly those", async () => {
    h.old = [[{ id: "a" }, { id: "b" }]];
    expect(await purgeOldActivity(NOW)).toBe(2);
    expect(h.deleted).toEqual([["a", "b"]]);
    expect(h.askedBefore[0].toISOString()).toBe(new Date(NOW - ACTIVITY_RETENTION_DAYS * 86_400_000).toISOString());
  });

  it("with nothing old it deletes nothing", async () => {
    expect(await purgeOldActivity(NOW)).toBe(0);
    expect(h.deleted).toEqual([]);
  });

  it("keeps going in batches while a full batch comes back, and stops at a short one", async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `r${i}` }));
    h.old = [full, [{ id: "last" }]];
    expect(await purgeOldActivity(NOW)).toBe(1001);
    expect(h.deleted.map((d) => d.length)).toEqual([1000, 1]);
  });

  it("never throws: a broken purge is logged and answers what it managed", async () => {
    h.purgeError = new Error("db down");
    await expect(purgeOldActivity(NOW)).resolves.toBe(0);
  });
});

describe("promotionAction: approved only when somebody approved", () => {
  it("a post that was in review is approved; one nobody sent for review is scheduled", () => {
    expect(promotionAction("pending")).toBe("approved");
    expect(promotionAction(null)).toBe("scheduled");
    expect(promotionAction(undefined)).toBe("scheduled");
    expect(promotionAction("approved")).toBe("scheduled"); // already approved earlier: this is a reschedule, not a second approval
    expect(promotionAction("rejected")).toBe("scheduled");
  });
});

describe("editEntry: the history entry of one edit, the same for the web, the public API and MCP", () => {
  const before = { title: "Old", text: "Caption", mediaUrls: ["/a.png"] };

  it("names the content keys that changed", () => {
    const entry = editEntry({ before, after: { title: "Old", text: "New caption", mediaUrls: ["/a.png"] } });
    expect(entry).toMatchObject({ action: "edited", fields: ["text"], changes: { text: { from: "Caption", to: "New caption" } } });
  });

  it("adds the date, the first comment and the channels, which live outside the content", () => {
    const entry = editEntry({
      before,
      after: before,
      scheduledFor: { from: new Date("2030-03-07T01:00:00Z"), to: new Date("2030-04-01T01:00:00Z") },
      commentText: { from: null, to: "First comment" },
      accounts: { from: ["linkedin"], changed: true },
    });
    expect(entry.fields.sort()).toEqual(["accounts", "commentText", "scheduledFor"]);
    expect(entry.changes!.scheduledFor).toEqual({ from: "2030-03-07T01:00:00.000Z", to: "2030-04-01T01:00:00.000Z" });
    expect(entry.changes!.commentText).toEqual({ from: null, to: "First comment" });
  });

  it("an outside field sent with the value it already has is not a change", () => {
    const entry = editEntry({ before, after: before, scheduledFor: { from: new Date("2030-03-07T01:00:00Z"), to: new Date("2030-03-07T01:00:00Z") }, commentText: { from: "Same", to: "Same" }, accounts: { from: ["linkedin"], changed: false } });
    expect(entry.fields).toEqual([]);
  });

  it("a first comment cleared with an empty string counts as none, so null to empty is no change", () => {
    expect(editEntry({ before, after: before, commentText: { from: null, to: "" } }).fields).toEqual([]);
  });
});
