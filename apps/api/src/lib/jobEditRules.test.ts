import { describe, expect, it } from "vitest";
import { CANVAS_KEYS, CLEARED_REVIEW, canEditJob, changedSince, hasStaleReview, sameContent, shouldResetReview, withoutCanvasKeys } from "./jobEditRules.js";

describe("sameContent (what counts as a content change)", () => {
  it("ignores empty values the edit form always sends", () => {
    expect(sameContent('{"text":"a","title":"t"}', '{"text":"a","title":"t","perAccount":{},"mediaUrls":[]}')).toBe(true);
  });

  it("ignores key order", () => {
    expect(sameContent('{"a":1,"b":2}', '{"b":2,"a":1}')).toBe(true);
  });

  it("detects a changed title or caption", () => {
    expect(sameContent('{"title":"a"}', '{"title":"b"}')).toBe(false);
    expect(sameContent('{"text":"a"}', '{"text":"a!"}')).toBe(false);
  });

  it("detects added media", () => {
    expect(sameContent('{"mediaUrls":[]}', '{"mediaUrls":["/a.png"]}')).toBe(false);
  });
});

const job = (patch: Partial<{ status: string; approvalStatus: string | null }> = {}) => ({
  status: "draft",
  approvalStatus: null as string | null,
  ...patch,
});

describe("canEditJob: Marketing (member) changing the post date or content", () => {
  it.each([
    ["plain draft", job()],
    ["draft sent back for changes", job({ approvalStatus: "rejected" })],
  ])("is allowed on a %s, whoever made it: a plan is imported by one person and kept by the team", (_name, j) => {
    expect(canEditJob("member", j, true)).toEqual({ ok: true });
  });

  it("is locked while it is in review: the admin decides on what was sent", () => {
    expect(canEditJob("member", job({ approvalStatus: "pending" }), true)).toEqual({
      ok: false,
      status: 403,
      error: "This post is in review. It is read-only until the admin approves it or sends it back.",
      code: "IN_REVIEW",
    });
  });

  it("is locked once approved (Scheduled)", () => {
    const r = canEditJob("member", job({ status: "pending", approvalStatus: "approved" }), true);
    expect(r).toMatchObject({ ok: false, status: 403 });
  });

  it("is locked on published / failed posts", () => {
    expect(canEditJob("member", job({ status: "done" }), true)).toMatchObject({ ok: false, status: 409 });
    expect(canEditJob("member", job({ status: "failed" }), true)).toMatchObject({ ok: false, status: 409 });
  });

  it("is not about who made the draft: the same answer for the uploader and for a colleague", () => {
    // the rule takes no user at all, so a draft cannot be one person's and closed to the others
    expect(canEditJob.length).toBe(3); // role, post, approvalRequired: no user
    for (const j of [job(), job({ approvalStatus: "rejected" })]) {
      expect(canEditJob("member", j, true)).toEqual({ ok: true });
    }
  });

  it("still locks an approved post for Marketing, whoever made it", () => {
    expect(canEditJob("member", job({ status: "pending", approvalStatus: "approved" }), true)).toMatchObject({ ok: false, status: 403 });
    expect(canEditJob("member", job({ status: "pending" }), true)).toMatchObject({ ok: false, status: 403 });
  });
});

describe("canEditJob: a quarter that is over", () => {
  const past = { scheduledFor: new Date("2020-03-07T01:00:00Z") };

  it("locks a draft dated in a past quarter for Marketing, and for an admin with approval off: 409 PAST_QUARTER", () => {
    expect(canEditJob("member", { ...job(), ...past }, true)).toMatchObject({ ok: false, status: 409, code: "PAST_QUARTER" });
    expect(canEditJob("admin", { ...job(), ...past }, false)).toMatchObject({ ok: false, status: 409, code: "PAST_QUARTER" });
    expect(canEditJob("member", { ...job({ approvalStatus: "rejected" }), ...past }, true)).toMatchObject({ code: "PAST_QUARTER" });
  });

  it("does not lock a post with no date, the epoch, or a date in the future", () => {
    expect(canEditJob("member", { ...job(), scheduledFor: null }, true)).toEqual({ ok: true });
    expect(canEditJob("member", { ...job(), scheduledFor: new Date(0) }, true)).toEqual({ ok: true });
    expect(canEditJob("member", { ...job(), scheduledFor: new Date("2099-03-07T01:00:00Z") }, true)).toEqual({ ok: true });
  });

  it("a role that cannot edit is still 403, not told about the quarter", () => {
    expect(canEditJob("designer", { ...job(), ...past }, true)).toMatchObject({ status: 403 });
  });
});

