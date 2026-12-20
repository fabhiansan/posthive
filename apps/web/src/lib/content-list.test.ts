import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTENT_STATUS } from "./content-status";
import {
  LIST_STATUS,
  activityText,
  historyChange,
  historyLead,
  approvalLabel,
  withoutStaleReview,
  boardFooter,
  calendarFooter,
  captionLimit,
  cellKey,
  channelOptions,
  dayLabel,
  dayLine,
  filterFromQuery,
  filterOf,
  footerLine,
  groupByDay,
  hourOf,
  isWeekend,
  listDate,
  listSubtitle,
  longDate,
  nextStep,
  pillOf,
  PILL_OF,
  CARD_TONE,
  placeByHour,
  postsLabel,
  publishingLabel,
  rangeLabel,
  shortDayLabel,
  shortLink,
  showDraftBanner,
  statusOfPost,
  timeRows,
  timeWib,
  visibleFilters,
  type PlanCardData,
  type ListCounts,
  type ListItem,
} from "./content-list";

const counts = (patch: Partial<ListCounts> = {}): ListCounts => ({ all: 0, draft: 0, review: 0, rejected: 0, pending: 0, done: 0, failed: 0, ...patch });

describe("the six statuses", () => {
  it("a draft is Draft, In Review or Revision Required by its approval", () => {
    expect(filterOf({ status: "draft", approvalStatus: null })).toBe("draft");
    expect(filterOf({ status: "draft", approvalStatus: "pending" })).toBe("review");
    expect(filterOf({ status: "draft", approvalStatus: "rejected" })).toBe("rejected");
    expect(filterOf({ status: "draft", approvalStatus: "approved" })).toBe("draft");
  });

  it("a scheduled post is Ready to Publish, an out one Published, a broken one Failed, every status the API has", () => {
    for (const s of ["pending", "running"]) expect(filterOf({ status: s, approvalStatus: null })).toBe("pending");
    for (const s of ["done", "comment_done", "post_done"]) expect(filterOf({ status: s, approvalStatus: null })).toBe("done");
    for (const s of ["failed", "post_failed", "comment_failed"]) expect(filterOf({ status: s, approvalStatus: null })).toBe("failed");
  });

  it("an approval on a post that is out does not make it a draft again", () => {
    expect(filterOf({ status: "done", approvalStatus: "rejected" })).toBe("done");
  });

  it("is named as the design names it", () => {
    expect(statusOfPost({ status: "draft", approvalStatus: "pending" })).toBe("In Review");
    expect(statusOfPost({ status: "draft", approvalStatus: "rejected" })).toBe("Revision Required");
    expect(statusOfPost({ status: "pending", approvalStatus: null })).toBe("Ready to Publish");
    expect(LIST_STATUS.all).toBe("All content");
  });

  it("its pill is the colour the dashboard gives the same stage", () => {
    expect(pillOf({ status: "draft", approvalStatus: null })).toBe("brief");
    expect(pillOf({ status: "draft", approvalStatus: "pending" })).toBe("review");
    expect(pillOf({ status: "draft", approvalStatus: "rejected" })).toBe("changes");
    expect(pillOf({ status: "pending", approvalStatus: null })).toBe("approved");
    expect(pillOf({ status: "done", approvalStatus: null })).toBe("published");
    expect(pillOf({ status: "failed", approvalStatus: null })).toBe("failed");
  });

  it("agrees with the server's buckets: the same post is counted under the tab it is listed in", () => {
    // jobFilters.bucketJobCounts: draft + pending approval is "review", draft + rejected is "rejected"
    expect(filterOf({ status: "draft", approvalStatus: "pending" })).toBe("review");
    expect(filterOf({ status: "draft", approvalStatus: "rejected" })).toBe("rejected");
  });
});

