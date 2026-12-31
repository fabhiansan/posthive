import { describe, expect, it } from "vitest";
import { missingForReview } from "./submitReadiness";
import {
  EMPTY_FORM,
  assetSizeLabel,
  parseContent,
  studioReadiness,
  supportingAssetProblem,
  supportingPhotos,
  captureVideoPoster,
  actionsFor,
  changedFields,
  contentChanged,
  crumbLabel,
  createBody,
  deadlineParts,
  deadlineProblem,
  editBlock,
  editorMissing,
  formFromJob,
  formatLine,
  actionProblems,
  firstField,
  FIELD_DOM_ID,
  FORMAT_OPTIONS,
  imageProblem,
  MAX_FILES,
  mediaFileProblem,
  videoLengthProblem,
  isVideoUrl,
  legacyNotes,
  PATH_PROBLEM,
  pathOf,
  workflowOf,
  templateFormatProblem,
  templateFormatProblems,
  templatePostFormat,
  requestLine,
  saveBlock,
  scheduleBlock,
  submitBlock,
  wibWhen,
  withMainCaption,
  workflowSteps,
  type PostForm,
} from "./post-editor";
import type { DesignRequestView } from "./jobTypes";

const STORED = {
  title: "When Environmental Data Leads to Enforcement",
  text: "Most regional monitoring fails.",
  pillar: "Educational",
  category: "Geospatial Insight/Expertise",
  format: "carousel",
  mediaUrls: ["/uploads/a.png", "/uploads/b.png"],
  youtubeTags: ["geo"],
  sourceRow: 1,
};

const job = (patch: Record<string, unknown> = {}) => ({
  scheduledFor: "2026-03-07T01:00:00.000Z",
  content: JSON.stringify(STORED),
  targets: [{ accountId: "acc-li" }, { accountId: "acc-bs" }],
  ...patch,
}) as never;

const loaded = (): PostForm => formFromJob(job());

describe("formFromJob", () => {
  it("reads the form from the stored post: the date and time in WIB, the accounts of its targets, the stored pictures", () => {
    expect(loaded()).toMatchObject({
      title: STORED.title,
      category: "Geospatial Insight/Expertise",
      format: "carousel",
      date: "2026-03-07",
      time: "08:00",
      accountIds: ["acc-li", "acc-bs"],
      mediaUrls: ["/uploads/a.png", "/uploads/b.png"],
    });
  });

  it("a post with no date has no day and the default time; an unknown format is none", () => {
    const f = formFromJob(job({ scheduledFor: null, content: JSON.stringify({ format: "reel" }) }));
    expect(f).toMatchObject({ date: "", time: "09:00", format: "" });
  });

  it("broken content JSON is an empty form, not a crash", () => {
    expect(formFromJob(job({ content: "not json" }))).toMatchObject({ title: "", mediaUrls: [] });
  });
});

describe("changedFields: a save sends only what the person changed", () => {
  it("nothing changed sends nothing", () => {
    expect(changedFields(loaded(), loaded())).toEqual({});
  });

  it("only the title", () => {
    expect(changedFields(loaded(), { ...loaded(), title: "New title" })).toEqual({ title: "New title" });
  });

  it("never sends what the page does not edit: YouTube tags, the plan's notes and channels like Bluesky stay as stored", () => {
    const body = changedFields(loaded(), { ...loaded(), text: "Changed" });
    expect(Object.keys(body)).toEqual(["text"]);
    expect(body).not.toHaveProperty("accountIds");
    expect(body).not.toHaveProperty("mediaType");
    expect(body).not.toHaveProperty("youtubeTags");
  });

  it("pillar and category go as a pair, even when only one of them changed", () => {
    expect(changedFields(loaded(), { ...loaded(), category: "Blog Post" })).toEqual({ pillar: "Educational", category: "Blog Post" });
  });

  it("the date goes as an instant, only when the day or the time changed and a day is set", () => {
    expect(changedFields(loaded(), { ...loaded(), time: "09:30" })).toEqual({ scheduledFor: "2026-03-07T02:30:00.000Z" });
    expect(changedFields(loaded(), { ...loaded(), date: "2026-03-09" })).toEqual({ scheduledFor: "2026-03-09T01:00:00.000Z" });
    // the server cannot clear a date, so an emptied day is not sent
    expect(changedFields(loaded(), { ...loaded(), date: "" })).toEqual({});
  });

  it("the accounts are compared as a set: the same channels in another order are no change; an added one is sent whole", () => {
    expect(changedFields(loaded(), { ...loaded(), accountIds: ["acc-bs", "acc-li"] })).toEqual({});
    expect(changedFields(loaded(), { ...loaded(), accountIds: ["acc-li", "acc-bs", "acc-ig"] })).toEqual({ accountIds: ["acc-li", "acc-bs", "acc-ig"] });
  });

  it("a format is sent, and cleared as null", () => {
    expect(changedFields(loaded(), { ...loaded(), format: "single" })).toEqual({ format: "single" });
    expect(changedFields(loaded(), { ...loaded(), format: "" })).toEqual({ format: null });
  });

  it("pictures are sent in their order; a link is sent, and an emptied one is sent as empty to clear it", () => {
    expect(changedFields(loaded(), { ...loaded(), mediaUrls: ["/uploads/b.png", "/uploads/a.png"] })).toEqual({ mediaUrls: ["/uploads/b.png", "/uploads/a.png"] });
    expect(changedFields(loaded(), { ...loaded(), designFigmaUrl: "https://figma.com/design/x" })).toEqual({ designFigmaUrl: "https://figma.com/design/x" });
    const withLink = { ...loaded(), designFigmaUrl: "https://figma.com/design/x" };
    expect(changedFields(withLink, { ...withLink, designFigmaUrl: "" })).toEqual({ designFigmaUrl: "" });
  });
});