describe("canEditJob: other roles", () => {
  it("lets admin and owner edit an approved post, even someone else's", () => {
    const approved = job({ status: "pending", approvalStatus: "approved" });
    expect(canEditJob("admin", approved, false)).toEqual({ ok: true });
    expect(canEditJob("owner", approved, false)).toEqual({ ok: true });
  });

  it("lets an admin edit a draft that is in review (only the snapshot the admin sees is locked to Marketing)", () => {
    expect(canEditJob("admin", job({ approvalStatus: "pending" }), false)).toEqual({ ok: true });
  });

  it("with approval on, the approvers only review: owner and admin cannot edit any post", () => {
    for (const role of ["admin", "owner"]) {
      for (const j of [job(), job({ approvalStatus: "pending" }), job({ approvalStatus: "rejected" }), job({ status: "pending", approvalStatus: "approved" })]) {
        expect(canEditJob(role, j, true)).toMatchObject({ ok: false, status: 403, code: "FORBIDDEN" });
      }
    }
  });

  it("with approval on, Marketing still edits as before", () => {
    expect(canEditJob("member", job(), true)).toEqual({ ok: true });
  });

  it("denies the design team and unknown roles", () => {
    expect(canEditJob("designer", job({ approvalStatus: "pending" }), true)).toMatchObject({ ok: false, status: 403 });
    expect(canEditJob(null, job(), true)).toMatchObject({ ok: false, status: 403 });
  });
});

describe("shouldResetReview", () => {
  const inReview = job({ approvalStatus: "pending" });
  const rejected = job({ approvalStatus: "rejected" });

  it("does not reset for a date-only change", () => {
    expect(shouldResetReview("member", inReview, false)).toBe(false);
    expect(shouldResetReview("member", rejected, false)).toBe(false);
  });

  it("resets an in-review or rejected draft when content changes", () => {
    expect(shouldResetReview("member", inReview, true)).toBe(true);
    expect(shouldResetReview("member", rejected, true)).toBe(true);
  });

  it("never resets a plain draft", () => {
    expect(shouldResetReview("member", job(), true)).toBe(false);
  });

  it("resets whoever edits: a decision or an approved snapshot never outlives the content it was about", () => {
    expect(shouldResetReview("admin", inReview, true)).toBe(true);
    expect(shouldResetReview("owner", job({ status: "pending", approvalStatus: "approved" }), true)).toBe(true);
    expect(shouldResetReview("owner", { ...job(), approvedSubmissionId: "sub-1" }, true)).toBe(true);
    expect(shouldResetReview("owner", { ...job(), approvedSubmissionId: "sub-1" }, false)).toBe(false);
  });

  it("hasStaleReview is a decision or a reference, nothing else", () => {
    expect(hasStaleReview({ approvalStatus: null, approvedSubmissionId: null })).toBe(false);
    expect(hasStaleReview({})).toBe(false);
    expect(hasStaleReview({ approvalStatus: "rejected" })).toBe(true);
    expect(hasStaleReview({ approvedSubmissionId: "s" })).toBe(true);
    expect(hasStaleReview({ publishingSubmissionId: "s" })).toBe(true);
    expect(hasStaleReview({ approvalStatus: null, approvedSubmissionId: null, publishingSubmissionId: null })).toBe(false);
  });

  it("an edit that resets the review also drops a publish_ready pointer", () => {
    expect(shouldResetReview("owner", { ...job(), publishingSubmissionId: "sub-1" }, true)).toBe(true);
    expect(CLEARED_REVIEW).toMatchObject({ approvedSubmissionId: null, publishingSubmissionId: null, approvalStatus: null });
  });
});