describe("channelOptions: what the calendar's channel filter offers", () => {
  const on = (...channels: string[]) => ({ channels });

  it("always offers All, Instagram and LinkedIn, so the filter does not change shape from one month to the next", () => {
    expect(channelOptions([], "all")).toEqual(["all", "instagram", "linkedin"]);
  });

  it("adds any other channel a post in view goes to, once, in the order they come", () => {
    expect(channelOptions([on("mastodon", "instagram"), on("bluesky"), on("mastodon")], "all")).toEqual(["all", "instagram", "linkedin", "mastodon", "bluesky"]);
  });

  it("keeps the channel that is picked, so moving to a month without it does not leave a filter with nothing selected", () => {
    expect(channelOptions([], "mastodon")).toEqual(["all", "instagram", "linkedin", "mastodon"]);
    expect(channelOptions([on("mastodon")], "mastodon")).toEqual(["all", "instagram", "linkedin", "mastodon"]);
  });
});

describe("PILL_OF: the colour each status of the list is drawn in", () => {
  it("has a colour for every status and agrees with pillOf, which the chips use", () => {
    expect(Object.keys(PILL_OF).sort()).toEqual(["draft", "done", "failed", "pending", "rejected", "review"].sort());
    expect(PILL_OF).toEqual({ draft: "brief", review: "review", rejected: "changes", pending: "approved", done: "published", failed: "failed" });
    for (const [status, approvalStatus, filter] of [["draft", null, "draft"], ["draft", "pending", "review"], ["draft", "rejected", "rejected"], ["pending", null, "pending"], ["done", null, "done"], ["failed", null, "failed"]] as const) {
      expect(pillOf({ status, approvalStatus })).toBe(PILL_OF[filter]);
    }
  });
});

describe("CARD_TONE: the colour of a post's card on the calendar", () => {
  const filters = Object.keys(PILL_OF) as (keyof typeof PILL_OF)[];

  it("has a tone for every status, and no two statuses share a colour: the card is how the status is told apart", () => {
    expect(Object.keys(CARD_TONE).sort()).toEqual([...filters].sort());
    expect(new Set(Object.values(CARD_TONE)).size).toBe(filters.length);
    expect(new Set(filters.map((f) => CONTENT_STATUS[PILL_OF[f]].dot)).size).toBe(filters.length);
  });

  it("is the colour of the status's dot: a full stroke in that colour, a tint behind", () => {
    for (const f of filters) {
      const colour = CONTENT_STATUS[PILL_OF[f]].dot.replace(/^bg-/, "");
      const classes = CARD_TONE[f].split(" ");
      expect(classes, f).toContain(`border-${colour}`);
      expect(classes.some((c) => c.startsWith(`bg-${colour}/`)), f).toBe(true);
    }
  });
});

describe("isWeekend", () => {
  it("is true for Saturday and Sunday only", () => {
    // Mon 9 Nov … Sun 15 Nov 2026
    const week = ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15"];
    expect(week.map(isWeekend)).toEqual([false, false, false, false, false, true, true]);
  });
});

describe("visibleFilters", () => {
  it("Marketing (makes drafts, submits for review) sees all six", () => {
    expect(visibleFilters({ canEditContent: true, canReview: false, canSubmitOwn: true })).toEqual(["draft", "review", "rejected", "pending", "done", "failed"]);
  });

  it("an admin approves, so no Revision Required of their own; they make drafts and review", () => {
    expect(visibleFilters({ canEditContent: true, canReview: true, canSubmitOwn: false })).toEqual(["draft", "review", "pending", "done", "failed"]);
  });

  it("the design team makes no drafts and only reviews", () => {
    expect(visibleFilters({ canEditContent: false, canReview: true, canSubmitOwn: false })).toEqual(["review", "pending", "done", "failed"]);
  });

  it("a role with nothing still sees the posts that are out", () => {
    expect(visibleFilters({ canEditContent: false, canReview: false, canSubmitOwn: false })).toEqual(["pending", "done", "failed"]);
  });
});