describe("videoPosters: the still of each uploaded video", () => {
  const withVideo = (posters: unknown) => formFromJob(job({ content: JSON.stringify({ ...STORED, mediaUrls: ["/uploads/a.png", "/uploads/v.mp4"], videoPosters: posters }) }));

  it("is read from the stored post, keeping only strings keyed by a file the post still has", () => {
    expect(withVideo({ "/uploads/v.mp4": "/uploads/v.jpg", "/uploads/gone.mp4": "/uploads/g.jpg", "/uploads/a.png": 5 }).videoPosters).toEqual({ "/uploads/v.mp4": "/uploads/v.jpg" });
    expect(withVideo("nope").videoPosters).toEqual({});
    expect(loaded().videoPosters).toEqual({});
  });

  it("is sent whole when it changed, also when removing the video empties it; never when it did not", () => {
    const before = withVideo({});
    const added = { ...before, videoPosters: { "/uploads/v.mp4": "/uploads/v.jpg" } };
    expect(changedFields(before, added)).toEqual({ videoPosters: { "/uploads/v.mp4": "/uploads/v.jpg" } });
    expect(changedFields(added, added)).toEqual({});
    expect(changedFields(added, { ...added, mediaUrls: ["/uploads/a.png"] })).toEqual({ mediaUrls: ["/uploads/a.png"], videoPosters: {} });
  });

  it("goes into a new post's content only when there is one", () => {
    const form = { ...EMPTY_FORM, mediaUrls: ["/uploads/v.mp4"], videoPosters: { "/uploads/v.mp4": "/uploads/v.jpg", "/uploads/x.mp4": "/uploads/x.jpg" } };
    expect((createBody(form, true) as { content: Record<string, unknown> }).content.videoPosters).toEqual({ "/uploads/v.mp4": "/uploads/v.jpg" });
    expect((createBody(EMPTY_FORM, true) as { content: Record<string, unknown> }).content).not.toHaveProperty("videoPosters");
  });

  it("captureVideoPoster gives null where there is no browser video", async () => {
    expect(await captureVideoPoster(new File(["x"], "v.mp4", { type: "video/mp4" }))).toBeNull();
  });
});

describe("contentChanged", () => {
  it("a date-only change is not a content change (the server does not send the post back out of review for it either)", () => {
    expect(contentChanged(loaded(), { ...loaded(), time: "10:00" })).toBe(false);
    expect(contentChanged(loaded(), { ...loaded(), text: "x" })).toBe(true);
  });
});

describe("createBody", () => {
  const form: PostForm = { ...EMPTY_FORM, text: "Caption", title: "T", category: "Blog Post", pillar: "Educational", format: "single", date: "2026-03-07", time: "08:00", accountIds: ["acc-li"] };

  it("a draft is sent as a draft with the date as an instant", () => {
    expect(createBody(form, true)).toMatchObject({
      draft: true,
      accountIds: ["acc-li"],
      scheduledFor: "2026-03-07T01:00:00.000Z",
      content: { text: "Caption", title: "T", category: "Blog Post", pillar: "Educational", format: "single", mediaUrls: [] },
    });
  });

  it("leaves out what is empty: no title, no day, no format, no link", () => {
    const body = createBody({ ...EMPTY_FORM, text: "x" }, true) as { content: Record<string, unknown> } & Record<string, unknown>;
    expect(body).not.toHaveProperty("scheduledFor");
    expect(body.content).not.toHaveProperty("title");
    expect(body.content).not.toHaveProperty("format");
    expect(body.content).not.toHaveProperty("designFigmaUrl");
    expect(body.content).not.toHaveProperty("pillar");
  });
});

describe("editorMissing is the server's rule on the post as the form has it", () => {
  const accounts = [{ id: "acc-li", platform: "linkedin" }, { id: "acc-bs", platform: "bluesky" }];
  const stored = { ...STORED };

  it("a complete post lacks nothing", () => {
    expect(editorMissing(stored, loaded(), accounts)).toEqual([]);
  });

  it("names what the form lacks, in the server's order, including the format", () => {
    const empty: PostForm = { ...EMPTY_FORM };
    expect(editorMissing({}, empty, accounts)).toEqual(["title", "date", "caption", "category", "format", "accounts", "media"]);
  });

  it("is the same answer the server gives for the same post", () => {
    const f: PostForm = { ...loaded(), format: "", mediaUrls: [] };
    const server = missingForReview({
      scheduledFor: new Date("2026-03-07T01:00:00.000Z"),
      content: JSON.stringify({ ...stored, format: "", mediaUrls: [], title: f.title, text: f.text, category: f.category }),
      targetPlatforms: ["linkedin", "bluesky"],
    });
    expect(editorMissing(stored, f, accounts)).toEqual(server);
  });
});

describe("editBlock", () => {
  const marketing = { canEditContent: true, canReview: false };
  const admin = { canEditContent: true, canReview: true };

  it("a draft can be edited by Marketing and by an admin", () => {
    expect(editBlock({ status: "draft" }, marketing)).toBeNull();
    expect(editBlock({ status: "draft" }, admin)).toBeNull();
  });

  it("a post in review is read-only for Marketing until the admin answers it (Step 5), and open for an admin", () => {
    const inReview = { status: "draft", approvalStatus: "pending" };
    expect(editBlock(inReview, marketing)).toBe("This post is in review. It is read-only until the admin approves it or sends it back.");
    expect(editBlock(inReview, admin)).toBeNull();
  });

  it("a draft the admin sent back is editable again by Marketing", () => {
    expect(editBlock({ status: "draft", approvalStatus: "rejected" }, marketing)).toBeNull();
  });

  it("an approved (scheduled) post is locked for Marketing, open for an admin", () => {
    expect(editBlock({ status: "pending" }, marketing)).toBe("Approved posts are locked. Ask an admin to change them.");
    expect(editBlock({ status: "pending" }, admin)).toBeNull();
  });

  it("a draft of a quarter that is over is read-only for everyone, with the quarter in the reason; no date is never locked", () => {
    const now = new Date("2026-11-13T04:00:00Z");
    const old = { status: "draft", scheduledFor: "2026-03-07T01:00:00.000Z" };
    expect(editBlock(old, marketing, now)).toContain("Q1 2026, a quarter that is over");
    expect(editBlock(old, admin, now)).toContain("Q1 2026");
    expect(editBlock({ status: "draft", scheduledFor: "2026-11-20T01:00:00.000Z" }, marketing, now)).toBeNull();
    expect(editBlock({ status: "draft", scheduledFor: null }, marketing, now)).toBeNull();
    // a role that cannot edit is told that, not about the quarter
    expect(editBlock(old, { canEditContent: false, canReview: false }, now)).toBe("Your role can't edit content.");
  });

  it("a published, failed or running post is closed to everyone, and the design team cannot edit at all", () => {
    for (const status of ["done", "failed", "running"]) expect(editBlock({ status }, admin)).not.toBeNull();
    expect(editBlock({ status: "draft" }, { canEditContent: false, canReview: true })).toBe("Your role can't edit content.");
  });
});