describe("sameContent: the keys it is told to ignore", () => {
  const studio = '{"text":"a","canvasInstanceId":"ci","canvasTemplateId":"ct"}';

  it("the Studio link is not a change, so opening the Studio never sends a post back out of review", () => {
    expect(sameContent('{"text":"a"}', studio, CANVAS_KEYS)).toBe(true);
    expect(sameContent(studio, '{"text":"a","canvasInstanceId":"other","canvasTemplateId":"ct"}', CANVAS_KEYS)).toBe(true);
  });

  it("without the list the same difference counts, and a real change still counts with it", () => {
    expect(sameContent('{"text":"a"}', studio)).toBe(false);
    expect(sameContent('{"text":"a"}', studio.replace('"a"', '"b"'), CANVAS_KEYS)).toBe(false);
  });

  it("content that is not an object is compared as it is", () => {
    expect(sameContent("[1]", "[1]", CANVAS_KEYS)).toBe(true);
    expect(sameContent("not json", "not json", CANVAS_KEYS)).toBe(true);
    expect(sameContent("not json", "other", CANVAS_KEYS)).toBe(false);
  });
});

describe("withoutCanvasKeys: what a copy of a post keeps", () => {
  it("drops the Studio link and keeps everything else", () => {
    expect(JSON.parse(withoutCanvasKeys('{"text":"a","youtubeTags":["x"],"canvasInstanceId":"ci","canvasTemplateId":"ct"}'))).toEqual({ text: "a", youtubeTags: ["x"] });
  });

  it("a post that has no link is returned as the very same string (not re-formatted)", () => {
    const raw = '{ "text": "a" }';
    expect(withoutCanvasKeys(raw)).toBe(raw);
  });

  it("content that is not an object is returned as it is", () => {
    expect(withoutCanvasKeys("not json")).toBe("not json");
    expect(withoutCanvasKeys("[1]")).toBe("[1]");
  });
});

describe("changedSince (a rejected draft's proof of correction against the snapshot sent back)", () => {
  const snap = (p: Record<string, unknown> = {}) => ({ status: "changes_requested", content: { title: "T", text: "A" }, commentText: null as string | null, targets: [{ accountId: "a1" }], ...p });
  const job = (p: Record<string, unknown> = {}) => ({ content: '{"text":"A","title":"T","perAccount":{}}', commentText: null as string | null, targets: [{ accountId: "a1" }], ...p });

  it("is false when nothing differs (empty values, key order and the Canvas link do not count)", () => {
    expect(changedSince(snap(), job())).toBe(false);
    expect(changedSince(snap({ content: { title: "T", text: "A", canvasInstanceId: "x" } }), job({ commentText: "" }))).toBe(false);
  });

  it("is true for a different content, first comment or set of accounts", () => {
    expect(changedSince(snap(), job({ content: '{"title":"T","text":"B"}' }))).toBe(true);
    expect(changedSince(snap(), job({ commentText: "New" }))).toBe(true);
    expect(changedSince(snap(), job({ targets: [{ accountId: "a2" }] }))).toBe(true);
    expect(changedSince(snap(), job({ targets: [{ accountId: "a1" }, { accountId: "a2" }] }))).toBe(true);
    expect(changedSince(snap({ targets: null }), job())).toBe(true);
  });

  it("proves nothing without a sent-back snapshot with readable content", () => {
    for (const s of [null, undefined, snap({ status: "pending" }), snap({ status: "superseded" }), snap({ content: null }), snap({ content: "x" }), snap({ content: [1] })]) {
      expect(changedSince(s, job({ content: '{"text":"changed"}' }))).toBe(false);
    }
  });
});