describe("filterFromQuery", () => {
  const designer = visibleFilters({ canEditContent: false, canReview: true, canSubmitOwn: false });

  it("opens the tab a link asks for when this role has it", () => {
    expect(filterFromQuery("review", designer)).toBe("review");
    expect(filterFromQuery("done", designer)).toBe("done");
    expect(filterFromQuery("all", designer)).toBe("all");
  });

  it("a tab this role does not have, an unknown one, or no ask at all, is All", () => {
    expect(filterFromQuery("draft", designer)).toBe("all"); // the design team makes no drafts
    expect(filterFromQuery("rejected", designer)).toBe("all");
    expect(filterFromQuery("nope", designer)).toBe("all");
    expect(filterFromQuery("", designer)).toBe("all");
    expect(filterFromQuery(null, designer)).toBe("all");
  });

  it("a word of the object prototype is not a tab", () => {
    expect(filterFromQuery("constructor", designer)).toBe("all");
    expect(filterFromQuery("toString", designer)).toBe("all");
  });
});

describe("shortLink", () => {
  it("is the host and the last part of the path", () => {
    expect(shortLink("https://docs.google.com/document/d/abc/env-enforcement")).toBe("docs.google.com/…/env-enforcement");
  });

  it("an address with no path is its host; a trailing slash is ignored", () => {
    expect(shortLink("https://example.com")).toBe("example.com");
    expect(shortLink("https://example.com/a/b/")).toBe("example.com/…/b");
  });

  it("text that is not an address is left as it is", () => {
    expect(shortLink("not a link")).toBe("not a link");
  });
});

describe("listDate", () => {
  it("is the WIB day and time: 07 Mar 2026 · 08:00", () => {
    expect(listDate("2026-03-07T01:00:00.000Z")).toBe("07 Mar 2026 · 08:00");
  });

  it("a time late in the evening UTC is the next WIB day", () => {
    expect(listDate("2026-03-06T18:30:00.000Z")).toBe("07 Mar 2026 · 01:30");
  });
});

const plan: PlanCardData = { id: "cp1", name: "Q1 2026 Content Plan", fileName: "plan.xlsx", importedAt: "2026-11-13T03:42:00.000Z", importedBy: { name: "Putri Anggraini", avatarUrl: null }, count: 60 };
const TODAY = new Date("2026-11-13T04:00:00Z"); // Q4 2026

describe("listSubtitle", () => {
  it("names the quarter and its months, as in the design", () => {
    expect(listSubtitle(counts({ all: 44, draft: 0, done: 44 }), "2026-Q1", plan)).toBe("44 posts from your Q1 2026 plan · Jan – Mar 2026");
  });

  it("one post is '1 post'; a quarter with none says so", () => {
    expect(listSubtitle(counts({ all: 1, pending: 1 }), "2026-Q4", null)).toBe("1 post from your Q4 2026 plan · Oct – Dec 2026");
    expect(listSubtitle(counts({ all: 0, draft: 0 }), "2026-Q2", null)).toBe("No posts are dated in Q2 2026 yet · Apr – Jun 2026");
  });

  it("a list about one plan names the plan, not a quarter", () => {
    expect(listSubtitle(counts({ all: 24, draft: 24 }), null, { ...plan, name: "Harbolnas 12.12 Campaign" })).toBe("24 posts from Harbolnas 12.12 Campaign.");
    expect(listSubtitle(counts({ all: 24, draft: 24 }), null, null)).toBe("24 posts across all your quarters.");
  });
});