describe("deadlineProblem (the API's rule, said first: instants, before the moment the post goes out)", () => {
  const now = new Date("2026-03-01T03:00:00.000Z");
  const publish = new Date("2026-03-07T02:00:00.000Z"); // 09:00 WIB
  const at = (iso: string) => new Date(iso);

  it("past or this very moment is refused; a moment after now is fine without a publishing time", () => {
    expect(deadlineProblem(at("2026-03-01T02:59:00.000Z"), now, null)).toBe("DEADLINE_PAST");
    expect(deadlineProblem(now, now, null)).toBe("DEADLINE_PAST");
    expect(deadlineProblem(at("2031-01-01T00:00:00.000Z"), now, null)).toBeNull();
  });

  it("the publishing day is fine until the publishing time: a minute before passes, the same minute and after are refused", () => {
    expect(deadlineProblem(at("2026-03-07T01:59:00.000Z"), now, publish)).toBeNull();
    expect(deadlineProblem(publish, now, publish)).toBe("DEADLINE_AFTER_PUBLISH");
    expect(deadlineProblem(at("2026-03-07T02:01:00.000Z"), now, publish)).toBe("DEADLINE_AFTER_PUBLISH");
    expect(deadlineProblem(at("2026-03-08T00:00:00.000Z"), now, publish)).toBe("DEADLINE_AFTER_PUBLISH");
  });
});

describe("a deadline as the person reads it (WIB)", () => {
  it("wibWhen: day and 24-hour time with the zone", () => {
    expect(wibWhen(new Date("2026-03-04T10:00:00.000Z"))).toBe("Wed, 4 Mar 2026, 17:00 WIB");
  });

  it("the day follows WIB, not UTC: 20:00 UTC is already the next day in Jakarta", () => {
    expect(wibWhen(new Date("2026-03-04T20:00:00.000Z"))).toBe("Thu, 5 Mar 2026, 03:00 WIB");
  });

  it("deadlineParts gives the date and the time the two inputs hold, and empty strings for no deadline", () => {
    expect(deadlineParts("2026-03-04T10:00:00.000Z")).toEqual({ date: "2026-03-04", time: "17:00" });
    expect(deadlineParts("2026-03-04T20:30:00.000Z")).toEqual({ date: "2026-03-05", time: "03:30" });
    expect(deadlineParts(null)).toEqual({ date: "", time: "" });
    expect(deadlineParts(undefined)).toEqual({ date: "", time: "" });
  });
});

