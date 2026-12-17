import { describe, expect, it } from "vitest";
import {
  REVIEW_TABS,
  attachedLine,
  barLine,
  briefLine,
  bulkResultText,
  dueDate,
  isUrgent,
  overdue,
  pathLabel,
  reviewBanner,
  reviewFooter,
  reviewSubtitle,
  type ReviewCounts,
  type ReviewItem,
} from "./review-tasks";

const NOW = new Date("2026-03-10T03:00:00Z");

const item = (patch: Partial<ReviewItem> = {}): ReviewItem => ({
  id: "p1",
  title: "Env data",
  scheduledFor: "2026-03-20T01:00:00.000Z",
  channels: ["linkedin"],
  path: null,
  review: "pending",
  postStatus: "draft",
  submittedBy: "Rina Anggraini",
  submitCount: 1,
  designer: null,
  attachments: [],
  reviewedBy: null,
  reviewedAt: null,
  note: null,
  ...patch,
});

const counts = (patch: Partial<ReviewCounts> = {}): ReviewCounts => ({ pending: 3, approved: 12, rejected: 2, all: 17, approvedThisWeek: 4, urgent: 0, ...patch });

describe("the tabs", () => {
  it("are the design's four, in order", () => {
    expect(REVIEW_TABS.map((t) => t.label)).toEqual(["Pending approval", "Approved", "Rejected", "All"]);
  });
});

describe("pathLabel", () => {
  it("names where the design came from; no Studio and no designer is the post's own upload", () => {
    expect(pathLabel("A")).toBe("Path A · Studio");
    expect(pathLabel("B")).toBe("Path B · Designer");
    expect(pathLabel(null)).toBe("Own upload");
  });
});

describe("isUrgent", () => {
  it("a pending post under a day away, or past, is urgent", () => {
    expect(isUrgent(item({ scheduledFor: "2026-03-10T20:00:00Z" }), NOW)).toBe(true); // 17 h away
    expect(isUrgent(item({ scheduledFor: "2026-03-09T03:00:00Z" }), NOW)).toBe(true); // yesterday
  });

  it("a post a day or more away is not", () => {
    expect(isUrgent(item({ scheduledFor: "2026-03-11T03:00:00Z" }), NOW)).toBe(false); // exactly 24 h: the server's lt
    expect(isUrgent(item({ scheduledFor: "2026-03-20T01:00:00Z" }), NOW)).toBe(false);
  });

  it("a post with no date is never urgent", () => {
    expect(isUrgent(item({ scheduledFor: null }), NOW)).toBe(false);
  });

  it("an answered post is not the approver's urgent work, however soon it goes out", () => {
    expect(isUrgent(item({ review: "approved", scheduledFor: "2026-03-10T04:00:00Z" }), NOW)).toBe(false);
    expect(isUrgent(item({ review: "rejected", scheduledFor: "2026-03-10T04:00:00Z" }), NOW)).toBe(false);
  });
});

describe("overdue", () => {
  it("only a pending post whose time has passed", () => {
    expect(overdue(item({ scheduledFor: "2026-03-09T03:00:00Z" }), NOW)).toBe(true);
    expect(overdue(item({ scheduledFor: "2026-03-10T20:00:00Z" }), NOW)).toBe(false);
    expect(overdue(item({ scheduledFor: null }), NOW)).toBe(false);
    expect(overdue(item({ review: "approved", scheduledFor: "2026-03-09T03:00:00Z" }), NOW)).toBe(false);
  });
});

describe("dueDate", () => {
  it("is the day and the WIB time as two lines", () => {
    expect(dueDate("2026-03-07T01:00:00.000Z")).toEqual({ day: "07 Mar 2026", time: "08:00 WIB" });
  });

  it("is null for no date, or a date that is not one", () => {
    expect(dueDate(null)).toBeNull();
    expect(dueDate("not a date")).toBeNull();
  });
});

describe("attachedLine", () => {
  it("names each channel's file", () => {
    expect(attachedLine([{ platform: "linkedin", format: "pdf" }, { platform: "instagram", format: "png" }])).toBe("LinkedIn PDF + Instagram PNG attached");
    expect(attachedLine([{ platform: "threads", format: "jpeg" }])).toBe("Threads JPEG attached");
  });

  it("is empty when there is no package", () => {
    expect(attachedLine([])).toBe("");
  });
});