describe("showDraftBanner", () => {
  it("shows while every post of the plan is still a draft and its quarter is not over", () => {
    expect(showDraftBanner(counts({ all: 60, draft: 60 }), plan, "2026-Q4", TODAY)).toBe(true);
    expect(showDraftBanner(counts({ all: 60, draft: 60 }), plan, null, TODAY)).toBe(true);
  });

  it("is gone over a quarter that is over: nothing there can be edited any more", () => {
    expect(showDraftBanner(counts({ all: 60, draft: 60 }), plan, "2026-Q1", TODAY)).toBe(false);
  });

  it("is gone once one post has moved on, with no plan, or with no post", () => {
    expect(showDraftBanner(counts({ all: 60, draft: 58, review: 2 }), plan, "2026-Q4", TODAY)).toBe(false);
    expect(showDraftBanner(counts({ all: 3, draft: 3 }), null, "2026-Q4", TODAY)).toBe(false);
    expect(showDraftBanner(counts(), plan, "2026-Q4", TODAY)).toBe(false);
  });
});

describe("footerLine", () => {
  it("under All it splits the total by status", () => {
    expect(footerLine(10, 60, "all", counts({ all: 60, draft: 60 }))).toBe("Showing 10 of 60 posts · 60 Draft");
    expect(footerLine(10, 62, "all", counts({ all: 62, draft: 58, review: 2, pending: 2 }))).toBe("Showing 10 of 62 posts · 58 Draft · 2 In Review · 2 Ready to Publish");
  });

  it("under one tab it does not repeat the split", () => {
    expect(footerLine(2, 2, "review", counts({ all: 60, draft: 58, review: 2 }))).toBe("Showing 2 of 2 posts");
  });

  it("one post is '1 post'", () => {
    expect(footerLine(1, 1, "done", counts({ all: 1, done: 1 }))).toBe("Showing 1 of 1 post");
  });
});

describe("the history of a post", () => {
  const entry = (patch: Record<string, unknown> = {}) => ({ id: "h1", action: "edited", by: "Dewi Kusuma", at: "2026-11-14T02:00:00.000Z", fields: ["title"], changes: { title: { from: "Old", to: "New" } }, note: null, ...patch }) as Parameters<typeof historyLead>[0];

  it("says who did what, by a short name, and a person who is no longer found as 'Someone'", () => {
    expect(historyLead(entry({ action: "submitted", fields: [], changes: null }))).toBe("Sent for approval by Dewi K.");
    expect(historyLead(entry({ action: "approved", by: null }))).toBe("Approved by Someone");
    expect(historyLead(entry({ action: "scheduled" }))).toBe("Scheduled by Dewi K.");
    expect(historyLead(entry({ action: "created" }))).toBe("Created by Dewi K.");
    expect(historyLead(entry({ action: "design_saved" }))).toBe("Design saved from the Studio by Dewi K.");
    expect(historyLead(entry({ action: "deleted" }))).toBe("Deleted by Dewi K.");
  });

  it("an edit names the fields it changed, in the words of the page", () => {
    expect(historyLead(entry())).toBe("Edited the title by Dewi K.");
    expect(historyLead(entry({ fields: ["title", "text", "scheduledFor"] }))).toBe("Edited the title, caption and publishing date by Dewi K.");
    expect(historyLead(entry({ fields: ["mystery"] }))).toBe("Edited mystery by Dewi K."); // a field this page has no word for keeps its own name
    expect(historyLead(entry({ fields: ["canvasDesigns", "youtubeTags"] }))).toBe("Edited the design pictures and YouTube tags by Dewi K."); // fields the API and the Studio write
  });

  it("a send-back and a delete carry their reason", () => {
    expect(historyLead(entry({ action: "rejected", note: "Fix the hook" }))).toBe("Sent back by Dewi K.: Fix the hook");
    expect(historyLead(entry({ action: "deleted", note: "Wrong date" }))).toBe("Deleted by Dewi K.: Wrong date");
  });

  it("a change reads as before and after, text in quotes, an empty value as 'empty', a list by its length", () => {
    expect(historyChange("title", { from: "Old", to: "New" })).toBe("Title: “Old” → “New”");
    expect(historyChange("text", { from: null, to: "Hello" })).toBe("Caption: empty → “Hello”");
    expect(historyChange("mediaUrls", { from: ["/a.png"], to: ["/a.png", "/b.png"] })).toBe("Pictures: 1 → 2");
    expect(historyChange("scheduledFor", { from: "2030-03-07T01:00:00.000Z", to: "2030-04-01T01:00:00.000Z" })).toBe("Publishing date: 07 Mar 2030, 08:00 → 01 Apr 2030, 08:00");
  });

  it("a value the page cannot write plainly is not dumped as JSON", () => {
    expect(historyChange("perAccount", { from: { a: 1 }, to: { a: 2 } })).toBe("Per-channel text: changed");
    expect(historyChange("canvasDesigns", { from: [{ a: 1 }], to: [{ a: 2 }] })).toBe("Design pictures: changed");
    expect(historyChange("accounts", { from: ["linkedin"], to: "changed" })).toBe("Channels: changed");
  });
});