describe("the design request on the page", () => {
  const request = (patch: Partial<DesignRequestView> = {}): DesignRequestView => ({
    id: "dr1", status: "sent", assignee: { id: "u1", name: "Rina Sari", avatarUrl: null, active: true },
    deadline: "2026-03-04T10:00:00.000Z", brief: "5 slides", referenceUrl: null, sentAt: "2026-03-01T01:00:00.000Z", updatedAt: "2026-03-01T01:00:00.000Z", doneAt: null, figmaUrl: null, designerNote: null, ...patch,
  });

  it("says who has it and by when, with the time; a deleted account is said so", () => {
    expect(requestLine(request())).toBe("Rina S. · due Wed, 4 Mar 2026, 17:00 WIB");
    expect(requestLine(request({ assignee: null }))).toBe("Designer removed · due Wed, 4 Mar 2026, 17:00 WIB");
  });

  it("a request with no deadline says so instead of a date", () => {
    expect(requestLine(request({ deadline: null }))).toBe("Rina S. · no deadline");
    expect(requestLine({ assignee: "Rina Sari", deadline: null })).toBe("Rina S. · no deadline");
  });

  it("the path is worked out from what the post holds: a request is B, a saved Direct Upload is A, a category or template alone is none", () => {
    expect(pathOf(request())).toBe("B");
    expect(pathOf(null, false, true)).toBe("A");
    expect(pathOf(undefined)).toBeNull();
  });

  it("a Studio design is Path A even when an old brief was cancelled, but a request the designer has or finished stays B", () => {
    expect(pathOf(request({ status: "draft" }), true)).toBe("A");
    expect(pathOf(request({ status: "draft" }), false)).toBe("B");
    expect(pathOf(request({ status: "sent" }), true)).toBe("B");
    expect(pathOf(request({ status: "done" }), true)).toBe("B");
    expect(pathOf(null, true)).toBe("A");
  });

  it("the Path A workflow is worked out from what the post holds: a Studio design is a template, a saved Direct Upload or any file is direct, nothing is none", () => {
    expect(workflowOf({ hasStudio: true, hasDirectUpload: false, hasMedia: true })).toBe("template");
    expect(workflowOf({ hasStudio: false, hasDirectUpload: true, hasMedia: false })).toBe("direct");
    expect(workflowOf({ hasStudio: false, hasDirectUpload: false, hasMedia: true })).toBe("direct");
    expect(workflowOf({ hasStudio: false, hasDirectUpload: false, hasMedia: false })).toBeNull();
  });

  it("choosing a Path A workflow has its own sentence, and it is about the Design Path card", () => {
    expect(PATH_PROBLEM.workflow).toBe("Choose Use a template or Direct Upload in the Design Path section before sending for approval.");
  });

  it("a template fixes the Content Format only when it is a carousel or a single image", () => {
    expect(templatePostFormat("carousel")).toBe("carousel");
    expect(templatePostFormat("single")).toBe("single");
    expect(templatePostFormat("story")).toBeNull();
    expect(templatePostFormat(null)).toBeNull();
  });

  it("a template and a Content Format that do not fit are a problem, both ways; no template, no format or a free template is none", () => {
    expect(templateFormatProblem({ format: "carousel" }, "single")).toContain("This template is for Carousel");
    expect(templateFormatProblem({ format: "single" }, "carousel")).toContain("This template is for Single Image/Video");
    expect(templateFormatProblem({ format: "carousel" }, "carousel")).toBeNull();
    expect(templateFormatProblem({ format: "carousel" }, "")).toBeNull();
    expect(templateFormatProblem({ format: "story" }, "single")).toBeNull();
    expect(templateFormatProblem(null, "single")).toBeNull();
  });
  describe("templateFormatProblems: a post stored with a pair that did not fit", () => {
    const CAR = { id: "car", format: "carousel" };
    const ONE = { id: "one", format: "single" };
    const legacy = { storedTemplate: CAR, baselineFormat: "single" as const };
    it("not legacy (new post, no stored template, a fitting pair): save and send are the same rule", () => {
      const bad = templateFormatProblem(CAR, "single");
      expect(templateFormatProblems({ template: CAR, storedTemplate: null, format: "single", baselineFormat: "" })).toEqual({ save: bad, send: bad });
      expect(templateFormatProblems({ template: CAR, storedTemplate: CAR, format: "single", baselineFormat: "carousel" })).toEqual({ save: bad, send: bad });
      expect(templateFormatProblems({ template: CAR, storedTemplate: CAR, format: "carousel", baselineFormat: "carousel" })).toEqual({ save: null, send: null });
    });
    it("legacy, left as stored: saving is free, sending is not", () => {
      const r = templateFormatProblems({ ...legacy, template: CAR, format: "single" });
      expect(r.save).toBeNull();
      expect(r.send).toContain("This template is for Carousel");
      expect(templateFormatProblems({ ...legacy, template: null, format: "single" }).save).toBeNull(); // category changed: the stored link stays
    });
    it("legacy, format changed: a fitting one frees both, an unfitting one (or none) is judged against the stored template", () => {
      expect(templateFormatProblems({ ...legacy, template: CAR, format: "carousel" })).toEqual({ save: null, send: null });
      expect(templateFormatProblems({ ...legacy, template: CAR, format: "" })).toEqual({ save: null, send: null });
      // the other way round: a single-image template stored with a carousel post
      const other = { storedTemplate: ONE, baselineFormat: "carousel" as const, template: ONE };
      expect(templateFormatProblems({ ...other, format: "carousel" })).toEqual({ save: null, send: expect.stringContaining("Single Image/Video") });
      expect(templateFormatProblems({ ...other, format: "single" })).toEqual({ save: null, send: null });
    });
    it("legacy, another template staged: it must fit the format for saving, and the stored one still blocks sending", () => {
      expect(templateFormatProblems({ ...legacy, template: ONE, format: "single" })).toEqual({ save: null, send: expect.stringContaining("This template is for Carousel") });
      expect(templateFormatProblems({ ...legacy, template: ONE, format: "carousel" }).save).toContain("This template is for Single Image/Video");
    });
  });
  it("Submit is blocked while the request is with the designer, naming them; a saved brief does not block", () => {
    const sent = submitBlock({ approvalStatus: null, contentChanged: false, request: request() });
    expect(sent).toContain("Waiting for the design from Rina S.");
    expect(submitBlock({ approvalStatus: null, contentChanged: false, request: request({ status: "draft" }) })).toBeNull();
    expect(submitBlock({ approvalStatus: null, contentChanged: false, request: null })).toBeNull();
  });

  it("Submit is blocked in review, and after a revision until the content changes", () => {
    expect(submitBlock({ approvalStatus: "pending", contentChanged: false, request: null })).toBe("This post is in review.");
    expect(submitBlock({ approvalStatus: "rejected", contentChanged: false, request: null })).toContain("Sent back for changes");
    expect(submitBlock({ approvalStatus: "rejected", contentChanged: true, request: null })).toBeNull();
  });

  it("after a revision, a Canvas post may be sent again: its correction lives in the design, not the fields", () => {
    // Editing the caption is not how a Canvas post is corrected, so a field change must never be the price of resending.
    expect(submitBlock({ approvalStatus: "rejected", contentChanged: false, hasCanvas: true, request: null })).toBeNull();
    expect(submitBlock({ approvalStatus: "rejected", contentChanged: false, hasCanvas: false, request: null })).toContain("Sent back for changes");
    // In review is still in review, whatever the post carries.
    expect(submitBlock({ approvalStatus: "pending", contentChanged: false, hasCanvas: true, request: null })).toBe("This post is in review.");
  });
});

describe("saveBlock: a field the server would refuse is said before the save", () => {
  it("a design link that is not https, or has spaces, blocks the save; an empty one and a good one do not", () => {
    expect(saveBlock({ ...loaded(), designFigmaUrl: "" })).toBeNull();
    expect(saveBlock({ ...loaded(), designFigmaUrl: "https://www.figma.com/design/abc/x" })).toBeNull();
    expect(saveBlock({ ...loaded(), designFigmaUrl: "figma.com/design/abc" })).toContain("https://");
    expect(saveBlock({ ...loaded(), designFigmaUrl: "http://figma.com/x" })).toContain("Fix the design link first.");
    expect(saveBlock({ ...loaded(), designFigmaUrl: "https://figma.com/a b" })).toContain("too long or has spaces");
  });
});

describe("a post an API client made with no date holds the epoch", () => {
  it("is an empty date in the form, not 1 Jan 1970, so it is not a change and not a date", () => {
    const f = formFromJob(job({ scheduledFor: "1970-01-01T00:00:00.000Z" }));
    expect(f).toMatchObject({ date: "", time: "09:00" });
    expect(changedFields(f, f)).toEqual({});
  });
});

