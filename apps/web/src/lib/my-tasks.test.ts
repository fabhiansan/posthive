import { describe, expect, it } from "vitest";
import {
  MY_TASK_PILL,
  MY_TASK_TABS,
  dueDate,
  isTodo,
  isUrgent,
  myTaskBanner,
  myTaskFooter,
  myTaskSubtitle,
  nextStep,
  overdue,
  pathLabel,
  rowHref,
  type MyTaskCounts,
  type MyTaskItem,
  type MyTaskState,
} from "./my-tasks";

const NOW = new Date("2030-03-10T03:00:00.000Z");
const item = (patch: Partial<MyTaskItem> = {}): MyTaskItem => ({
  id: "p1",
  title: "Ramadan promo",
  scheduledFor: "2030-03-20T01:00:00.000Z",
  channels: ["linkedin"],
  path: null,
  state: "draft",
  postStatus: "draft",
  reviewer: null,
  note: null,
  designer: null,
  deadline: null,
  failedOn: [],
  ...patch,
});
const counts = (patch: Partial<MyTaskCounts> = {}): MyTaskCounts => ({ todo: 3, waiting: 4, done: 12, all: 19, sentBack: 1, designReady: 1, ...patch });

describe("the tabs and the pills", () => {
  it("are four, To do first", () => {
    expect(MY_TASK_TABS.map((t) => t.id)).toEqual(["todo", "waiting", "done", "all"]);
  });

  it("every state has a pill in the Content List's colours: red for sent back and failed, yellow in review, green for a design that came back", () => {
    const keys = Object.keys(MY_TASK_PILL) as MyTaskState[];
    expect(keys).toHaveLength(8);
    expect([MY_TASK_PILL.sent_back, MY_TASK_PILL.failed, MY_TASK_PILL.in_review, MY_TASK_PILL.design_ready]).toEqual(["changes", "failed", "review", "approved"]);
  });
});

describe("where a row goes", () => {
  it.each(["design_ready", "draft"] as const)("%s opens the editor: that is where it is fixed and sent", (state) => {
    expect(rowHref(item({ state }))).toBe("/jobs/p1/edit");
  });

  it("a post the Admin sent back opens its Revision page", () => {
    expect(rowHref(item({ state: "sent_back" }))).toBe("/jobs/p1/revision");
  });

  it.each(["failed", "in_review", "with_designer", "scheduled", "published"] as const)("%s opens the drawer (no link)", (state) => {
    expect(rowHref(item({ state }))).toBeNull();
  });

  it("the id is escaped", () => {
    expect(rowHref(item({ id: "a/b", state: "draft" }))).toBe("/jobs/a%2Fb/edit");
  });

  it("a post of a quarter that is over opens the drawer: the editor would only say it is read-only", () => {
    const now = new Date("2026-11-13T04:00:00Z");
    expect(rowHref(item({ state: "draft", scheduledFor: "2026-03-07T01:00:00.000Z" }), now)).toBeNull();
    expect(rowHref(item({ state: "draft", scheduledFor: "2026-11-20T01:00:00.000Z" }), now)).toBe("/jobs/p1/edit");
    expect(rowHref(item({ state: "draft", scheduledFor: null }), now)).toBe("/jobs/p1/edit");
  });

  it("only sent back, design ready, failed and a draft are To do", () => {
    expect((["sent_back", "design_ready", "failed", "draft", "in_review", "with_designer", "scheduled", "published"] as const).filter((state) => isTodo({ state }))).toEqual(["sent_back", "design_ready", "failed", "draft"]);
  });
});

describe("a date in red", () => {
  it("a post to do that goes live within a day or already should have", () => {
    expect(isUrgent(item({ scheduledFor: "2030-03-10T20:00:00.000Z" }), NOW)).toBe(true);
    expect(isUrgent(item({ scheduledFor: "2030-03-09T01:00:00.000Z" }), NOW)).toBe(true);
    expect(isUrgent(item({ scheduledFor: "2030-03-11T04:00:00.000Z" }), NOW)).toBe(false);
  });

  it("not a post that waits or is done, a failed one (its time is no deadline), or one with no date", () => {
    for (const state of ["in_review", "with_designer", "scheduled", "published", "failed"] as const) {
      expect(isUrgent(item({ state, scheduledFor: "2030-03-09T01:00:00.000Z" }), NOW), state).toBe(false);
      expect(overdue(item({ state, scheduledFor: "2030-03-09T01:00:00.000Z" }), NOW), state).toBe(false);
    }
    expect(isUrgent(item({ scheduledFor: null }), NOW)).toBe(false);
  });

  it("overdue only once the time has passed", () => {
    expect(overdue(item({ scheduledFor: "2030-03-09T01:00:00.000Z" }), NOW)).toBe(true);
    expect(overdue(item({ scheduledFor: "2030-03-10T20:00:00.000Z" }), NOW)).toBe(false);
  });

  it("the due cell is the day and the time in WIB; no date is null", () => {
    expect(dueDate("2030-03-20T01:00:00.000Z")).toEqual({ day: "20 Mar 2030", time: "08:00 WIB" });
    expect(dueDate(null)).toBeNull();
    expect(dueDate("nope")).toBeNull();
  });
});