describe("activityText", () => {
  const name = (p: string) => (p === "instagram" ? "Instagram" : p);

  it("an import: who and when, in WIB", () => {
    expect(activityText({ kind: "imported", by: "Putri Anggraini", at: "2026-11-13T03:42:00.000Z", note: null, channel: null }, name)).toBe("Imported as Draft by Putri A. · 13 Nov 2026, 10:42");
  });

  it("a revision carries the reviewer's note; an approval does not need one", () => {
    expect(activityText({ kind: "revision", by: "Dewi Kusuma", at: "2026-11-14T02:00:00.000Z", note: "Fix the hook", channel: null }, name)).toBe("Revision requested by Dewi K.: Fix the hook · 14 Nov 2026, 09:00");
    expect(activityText({ kind: "approved", by: "Dewi Kusuma", at: "2026-11-14T02:00:00.000Z", note: null, channel: null }, name)).toBe("Approved by Dewi K. · 14 Nov 2026, 09:00");
  });

  it("a failure names the channel and has no time, because none was recorded", () => {
    expect(activityText({ kind: "failed", by: null, at: null, note: "Token expired", channel: "instagram" }, name)).toBe("Failed on Instagram: Token expired");
    expect(activityText({ kind: "failed", by: null, at: null, note: null, channel: null }, name)).toBe("Failed on a channel");
  });

  it("a send the platform did not confirm is a check, not a failure, and keeps the stored text", () => {
    expect(activityText({ kind: "needs_check", by: null, at: null, note: "Instagram did not confirm it.", channel: "instagram" }, name)).toBe("Needs a check on Instagram: Instagram did not confirm it.");
    expect(publishingLabel({ status: "post_unknown", approvalStatus: null })).toBe("Needs check");
    expect(filterOf({ status: "posting", approvalStatus: null })).toBe("pending");
    expect(filterOf({ status: "post_unknown", approvalStatus: null })).toBe("failed");
  });

  it("a post made here says Created", () => {
    expect(activityText({ kind: "created", by: null, at: "2026-11-13T03:00:00.000Z", note: null, channel: null }, name)).toBe("Created · 13 Nov 2026, 10:00");
  });
});