describe("scheduleBlock", () => {
  const ready: PostForm = { ...loaded(), date: "2030-03-07", time: "08:00" };
  const now = new Date("2026-11-23T03:00:00Z");

  it("a complete post can be scheduled", () => {
    expect(scheduleBlock(ready, null, now)).toBeNull();
  });

  it("says what is missing: the day, a channel, the caption", () => {
    expect(scheduleBlock({ ...ready, date: "" }, null, now)).toBe("Pick a publishing date to schedule.");
    expect(scheduleBlock({ ...ready, accountIds: [] }, null, now)).toBe("Pick a channel to schedule.");
    expect(scheduleBlock({ ...ready, text: "  " }, null, now)).toBe("Write the caption to schedule.");
  });

  it("a time that has passed is refused", () => {
    expect(scheduleBlock({ ...ready, date: "2026-11-01" }, null, now)).toBe("The publishing time has already passed.");
  });

  it("a request with the designer blocks it, naming them", () => {
    const sent = { status: "sent", assignee: { id: "u", name: "Rina Sari", avatarUrl: null, active: true } } as DesignRequestView;
    expect(scheduleBlock(ready, sent, now)).toContain("Waiting for the design from Rina S.");
  });

  describe("a sent-back plain draft without review (the server answers 409 CHANGES_REQUESTED until its content is edited)", () => {
    const sentBack = { approvalStatus: "rejected", contentChanged: false };

    it("is blocked with no content change, and by a date or time change alone", () => {
      const message = "Sent back for changes. Edit the post to schedule it.";
      expect(scheduleBlock(ready, null, now, sentBack)).toBe(message);
      const moved = { ...ready, time: "10:00" };
      expect(scheduleBlock(moved, null, now, { ...sentBack, contentChanged: contentChanged(ready, moved) })).toBe(message);
    });

    it("is open once the content, or any saved field, changed", () => {
      const edited = { ...ready, text: "A new caption." };
      expect(scheduleBlock(edited, null, now, { ...sentBack, contentChanged: contentChanged(ready, edited) })).toBeNull();
      expect(scheduleBlock(ready, null, now, { ...sentBack, contentChanged: true })).toBeNull();
    });

    it("does not apply to a Canvas post, nor to a post that was not sent back, nor when no review is passed (approval on)", () => {
      expect(scheduleBlock(ready, null, now, { ...sentBack, hasCanvas: true })).toBeNull();
      expect(scheduleBlock(ready, null, now, { approvalStatus: null, contentChanged: false })).toBeNull();
      expect(scheduleBlock(ready, null, now, { approvalStatus: "pending", contentChanged: false })).toBeNull();
      expect(scheduleBlock(ready, null, now)).toBeNull();
    });

    it("still says what else is missing once the content changed", () => {
      expect(scheduleBlock({ ...ready, accountIds: [] }, null, now, { ...sentBack, contentChanged: true })).toBe("Pick a channel to schedule.");
    });
  });
});

describe("actionsFor: the buttons of the bar", () => {
  const base = { isNew: false, status: "draft", approvalStatus: null as string | null, canReview: false, canSubmitOwn: false };

  it("Marketing under the review flow: Save as Draft and Submit for Review, new or existing", () => {
    const m = { ...base, canSubmitOwn: true };
    expect(actionsFor({ ...m, isNew: true })).toEqual({ secondary: "Save as Draft", primary: { kind: "submit", label: "Send for Approval" } });
    expect(actionsFor(m)).toEqual({ secondary: "Save as Draft", primary: { kind: "submit", label: "Send for Approval" } });
    expect(actionsFor({ ...m, approvalStatus: "pending" }).primary?.kind).toBe("submit");
  });

  it("an admin schedules a draft and saves a scheduled post", () => {
    expect(actionsFor({ ...base, canReview: true })).toEqual({ secondary: "Save as Draft", primary: { kind: "schedule", label: "Schedule Post" } });
    expect(actionsFor({ ...base, canReview: true, status: "pending" })).toEqual({ secondary: null, primary: { kind: "save", label: "Save changes" } });
  });

  it("an admin editing a post in review only saves: approving stays in the review dialog", () => {
    expect(actionsFor({ ...base, canReview: true, approvalStatus: "pending" })).toEqual({ secondary: null, primary: { kind: "save", label: "Save changes" } });
  });

  it("Marketing without the review flow schedules a new post and a saved draft alike (no dead end after the Studio)", () => {
    expect(actionsFor({ ...base, isNew: true }).primary?.kind).toBe("schedule");
    expect(actionsFor(base)).toEqual({ secondary: "Save as Draft", primary: { kind: "schedule", label: "Schedule Post" } });
  });
});

describe("the cards' texts", () => {
  it("the format line counts the slides of a carousel", () => {
    expect(formatLine("", 0)).toBeNull();
    expect(formatLine("single", 3)).toBe("Single Image/Video");
    expect(formatLine("carousel", 5)).toBe("Carousel · 5 slides");
    expect(formatLine("carousel", 1)).toBe("Carousel · 1 slide");
    expect(formatLine("carousel", 0)).toBe("Carousel");
  });

  it("the crumb is Row N for a post from a plan file, else the title, else Untitled", () => {
    expect(crumbLabel({ sourceRow: 1, title: "T" })).toBe("Row 1");
    expect(crumbLabel({ title: " My post " })).toBe("My post");
    expect(crumbLabel({})).toBe("Untitled");
  });

  it("the workflow marks where the post is: done before it, current on it, todo after it", () => {
    const steps = workflowSteps({ status: "draft", approvalStatus: "pending" }, true);
    expect(steps.map((s) => `${s.label}:${s.state}`)).toEqual(["Draft:done", "In Review:current", "Revision Required:todo", "Ready to Publish:todo", "Published:todo"]);
  });

  it("without the review flow there is no review step, and a failed post gets a last step", () => {
    expect(workflowSteps({ status: "draft", approvalStatus: null }, false).map((s) => s.label)).toEqual(["Draft", "Ready to Publish", "Published"]);
    expect(workflowSteps({ status: "pending", approvalStatus: null }, false)[1].note).toBe("Scheduled, waits for its time");
    expect(workflowSteps({ status: "pending", approvalStatus: "approved" }, true)[3].note).toBe("Approved, waits for its time");
    const failed = workflowSteps({ status: "failed", approvalStatus: "approved" }, true);
    expect(failed.at(-1)).toMatchObject({ label: "Failed", state: "current" });
  });

  it("without the review flow a sent-back draft is still on the Draft step, not an all-todo card", () => {
    expect(workflowSteps({ status: "draft", approvalStatus: "rejected" }, false).map((s) => `${s.label}:${s.state}`)).toEqual(["Draft:current", "Ready to Publish:todo", "Published:todo"]);
    // with the flow it is the Revision Required step, as before
    expect(workflowSteps({ status: "draft", approvalStatus: "rejected" }, true).find((s) => s.state === "current")?.label).toBe("Revision Required");
  });
});

