import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewPage } from "./review";

const h = vi.hoisted(() => ({ fetchJob: vi.fn(), fetchReview: vi.fn() }));
vi.mock("./jobActions", async (orig) => ({ ...(await orig<typeof import("./jobActions")>()), fetchJob: h.fetchJob }));
vi.mock("./review", async (orig) => ({ ...(await orig<typeof import("./review")>()), fetchSubmissionReview: h.fetchReview }));

import { isGeneratedLegacyRollup, isStructuredRejection, loadRevision, pathBadge, pathName, revisionGeneralNote } from "./revision";

const job = { reviewNote: "Post note", reviewedBy: { name: "Dirga Pratama" } } as Parameters<typeof revisionGeneralNote>[0];
const none = { comments: 0, suggestions: 0, categories: 0 };
const some = { comments: 1, suggestions: 0, categories: 1 };

const review = (patch: Partial<ReviewPage["submission"]> = {}) =>
  ({ submission: { id: "s1", note: null, revisionCategories: [], generalNote: null, textSuggestions: null, ...patch } }) as unknown as ReviewPage;

describe("the General Note of a rejection", () => {
  it("a structured rejection shows its own trimmed general note", () => {
    const r = review({ revisionCategories: ["design"], generalNote: "  Overall  ", note: "Slide 1: roll-up" });
    expect(revisionGeneralNote(job, r, some)).toEqual({ body: "Overall", authorName: "Dirga Pratama" });
  });

  it("a structured rejection with no general note shows none: the legacy note and the post's note only mirror the Design comments", () => {
    const r = review({ revisionCategories: ["design"], generalNote: null, note: "Slide 1: Fix the logo" });
    expect(revisionGeneralNote(job, r, some)).toBeNull();
    expect(revisionGeneralNote(job, review({ revisionCategories: ["design"], generalNote: "   ", note: "x" }), none)).toBeNull(); // not even when nothing else is left
    expect(revisionGeneralNote(job, review({ revisionCategories: ["text_data"], note: "Text / Data suggestions: title" }), none)).toBeNull();
  });

  it("a general note or suggestions alone mark it structured, even without categories; empty categories do not", () => {
    expect(isStructuredRejection(review({ generalNote: "Hi" }))).toBe(true);
    expect(isStructuredRejection(review({ textSuggestions: { title: "T" } }))).toBe(true);
    expect(isStructuredRejection(review({ revisionCategories: ["design"] }))).toBe(true);
    expect(isStructuredRejection(review())).toBe(false);
    expect(isStructuredRejection(null)).toBe(false);
    expect(revisionGeneralNote(job, review({ textSuggestions: { title: "T" }, note: "roll-up" }), none)).toBeNull();
  });

  it("an older rejection (no categories) keeps its fallback: the submission's note", () => {
    expect(revisionGeneralNote(job, review({ revisionCategories: [], note: " Fix the hook " }), some)).toEqual({ body: "Fix the hook", authorName: "Dirga Pratama" });
    expect(revisionGeneralNote(job, review({ revisionCategories: undefined, note: "Fix" }), some)?.body).toBe("Fix");
  });

  it("an older rejection with no note falls back to the post's note only when nothing else was written", () => {
    expect(revisionGeneralNote(job, review(), none)?.body).toBe("Post note");
    expect(revisionGeneralNote(job, review(), some)).toBeNull();
  });

  it("no submission at all: the post's note, or nothing", () => {
    expect(revisionGeneralNote(job, null, none)).toEqual({ body: "Post note", authorName: "Dirga Pratama" });
    expect(revisionGeneralNote({ reviewNote: null, reviewedBy: null }, null, none)).toBeNull();
    expect(revisionGeneralNote({ reviewNote: "x", reviewedBy: null }, null, none)?.authorName).toBe("Admin");
  });
});

// A legacy rejection (no categories, general note or suggestions) with comments: what the server wrote as `note`, in every format it used.
const comment = (id: string, position: number, body: string, categories?: string[]) => ({ id, targetId: `t${position}`, position, body, authorName: "A", createdAt: `2026-03-0${position}`, ...(categories ? { categories } : {}) });
const legacy = (note: string | null, comments: ReturnType<typeof comment>[], targets = comments.length) =>
  ({ submission: { id: "s1", note, revisionCategories: [], generalNote: null, textSuggestions: null }, comments, targets: Array.from({ length: targets }, (_, i) => ({ id: `t${i + 1}`, position: i + 1 })) }) as unknown as ReviewPage;
const noteOf = (r: ReviewPage) => revisionGeneralNote(job, r, { comments: r.comments.length, suggestions: 0, categories: 0 });