describe("the drawer's labels", () => {
  it("approval: a draft nobody sent is Not submitted, a post made without the flow Not required", () => {
    expect(approvalLabel({ status: "draft", approvalStatus: null })).toBe("Not submitted");
    expect(approvalLabel({ status: "draft", approvalStatus: "pending" })).toBe("In review");
    expect(approvalLabel({ status: "draft", approvalStatus: "rejected" })).toBe("Revision requested");
    expect(approvalLabel({ status: "pending", approvalStatus: "approved" })).toBe("Approved");
    expect(approvalLabel({ status: "pending", approvalStatus: null })).toBe("Not required");
    // the server says there is no review step
    expect(approvalLabel({ status: "draft", approvalStatus: null }, false)).toBe("Not required");
    expect(approvalLabel({ status: "draft", approvalStatus: null }, true)).toBe("Not submitted");
    expect(approvalLabel({ status: "draft", approvalStatus: "pending" }, false)).toBe("In review");
  });

  it("publishing follows the six statuses", () => {
    expect(publishingLabel({ status: "draft", approvalStatus: "pending" })).toBe("Not scheduled");
    expect(publishingLabel({ status: "pending", approvalStatus: null })).toBe("Scheduled");
    expect(publishingLabel({ status: "comment_done", approvalStatus: null })).toBe("Published");
    expect(publishingLabel({ status: "post_failed", approvalStatus: null })).toBe("Failed");
  });

  it("the date has its weekday and the time its zone, in WIB", () => {
    expect(longDate("2026-03-07T01:00:00.000Z")).toBe("Sat, 07 Mar 2026");
    expect(timeWib("2026-03-07T01:00:00.000Z")).toBe("08:00 WIB");
    expect(longDate("2026-03-06T18:30:00.000Z")).toBe("Sat, 07 Mar 2026");
  });

  it("the caption limit is the smallest of the channels that have one", () => {
    const limits = { instagram: 2200, linkedin: 3000, threads: 500 };
    expect(captionLimit(["linkedin", "instagram"], limits)).toBe(2200);
    expect(captionLimit(["linkedin", "threads"], limits)).toBe(500);
    expect(captionLimit(["unknown"], limits)).toBeNull();
    expect(captionLimit([], limits)).toBeNull();
  });
});

// ── Calendar and Kanban ─────────────────────────────────────────────────────

const post = (patch: Partial<ListItem> = {}): ListItem => ({
  id: "p1",
  status: "draft",
  approvalStatus: null,
  scheduledFor: "2026-03-07T01:00:00.000Z",
  title: "T",
  caption: "",
  channels: ["linkedin", "instagram"],
  sourceRow: 1,
  link: null,
  designCopy: "",
  category: null,
  ...patch,
});

describe("the title over the calendar", () => {
  it("a month is its name and year, a day its weekday and date", () => {
    expect(rangeLabel("month", "2026-03-07")).toBe("March 2026");
    expect(rangeLabel("day", "2026-03-07")).toBe("Saturday, 7 Mar 2026");
  });

  it("a week is its Monday to its Sunday, and names the month or year it crosses", () => {
    expect(rangeLabel("week", "2026-03-25")).toBe("23 – 29 Mar 2026");
    expect(rangeLabel("week", "2026-03-31")).toBe("30 Mar – 5 Apr 2026");
    expect(rangeLabel("week", "2026-12-31")).toBe("28 Dec 2026 – 3 Jan 2027");
  });

  it("a day of the week is as the grid heads it", () => {
    expect(dayLabel("2026-03-07")).toBe("Sat, 7 Mar 2026");
    expect(shortDayLabel("2026-03-12")).toBe("Thu 12 Mar");
  });
});

describe("the hours of the week and day grids", () => {
  it("are 08:00 to 17:00 when the posts fit, as the design draws them", () => {
    expect(timeRows([])).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(timeRows([9, 15])).toEqual(timeRows([]));
  });

  it("grow by one hour past an early or a late post, and stop at the day's ends", () => {
    expect(timeRows([8])[0]).toBe(7);
    expect(timeRows([17]).at(-1)).toBe(18);
    expect(timeRows([0])[0]).toBe(0);
    expect(timeRows([23]).at(-1)).toBe(23);
    expect(timeRows([6, 20])).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
  });

  it("a post is in the row of its WIB hour", () => {
    expect(hourOf("2026-03-07T01:00:00.000Z")).toBe(8);
    expect(hourOf("2026-03-07T17:30:00.000Z")).toBe(0);
  });
});