describe("what the page does not show but keeps", () => {
  const accounts = [
    { id: "acc-li", platform: "linkedin", displayName: "L" },
    { id: "acc-bs", platform: "bluesky", displayName: "B" },
  ];

  it("names the channels outside LinkedIn and Instagram, a custom caption of a ticked channel, and a first comment", () => {
    const form: PostForm = { ...loaded(), perAccount: { "acc-li": { text: "Custom for LinkedIn" } } };
    expect(legacyNotes(form, accounts, "First!")).toEqual({ otherChannels: ["Bluesky"], customText: true, firstComment: true });
  });

  it("a custom caption of a channel that is not ticked does not count", () => {
    const form: PostForm = { ...loaded(), accountIds: ["acc-li"], perAccount: { "acc-bs": { text: "x" } } };
    expect(legacyNotes(form, accounts, null)).toEqual({ otherChannels: [], customText: false, firstComment: false });
  });

  it("Use the main caption drops the custom texts and keeps the first comments", () => {
    expect(withMainCaption({ a: { text: "custom" }, b: { text: "custom", commentText: "keep me" }, c: { commentText: "  " } })).toEqual({ b: { commentText: "keep me" } });
  });

  it("an old video is recognised by its file type", () => {
    expect(isVideoUrl("/uploads/x.mp4")).toBe(true);
    expect(isVideoUrl("https://cdn.example.com/a.MOV?x=1")).toBe(true);
    expect(isVideoUrl("/uploads/x.png")).toBe(false);
  });
});

describe("imageProblem: a wrong file never leaves the browser", () => {
  it("accepts PNG, JPG and WEBP up to 10 MB, and names why it refuses the rest", () => {
    expect(imageProblem({ name: "a.png", type: "image/png", size: 2_000_000 })).toBeNull();
    expect(imageProblem({ name: "a.jpg", type: "image/jpeg", size: 10_000_000 })).toBeNull();
    expect(imageProblem({ name: "a.webp", type: "image/webp", size: 3_000_000 })).toBeNull();
    expect(imageProblem({ name: "a.gif", type: "image/gif", size: 100 })).toBe("a.gif is not a PNG, JPG or WEBP file.");
    expect(imageProblem({ name: "a.heic", type: "image/heic", size: 100 })).toBe("a.heic is not a PNG, JPG or WEBP file.");
    expect(imageProblem({ name: "big.png", type: "image/png", size: 10_000_001 })).toBe("big.png is over 10 MB.");
  });
});

describe("a post takes 20 files at most: an Instagram carousel", () => {
  it("MAX_FILES is 20, the same as the server's limit for every plan", () => {
    expect(MAX_FILES).toBe(20);
  });
});

describe("formatLine names a single video", () => {
  it("a single post of one video is 'Single video'; the stored value stays 'single'", () => {
    expect(formatLine("single", 1, true)).toBe("Single video");
    expect(formatLine("single", 1)).toBe("Single Image/Video");
    expect(FORMAT_OPTIONS.find((o) => o.value === "single")?.label).toBe("Single Image/Video");
    expect(formatLine("carousel", 3, true)).toBe("Carousel · 3 slides");
  });
});

describe("a video for Instagram: checked in the browser before it is uploaded", () => {
  it("takes MP4 and MOV up to 100 MB; a picture keeps its own 10 MB rule", () => {
    expect(mediaFileProblem({ name: "v.mp4", type: "video/mp4", size: 100_000_000 })).toBeNull();
    expect(mediaFileProblem({ name: "v.mov", type: "video/quicktime", size: 5_000_000 })).toBeNull();
    expect(mediaFileProblem({ name: "v.mp4", type: "video/mp4", size: 100_000_001 })).toBe("v.mp4 is over 100 MB.");
    expect(mediaFileProblem({ name: "v.webm", type: "video/webm", size: 1 })).toBe("v.webm is not a PNG, JPG, WEBP, MP4 or MOV file.");
    expect(mediaFileProblem({ name: "a.jpg", type: "image/jpeg", size: 10_000_001 })).toBe("a.jpg is over 10 MB.");
    expect(mediaFileProblem({ name: "a.png", type: "image/png", size: 1 })).toBeNull();
  });

  it("is 3 seconds to 15 minutes long (Instagram's Reels limits); a length the browser could not read is not judged", () => {
    expect(videoLengthProblem("v.mp4", 3)).toBeNull();
    expect(videoLengthProblem("v.mp4", 900)).toBeNull();
    expect(videoLengthProblem("v.mp4", 2.9)).toBe("v.mp4 is 2.9 seconds long. Instagram takes videos of 3 seconds to 15 minutes.");
    expect(videoLengthProblem("v.mp4", 901)).toBe("v.mp4 is 15 min 1 s long. Instagram takes videos of 3 seconds to 15 minutes.");
    expect(videoLengthProblem("v.mp4", null)).toBeNull();
    expect(videoLengthProblem("v.mp4", Number.NaN)).toBeNull();
  });
});