describe("briefLine", () => {
  it("pending: who sent it", () => {
    expect(briefLine(item())).toBe("Submitted by Rina A.");
  });

  it("pending, Path B: also who designed it, and what is attached", () => {
    const line = briefLine(item({ designer: "Rina Sari", attachments: [{ platform: "linkedin", format: "pdf" }] }));
    expect(line).toBe("Submitted by Rina A. · design by Rina S. · LinkedIn PDF attached");
  });

  it("a second round says which revision it follows; the first round is not 'revision #0'", () => {
    expect(briefLine(item({ submitCount: 2 }))).toBe("Resubmitted by Rina A. after revision #1");
    expect(briefLine(item({ submitCount: 4 }))).toBe("Resubmitted by Rina A. after revision #3");
    expect(briefLine(item({ submitCount: 0 }))).toBe("Submitted by Rina A.");
  });

  it("falls back to Marketing when nobody was recorded", () => {
    expect(briefLine(item({ submittedBy: null }))).toBe("Submitted by Marketing");
  });

  it("approved: who approved it and when it goes out", () => {
    expect(briefLine(item({ review: "approved", postStatus: "pending", reviewedBy: "Dian Pratama", scheduledFor: "2026-03-28T03:00:00.000Z" }))).toBe("Approved by Dian P. · scheduled for 28 Mar, 10:00");
  });

  it.each([
    ["done", "published"],
    ["failed", "failed to post"],
    ["post_failed", "failed to post"],
    ["running", "publishing now"],
    ["posting", "publishing now"],
    ["post_unknown", "needs a check"],
  ])("approved and %s says %s", (postStatus, words) => {
    expect(briefLine(item({ review: "approved", postStatus, reviewedBy: "Dian Pratama" }))).toBe(`Approved by Dian P. · ${words}`);
  });

  it("rejected: who sent it back and the start of the note", () => {
    expect(briefLine(item({ review: "rejected", reviewedBy: "Dian Pratama", note: "Make the timeline readable" }))).toBe("Sent back by Dian P.: Make the timeline readable");
    expect(briefLine(item({ review: "rejected", reviewedBy: "Dian Pratama" }))).toBe("Sent back by Dian P.");
  });
});

describe("the words of the page", () => {
  it("the subtitle counts what waits, and says who may answer", () => {
    expect(reviewSubtitle(counts({ pending: 3 }))).toBe("3 posts are waiting for your approval · Only owners and admins can approve or reject");
    expect(reviewSubtitle(counts({ pending: 1 }))).toBe("1 post is waiting for your approval · Only owners and admins can approve or reject");
    expect(reviewSubtitle(counts({ pending: 0 }))).toBe("Nothing is waiting for your approval · Only owners and admins can approve or reject");
  });

  it("the banner is there only while something waits", () => {
    expect(reviewBanner(counts({ pending: 0 }))).toBeNull();
    expect(reviewBanner(counts({ pending: 3 }))?.title).toBe("3 posts are waiting for your approval");
    expect(reviewBanner(counts({ pending: 1 }))?.title).toBe("1 post is waiting for your approval");
  });

  it("the footer names its sort", () => {
    expect(reviewFooter(10, 14, "pending")).toBe("Showing 10 of 14 posts · sorted by go-live date");
    expect(reviewFooter(1, 1, "all")).toBe("Showing 1 of 1 post · sorted by go-live date");
    expect(reviewFooter(5, 12, "approved")).toBe("Showing 5 of 12 posts · sorted by approval date");
  });

  it("the bar's line", () => {
    expect(barLine(2, 3)).toBe("2 selected · 3 pending approval");
  });
});

describe("bulkResultText", () => {
  const skipped = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, title: `Post ${i}`, code: "DATE_PASSED", error: "The date has passed." }));

  it("an approval says what was scheduled", () => {
    expect(bulkResultText({ done: ["a", "b"], skipped: [] }, "approve")).toEqual({ done: "Approved 2 posts: scheduled for their go-live dates.", skipped: null });
    expect(bulkResultText({ done: ["a"], skipped: [] }, "approve").done).toBe("Approved 1 post: scheduled for their go-live dates.");
  });

  it("a rejection says it went back to Marketing", () => {
    expect(bulkResultText({ done: ["a", "b"], skipped: [] }, "reject").done).toBe("Sent 2 posts back to Marketing with your note.");
  });

  it("names the first post that was skipped and why, and that there were more", () => {
    expect(bulkResultText({ done: ["a"], skipped: skipped(1) }, "approve").skipped).toBe("Skipped 1: “Post 0” — The date has passed.");
    expect(bulkResultText({ done: [], skipped: skipped(3) }, "approve")).toEqual({ done: null, skipped: "Skipped 3: “Post 0” — The date has passed. and more." });
  });
});