describe("posts by day", () => {
  it("groups by the WIB day, in order, and leaves out a post with no date", () => {
    const a = post({ id: "a", scheduledFor: "2026-03-06T18:00:00.000Z" }); // 01:00 WIB on the 7th
    const b = post({ id: "b", scheduledFor: "2026-03-07T03:00:00.000Z" });
    const c = post({ id: "c", scheduledFor: null });
    const days = groupByDay([a, b, c]);
    expect([...days.keys()]).toEqual(["2026-03-07"]);
    expect(days.get("2026-03-07")?.map((i) => i.id)).toEqual(["a", "b"]);
  });

  it("places a post in the cell of its WIB day and hour, and lists the hours the grid needs", () => {
    const a = post({ id: "a", scheduledFor: "2026-03-07T01:00:00.000Z" }); // 08:00 WIB
    const b = post({ id: "b", scheduledFor: "2026-03-07T01:45:00.000Z" }); // 08:45 WIB: the same cell
    const c = post({ id: "c", scheduledFor: "2026-03-07T13:00:00.000Z" }); // 20:00 WIB
    const d = post({ id: "d", scheduledFor: null });
    const { cells, hours } = placeByHour([a, b, c, d]);
    expect(cells.get(cellKey("2026-03-07", 8))?.map((i) => i.id)).toEqual(["a", "b"]);
    expect(cells.get(cellKey("2026-03-07", 20))?.map((i) => i.id)).toEqual(["c"]);
    expect(cells.size).toBe(2);
    // one hour of room before the earliest post and after the latest
    expect(hours[0]).toBe(7);
    expect(hours.at(-1)).toBe(21);
    expect(placeByHour([]).hours).toEqual(timeRows([]));
  });

  it("says how many a day has", () => {
    expect(postsLabel(0)).toBe("No posts");
    expect(postsLabel(1)).toBe("1 post");
    expect(postsLabel(3)).toBe("3 posts");
  });

  it("a day's line names its channels, and for one post its status and its row in the file", () => {
    const name = (p: string) => ({ linkedin: "LinkedIn", instagram: "Instagram" })[p] ?? p;
    expect(dayLine([post()], name)).toBe("1 post · LinkedIn + Instagram · Draft · source Row 1");
    expect(dayLine([post({ sourceRow: null })], name)).toBe("1 post · LinkedIn + Instagram · Draft");
    expect(dayLine([post(), post({ id: "p2", channels: ["linkedin"] })], name)).toBe("2 posts · LinkedIn + Instagram");
    expect(dayLine([], name)).toBe("No posts");
  });
});

describe("the footers of the calendar and the board", () => {
  it("the calendar's counts the posts of the range and the status split", () => {
    const c = counts({ all: 60, draft: 60 });
    expect(calendarFooter("month", "2026-03-07", 7, "all", c)).toBe("Showing 7 posts in March 2026 · 60 Draft · click a post to preview · posts with no date are in the table");
    expect(calendarFooter("week", "2026-03-25", 3, "all", c)).toContain("Showing 3 posts in the week of 23 – 29 Mar 2026 · 60 Draft · click a post to preview");
    expect(calendarFooter("day", "2026-03-07", 1, "all", c)).toContain("Showing 1 post on Sat, 7 Mar 2026 · 60 Draft · click a post to preview");
    // a calendar with no counts of its own (the dashboard's) has no split to read, whatever the tab
    expect(calendarFooter("month", "2026-03-07", 7, "all", undefined)).toBe("Showing 7 posts in March 2026 · click a post to preview · posts with no date are in the table");
    // a status tab is already one status: no split to read
    expect(calendarFooter("month", "2026-03-07", 7, "draft", c)).toBe("Showing 7 posts in March 2026 · click a post to preview · posts with no date are in the table");
  });

  it("the board's counts the cards on it and does not talk about dragging", () => {
    expect(boardFooter(4, 60)).toBe("Showing 4 of 60 posts · grouped by status · scroll sideways for the rest");
    expect(boardFooter(4, 60)).not.toMatch(/drag/i);
  });
});

