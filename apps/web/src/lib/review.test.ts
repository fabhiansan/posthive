// @vitest-environment jsdom
// The review page's rules: subtitle/meta/caption words, drafts and the 2,000 code point limit, the reject payload, and the return path.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("./api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u }));

import {
  CATEGORY_REQUIRED_TEXT, COMMENT_MAX, COMMENT_REQUIRED_TEXT, DESIGN_OFF_TEXT, NO_FEEDBACK, NOTE_DRAFT, NOTE_REQUIRED_TEXT, REVIEW_FALLBACK, REVIEW_OPENER_KEY, TEXT_DATA_REQUIRED_TEXT, TEXT_OFF_TEXT,
  approveReview, changedSuggestions, commentPayload, countCodePoints, draftProblem, fetchReviewPage, fetchSubmissionReview, hasReviewDraft, legacyNote, previewMeta, publishingLine,
  rejectBody, rejectJobWithComments, rejectJobWithNote, rejectProblem, rememberReviewOpener, reviewErrorCode, reviewHref, reviewSubtitle, slideCaption, slidesOf, suggestionEmptyText, takeReviewReturn,
  type ReviewCategory, type ReviewFeedback, type ReviewSlide, type ReviewTarget,
} from "./review";

const content = { title: "Original title", text: "Original caption" };
const target = (n: number, patch: Partial<ReviewTarget> = {}): ReviewTarget => ({ id: `t${n}`, position: n, kind: "image", mediaUrl: `/u/${n}.png`, posterUrl: null, width: null, height: null, ...patch });
const slides = (n: number): ReviewSlide[] => slidesOf(Array.from({ length: n }, (_, i) => target(i + 1)));

beforeEach(() => {
  h.apiFetch.mockReset();
  h.apiFetch.mockResolvedValue({});
  window.sessionStorage.clear();
});

describe("calls", () => {
  it("reads the page and a historical submission by id", async () => {
    await fetchReviewPage("a/b");
    await fetchSubmissionReview("p1", "s1");
    expect(h.apiFetch).toHaveBeenNthCalledWith(1, "/jobs/a%2Fb/review");
    expect(h.apiFetch).toHaveBeenNthCalledWith(2, "/jobs/p1/submissions/s1/review");
  });

  it("rejects with the whole body (target ids, never positions), or with the legacy note alone", async () => {
    const body = { submissionId: "s1", revisionCategories: ["text_data", "design"] as ReviewCategory[], generalNote: "Overall", textSuggestions: { title: "Better" }, comments: [{ targetId: "t1", body: "Fix" }] };
    await rejectJobWithComments("p1", body);
    expect(h.apiFetch).toHaveBeenLastCalledWith("/jobs/p1/reject", { method: "POST", body: JSON.stringify(body) });
    await rejectJobWithNote("p1", "Fix it");
    expect(h.apiFetch).toHaveBeenLastCalledWith("/jobs/p1/reject", { method: "POST", body: JSON.stringify({ note: "Fix it" }) });
  });

  it("approves through the schedule route, with no comments", async () => {
    await approveReview({ post: { id: "p1", scheduledFor: "2099-01-01T00:00:00.000Z" } });
    const [path, init] = h.apiFetch.mock.calls.at(-1)!;
    expect(path).toBe("/jobs/p1/schedule");
    expect(JSON.parse(init.body)).toEqual({ scheduledFor: "2099-01-01T00:00:00.000Z" });
  });

  it("reads the refusal's code", () => {
    expect(reviewErrorCode(Object.assign(new Error("x"), { data: { code: "NOT_PENDING" } }))).toBe("NOT_PENDING");
    expect(reviewErrorCode(new Error("x"))).toBeNull();
    expect(reviewErrorCode(null)).toBeNull();
  });
});