// ── What stops a button, field by field ────────────────────────────────────────────────────────────────────────────────────
// A button is never silently off: pressing it lists every reason, and a reason that belongs to a field marks that field.
import type { MissingField } from "./submitReadiness";

describe("actionProblems: every reason a button cannot go on, with the field it belongs to", () => {
  const complete = { ...EMPTY_FORM, title: "T", text: "Caption", category: "Blog Post", format: "single" as const, date: "2999-01-01", accountIds: ["a1"], mediaUrls: ["/uploads/a.jpg"] };
  const base = { form: complete, missing: [] as MissingField[], kind: "submit" as const, blocks: [] as string[] };

  it("a complete post has no problem", () => {
    expect(actionProblems(base)).toEqual([]);
  });

  it("each missing field names its own field, in the order of the form, with a sentence that says what to do", () => {
    const missing: MissingField[] = ["title", "caption", "category", "format", "date", "accounts", "media"];
    expect(actionProblems({ ...base, missing })).toEqual([
      { field: "title", text: "Add a content title." },
      { field: "caption", text: "Write the caption." },
      { field: "category", text: "Pick a content type." },
      { field: "format", text: "Choose a format." },
      { field: "date", text: "Pick a publishing date." },
      { field: "accounts", text: "Pick at least one channel." },
      { field: "media", text: "Upload the design (a picture or a video)." },
    ]);
  });

  it("a reason that is not a field of the form (a design link, a designer, a post in review) is listed too, with no field", () => {
    expect(actionProblems({ ...base, blocks: ["This post is in review."] })).toEqual([{ field: null, text: "This post is in review." }]);
  });

  it("the same sentence is never listed twice (a block and a missing field can say the same thing)", () => {
    const out = actionProblems({ ...base, missing: ["date"], blocks: ["Pick a publishing date.", "Pick a publishing date."] });
    expect(out.filter((p) => p.text === "Pick a publishing date.")).toHaveLength(1);
  });

  it("an assets link changed into a non-link marks its own field; one left as imported text does not; the old copywriting link is never checked", () => {
    const text = { ...complete, designCopy: "ask Rina", assetNotes: "ask Rina" };
    expect(actionProblems({ ...base, form: text, initial: text })).toEqual([]);
    expect(actionProblems({ ...base, form: { ...text, assetNotes: "still not a link" }, initial: text })).toEqual([{ field: "assetNotes", text: expect.stringMatching(/^Fix the supporting assets link first\./) }]);
    expect(actionProblems({ ...base, form: { ...text, designCopy: "nope" }, initial: text })).toEqual([]);
  });

  it("a design link that is not a link marks its own field", () => {
    expect(actionProblems({ ...base, form: { ...complete, designFigmaUrl: "nope" } })).toEqual([{ field: "designFigmaUrl", text: expect.stringMatching(/^Fix the design link first\./) }]);
  });

  it("Schedule Post also says a publishing time that has passed, on the date field", () => {
    expect(actionProblems({ ...base, kind: "schedule", blocks: ["The publishing time has already passed."], form: { ...complete, date: "2000-01-01" } })).toEqual([{ field: "date", text: "The publishing time has already passed." }]);
  });

  it("a missing or conflicting Design Path is a reason of its own field, once", () => {
    for (const text of [PATH_PROBLEM.missing, PATH_PROBLEM.conflict]) {
      expect(actionProblems({ ...base, blocks: [text, text] })).toEqual([{ field: "designPath", text }]);
    }
    expect(PATH_PROBLEM.missing).toMatch(/Path A or Path B.*before sending for approval/);
    expect(PATH_PROBLEM.conflict).toMatch(/both Path A and Path B/);
    // it sits with the others: the missing media is still listed beside it
    expect(actionProblems({ ...base, missing: ["media"], blocks: [PATH_PROBLEM.missing] }).map((p) => p.field)).toEqual(["media", "designPath"]);
  });

  it("Save as Draft stops only on a link the server would refuse, never on a missing field", () => {
    expect(actionProblems({ ...base, kind: "draft", missing: ["title", "media"] })).toEqual([]);
    expect(actionProblems({ ...base, kind: "draft", form: { ...complete, designFigmaUrl: "nope" } })).toEqual([{ field: "designFigmaUrl", text: expect.stringMatching(/design link/) }]);
  });
});

describe("firstField: the page scrolls to the first marked field, in the order of the form", () => {
  it("is the field that comes first on the page, not the first one listed", () => {
    expect(firstField([{ field: "media", text: "m" }, { field: "title", text: "t" }])).toBe("title");
    expect(firstField([{ field: null, text: "x" }, { field: "accounts", text: "a" }])).toBe("accounts");
  });
  it("the Design Path card is after the basics and before the upload, and has a DOM target", () => {
    expect(firstField([{ field: "media", text: "m" }, { field: "designPath", text: "p" }])).toBe("designPath");
    expect(firstField([{ field: "designPath", text: "p" }, { field: "accounts", text: "a" }])).toBe("accounts");
    expect(FIELD_DOM_ID.designPath).toBe("field-designPath");
  });
  it("is null when no problem belongs to a field", () => {
    expect(firstField([{ field: null, text: "x" }])).toBeNull();
    expect(firstField([])).toBeNull();
  });
});

