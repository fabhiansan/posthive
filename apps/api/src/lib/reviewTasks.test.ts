import { describe, expect, it } from "vitest";
import {
  REVIEW_TABS,
  attachmentsOf,
  bucketReview,
  isReviewTab,
  reviewOrder,
  reviewTabWhere,
  toReviewItem,
  urgentWhere,
  wibWeekStart,
  type ReviewRow,
} from "./reviewTasks.js";

describe("the tabs", () => {
  it("know the four tabs only", () => {
    expect([...REVIEW_TABS]).toEqual(["pending", "approved", "rejected", "all"]);
    expect(isReviewTab("approved")).toBe(true);
    expect(isReviewTab("done")).toBe(false);
    expect(isReviewTab(undefined)).toBe(false);
  });

  it("pending and rejected are drafts; approved is any post the approver approved", () => {
    expect(reviewTabWhere("pending")).toEqual({ status: "draft", approvalStatus: "pending" });
    expect(reviewTabWhere("rejected")).toEqual({ status: "draft", approvalStatus: "rejected" });
    expect(reviewTabWhere("approved")).toEqual({ approvalStatus: "approved" });
  });

  it("all is exactly the union of the three", () => {
    expect(reviewTabWhere("all")).toEqual({
      OR: [reviewTabWhere("pending"), reviewTabWhere("approved"), reviewTabWhere("rejected")],
    });
  });

  it("unanswered posts go live soonest first, approved ones newest approval first", () => {
    expect(reviewOrder("pending")[0]).toEqual({ scheduledFor: { sort: "asc", nulls: "last" } });
    expect(reviewOrder("approved")[0]).toEqual({ reviewedAt: { sort: "desc", nulls: "last" } });
  });
});

describe("bucketReview", () => {
  it("counts each tab from one group-by, and ignores posts outside review", () => {
    const counts = bucketReview([
      { status: "draft", approvalStatus: "pending", _count: 3 },
      { status: "draft", approvalStatus: "rejected", _count: 2 },
      { status: "pending", approvalStatus: "approved", _count: 7 },
      { status: "done", approvalStatus: "approved", _count: 5 },
      { status: "draft", approvalStatus: null, _count: 40 },
      { status: "pending", approvalStatus: "pending", _count: 9 }, // not a state the app writes: never counted as waiting
    ]);
    expect(counts).toEqual({ pending: 3, approved: 12, rejected: 2, all: 17 });
  });
});

describe("urgent", () => {
  const now = new Date("2026-03-10T03:00:00Z");

  it("is a pending post that goes live within 24 hours or already should have", () => {
    expect(urgentWhere(now)).toEqual({
      status: "draft",
      approvalStatus: "pending",
      scheduledFor: { gt: new Date(1), lt: new Date("2026-03-11T03:00:00Z") },
    });
  });

  it("never counts the epoch: the public API and MCP save 'no date' as 1970", () => {
    const { scheduledFor } = urgentWhere(now) as { scheduledFor: { gt: Date } };
    expect(scheduledFor.gt.getTime()).toBeGreaterThan(0); // the epoch itself (0) is outside
    expect(scheduledFor.gt.getTime()).toBeLessThan(1000);
  });
});

describe("wibWeekStart", () => {
  it.each([
    ["Wednesday", "2026-03-11T05:00:00Z", "2026-03-08T17:00:00.000Z"], // Mon 9 Mar 00:00 WIB
    ["Monday just after midnight WIB", "2026-03-08T17:01:00Z", "2026-03-08T17:00:00.000Z"],
    ["Sunday night WIB belongs to the week that ends", "2026-03-15T16:59:00Z", "2026-03-08T17:00:00.000Z"],
    ["Sunday midnight WIB starts the next week", "2026-03-15T17:00:00Z", "2026-03-15T17:00:00.000Z"],
    ["Sunday before 07:00 UTC is already Sunday in WIB", "2026-03-14T20:00:00Z", "2026-03-08T17:00:00.000Z"],
  ])("%s", (_name, at, start) => {
    expect(wibWeekStart(new Date(at)).toISOString()).toBe(start);
  });
});