describe("the Day view's next step", () => {
  // the fixtures are posts of March 2026: the clock stands in that quarter unless a test says otherwise
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-10T04:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("a post of a quarter that is over can only be read", () => {
    const old = { status: "draft", approvalStatus: null, scheduledFor: "2026-03-07T01:00:00.000Z" };
    expect(nextStep(old, { canEditContent: true, canReview: false, canSubmitOwn: true }, TODAY)).toMatch(/from a quarter that is over/);
    // published posts say what they said before
    expect(nextStep({ ...old, status: "done" }, { canEditContent: true, canReview: false, canSubmitOwn: true }, TODAY)).toMatch(/Published/);
  });

  const maker = { canEditContent: true, canReview: false, canSubmitOwn: true };
  const reviewer = { canEditContent: false, canReview: true, canSubmitOwn: false };

  it("a draft is sent for review by the person who sends them", () => {
    expect(nextStep(post(), maker)).toMatch(/submit it for review to move it to In Review/);
    expect(nextStep(post(), reviewer)).not.toMatch(/submit/);
  });

  it("a post in review is answered by the reviewer and waited for by the maker", () => {
    expect(nextStep(post({ approvalStatus: "pending" }), reviewer)).toMatch(/approve it or send it back/);
    expect(nextStep(post({ approvalStatus: "pending" }), maker)).toMatch(/Waiting for the review/);
  });

  it("a post sent back says the drawer's own line", () => {
    expect(nextStep(post({ approvalStatus: "rejected" }), maker)).toBe("Revision requested. Edit the content to send it for review again.");
  });

  it("a scheduled post says when it goes out, and a published or failed one what is left to do", () => {
    expect(nextStep(post({ status: "pending" }), maker)).toBe("Approved. It goes out on 07 Mar 2026 · 08:00 WIB.");
    expect(nextStep(post({ status: "done" }), maker)).toMatch(/^Published/);
    expect(nextStep(post({ status: "failed" }), maker)).toMatch(/try again/);
  });
});

describe("withoutStaleReview: a workspace without review has no approval to show", () => {
  const post = (patch: Record<string, unknown>) => ({ status: "draft", approvalStatus: null, reviewNote: "n", activity: [{ kind: "approved", by: "A", at: null, note: null, channel: null }, { kind: "created", by: "B", at: null, note: null, channel: null }], approvalRequired: false, ...patch }) as unknown as Parameters<typeof withoutStaleReview>[0];

  it("drops a pending mark, its note and the approved activity", () => {
    const out = withoutStaleReview(post({ approvalStatus: "pending" }));
    expect([out.approvalStatus, out.reviewNote, out.activity.map((e) => e.kind)]).toEqual([null, null, ["created"]]);
  });
  it("drops a rejected mark on a Path A (Canvas) post: it is scheduled from a fresh snapshot", () => {
    for (const path of [{ requiresApprovedSubmission: true }, { studio: true }]) {
      const out = withoutStaleReview(post({ approvalStatus: "rejected", ...path }));
      expect([out.approvalStatus, out.reviewNote, out.activity.map((e) => e.kind)]).toEqual([null, null, ["created"]]);
    }
  });
  it("keeps a rejected mark and its note on a plain (Path B) post: the server refuses to schedule it until it is edited", () => {
    for (const path of [{}, { requiresApprovedSubmission: false, studio: false }]) {
      const p = post({ approvalStatus: "rejected", ...path });
      expect(withoutStaleReview(p)).toBe(p);
      expect([p.approvalStatus, p.reviewNote]).toEqual(["rejected", "n"]);
    }
  });
  it("drops an approved mark only when the post was scheduled from a publish snapshot", () => {
    expect(withoutStaleReview(post({ status: "pending", approvalStatus: "approved", publishingSubmissionId: "p1" })).approvalStatus).toBeNull();
    expect(withoutStaleReview(post({ status: "pending", approvalStatus: "approved" })).approvalStatus).toBe("approved");
  });
  it("leaves a workspace with review (or an older server) exactly as it came", () => {
    for (const approvalRequired of [true, undefined]) {
      const p = post({ approvalStatus: "pending", approvalRequired });
      expect(withoutStaleReview(p)).toBe(p);
    }
  });
});