describe("Copywriting in the form", () => {
  const written = { version: 1 as const, slides: [{ headline: "H", body: "B", description: "D" }, { headline: "", body: "", description: "" }] };
  const content = (form: PostForm) => (createBody(form, true) as { content: Record<string, unknown> }).content;

  it("a post with none (or a damaged one) loads as one empty slide; a stored one loads exactly", () => {
    expect(loaded().copywriting.slides).toHaveLength(1);
    expect(formFromJob(job({ content: JSON.stringify({ ...STORED, copywriting: { version: 9, slides: [] } }) })).copywriting.slides).toHaveLength(1);
    expect(formFromJob(job({ content: JSON.stringify({ ...STORED, copywriting: written }) })).copywriting).toEqual(written);
  });

  it("a save sends the whole value only when it changed, and never the old copywriting link", () => {
    const form = loaded();
    expect(changedFields(form, form)).not.toHaveProperty("copywriting");
    expect(changedFields(form, { ...form, copywriting: written })).toEqual({ copywriting: written });
    expect(changedFields(form, { ...form, copywriting: written })).not.toHaveProperty("designCopy");
  });

  it("a new post sends it only when something was written (one empty slide is what none reads as)", () => {
    expect(content(EMPTY_FORM)).not.toHaveProperty("copywriting");
    expect(content({ ...EMPTY_FORM, copywriting: written })).toHaveProperty("copywriting", written);
  });
});


describe("Supporting assets in the form", () => {
  const png = { url: "/uploads/a.png", name: "a.png", size: 2_400_000, type: "image/png" as const };
  const jpg = { url: "/uploads/b.jpg", name: "b.jpg", size: 100, type: "image/jpeg" as const };
  const pdf = { url: "/uploads/c.pdf", name: "c.pdf", size: 900_000, type: "application/pdf" as const };
  const content = (form: PostForm) => (createBody(form, true) as { content: Record<string, unknown> }).content;
  const withAssets = (assets: unknown) => job({ content: JSON.stringify({ ...STORED, supportingAssets: assets }) });

  it("a new upload takes PNG or JPEG up to 10 MB (10,000,000 bytes) and refuses everything else, a PDF included", () => {
    for (const type of ["image/png", "image/jpeg"]) expect(supportingAssetProblem({ name: "f", type, size: 10_000_000 })).toBeNull();
    for (const type of ["application/pdf", "image/webp", "image/gif", "video/mp4", "text/plain", ""]) expect(supportingAssetProblem({ name: "f", type, size: 10 })).toMatch(/PNG or JPG/);
    expect(supportingAssetProblem({ name: "big.png", type: "image/png", size: 10_000_001 })).toBe("big.png is over 10 MB. Choose a smaller file.");
  });

  it("loads in order, skipping anything malformed, and a post with none (or junk) loads as none", () => {
    expect(formFromJob(withAssets([png, pdf, jpg])).supportingAssets).toEqual([png, pdf, jpg]);
    const junk = [null, 3, "x", {}, { ...png, url: "" }, { ...png, name: "" }, { ...png, size: "1" }, { ...png, size: -1 }, { ...png, type: "image/gif" }];
    expect(formFromJob(withAssets([jpg, ...junk, png])).supportingAssets).toEqual([jpg, png]);
    expect(formFromJob(withAssets("nope")).supportingAssets).toEqual([]);
    expect(loaded().supportingAssets).toEqual([]);
  });

  it("a save sends the whole ordered list only when it changed", () => {
    const form = formFromJob(withAssets([png, jpg]));
    expect(changedFields(form, form)).not.toHaveProperty("supportingAssets");
    expect(changedFields(form, { ...form, supportingAssets: [...form.supportingAssets, png] })).toEqual({ supportingAssets: [png, jpg, png] });
    expect(changedFields(form, { ...form, supportingAssets: [jpg, png] })).toEqual({ supportingAssets: [jpg, png] }); // order counts
  });

  it("a legacy PDF already in the list stays in the whole list sent when a photo is added", () => {
    const form = formFromJob(withAssets([pdf]));
    expect(changedFields(form, form)).not.toHaveProperty("supportingAssets");
    expect(changedFields(form, { ...form, supportingAssets: [...form.supportingAssets, png] })).toEqual({ supportingAssets: [pdf, png] });
  });

  it("a new post sends it only when there are files", () => {
    expect(content(EMPTY_FORM)).not.toHaveProperty("supportingAssets");
    expect(content({ ...EMPTY_FORM, supportingAssets: [png, pdf] })).toHaveProperty("supportingAssets", [png, pdf]);
  });

  it("the old supporting-assets link is kept as stored: never cleared or sent, and the files never touch the pictures or the review check", () => {
    const form = formFromJob(job({ content: JSON.stringify({ ...STORED, assetNotes: "ask Rina", supportingAssets: [png] }) }));
    expect(form.assetNotes).toBe("ask Rina");
    const next = { ...form, supportingAssets: [png, jpg] };
    expect(changedFields(form, next)).toEqual({ supportingAssets: [png, jpg] });
    expect(next.mediaUrls).toEqual(form.mediaUrls);
    expect(editorMissing(parseContent(JSON.stringify({ ...STORED, supportingAssets: [png] })), { ...form, mediaUrls: [] }, [])).toEqual(editorMissing(STORED, { ...form, mediaUrls: [], supportingAssets: [] }, []));
  });

  it("supportingPhotos keeps PNG and JPG in order and drops a legacy PDF", () => {
    expect(supportingPhotos([png, pdf, jpg])).toEqual([png, jpg]);
    expect(supportingPhotos([pdf])).toEqual([]);
  });

  it("studioReadiness counts slides with written copy (a single image only the first) and photos (a legacy PDF is not one)", () => {
    const slide = (headline: string) => ({ headline, body: "", description: "" });
    const copywriting = { version: 1 as const, slides: [slide("One"), slide("  "), slide("Three")] };
    expect(studioReadiness({ copywriting, format: "carousel", supportingAssets: [png, pdf, jpg] })).toEqual({ slides: 2, photos: 2 });
    expect(studioReadiness({ copywriting, format: "single", supportingAssets: [pdf] })).toEqual({ slides: 1, photos: 0 });
    expect(studioReadiness(EMPTY_FORM)).toEqual({ slides: 0, photos: 0 });
  });

  it("sizes read in decimal units, like the 10 MB limit", () => {
    expect(assetSizeLabel(2_400_000)).toBe("2.4 MB");
    expect(assetSizeLabel(10_000_000)).toBe("10.0 MB");
    expect(assetSizeLabel(800_000)).toBe("800 KB");
    expect(assetSizeLabel(1)).toBe("1 KB");
  });
});