describe("attachmentsOf", () => {
  it("reads the platform and the format, and nothing else, out of whatever is stored", () => {
    expect(
      attachmentsOf([
        { platform: "linkedin", format: "pdf", files: ["/uploads/a.pdf"], width: 1080 },
        { platform: "instagram", format: "png" },
        { platform: 3, format: "png" },
        null,
        "x",
      ]),
    ).toEqual([
      { platform: "linkedin", format: "pdf" },
      { platform: "instagram", format: "png" },
    ]);
  });

  it("is empty for a post with no snapshot", () => {
    expect(attachmentsOf(undefined)).toEqual([]);
    expect(attachmentsOf({ platform: "linkedin" })).toEqual([]);
  });
});

const row = (patch: Partial<ReviewRow> = {}): ReviewRow => ({
  id: "p1",
  status: "draft",
  approvalStatus: "pending",
  scheduledFor: new Date("2026-03-07T01:00:00Z"),
  content: JSON.stringify({ title: "Env data", text: "Caption", platforms: ["linkedin"], privateKey: "never sent", designCopy: "a whole copy deck" }),
  submitCount: 1,
  reviewNote: null,
  reviewedAt: null,
  submittedBy: { name: "Rina A." },
  reviewedBy: null,
  user: { name: "Author" },
  targets: [{ account: { platform: "instagram" } }],
  designRequest: null,
  submissions: [],
  ...patch,
});

describe("toReviewItem", () => {
  it("is the row of the table and leaks no content", () => {
    const item = toReviewItem(row());
    expect(item).toMatchObject({ id: "p1", title: "Env data", channels: ["instagram"], review: "pending", submittedBy: "Rina A.", submitCount: 1 });
    expect(JSON.stringify(item)).not.toContain("never sent");
    expect(JSON.stringify(item)).not.toContain("whole copy");
  });

  it("names the sender, and falls back to the author when none was recorded", () => {
    expect(toReviewItem(row({ submittedBy: null })).submittedBy).toBe("Author");
  });

  it("path B when a designer was asked, A when the post has a Studio design, else none", () => {
    expect(toReviewItem(row({ designRequest: { assignee: { name: "Rina S." } } }))).toMatchObject({ path: "B", designer: "Rina S." });
    expect(toReviewItem(row({ content: JSON.stringify({ canvasInstanceId: "i1" }) })).path).toBe("A");
    expect(toReviewItem(row({ content: JSON.stringify({ canvasDesigns: [{ submissionId: "s" }] }) })).path).toBe("A");
    expect(toReviewItem(row()).path).toBeNull();
  });

  it("a Path B request with no assignee row is still path B, with no designer name", () => {
    expect(toReviewItem(row({ designRequest: { assignee: null } }))).toMatchObject({ path: "B", designer: null });
  });

  it("the epoch is no date", () => {
    expect(toReviewItem(row({ scheduledFor: new Date(0) })).scheduledFor).toBeNull();
    expect(toReviewItem(row({ scheduledFor: null })).scheduledFor).toBeNull();
  });

  it("carries the attachments of the pending package", () => {
    const item = toReviewItem(row({ submissions: [{ artifacts: [{ platform: "linkedin", format: "pdf" }] }] as ReviewRow["submissions"] }));
    expect(item.attachments).toEqual([{ platform: "linkedin", format: "pdf" }]);
  });

  it("only a sent-back post carries a note, cut short", () => {
    const long = "x".repeat(500);
    expect(toReviewItem(row({ approvalStatus: "rejected", reviewNote: long, reviewedBy: { name: "Dian P." } }))).toMatchObject({ review: "rejected", reviewedBy: "Dian P." });
    expect(toReviewItem(row({ approvalStatus: "rejected", reviewNote: long })).note).toHaveLength(160);
    // an approved post is scheduled with reviewNote cleared, but even a stale one must not show
    expect(toReviewItem(row({ approvalStatus: "approved", reviewNote: "old" })).note).toBeNull();
  });

  it("an approved post says where it stands", () => {
    expect(toReviewItem(row({ approvalStatus: "approved", status: "failed" }))).toMatchObject({ review: "approved", postStatus: "failed" });
  });
});