describe("pathLabel", () => {
  it("names the three ways a design comes", () => {
    expect([pathLabel("A"), pathLabel("B"), pathLabel(null)]).toEqual(["Path A · Studio", "Path B · Designer", "Own upload"]);
  });
});

describe("the next step", () => {
  it("a post sent back carries the approver's note and name", () => {
    expect(nextStep(item({ state: "sent_back", reviewer: "Dian Pratama", note: "Make the timeline readable" }), true)).toBe("Fix: Make the timeline readable (Dian P.)");
    expect(nextStep(item({ state: "sent_back", reviewer: null, note: null }), true)).toBe("Fix what The approver asked for and send it again");
  });

  it("a design that came back says who sent it and what to do next, by the workspace's flow", () => {
    expect(nextStep(item({ state: "design_ready", designer: "Rina Sari" }), true)).toBe("Rina S. sent the design: check it, then send it for review");
    expect(nextStep(item({ state: "design_ready", designer: null }), false)).toBe("The design is ready: check it, then schedule it");
  });

  it("a failed post names its platforms and says where to retry", () => {
    expect(nextStep(item({ state: "failed", failedOn: ["linkedin", "instagram"] }), true)).toBe("Failed on LinkedIn, Instagram: open it to retry");
    expect(nextStep(item({ state: "failed", failedOn: [] }), true)).toBe("Failed: open it to retry");
  });

  it("a draft is to be finished and sent", () => {
    expect(nextStep(item({ state: "draft" }), true)).toBe("Finish the post and send it for review");
    expect(nextStep(item({ state: "draft" }), false)).toBe("Finish the post and schedule it");
  });

  it("a post that waits says on whom, and a designer's deadline", () => {
    expect(nextStep(item({ state: "in_review" }), true)).toBe("Waiting for approval");
    expect(nextStep(item({ state: "with_designer", designer: "Rina Sari", deadline: "2030-03-15T03:00:00.000Z" }), true)).toBe("With Rina S. · due 15 Mar");
    expect(nextStep(item({ state: "with_designer", designer: null }), true)).toBe("With the designer");
  });

  it("a post that is done has nothing to do", () => {
    expect(nextStep(item({ state: "scheduled" }), true)).toBe("Goes out 20 Mar, 08:00");
    expect(nextStep(item({ state: "scheduled", scheduledFor: null }), true)).toBe("Scheduled");
    expect(nextStep(item({ state: "published" }), true)).toBe("Published");
  });
});

describe("the words of the page", () => {
  it("the subtitle counts what needs the person, and says so when nothing does", () => {
    expect(myTaskSubtitle(counts({ todo: 3 }))).toBe("3 posts need your action · Posts you wrote or sent for review");
    expect(myTaskSubtitle(counts({ todo: 1 }))).toBe("1 post needs your action · Posts you wrote or sent for review");
    expect(myTaskSubtitle(counts({ todo: 0 }))).toBe("Nothing needs you right now · Posts you wrote or sent for review show here");
  });

  it("the banner names what is waiting, and is gone with nothing to do", () => {
    expect(myTaskBanner(counts({ todo: 0 }))).toBeNull();
    expect(myTaskBanner(counts({ todo: 3, sentBack: 2, designReady: 1 }))).toEqual({
      title: "3 posts need your action",
      body: "2 posts were sent back with a note and 1 design is ready. Open a row to fix it and send it on.",
    });
    expect(myTaskBanner(counts({ todo: 1, sentBack: 0, designReady: 0 }))?.body).toBe("Open a row to finish it and send it on.");
  });

  it("the footer says how it is sorted", () => {
    expect(myTaskFooter(10, 14, "todo")).toBe("Showing 10 of 14 posts · soonest go-live first");
    expect(myTaskFooter(1, 1, "done")).toBe("Showing 1 of 1 post · latest go-live first");
  });
});