describe("a generated roll-up in a legacy rejection is not a General Note", () => {
  const two = [comment("c2", 3, "Fix the chart"), comment("c1", 1, "Align the logo")]; // slide order, not array order

  it("the current multi-slide format: Slide N [Design]: body, one line per comment in slide order", () => {
    const r = legacy("Slide 1 [Design]: Align the logo\nSlide 3 [Design]: Fix the chart", two, 3);
    expect(isGeneratedLegacyRollup(r)).toBe(true);
    expect(noteOf(r)).toBeNull(); // and the post's "Post note" is not a fallback
  });

  it("the current single-target format: [Design] body", () => {
    expect(noteOf(legacy("[Design] Wrong photo", [comment("c1", 1, "Wrong photo")], 1))).toBeNull();
  });

  it("the oldest formats: Slide N: body, and the bare body for one target", () => {
    expect(noteOf(legacy("Slide 1: Align the logo\nSlide 3: Fix the chart", two, 3))).toBeNull();
    expect(noteOf(legacy("Wrong photo", [comment("c1", 1, "Wrong photo")], 1))).toBeNull();
    expect(noteOf(legacy("  Wrong photo \n", [comment("c1", 1, "Wrong photo")], 1))).toBeNull(); // trimmed
  });

  it("the middle format with each comment's own category labels, in canonical order", () => {
    const cs = [comment("c1", 1, "Title typo", ["design", "text_data"]), comment("c2", 2, "Logo", ["design"])];
    expect(noteOf(legacy("Slide 1 [Text / data, Design]: Title typo\nSlide 2 [Design]: Logo", cs, 2))).toBeNull();
    expect(noteOf(legacy("Slide 1 [Text / Data, Design]: Title typo\nSlide 2 [Design]: Logo", cs, 2))).toBeNull();
    expect(noteOf(legacy("[Text / data] Title typo", [comment("c1", 1, "Title typo", ["text_data"])], 1))).toBeNull();
  });

  it("an explicit note that is not exactly a roll-up is shown, as is one that only looks like it", () => {
    expect(noteOf(legacy("Please redo the cover", two, 3))?.body).toBe("Please redo the cover");
    expect(noteOf(legacy("Slide 1 [Design]: Align the logo", two, 3))?.body).toBe("Slide 1 [Design]: Align the logo"); // a comment is missing
    expect(noteOf(legacy("Slide 1 [Design]: Align the logo\nSlide 3 [Design]: Fix the chart\nAlso the font", two, 3))?.body).toContain("Also the font");
    expect(noteOf(legacy("Slide 2 [Design]: Align the logo\nSlide 3 [Design]: Fix the chart", two, 3))?.body).toContain("Slide 2");
    expect(noteOf(legacy("[Design] Wrong photo", [comment("c1", 1, "Wrong photo")], 2))?.body).toBe("[Design] Wrong photo"); // two targets: not the single format
  });

  it("only a legacy rejection with comments and a note is ever checked", () => {
    expect(isGeneratedLegacyRollup(null)).toBe(false);
    expect(isGeneratedLegacyRollup(legacy("[Design] x", [], 1))).toBe(false);
    expect(isGeneratedLegacyRollup(legacy(null, [comment("c1", 1, "x")], 1))).toBe(false);
    expect(isGeneratedLegacyRollup(legacy("  ", [comment("c1", 1, "x")], 1))).toBe(false);
    const structured = legacy("[Design] x", [comment("c1", 1, "x")], 1);
    structured.submission.revisionCategories = ["design"];
    expect(isGeneratedLegacyRollup(structured)).toBe(false);
  });

  it("structured: generalNote null hides the roll-up, a general note is shown; the post's note is never a fallback", () => {
    const base = legacy("Slide 1 [Design]: Align the logo\nSlide 3 [Design]: Fix the chart", two, 3);
    base.submission.revisionCategories = ["design"];
    expect(noteOf(base)).toBeNull();
    base.submission.generalNote = " Overall ";
    expect(noteOf(base)?.body).toBe("Overall");
  });

  it("no submission or no comments: the post's note is still the fallback", () => {
    expect(revisionGeneralNote(job, null, none)?.body).toBe("Post note");
    expect(noteOf(legacy(null, [], 0))?.body).toBe("Post note");
  });
});

describe("the origin label of Path A", () => {
  const J = { id: "p1", approvalStatus: "rejected", content: "{}", designRequest: null, submissions: [{ id: "s1", status: "changes_requested" }] };
  const load = async (job: Record<string, unknown>, path: "A" | "B" | null = null) => {
    h.fetchJob.mockResolvedValue({ ...J, ...job });
    h.fetchReview.mockResolvedValue({ submission: { id: "s1" }, comments: [], targets: [], path, designer: null });
    return loadRevision("p1");
  };
  beforeEach(() => {
    h.fetchJob.mockReset();
    h.fetchReview.mockReset();
  });

  it("a direct upload is Path A (Direct Upload), not Studio", async () => {
    for (const path of [null, "A"] as const) {
      const d = await load({ designSource: "direct_upload" }, path);
      expect([d.path, d.directUpload]).toEqual(["A", true]);
      expect(pathName(d.path, d.directUpload)).toBe("Path A (Direct Upload)");
      expect(pathBadge("A", d.directUpload)).toBe("Path A \u00b7 Direct Upload");
    }
  });

  it("a Canvas design stays Path A (Studio); a designer's request stays Path B (Designer)", async () => {
    const canvas = await load({ content: JSON.stringify({ canvasInstanceId: "inst1" }), designSource: "direct_upload" }, "A");
    expect([canvas.directUpload, pathName(canvas.path, canvas.directUpload), pathBadge("A", canvas.directUpload)]).toEqual([false, "Path A (Studio)", "Path A \u00b7 Studio"]);
    const b = await load({ designRequest: { id: "r", status: "done" }, designSource: "direct_upload" }, "B");
    expect([b.directUpload, pathName(b.path, b.directUpload), pathBadge("B", b.directUpload)]).toEqual([false, "Path B (Designer)", "Path B \u00b7 Designer"]);
    const other = await load({ designSource: "canvas" }, "A");
    expect(other.directUpload).toBe(false);
  });
});