describe("subtitle", () => {
  const base = { submission: { id: "s", number: 1, status: "pending", submittedAt: "2026-03-04T03:12:00.000Z", submitter: { name: "Rina Anggraini" }, isResubmission: false, revision: 0 }, path: "B" as const, designer: "Dewi" };

  it("first submission: submitted by, the WIB moment, path and designer", () => {
    expect(reviewSubtitle(base)).toBe("Submitted by Rina A. · Wed, 04 Mar 2026 · 10:12 · Path B · Dewi");
  });

  it("a resubmission adds the revision number", () => {
    expect(reviewSubtitle({ ...base, submission: { ...base.submission, isResubmission: true, revision: 1 } })).toBe("Resubmitted by Rina A. · Wed, 04 Mar 2026 · 10:12 · Revision #1 · Path B · Dewi");
  });

  it("leaves out what is not there: path A has no designer, a direct upload no token, a gone submitter no name", () => {
    expect(reviewSubtitle({ ...base, path: "A", designer: "Dewi" })).toBe("Submitted by Rina A. · Wed, 04 Mar 2026 · 10:12 · Path A");
    expect(reviewSubtitle({ ...base, path: null, designer: null })).toBe("Submitted by Rina A. · Wed, 04 Mar 2026 · 10:12");
    expect(reviewSubtitle({ ...base, path: "B", designer: null, submission: { ...base.submission, submitter: null } })).toBe("Submitted · Wed, 04 Mar 2026 · 10:12 · Path B");
  });
});

describe("publishing, meta and caption", () => {
  it("publishing lists the channels then the WIB time, or says no time was asked", () => {
    const channels = [{ accountId: "a", platform: "linkedin", displayName: "Acme" }, { accountId: "b", platform: "instagram", displayName: "Acme IG" }];
    expect(publishingLine({ channels, post: { id: "p", scheduledFor: "2026-03-07T01:00:00.000Z" } })).toBe("LinkedIn · Instagram · Sat, 07 Mar 2026 · 08:00 WIB");
    expect(publishingLine({ channels, post: { id: "p", scheduledFor: null } })).toBe("LinkedIn · Instagram · No time requested");
  });

  it("meta is built from the files sent: a PDF, images, else the targets", () => {
    const channels = [{ accountId: "a", platform: "linkedin", displayName: "Acme" }];
    const pdf = [1, 2, 3, 4, 5].map((n) => target(n, { kind: "pdf_page", mediaUrl: "/u/x.pdf" }));
    expect(previewMeta({ channels, targets: pdf, artifacts: [{ platform: "linkedin", format: "pdf", slides: 5, width: 1, height: 1, files: ["/u/x.pdf"] }] })).toBe("LinkedIn · PDF · 5 pages");
    expect(previewMeta({ channels, targets: [target(1), target(2)], artifacts: [{ platform: "instagram", format: "png", slides: 2, width: 1, height: 1, files: [] }] })).toBe("Instagram · PNG · 2 images");
    expect(previewMeta({ channels, targets: [target(1), target(2, { kind: "video" })], artifacts: [] })).toBe("LinkedIn · 1 image, 1 video");
    expect(previewMeta({ channels, targets: [], artifacts: [] })).toBe("");
  });

  it("captions: Page n / N · file for a PDF, Slide n / N for several, nothing for one lone image", () => {
    const pdf = slidesOf([target(1, { kind: "pdf_page", mediaUrl: "/u/env%20carousel.pdf?x=1" })])[0];
    expect(slideCaption(pdf, 5)).toBe("Page 1 / 5 · env carousel.pdf");
    expect(slideCaption(slides(3)[1], 3)).toBe("Slide 2 / 3");
    expect(slideCaption(slides(1)[0], 1)).toBe("");
    expect(slideCaption(slidesOf([target(1, { kind: "video" })])[0], 1)).toBe("Video");
  });

  it("slides come in position order and carry the target id", () => {
    expect(slidesOf([target(2), target(1)]).map((s) => [s.position, s.targetId])).toEqual([[1, "t1"], [2, "t2"]]);
  });

  it("carries the Canvas slide id of a target, and null when the API sent none (an older answer or a plain file)", () => {
    expect(slidesOf([target(1, { slideId: "sl_a" }), target(2, { slideId: null }), target(3)]).map((s) => s.slideId)).toEqual(["sl_a", null, null]);
  });
});

