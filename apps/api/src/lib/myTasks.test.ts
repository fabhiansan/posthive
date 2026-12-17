import { describe, expect, it } from "vitest";
import { plainDraft } from "./dashboardData.js";
import {
  DUE_DAYS,
  MY_TASK_TABS,
  dueDraftWhere,
  isMyTaskTab,
  mineWhere,
  myTaskOrder,
  myTaskTabWhere,
  stateOf,
  toMyTaskItem,
  type MyTaskRow,
} from "./myTasks.js";

const NOW = new Date("2026-03-04T03:00:00Z");

describe("the tabs", () => {
  it("know the four tabs only", () => {
    expect([...MY_TASK_TABS]).toEqual(["todo", "waiting", "done", "all"]);
    expect(isMyTaskTab("waiting")).toBe(true);
    expect(isMyTaskTab("pending")).toBe(false);
    expect(isMyTaskTab(undefined)).toBe(false);
  });

  it("all is the three tabs plus a plain draft that is not due yet, so no post of the person is in no tab", () => {
    expect(myTaskTabWhere("all", NOW)).toEqual({
      OR: [myTaskTabWhere("todo", NOW), myTaskTabWhere("waiting", NOW), myTaskTabWhere("done", NOW), plainDraft],
    });
  });

  it("what is due goes soonest first, what is finished latest first", () => {
    expect(myTaskOrder("todo")[0]).toEqual({ scheduledFor: { sort: "asc", nulls: "last" } });
    expect(myTaskOrder("done")[0]).toEqual({ scheduledFor: { sort: "desc", nulls: "last" } });
  });
});

describe("whose posts", () => {
  it("the author, the sender for review and the one who asked a designer: nobody else's", () => {
    expect(mineWhere("rina")).toEqual({
      OR: [{ userId: "rina" }, { submittedById: "rina" }, { designRequest: { is: { createdById: "rina" } } }],
    });
  });
});

describe("a draft that is due", () => {
  const where = dueDraftWhere(NOW) as { AND: [unknown, { NOT: unknown }, { OR: Array<Record<string, unknown>> }] };

  it("is a plain draft that is not with a designer and was not delivered by one", () => {
    expect(where.AND[1]).toEqual({ NOT: { designRequest: { is: { status: { in: ["sent", "done"] } } } } });
  });

  it("goes live inside the next week from now, or its time passed (a plan file's archive drafts and the epoch are not due)", () => {
    const [ahead, past] = where.AND[2].OR as [{ scheduledFor: { gte: Date; lt: Date } }, { importKey: null; scheduledFor: { gt: Date; lt: Date } }];
    expect(ahead.scheduledFor.gte).toEqual(NOW);
    expect(ahead.scheduledFor.lt.getTime() - NOW.getTime()).toBe(DUE_DAYS * 86_400_000);
    expect(past.importKey).toBeNull();
    expect(past.scheduledFor.gt.getTime()).toBe(1); // the epoch is "no date", not a deadline 56 years ago
    expect(past.scheduledFor.lt).toEqual(NOW);
  });
});

const row = (patch: Partial<MyTaskRow> = {}): MyTaskRow => ({
  id: "p1",
  status: "draft",
  approvalStatus: null,
  scheduledFor: new Date("2026-03-07T01:00:00Z"),
  content: JSON.stringify({ title: "Ramadan promo", platforms: ["linkedin"], secret: "never sent" }),
  reviewNote: null,
  reviewedBy: null,
  targets: [],
  designRequest: null,
  ...patch,
});