describe("drafts and the limit", () => {
  it("counts Unicode code points, so 2,000 emoji pass and 2,001 do not", () => {
    expect(COMMENT_MAX).toBe(2000);
    expect(countCodePoints("😀".repeat(2000))).toBe(2000);
    expect("😀".repeat(2000).length).toBe(4000);
    expect(draftProblem("😀".repeat(2000))).toBeNull();
    expect(draftProblem("😀".repeat(2001))).toMatch(/2,000/);
  });

  it("trims before counting: padding does not count", () => {
    expect(draftProblem(`  ${"a".repeat(2000)}  `)).toBeNull();
    expect(draftProblem("a".repeat(2001))).not.toBeNull();
  });

  it("sends every non-empty trimmed slide comment in target order, by target id, and ignores blank ones", () => {
    expect(commentPayload(slides(3), { t3: " Three ", t1: "One", t2: "   " })).toEqual([
      { targetId: "t1", body: "One" },
      { targetId: "t3", body: "Three" },
    ]);
    expect(commentPayload(slides(2), { gone: "x" })).toEqual([]);
  });

  it("suggestions are only the fields whose trimmed value differs from the actual content; a restored field is left out", () => {
    expect(changedSuggestions(content, {})).toEqual({});
    expect(changedSuggestions(content, { title: "  Original title ", text: "New caption " })).toEqual({ text: "New caption" });
    expect(changedSuggestions(content, { title: "Better", text: "Original caption" })).toEqual({ title: "Better" });
    expect(changedSuggestions({}, { title: "   " })).toEqual({});
    expect(changedSuggestions(content, { title: "" })).toEqual({ title: "" }); // cleared: a change, refused by rejectProblem
  });

  it("any feedback on any slide counts as a draft: a category, a comment (even with Design off), the general note, a changed suggestion", () => {
    expect(hasReviewDraft(NO_FEEDBACK, content)).toBe(false);
    expect(hasReviewDraft({ ...NO_FEEDBACK, drafts: { t1: "  " }, general: "  ", edits: { title: " Original title", text: "Original caption" } }, content)).toBe(false);
    expect(hasReviewDraft({ ...NO_FEEDBACK, categories: ["design"] }, content)).toBe(true);
    expect(hasReviewDraft({ ...NO_FEEDBACK, drafts: { t2: "x" } }, content)).toBe(true);
    expect(hasReviewDraft({ ...NO_FEEDBACK, general: "x" }, content)).toBe(true);
    expect(hasReviewDraft({ ...NO_FEEDBACK, edits: { text: "other" } }, content)).toBe(true);
  });

  it("the body carries categories in canonical order, the trimmed general note, only changed suggestions and every comment", () => {
    const body = rejectBody("s1", slides(3), content, { categories: ["design", "text_data"], drafts: { t3: " Three ", t1: "One", t2: " " }, general: " Overall ", edits: { title: "Original title", text: " New " } });
    expect(body).toEqual({
      submissionId: "s1",
      revisionCategories: ["text_data", "design"],
      generalNote: "Overall",
      textSuggestions: { text: "New" },
      comments: [{ targetId: "t1", body: "One" }, { targetId: "t3", body: "Three" }],
    });
    expect(rejectBody("s1", slides(1), content, { ...NO_FEEDBACK, categories: ["text_data"], general: "Only a note" })).toEqual({ submissionId: "s1", revisionCategories: ["text_data"], generalNote: "Only a note" });
  });

  it("Reject needs a category, then what each category asks for", () => {
    const s = slides(3);
    const problem = (f: Partial<ReviewFeedback>) => rejectProblem(s, content, { ...NO_FEEDBACK, ...f });
    expect(problem({})).toEqual({ field: "categories", message: CATEGORY_REQUIRED_TEXT, targetId: null });
    expect(problem({ general: "note" })?.field).toBe("categories"); // text with no category
    expect(problem({ categories: ["text_data"] })).toEqual({ field: "title", message: TEXT_DATA_REQUIRED_TEXT, targetId: null });
    expect(problem({ categories: ["text_data"], general: "note" })).toBeNull();
    expect(problem({ categories: ["text_data"], edits: { text: "New" } })).toBeNull();
    expect(problem({ categories: ["text_data"], edits: { text: "Original caption " } })?.message).toBe(TEXT_DATA_REQUIRED_TEXT); // restored = no change
    expect(problem({ categories: ["design"] })).toEqual({ field: "comment", message: COMMENT_REQUIRED_TEXT, targetId: null });
    expect(problem({ categories: ["design"], drafts: { t2: "  " } })?.message).toBe(COMMENT_REQUIRED_TEXT);
    expect(problem({ categories: ["design"], drafts: { t2: "ok" } })).toBeNull();
    expect(problem({ categories: ["text_data", "design"], general: "note" })?.message).toBe(COMMENT_REQUIRED_TEXT); // both are needed
    expect(problem({ categories: ["text_data", "design"], drafts: { t2: "ok" } })?.message).toBe(TEXT_DATA_REQUIRED_TEXT);
    expect(problem({ categories: ["text_data", "design"], drafts: { t2: "ok" }, edits: { title: "Better" } })).toBeNull();
  });

  it("feedback of a category that is off is refused, not dropped", () => {
    const s = slides(2);
    expect(rejectProblem(s, content, { ...NO_FEEDBACK, categories: ["design"], drafts: { t1: "ok" }, edits: { title: "Better" } })).toEqual({ field: "categories", message: TEXT_OFF_TEXT, targetId: null });
    expect(rejectProblem(s, content, { ...NO_FEEDBACK, categories: ["text_data"], general: "n", drafts: { t1: "ok" } })).toEqual({ field: "categories", message: DESIGN_OFF_TEXT, targetId: null });
  });

  it("limits: 2,000 code points for the note and each comment (emoji count as one, padding as none), 200 for a title, no empty suggestion", () => {
    const s = slides(2);
    const both = { ...NO_FEEDBACK, categories: ["text_data", "design"] as ReviewCategory[] };
    expect(rejectProblem(s, content, { ...both, general: "😀".repeat(2000), drafts: { t1: "😀".repeat(2000) } })).toBeNull();
    expect(rejectProblem(s, content, { ...both, general: `  ${"a".repeat(2000)}  `, drafts: { t1: "ok" } })).toBeNull();
    expect(rejectProblem(s, content, { ...both, general: "😀".repeat(2001), drafts: { t1: "ok" } })).toMatchObject({ field: "general" });
    expect(rejectProblem(s, content, { ...both, general: "n", drafts: { t1: "ok", t2: "😀".repeat(2001) } })).toMatchObject({ field: "comment", targetId: "t2" });
    expect(rejectProblem(s, content, { ...both, drafts: { t1: "ok" }, edits: { title: "a".repeat(201) } })).toMatchObject({ field: "title" });
    expect(rejectProblem(s, content, { ...both, drafts: { t1: "ok" }, edits: { title: "a".repeat(200) } })).toBeNull();
    expect(rejectProblem(s, content, { ...both, drafts: { t1: "ok" }, edits: { text: "  " } })).toEqual({ field: "text", message: suggestionEmptyText("caption"), targetId: null });
  });

  it("legacy submissions (no slides) need only the note, never a category", () => {
    expect(rejectProblem([], content, { ...NO_FEEDBACK, drafts: { [NOTE_DRAFT]: "Fix" } })).toBeNull();
    expect(rejectProblem([], content, NO_FEEDBACK)).toEqual({ field: "comment", message: NOTE_REQUIRED_TEXT, targetId: null });
    expect(rejectProblem([], content, { ...NO_FEEDBACK, drafts: { [NOTE_DRAFT]: "a".repeat(2001) } })).toMatchObject({ field: "comment", targetId: null });
  });

  it("legacy note: the trimmed note draft", () => {
    expect(legacyNote({ [NOTE_DRAFT]: "  Fix  " })).toBe("Fix");
    expect(legacyNote({})).toBe("");
  });
});