describe("what a post is waiting for", () => {
  it.each([
    ["a draft sent back", { approvalStatus: "rejected" }, "sent_back"],
    ["a draft in review", { approvalStatus: "pending" }, "in_review"],
    ["a plain draft", {}, "draft"],
    ["a draft the designer delivered", { designRequest: { status: "done", deadline: null, assignee: null } }, "design_ready"],
    ["a draft still with the designer", { designRequest: { status: "sent", deadline: null, assignee: null } }, "with_designer"],
    ["a draft whose request is only a saved brief", { designRequest: { status: "draft", deadline: null, assignee: null } }, "draft"],
    ["a scheduled post", { status: "pending", approvalStatus: "approved" }, "scheduled"],
    ["a post being published", { status: "running" }, "scheduled"],
    ["a published post", { status: "done" }, "published"],
    ["a post that failed", { status: "failed" }, "failed"],
    ["one platform failed", { status: "post_failed" }, "failed"],
  ] as const)("%s", (_name, patch, state) => {
    expect(stateOf(row(patch as Partial<MyTaskRow>))).toBe(state);
  });

  it("the review answer wins over a delivered design: a post that was sent back is fixed first", () => {
    expect(stateOf(row({ approvalStatus: "rejected", designRequest: { status: "done", deadline: null, assignee: null } }))).toBe("sent_back");
  });
});

describe("toMyTaskItem", () => {
  it("answers the fields of a row and never the content", () => {
    const item = toMyTaskItem(row());
    expect(item).toMatchObject({ id: "p1", title: "Ramadan promo", channels: ["linkedin"], state: "draft", path: null, reviewer: null, note: null });
    expect(JSON.stringify(item)).not.toContain("never sent");
  });

  it("the path: B when a designer was asked, A when a Studio design is attached, none for an own upload", () => {
    expect(toMyTaskItem(row({ designRequest: { status: "sent", deadline: null, assignee: null } })).path).toBe("B");
    expect(toMyTaskItem(row({ content: JSON.stringify({ title: "T", canvasInstanceId: "c1" }) })).path).toBe("A");
    expect(toMyTaskItem(row({ content: JSON.stringify({ title: "T", canvasDesigns: [{ submissionId: "s" }] }) })).path).toBe("A");
    expect(toMyTaskItem(row({ content: JSON.stringify({ title: "T", canvasDesigns: [] }) })).path).toBeNull();
  });

  it("a post sent back carries the approver and the start of the note, and no other state does", () => {
    const sent = toMyTaskItem(row({ approvalStatus: "rejected", reviewNote: "n".repeat(500), reviewedBy: { name: "Dian P." } }));
    expect([sent.reviewer, sent.note?.length]).toEqual(["Dian P.", 160]);
    const pending = toMyTaskItem(row({ approvalStatus: "pending", reviewNote: "old note", reviewedBy: { name: "Dian P." } }));
    expect([pending.reviewer, pending.note]).toEqual([null, null]);
  });

  it("a delivered design shows the designer; the deadline is an instant", () => {
    const item = toMyTaskItem(row({ designRequest: { status: "sent", deadline: new Date("2026-03-05T03:00:00Z"), assignee: { name: "Rina S." } } }));
    expect([item.designer, item.deadline]).toEqual(["Rina S.", "2026-03-05T03:00:00.000Z"]);
  });

  it("a failed post names the platforms that did not go out, once each", () => {
    const item = toMyTaskItem(
      row({
        status: "post_failed",
        targets: [
          { status: "post_failed", account: { platform: "linkedin" } },
          { status: "comment_failed", account: { platform: "linkedin" } },
          { status: "post_done", account: { platform: "instagram" } },
        ],
      }),
    );
    expect(item.failedOn).toEqual(["linkedin"]);
    expect(toMyTaskItem(row({ targets: [{ status: "post_failed", account: { platform: "x" } }] })).failedOn).toEqual([]);
  });

  it("a channel whose outcome is unknown counts as failed on its platform (the person must check it)", () => {
    const item = toMyTaskItem(row({ status: "failed", targets: [{ status: "post_unknown", account: { platform: "linkedin" } }, { status: "post_done", account: { platform: "bluesky" } }] }));
    expect(item.failedOn).toEqual(["linkedin"]);
  });

  it("the epoch is no go-live date", () => {
    expect(toMyTaskItem(row({ scheduledFor: new Date(0) })).scheduledFor).toBeNull();
    expect(toMyTaskItem(row({ scheduledFor: null })).scheduledFor).toBeNull();
  });
});