describe("navigation", () => {
  it("links /review?job=<id>", () => {
    expect(reviewHref("a/b")).toBe("/review?job=a%2Fb");
  });

  it("returns to the page that opened the review of this post, then forgets it", () => {
    window.history.pushState({}, "", "/jobs?filter=review&open=p1");
    rememberReviewOpener("p1");
    expect(takeReviewReturn("p1")).toBe("/jobs?filter=review"); // the drawer's ?open is dropped
    expect(window.sessionStorage.getItem(REVIEW_OPENER_KEY)).toBeNull();
    expect(takeReviewReturn("p1")).toBe(REVIEW_FALLBACK);
  });

  it("falls back to /tasks with no opener, another post's opener, or an unsafe path", () => {
    expect(takeReviewReturn("p1")).toBe("/tasks");
    window.history.pushState({}, "", "/dashboard");
    rememberReviewOpener("p2");
    expect(takeReviewReturn("p1")).toBe("/tasks");
    window.sessionStorage.setItem(REVIEW_OPENER_KEY, JSON.stringify({ jobId: "p1", path: "//evil.example" }));
    expect(takeReviewReturn("p1")).toBe("/tasks");
    window.sessionStorage.setItem(REVIEW_OPENER_KEY, JSON.stringify({ jobId: "p1", path: "/review?job=p1" }));
    expect(takeReviewReturn("p1")).toBe("/tasks");
    window.sessionStorage.setItem(REVIEW_OPENER_KEY, "not json");
    expect(takeReviewReturn("p1")).toBe("/tasks");
  });
});
