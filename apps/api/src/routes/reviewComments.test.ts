// Review comments, Phase 2A (docs/comments/02 Â§7-Â§8): the atomic Reject with per-slide comments and the review page's two reads. A fake
// database (lib/fakeReviewDb.ts) really rolls a transaction back, so "nothing changed" is checked on the rows, not on the calls.
import { fakeActivity } from "../lib/fakeActivity.js";
import { fakeReview } from "../lib/fakeReviewDb.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "admin" as string | null,
  viewer: "dian",
  approvalRequired: true,
  notified: [] as Array<Record<string, unknown>>,
  notifyFails: false,
  scheduled: [] as unknown[],
}));

vi.mock("../lib/prisma.js", async () => {
  const { fakeReview: db } = await import("../lib/fakeReviewDb.js");
  const { fakeActivity: activity } = await import("../lib/fakeActivity.js");
  return {
    prisma: {
      ...db.tables(),
      postActivity: activity.table,
      notification: {
        createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => {
          if (h.notifyFails) throw new Error("notification table is down");
          h.notified.push(...data);
        },
      },
      $transaction: (fn: (tx: unknown) => Promise<unknown>) => db.transaction(fn),
    },
  };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: h.viewer }),
    getWorkspaceId: () => "ws-1",
    getWorkspaceRole: async () => h.role,
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approvalRequired }),
    requireManageRole: async () => (real.isManageRole(h.role) ? null : { error: real.MANAGE_FORBIDDEN_MSG, code: "FORBIDDEN" }),
  };
});
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn(async (...a: unknown[]) => void h.scheduled.push(a)), postJobQueue: { remove: vi.fn(async () => {}) } }));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => null }));
vi.mock("../lib/templates.js", () => ({ withoutTemplateMedia: async (urls: string[]) => urls }));
vi.mock("../lib/auth/index.js", () => ({ authProvider: {} }));
vi.mock("../adapters/index.js", () => ({ adapters: [] }));

import { jobRoutes } from "./jobs.js";
import { reviewPageRoutes } from "./reviewPage.js";
import { toNotificationView } from "../lib/notifications.js";
import { rejectWithComments } from "../lib/reviewReject.js";

const storage = { upload: vi.fn(), delete: vi.fn(async () => {}), list: vi.fn(), isLocal: () => true };

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(jobRoutes, { storage } as never);
  await app.register(reviewPageRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

const FUTURE = new Date(Date.now() + 5 * 86_400_000);
const AT = new Date("2030-03-04T03:12:00Z");

const post = (patch: Record<string, unknown> = {}) => ({
  id: "p1", workspaceId: "ws-1", status: "draft", approvalStatus: "pending", scheduledFor: FUTURE, userId: "marketing-1", submittedById: "rina",
  content: JSON.stringify({ title: "Carousel", text: "Caption", category: "Blog Post", format: "carousel" }),
  designSource: "direct_upload", requiresApprovedSubmission: false, designRequest: null, approvedSubmissionId: null, publishingSubmissionId: null,
  targets: [{ id: "pt-1", accountId: "acc-1", account: { platform: "instagram" } }],
  ...patch,
});
const sub = (patch: Record<string, unknown> = {}) => ({
  id: "s2", workspaceId: "ws-1", postJobId: "p1", number: 1, status: "pending", content: { title: "Carousel", mediaUrls: ["/uploads/a.png", "/uploads/b.png", "/uploads/c.png"] },
  commentText: null, targets: [{ accountId: "acc-1", platform: "instagram", displayName: "Acc" }], canvasInstanceId: null, instanceVersion: null, artifacts: [],
  note: null, submittedByUserId: "rina", submittedAt: AT, ...patch,
});
const target = (id: string, position: number, patch: Record<string, unknown> = {}) => ({
  id, workspaceId: "ws-1", postJobId: "p1", submissionId: "s2", position, sourceKey: `canvas-slide-${position}`, kind: "image", mediaUrl: `/uploads/${position}.png`, posterUrl: null, width: 1080, height: 1350, ...patch,
});
/** A pending post "p1" with pending submission "s2" and `n` targets t1..tn. */
function seed(n = 3, postPatch: Record<string, unknown> = {}) {
  fakeReview.posts.push(post(postPatch));
  fakeReview.subs.push(sub());
  for (let i = 1; i <= n; i++) fakeReview.targets.push(target(`t${i}`, i));
  fakeReview.users.push({ id: "rina", name: "Rina A." }, { id: "dian", name: "Dian P." }, { id: "budi", name: "Budi" });
}

beforeEach(() => {
  fakeReview.reset();
  fakeActivity.reset();
  h.role = "admin";
  h.viewer = "dian";
  h.approvalRequired = true;
  h.notified = [];
  h.notifyFails = false;
  h.scheduled = [];
});


const reject = (body: object, id = "p1") => app.inject({ method: "POST", url: `/jobs/${id}/reject`, payload: body });
type C = { targetId: string; body: string; anchorX?: number | null; anchorY?: number | null };
/** The new reject body for the pending submission "s2". */
const send = (body: object) => reject({ submissionId: "s2", ...body });
const design = (comments: C[], extra: object = {}) => send({ revisionCategories: ["design"], comments, ...extra });
const textData = (extra: object = {}) => send({ revisionCategories: ["text_data"], ...extra });
const both = (extra: object = {}) => send({ revisionCategories: ["text_data", "design"], ...extra });
const code = (res: { statusCode: number; json: () => { code?: string } }) => [res.statusCode, res.json().code];
const sentBack = () => fakeReview.subs.find((s) => s.id === "s2")!;
const nothingChanged = () => {
  expect(sentBack()).toMatchObject({ status: "pending", note: null });
  expect(sentBack().revisionCategories ?? []).toEqual([]);
  expect(sentBack().generalNote ?? null).toBeNull();
  expect(sentBack().textSuggestions ?? null).toBeNull();
  expect(fakeReview.posts[0]).toMatchObject({ status: "draft", approvalStatus: "pending" });
  expect(fakeReview.posts[0].reviewNote).toBeUndefined();
  expect(fakeReview.comments).toEqual([]);
  expect(h.notified).toEqual([]);
  expect(fakeActivity.rows).toEqual([]);
};
const CATEGORY_REQUIRED = { error: "Choose what needs revision: Text / Data, Design, or both.", code: "CATEGORY_REQUIRED" };
const INVALID_CATEGORY = { error: "Choose Text / Data, Design, or both.", code: "INVALID_CATEGORY" };

describe("POST /jobs/:id/reject with structured feedback", () => {
  describe("Design", () => {
    it("saves every slide's comment (categories [design]), both legacy notes (the rollup in slide order), the category on the submission and both statuses", async () => {
      seed(3);
      const res = await design([{ targetId: "t3", body: "  Text is too small  " }, { targetId: "t1", body: "Logo is off" }]);
      expect(res.statusCode).toBe(200);
      const rollup = "Slide 1 [Design]: Logo is off\nSlide 3 [Design]: Text is too small";
      expect(sentBack()).toMatchObject({ status: "changes_requested", note: rollup, reviewedByUserId: "dian", revisionCategories: ["design"], generalNote: null });
      expect(sentBack().textSuggestions ?? null).toBeNull();
      expect(sentBack().reviewedAt).toBeInstanceOf(Date);
      expect(fakeReview.posts[0]).toMatchObject({ approvalStatus: "rejected", reviewNote: rollup, reviewedByUserId: "dian", approvedSubmissionId: null, publishingSubmissionId: null });
      expect(fakeReview.comments).toEqual([
        expect.objectContaining({ workspaceId: "ws-1", submissionId: "s2", targetId: "t1", authorId: "dian", body: "Logo is off", categories: ["design"] }),
        expect.objectContaining({ workspaceId: "ws-1", submissionId: "s2", targetId: "t3", authorId: "dian", body: "Text is too small", categories: ["design"] }),
      ]);
      expect(fakeReview.writes).toEqual(["post.update", "contentSubmission.updateMany", "reviewComment.createMany"]);
      expect(res.json()).toMatchObject({ id: "p1", approvalStatus: "rejected" });
    });

    it("feedback on only some slides is fine; a submission with ONE target has no 'Slide 1' prefix; blank comments are ignored", async () => {
      seed(3);
      expect((await design([{ targetId: "t1", body: "   \n\t " }, { targetId: "t2", body: " Crop it " }, { targetId: "t3", body: "" }])).statusCode).toBe(200);
      expect(fakeReview.comments.map((c) => [c.targetId, c.body])).toEqual([["t2", "Crop it"]]);
      expect(sentBack().note).toBe("Slide 2 [Design]: Crop it");

      fakeReview.reset();
      seed(1);
      expect((await design([{ targetId: "t1", body: "Wrong photo" }])).statusCode).toBe(200);
      expect(sentBack().note).toBe("[Design] Wrong photo");
      expect(fakeReview.posts[0].reviewNote).toBe("[Design] Wrong photo");
    });

    it("the same text on the same slide and spot (a comment sent and also saved as a draft) is stored once; a different spot or text is kept", async () => {
      seed(2);
      const res = await design([
        { targetId: "t1", body: "Logo is off", anchorX: 0.1, anchorY: 0.2 },
        { targetId: "t1", body: " Logo is off ", anchorX: 0.1, anchorY: 0.2 },
        { targetId: "t1", body: "Logo is off", anchorX: 0.5, anchorY: 0.2 },
        { targetId: "t2", body: "Logo is off" },
      ]);
      expect(res.statusCode).toBe(200);
      expect(fakeReview.comments.map((c) => [c.targetId, c.body, c.anchorX ?? null])).toEqual([["t1", "Logo is off", 0.1], ["t1", "Logo is off", 0.5], ["t2", "Logo is off", null]]);
    });

    it("a General Note next to the comments is what both legacy fields hold; the comments are still stored and still required", async () => {
      seed(3);
      expect((await design([{ targetId: "t1", body: "Logo" }], { generalNote: "  Please fix the logo and resend  " })).statusCode).toBe(200);
      expect(sentBack()).toMatchObject({ note: "Please fix the logo and resend", generalNote: "Please fix the logo and resend", revisionCategories: ["design"] });
      expect(fakeReview.posts[0].reviewNote).toBe("Please fix the logo and resend");
      expect(fakeReview.comments).toHaveLength(1);
      expect(h.notified[0].note).toBe("Please fix the logo and resend");
    });

    it.each([
      ["no comments key", {}],
      ["an empty list", { comments: [] }],
      ["only blank bodies", { comments: [{ targetId: "t1", body: "  " }, { targetId: "t2", body: "" }] }],
    ])("%s: 400 COMMENT_REQUIRED, and a General Note does not replace the slide feedback", async (_n, extra) => {
      seed(3);
      for (const note of [{}, { generalNote: "A note" }]) {
        const res = await send({ revisionCategories: ["design"], ...extra, ...note });
        expect([res.statusCode, res.json()]).toEqual([400, { error: "Write feedback for at least one slide to send this back.", code: "COMMENT_REQUIRED" }]);
      }
      nothingChanged();
      expect(fakeReview.writes).toEqual([]);
    });

    it("a submission with NO targets can only be sent back for Text / Data (or with the legacy { note })", async () => {
      seed(0);
      expect(code(await design([]))).toEqual([400, "COMMENT_REQUIRED"]);
      expect(code(await design([{ targetId: "t1", body: "ghost" }]))).toEqual([400, "INVALID_TARGET"]);
      nothingChanged();
      expect((await textData({ generalNote: "Fix the copy" })).statusCode).toBe(200);
      expect(fakeReview.comments).toEqual([]);
    });
  });

  describe("Text / Data", () => {
    it("a changed title and caption are stored on the submission; the legacy note is the deterministic summary; no comment row", async () => {
      seed(3);
      const res = await textData({ textSuggestions: { title: "  New title ", text: " New caption  " } });
      expect(res.statusCode).toBe(200);
      expect(sentBack()).toMatchObject({ status: "changes_requested", note: "Text / Data suggestions: Content title, Caption.", revisionCategories: ["text_data"], generalNote: null, textSuggestions: { title: "New title", text: "New caption" } });
      expect(fakeReview.posts[0]).toMatchObject({ approvalStatus: "rejected", reviewNote: "Text / Data suggestions: Content title, Caption." });
      expect(fakeReview.comments).toEqual([]);
      expect(fakeReview.writes).toEqual(["post.update", "contentSubmission.updateMany"]);
      // nothing in the post's content changed: the suggestion is feedback, not an edit
      expect(fakeReview.posts[0].content).toBe(post().content);
    });

    it("only fields that differ from the submitted snapshot are kept: an equal one (after trim) is stripped", async () => {
      seed(3);
      fakeReview.subs[0].content = { title: "Carousel", text: "Caption", mediaUrls: [] };
      expect((await textData({ textSuggestions: { title: " Carousel ", text: "Better caption" } })).statusCode).toBe(200);
      expect(sentBack().textSuggestions).toEqual({ text: "Better caption" });
      expect(sentBack().note).toBe("Text / Data suggestions: Caption.");
    });

    it("suggestions equal to the snapshot are no suggestion: with no General Note it is 400 TEXT_DATA_REQUIRED, with one only the note is stored", async () => {
      seed(3);
      fakeReview.subs[0].content = { title: "Carousel", text: "Caption", mediaUrls: [] };
      const same = { title: "Carousel", text: "Caption" };
      const refused = await textData({ textSuggestions: same });
      expect([refused.statusCode, refused.json()]).toEqual([400, { error: "Change the title or caption, or write a General Note.", code: "TEXT_DATA_REQUIRED" }]);
      for (const textSuggestions of [undefined, null, {}]) expect(code(await textData({ textSuggestions }))).toEqual([400, "TEXT_DATA_REQUIRED"]);
      nothingChanged();
      expect((await textData({ textSuggestions: same, generalNote: "Tone is off" })).statusCode).toBe(200);
      expect(sentBack()).toMatchObject({ note: "Tone is off", generalNote: "Tone is off" });
      expect(sentBack().textSuggestions ?? null).toBeNull();
    });

    it("a title suggestion against a snapshot with no title or caption compares with the empty text", async () => {
      seed(3);
      fakeReview.subs[0].content = { mediaUrls: [] };
      expect((await textData({ textSuggestions: { title: "", text: "Caption" } })).statusCode).toBe(200);
      expect(sentBack().textSuggestions).toEqual({ text: "Caption" });
    });

    it("a General Note alone is enough: it is both legacy notes and the only feedback field", async () => {
      seed(3);
      expect((await textData({ generalNote: "  The date is wrong  " })).statusCode).toBe(200);
      expect(sentBack()).toMatchObject({ note: "The date is wrong", generalNote: "The date is wrong", revisionCategories: ["text_data"] });
      expect(sentBack().textSuggestions ?? null).toBeNull();
      expect(fakeReview.posts[0].reviewNote).toBe("The date is wrong");
    });

    it("a suggested title over 200 characters is 400 INVALID_SUGGESTION; a caption has no limit of its own", async () => {
      seed(3);
      expect(code(await textData({ textSuggestions: { title: "t".repeat(201) } }))).toEqual([400, "INVALID_SUGGESTION"]);
      nothingChanged();
      expect((await textData({ textSuggestions: { title: "t".repeat(200), text: "c".repeat(5000) } })).statusCode).toBe(200);
    });

    it("a changed suggestion needs Text / Data to be selected (400 INVALID_SUGGESTION); an equal one next to Design is just ignored", async () => {
      seed(3);
      fakeReview.subs[0].content = { title: "Carousel", text: "Caption", mediaUrls: [] };
      expect(code(await design([{ targetId: "t1", body: "x" }], { textSuggestions: { title: "Another" } }))).toEqual([400, "INVALID_SUGGESTION"]);
      nothingChanged();
      expect((await design([{ targetId: "t1", body: "x" }], { textSuggestions: { title: "Carousel", text: "Caption" } })).statusCode).toBe(200);
      expect(sentBack().textSuggestions ?? null).toBeNull();
    });
  });

  describe("both categories", () => {
    it("needs the text condition AND at least one Design comment; the General Note is the legacy note and the comments are kept", async () => {
      seed(3);
      expect(code(await both({ generalNote: "Note only" }))).toEqual([400, "COMMENT_REQUIRED"]);
      expect(code(await both({ comments: [{ targetId: "t1", body: "x" }] }))).toEqual([400, "TEXT_DATA_REQUIRED"]);
      expect(code(await both({ textSuggestions: { title: "Other" }, comments: [{ targetId: "t1", body: " " }] }))).toEqual([400, "COMMENT_REQUIRED"]);
      nothingChanged();
      const res = await both({ revisionCategories: ["design", "text_data"], generalNote: "Both please", textSuggestions: { text: "New caption" }, comments: [{ targetId: "t2", body: "Crop" }] });
      expect(res.statusCode).toBe(200);
      expect(sentBack()).toMatchObject({ revisionCategories: ["text_data", "design"], generalNote: "Both please", note: "Both please", textSuggestions: { text: "New caption" } });
      expect(fakeReview.comments.map((c) => [c.targetId, c.categories])).toEqual([["t2", ["design"]]]);
    });

    it("with no General Note the legacy note is the Design rollup (the suggestions are in their own field)", async () => {
      seed(3);
      expect((await both({ textSuggestions: { title: "Other" }, comments: [{ targetId: "t3", body: "c" }, { targetId: "t1", body: "a" }] })).statusCode).toBe(200);
      expect(sentBack()).toMatchObject({ note: "Slide 1 [Design]: a\nSlide 3 [Design]: c", textSuggestions: { title: "Other" }, generalNote: null });
    });
  });

  describe("categories", () => {
    it.each([
      ["omitted", undefined],
      ["null", null],
      ["an empty list", []],
    ])("%s: 400 CATEGORY_REQUIRED with its message, nothing written", async (_n, revisionCategories) => {
      seed(3);
      const res = await send({ revisionCategories, generalNote: "x", comments: [{ targetId: "t1", body: "x" }] });
      expect([res.statusCode, res.json()]).toEqual([400, CATEGORY_REQUIRED]);
      expect(fakeReview.writes).toEqual([]);
      nothingChanged();
    });

    it.each([
      ["an unknown value", ["colour"]],
      ["a repeated value", ["design", "design"]],
      ["three values", ["text_data", "design", "design"]],
      ["a value of the wrong case", ["Design"]],
      ["a non-text value", [1]],
      ["text instead of a list", "design"],
    ])("%s: 400 INVALID_CATEGORY with its message, nothing written", async (_n, revisionCategories) => {
      seed(3);
      const res = await send({ revisionCategories, generalNote: "x" });
      expect([res.statusCode, res.json()]).toEqual([400, INVALID_CATEGORY]);
      expect(fakeReview.writes).toEqual([]);
      nothingChanged();
    });

    it("the choice is stored in canonical order whatever order was sent", async () => {
      seed(3);
      await send({ revisionCategories: ["design", "text_data"], generalNote: "n", comments: [{ targetId: "t1", body: "x" }] });
      expect(sentBack().revisionCategories).toEqual(["text_data", "design"]);
    });

    it("Design comments without Design selected: 400 INVALID_CATEGORY; blank ones are ignored", async () => {
      seed(3);
      const res = await textData({ generalNote: "n", comments: [{ targetId: "t1", body: "a comment" }] });
      expect([res.statusCode, res.json()]).toEqual([400, { error: "Design comments require Design to be selected.", code: "INVALID_CATEGORY" }]);
      nothingChanged();
      expect((await textData({ generalNote: "n", comments: [{ targetId: "t1", body: " " }, { targetId: "t2", body: "" }] })).statusCode).toBe(200);
      expect(fakeReview.comments).toEqual([]);
      expect(fakeReview.writes).not.toContain("reviewComment.createMany");
    });
  });

  describe("targets and limits", () => {
    it.each([
      ["an unknown id", [{ targetId: "nope", body: "x" }]],
      ["a target of another submission", [{ targetId: "other-sub", body: "x" }]],
      ["a target of another workspace", [{ targetId: "other-ws", body: "x" }]],
      ["a bad id next to a good one", [{ targetId: "t1", body: "x" }, { targetId: "nope", body: "y" }]],
      ["a bad id with an empty body", [{ targetId: "t1", body: "x" }, { targetId: "nope", body: "" }]],
    ])("%s: 400 INVALID_TARGET, nothing is written — even when Design is not selected", async (_n, comments) => {
      seed(3);
      fakeReview.targets.push(target("other-sub", 1, { submissionId: "s-other" }), target("other-ws", 9, { workspaceId: "ws-2" }));
      for (const res of [await design(comments), await textData({ generalNote: "n", comments }), await send({ comments })]) {
        expect([res.statusCode, res.json().code]).toEqual([400, "INVALID_TARGET"]);
      }
      expect(fakeReview.writes).toEqual([]);
      nothingChanged();
    });

    it("the limit is 2000 Unicode code points after trim, for a comment and for the General Note: 2000 emoji pass, 2001 fail", async () => {
      seed(3);
      const emoji = (n: number) => "😀".repeat(n);
      const long = await design([{ targetId: "t1", body: ` ${emoji(2001)} ` }]);
      expect([long.statusCode, long.json()]).toEqual([400, { error: "A comment can be at most 2000 characters.", code: "COMMENT_TOO_LONG" }]);
      expect(code(await design([{ targetId: "t1", body: "a".repeat(2001) }]))).toEqual([400, "COMMENT_TOO_LONG"]);
      const note = await textData({ generalNote: ` ${emoji(2001)} ` });
      expect([note.statusCode, note.json()]).toEqual([400, { error: "The General Note can be at most 2000 characters.", code: "NOTE_TOO_LONG" }]);
      expect(code(await design([{ targetId: "t1", body: "a" }], { generalNote: "n".repeat(2001) }))).toEqual([400, "NOTE_TOO_LONG"]);
      nothingChanged();
      expect((await both({ generalNote: emoji(2000), comments: [{ targetId: "t1", body: ` ${emoji(2000)} ` }] })).statusCode).toBe(200);
      expect(sentBack().generalNote).toBe(emoji(2000));
      expect(fakeReview.comments[0].body).toBe(emoji(2000));
    });

    it("a NUL character (Postgres cannot store it) is a 400 INVALID_TEXT in a comment, the General Note and a suggestion, never a 500", async () => {
      seed(3);
      for (const res of [
        await design([{ targetId: "t1", body: "a\u0000b" }]),
        await design([{ targetId: "t1", body: "ok" }], { generalNote: "n\u0000" }),
        await textData({ textSuggestions: { title: "t\u0000" } }),
        await textData({ textSuggestions: { text: "\u0000" } }),
      ]) expect([res.statusCode, res.json().code]).toEqual([400, "INVALID_TEXT"]);
      nothingChanged();
    });

    it("a blank General Note is no note: it is stored as null and the rollup is the legacy note", async () => {
      seed(3);
      expect((await design([{ targetId: "t2", body: "Crop" }], { generalNote: "   \n " })).statusCode).toBe(200);
      expect(sentBack()).toMatchObject({ generalNote: null, note: "Slide 2 [Design]: Crop" });
    });
  });

  describe("anchors", () => {
    const INVALID_ANCHOR_BODY = { error: "Anchor coordinates must both be present and between 0 and 1.", code: "INVALID_ANCHOR" };

    it("accepts normalized coordinates, boundary values 0 and 1 included, and persists them exactly", async () => {
      seed(3);
      const res = await design([
        { targetId: "t1", body: "top left", anchorX: 0, anchorY: 0 },
        { targetId: "t2", body: "middle", anchorX: 0.25, anchorY: 0.75 },
        { targetId: "t3", body: "bottom right", anchorX: 1, anchorY: 1 },
      ]);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: "p1", approvalStatus: "rejected" });
      expect(sentBack()).toMatchObject({ status: "changes_requested" });
      expect(fakeReview.comments.map((c) => [c.targetId, c.body, c.anchorX, c.anchorY])).toEqual([
        ["t1", "top left", 0, 0],
        ["t2", "middle", 0.25, 0.75],
        ["t3", "bottom right", 1, 1],
      ]);
      expect(fakeReview.writes).toEqual(["post.update", "contentSubmission.updateMany", "reviewComment.createMany"]);
    });

    it("omitted coordinates and explicit nulls are ordinary non-spatial comments stored as null/null", async () => {
      seed(3);
      expect((await design([
        { targetId: "t1", body: "no anchors" },
        { targetId: "t2", body: "null anchors", anchorX: null, anchorY: null },
      ])).statusCode).toBe(200);
      expect(fakeReview.comments).toEqual([
        expect.objectContaining({ targetId: "t1", body: "no anchors", anchorX: null, anchorY: null }),
        expect.objectContaining({ targetId: "t2", body: "null anchors", anchorX: null, anchorY: null }),
      ]);
    });

    it.each([
      ["x only", { anchorX: 0.5 }],
      ["y only", { anchorY: 0.5 }],
      ["x with null y", { anchorX: 0.5, anchorY: null }],
      ["null x with y", { anchorX: null, anchorY: 0.5 }],
    ])("a partial pair (%s): 400 INVALID_ANCHOR, nothing written", async (_n, pair) => {
      seed(3);
      const res = await design([{ targetId: "t1", body: "pin", ...pair }]);
      expect([res.statusCode, res.json()]).toEqual([400, INVALID_ANCHOR_BODY]);
      expect(fakeReview.writes).toEqual([]);
      nothingChanged();
    });

    it("out-of-range coordinates over HTTP: 400 INVALID_ANCHOR, nothing written", async () => {
      seed(3);
      for (const [anchorX, anchorY] of [[-0.01, 0], [0, -0.01], [1.01, 0.5], [0.5, 1.01]]) {
        const res = await design([{ targetId: "t1", body: "pin", anchorX, anchorY }]);
        expect([res.statusCode, res.json()]).toEqual([400, INVALID_ANCHOR_BODY]);
      }
      expect(fakeReview.writes).toEqual([]);
      nothingChanged();
    });

    it("a wrong type (string, boolean) maps through zod to 400 INVALID_ANCHOR, nothing written", async () => {
      seed(3);
      for (const pair of [{ anchorX: "0.5", anchorY: 0.5 }, { anchorX: 0.5, anchorY: "0.5" }, { anchorX: true, anchorY: 0 }]) {
        const res = await design([{ targetId: "t1", body: "pin", ...(pair as unknown as C) }]);
        expect([res.statusCode, res.json()]).toEqual([400, INVALID_ANCHOR_BODY]);
      }
      expect(fakeReview.writes).toEqual([]);
      nothingChanged();
    });

    it("non-finite coordinates (NaN, Infinity, -Infinity) are 400 INVALID_ANCHOR in rejectWithComments itself (JSON cannot carry them)", async () => {
      seed(3);
      const input = (anchorX: number, anchorY: number) => ({
        submissionId: "s2",
        revisionCategories: ["design"],
        comments: [{ targetId: "t1", body: "pin", anchorX, anchorY }],
      });
      for (const [anchorX, anchorY] of [[NaN, 0], [0, NaN], [Infinity, 0], [0, Infinity], [-Infinity, 0], [0, -Infinity]]) {
        const res = await rejectWithComments("dian", "ws-1", "p1", input(anchorX, anchorY));
        expect(res).toEqual({ status: 400, body: INVALID_ANCHOR_BODY });
      }
      expect(fakeReview.writes).toEqual([]);
      nothingChanged();
    });

    it("many comments on one target are accepted (anchored and un-anchored) and persisted in request order", async () => {
      seed(3);
      const res = await design([
        { targetId: "t1", body: "first pin", anchorX: 0.1, anchorY: 0.9 },
        { targetId: "t1", body: "second pin", anchorX: 0.2, anchorY: 0.8 },
        { targetId: "t1", body: "plain one" },
        { targetId: "t1", body: "plain two" },
        { targetId: "t2", body: "other slide" },
      ]);
      expect(res.statusCode).toBe(200);
      expect(fakeReview.writes).toEqual(["post.update", "contentSubmission.updateMany", "reviewComment.createMany"]);
      expect(fakeReview.comments.map((c) => [c.targetId, c.body, c.anchorX, c.anchorY])).toEqual([
        ["t1", "first pin", 0.1, 0.9],
        ["t1", "second pin", 0.2, 0.8],
        ["t1", "plain one", null, null],
        ["t1", "plain two", null, null],
        ["t2", "other slide", null, null],
      ]);
      expect(fakeReview.comments).toHaveLength(5);
    });

    it("identical / overlapping pin coordinates on the same target are accepted", async () => {
      seed(1);
      const res = await design([
        { targetId: "t1", body: "one", anchorX: 0.5, anchorY: 0.5 },
        { targetId: "t1", body: "two", anchorX: 0.5, anchorY: 0.5 },
        { targetId: "t1", body: "near", anchorX: 0.5001, anchorY: 0.4999 },
      ]);
      expect(res.statusCode).toBe(200);
      expect(fakeReview.comments.map((c) => [c.anchorX, c.anchorY])).toEqual([[0.5, 0.5], [0.5, 0.5], [0.5001, 0.4999]]);
    });

    it("cross-submission and cross-workspace targets with anchors are still 400 INVALID_TARGET and nothing is persisted", async () => {
      seed(3);
      fakeReview.targets.push(target("other-sub", 1, { submissionId: "s-other" }), target("other-ws", 9, { workspaceId: "ws-2" }));
      for (const comments of [
        [{ targetId: "other-sub", body: "x", anchorX: 0.2, anchorY: 0.3 }],
        [{ targetId: "other-ws", body: "x", anchorX: 0.2, anchorY: 0.3 }],
        [{ targetId: "t1", body: "good", anchorX: 0.2, anchorY: 0.3 }, { targetId: "other-sub", body: "bad", anchorX: 0.1, anchorY: 0.1 }],
      ]) {
        const res = await design(comments);
        expect([res.statusCode, res.json().code]).toEqual([400, "INVALID_TARGET"]);
      }
      expect(fakeReview.writes).toEqual([]);
      nothingChanged();
    });

    it("one valid anchored comment plus one invalid anchor is 400 INVALID_ANCHOR and changes nothing", async () => {
      seed(3);
      for (const bad of [{ anchorX: 0.5 }, { anchorX: 2, anchorY: 0 }, { anchorX: 0, anchorY: -1 }, { anchorX: "x", anchorY: 0.5 }]) {
        const res = await design([
          { targetId: "t1", body: "good", anchorX: 0.1, anchorY: 0.2 },
          { targetId: "t2", body: "bad", ...bad } as unknown as C,
        ]);
        expect([res.statusCode, res.json()]).toEqual([400, INVALID_ANCHOR_BODY]);
      }
      expect(fakeReview.writes).toEqual([]);
      nothingChanged();
    });
  });

  describe("the request", () => {
    it("any feedback key selects the new contract: with a General Note but no categories it is CATEGORY_REQUIRED, never the legacy note", async () => {
      seed(3);
      expect(code(await reject({ submissionId: "s2", generalNote: "x" }))).toEqual([400, "CATEGORY_REQUIRED"]);
      expect(code(await reject({ submissionId: "s2", textSuggestions: { title: "x" } }))).toEqual([400, "CATEGORY_REQUIRED"]);
      expect(code(await reject({ submissionId: "s2", comments: [] }))).toEqual([400, "CATEGORY_REQUIRED"]);
      nothingChanged();
    });

    it("an unknown key (the old note, a comment's categories) and a malformed body are 400 INVALID_REQUEST; submissionId is required", async () => {
      seed(3);
      const bodies = [
        { submissionId: "s2", revisionCategories: ["design"], comments: [{ targetId: "t1", body: "x" }], extra: 1 },
        { submissionId: "s2", revisionCategories: ["design"], comments: [{ targetId: "t1", body: "x" }], note: "legacy" },
        { submissionId: "s2", revisionCategories: ["design"], comments: [{ targetId: "t1", body: "x", categories: ["design"] }] },
        { submissionId: "s2", revisionCategories: ["design"], comments: [{ targetId: "t1", body: "x", position: 1 }] },
        { submissionId: "s2", revisionCategories: ["design"], comments: "x" },
        { submissionId: "s2", revisionCategories: ["design"], comments: null },
        { submissionId: "s2", revisionCategories: ["design"], comments: [{ targetId: "t1" }] },
        { submissionId: "s2", revisionCategories: ["text_data"], generalNote: 5 },
        { submissionId: "s2", revisionCategories: ["text_data"], textSuggestions: ["a"] },
        { submissionId: "s2", revisionCategories: ["text_data"], textSuggestions: { title: 1 } },
        { submissionId: "s2", revisionCategories: ["text_data"], textSuggestions: { title: "a", caption: "b" } },
      ];
      for (const body of bodies) expect(code(await reject(body)), JSON.stringify(body)).toEqual([400, "INVALID_REQUEST"]);
      for (const body of [{ revisionCategories: ["design"], comments: [] }, { submissionId: "", generalNote: "x" }, { submissionId: 5, generalNote: "x" }]) {
        expect(code(await reject(body))).toEqual([400, "SUBMISSION_REQUIRED"]);
      }
      for (const targetId of [undefined, 5, null, "", "x".repeat(500)]) expect(code(await design([{ targetId, body: "x" } as never]))).toEqual([400, "INVALID_TARGET"]);
      nothingChanged();
    });
  });

  describe("state", () => {
    it("a stale page (another submission is pending now): 409 STALE_SUBMISSION, nothing is written", async () => {
      seed(3);
      fakeReview.subs.push(sub({ id: "s1", status: "changes_requested", number: 0 }));
      for (const submissionId of ["s1", "someone-elses"]) {
        const res = await reject({ submissionId, revisionCategories: ["design"], comments: [{ targetId: "t1", body: "x" }] });
        expect([res.statusCode, res.json().code]).toEqual([409, "STALE_SUBMISSION"]);
      }
      expect(fakeReview.writes).toEqual([]);
      nothingChanged();
    });

    it("no submission is pending (the post is not in review, or has no pending snapshot): 409 NOT_PENDING", async () => {
      seed(3, { approvalStatus: "rejected" });
      let res = await design([{ targetId: "t1", body: "x" }]);
      expect([res.statusCode, res.json().code]).toEqual([409, "NOT_PENDING"]);
      fakeReview.posts[0].approvalStatus = "pending";
      fakeReview.subs[0].status = "superseded";
      res = await design([{ targetId: "t1", body: "x" }]);
      expect([res.statusCode, res.json().code]).toEqual([409, "NOT_PENDING"]);
      expect(fakeReview.writes).toEqual([]);
      expect(fakeReview.comments).toEqual([]);
    });

    it("the state is checked before the body: a post that is not pending is NOT_PENDING even with a bad category", async () => {
      seed(3, { approvalStatus: "rejected" });
      expect(code(await send({ revisionCategories: ["colour"] }))).toEqual([409, "NOT_PENDING"]);
    });

    it("a post of another workspace or an unknown one is a 404", async () => {
      seed(3, { workspaceId: "ws-2" });
      expect((await design([{ targetId: "t1", body: "x" }])).statusCode).toBe(404);
      expect((await reject({ submissionId: "s2", revisionCategories: ["design"], comments: [] }, "nope")).statusCode).toBe(404);
    });

    it("a double reject: the second is a 409 and leaves one decision, its feedback untouched, one comment, one notification", async () => {
      seed(3);
      const first = await both({ generalNote: "First", textSuggestions: { title: "First title" }, comments: [{ targetId: "t1", body: "x" }] });
      const before = structuredClone(sentBack());
      const second = await both({ generalNote: "Second", textSuggestions: { title: "Second title" }, comments: [{ targetId: "t2", body: "y" }] });
      expect(first.statusCode).toBe(200);
      expect([second.statusCode, second.json().code]).toEqual([409, "NOT_PENDING"]);
      expect(sentBack()).toEqual(before);
      expect(fakeReview.comments).toHaveLength(1);
      expect(h.notified).toHaveLength(1);
      expect(fakeActivity.actions("p1")).toEqual(["rejected"]);
    });

    it("a post of a past quarter can still be rejected with feedback (the quarter lock is for content edits)", async () => {
      seed(3, { scheduledFor: new Date("2020-02-10T01:00:00Z") });
      expect((await design([{ targetId: "t1", body: "x" }])).statusCode).toBe(200);
      expect(fakeReview.posts[0].approvalStatus).toBe("rejected");
    });
  });

  describe("atomic", () => {
    const everything = () => both({ generalNote: "All of it", textSuggestions: { title: "New", text: "Caption two" }, comments: [{ targetId: "t1", body: "x" }, { targetId: "t2", body: "y" }] });

    it("a failing comment insert (after both status writes and every feedback field) rolls EVERYTHING back, with no notification or history", async () => {
      seed(3);
      fakeReview.failComments = true;
      const res = await everything();
      expect(res.statusCode).toBe(500);
      expect(fakeReview.writes).toEqual(["post.update", "contentSubmission.updateMany", "reviewComment.createMany"]);
      nothingChanged();
    });

    it("a decision that lands first (the post's guarded write finds no row): 409 ALREADY_ANSWERED, whatever the feedback", async () => {
      seed(3);
      fakeReview.stalePost = true;
      for (const res of [await design([{ targetId: "t1", body: "x" }]), await textData({ generalNote: "n" }), await everything()]) {
        expect([res.statusCode, res.json().code]).toEqual([409, "ALREADY_ANSWERED"]);
      }
      nothingChanged();
    });

    it("when the exact submission was answered between the read and the write, its guarded write matches nothing: 409, nothing changes", async () => {
      seed(3);
      // another approver answers the submission (not the post row) at the moment this one writes
      const real = fakeReview.tables;
      fakeReview.tables = () => {
        const t = real.call(fakeReview);
        const find = t.contentSubmission.findFirst;
        t.contentSubmission.findFirst = async (args: unknown) => {
          const row = await find(args);
          if (row) fakeReview.subs.forEach((s) => (s.status = "approved"));
          return row;
        };
        return t;
      };
      try {
        const res = await everything();
        expect([res.statusCode, res.json().code]).toEqual([409, "ALREADY_ANSWERED"]);
        expect(fakeReview.comments).toEqual([]);
        expect(fakeReview.posts[0]).toMatchObject({ approvalStatus: "pending" });
        expect(sentBack().generalNote ?? null).toBeNull();
        expect(sentBack().revisionCategories ?? []).toEqual([]);
      } finally {
        fakeReview.tables = real;
      }
    });
  });
});

describe("who may reject", () => {
  it.each(["member", "designer", null])("%s: 403 FORBIDDEN before the body is read, nothing is written", async (role) => {
    seed(3);
    h.role = role;
    for (const body of [{ note: "No" }, { submissionId: "s2", revisionCategories: ["design"], comments: [{ targetId: "t1", body: "x" }] }, {}, { comments: "junk" }, { generalNote: 5 }]) {
      const res = await reject(body);
      expect([res.statusCode, res.json().code]).toEqual([403, "FORBIDDEN"]);
    }
    expect(fakeReview.writes).toEqual([]);
    nothingChanged();
  });

  it.each(["member", "designer", null])("%s cannot create spatial comments either: 403, nothing written", async (role) => {
    seed(3);
    h.role = role;
    const res = await design([{ targetId: "t1", body: "pin", anchorX: 0.25, anchorY: 0.75 }]);
    expect([res.statusCode, res.json().code]).toEqual([403, "FORBIDDEN"]);
    expect(fakeReview.writes).toEqual([]);
    nothingChanged();
  });

  it.each(["owner", "admin"])("an %s may", async (role) => {
    seed(3);
    h.role = role;
    expect((await design([{ targetId: "t1", body: "x" }])).statusCode).toBe(200);
  });
});

describe("legacy compatibility", () => {
  it("{ note } alone: the old behavior, no comment row, no feedback field, and the notification keeps its exact old payload (no note on the row)", async () => {
    seed(3);
    const res = await reject({ note: "  Make the timeline readable  " });
    expect(res.statusCode).toBe(200);
    expect(sentBack()).toMatchObject({ status: "changes_requested", note: "Make the timeline readable" });
    expect(sentBack().revisionCategories ?? []).toEqual([]);
    expect(sentBack().generalNote ?? null).toBeNull();
    expect(sentBack().textSuggestions ?? null).toBeNull();
    expect(fakeReview.posts[0]).toMatchObject({ approvalStatus: "rejected", reviewNote: "Make the timeline readable" });
    expect(fakeReview.comments).toEqual([]);
    expect(fakeReview.writes).not.toContain("reviewComment.createMany");
    expect(h.notified).toEqual([{ workspaceId: "ws-1", userId: "rina", kind: "post_sent_back", postJobId: "p1", actorId: "dian", title: null, note: null }]);
    expect(fakeActivity.rows).toEqual([expect.objectContaining({ action: "rejected", note: "Make the timeline readable", fields: [] })]);
  });

  it("{ note } alone: 400 as before for a missing, blank, too long or NUL note", async () => {
    seed(3);
    for (const body of [{}, { note: "" }, { note: "x".repeat(2001) }, { note: "😀".repeat(2001) }]) expect((await reject(body)).statusCode).toBe(400);
    for (const note of ["   ", "\n\t "]) expect([(await reject({ note })).statusCode, (await reject({ note })).json()]).toEqual([400, { error: "A review note is required" }]);
    expect(code(await reject({ note: "legacy\u0000note" }))).toEqual([400, "INVALID_TEXT"]);
    nothingChanged();
    expect((await reject({ note: "😀".repeat(2000) })).statusCode).toBe(200);
  });

  it("review-bulk reject keeps its single note and writes no comment or feedback, even when the post has slide targets", async () => {
    seed(3);
    const res = await app.inject({ method: "POST", url: "/jobs/review-bulk", payload: { ids: ["p1"], action: "reject", note: "Bulk note" } });
    expect(res.json()).toEqual({ done: ["p1"], skipped: [] });
    expect(fakeReview.comments).toEqual([]);
    expect(sentBack()).toMatchObject({ status: "changes_requested", note: "Bulk note" });
    expect(sentBack().revisionCategories ?? []).toEqual([]);
    expect(sentBack().generalNote ?? null).toBeNull();
    expect(h.notified).toEqual([expect.objectContaining({ kind: "post_sent_back", note: null })]);
  });

  it("approve/schedule writes no comment and no feedback and takes none", async () => {
    seed(3);
    const res = await app.inject({ method: "POST", url: "/jobs/p1/schedule", payload: { scheduledFor: FUTURE.toISOString(), comments: [{ targetId: "t1", body: "ignored" }], generalNote: "ignored" } });
    expect(res.statusCode).toBe(200);
    expect(fakeReview.comments).toEqual([]);
    expect(fakeReview.writes).not.toContain("reviewComment.createMany");
    expect(sentBack().status).toBe("approved");
    expect(sentBack().generalNote ?? null).toBeNull();
  });
});

describe("after the commit: history and the notification", () => {
  it("tells the exact submitter once (not the post's author), with the excerpt stored on the row, and writes one 'rejected' entry summarizing every part", async () => {
    seed(3, { submittedById: "someone-else" });
    await both({ generalNote: "Redo it", textSuggestions: { title: "A", text: "B" }, comments: [{ targetId: "t3", body: "c" }, { targetId: "t1", body: "a" }] });
    expect(h.notified).toEqual([{ workspaceId: "ws-1", userId: "rina", kind: "post_sent_back", postJobId: "p1", actorId: "dian", title: null, note: "Redo it" }]);
    expect(fakeActivity.rows).toEqual([expect.objectContaining({
      postJobId: "p1", actorId: "dian", action: "rejected", note: "Redo it",
      fields: ["revisionCategories", "generalNote", "textSuggestions", "slideComments"],
      changes: {
        revisionCategories: { from: null, to: "Text / Data, Design" },
        generalNote: { from: null, to: "Redo it" },
        textSuggestions: { from: null, to: "Content title, Caption" },
        slideComments: { from: null, to: "2 slide comments (slides 1, 3): Slide 1 [Design]: a / Slide 3 [Design]: c" },
      },
    })]);
    expect(fakeActivity.rows).toHaveLength(1);
    expect(h.notified).toHaveLength(1);
  });

  it("a Text / Data-only history entry has no slide comments; a Design-only one has no General Note", async () => {
    seed(3);
    await textData({ textSuggestions: { title: "A" } });
    expect(fakeActivity.rows[0]).toMatchObject({ note: "Text / Data suggestions: Content title.", fields: ["revisionCategories", "textSuggestions"] });
    fakeReview.reset();
    fakeActivity.reset();
    seed(1);
    await design([{ targetId: "t1", body: "x" }]);
    expect(fakeActivity.rows[0]).toMatchObject({ note: "[Design] x", fields: ["revisionCategories", "slideComments"], changes: { slideComments: { from: null, to: "1 slide comment (slide 1): [Design] x" } } });
  });

  it("the excerpt is the first 300 characters of the note; the full note is in the legacy fields", async () => {
    seed(1);
    await design([{ targetId: "t1", body: "y".repeat(1500) }]);
    expect(h.notified[0].note).toBe(`[Design] ${"y".repeat(291)}`);
    expect(fakeReview.posts[0].reviewNote).toBe(`[Design] ${"y".repeat(1500)}`);
  });

  it("an emoji (a surrogate pair) is never cut in half by the 300-character excerpt; the full note keeps it", async () => {
    seed(1);
    const body = `${"a".repeat(290)}\u{1F600}\u{1F600}`; // "[Design] " is 9 characters: the first emoji's high surrogate lands on index 299
    await design([{ targetId: "t1", body }]);
    expect(h.notified[0].note).toBe(`[Design] ${"a".repeat(290)}`);
    expect(fakeReview.posts[0].reviewNote).toBe(`[Design] ${body}`);
  });

  it("the submission's submitter is told, even when the post's sender or author is someone else", async () => {
    seed(1, { submittedById: "budi", userId: "marketing-1" });
    await design([{ targetId: "t1", body: "x" }]);
    expect(h.notified.map((n) => n.userId)).toEqual(["rina"]);
  });

  it("a submitter whose account is gone is told nobody (never the post's sender or author); the rejection, its history and the 200 stand", async () => {
    for (const patch of [{ submittedById: "budi" }, { submittedById: null }]) {
      fakeReview.reset();
      fakeActivity.reset();
      h.notified = [];
      seed(1, patch);
      fakeReview.subs[0].submittedByUserId = "deleted-user";
      const res = await design([{ targetId: "t1", body: "x" }]);
      expect(res.statusCode).toBe(200);
      expect(h.notified).toEqual([]);
      expect(fakeReview.posts[0].approvalStatus).toBe("rejected");
      expect(sentBack().status).toBe("changes_requested");
      expect(fakeActivity.rows).toHaveLength(1);
    }
  });

  it("a submission with no submitter id at all is told nobody either", async () => {
    seed(1, { submittedById: "budi" });
    fakeReview.subs[0].submittedByUserId = null;
    expect((await design([{ targetId: "t1", body: "x" }])).statusCode).toBe(200);
    expect(h.notified).toEqual([]);
  });

  it("the stored excerpt is what the bell shows later, even after a newer rejection overwrote the post's note; a row with no note still reads the live one", () => {
    const base = { id: "n", kind: "post_sent_back", postJobId: "p1", readAt: null, createdAt: AT, actor: null, postJob: { content: "{}", reviewNote: "Slide 1: newer rejection" } };
    expect(toNotificationView({ ...base, title: null, note: "Slide 2: the older one" }).note).toBe("Slide 2: the older one");
    expect(toNotificationView({ ...base, title: null, note: null }).note).toBe("Slide 1: newer rejection");
  });

  it("a notification that cannot be written does not undo the rejection", async () => {
    seed(3);
    h.notifyFails = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await design([{ targetId: "t1", body: "x" }]);
    warn.mockRestore();
    expect(res.statusCode).toBe(200);
    expect(fakeReview.posts[0].approvalStatus).toBe("rejected");
    expect(sentBack().status).toBe("changes_requested");
    expect(fakeReview.comments).toHaveLength(1);
  });
});

describe("GET /jobs/:id/review", () => {
  const page = (id = "p1") => app.inject({ method: "GET", url: `/jobs/${id}/review` });

  it("answers the pending submission: its fields, the targets in slide order without internal ids, no comments, canDecide", async () => {
    seed(3);
    const res = await page();
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json).toMatchObject({
      submission: { id: "s2", number: 1, status: "pending", note: null, submittedAt: AT.toISOString(), submitter: { name: "Rina A." }, isResubmission: false, revision: 0 },
      post: { id: "p1", scheduledFor: FUTURE.toISOString() },
      content: { title: "Carousel" },
      path: null, designer: null, previousRejection: null, comments: [], canDecide: true,
    });
    expect(json.targets).toEqual([1, 2, 3].map((n) => ({ id: `t${n}`, position: n, kind: "image", mediaUrl: `/uploads/${n}.png`, posterUrl: null, width: 1080, height: 1350, slideId: `canvas-slide-${n}` })));
    expect(res.body).not.toContain("workspaceId");
    expect(res.body).not.toContain("sourceKey");
  });

  it("slideId is the verified Canvas slide id, null for a legacy / backfilled target; the raw sourceKey never appears, on either read", async () => {
    seed(0);
    fakeReview.targets.push(target("t1", 1), target("t2", 2, { sourceKey: null }));
    for (const url of ["/jobs/p1/review", "/jobs/p1/submissions/s2/review"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(200);
      expect(res.json().targets.map((t: { id: string; slideId: unknown }) => [t.id, t.slideId])).toEqual([["t1", "canvas-slide-1"], ["t2", null]]);
      expect(res.body).not.toContain("sourceKey");
    }
    // a target built on this first read has no verified slide id
    fakeReview.reset();
    seed(0);
    expect((await app.inject({ method: "GET", url: "/jobs/p1/review" })).json().targets.map((t: { slideId: unknown }) => t.slideId)).toEqual([null, null, null]);
  });

  it("only owner/admin: Marketing and the design team get 403 and nothing is read or written", async () => {
    seed(3);
    for (const role of ["member", "designer", null]) {
      h.role = role;
      const res = await page();
      expect([res.statusCode, res.json().code]).toEqual([403, "FORBIDDEN"]);
    }
    expect(fakeReview.writes).toEqual([]);
  });

  it("another workspace's or an unknown post is a 404", async () => {
    seed(3, { workspaceId: "ws-2" });
    expect((await page()).statusCode).toBe(404);
    expect((await page("nope")).statusCode).toBe(404);
  });

  it("a post that is not waiting (decided, or no pending snapshot): 409 NOT_PENDING", async () => {
    seed(3, { status: "scheduled", approvalStatus: "approved" });
    expect([(await page()).statusCode, (await page()).json().code]).toEqual([409, "NOT_PENDING"]);
    fakeReview.posts[0].approvalStatus = "pending";
    fakeReview.subs[0].status = "superseded";
    expect((await page()).json().code).toBe("NOT_PENDING");
    expect(fakeReview.writes).toEqual([]);
  });

  it("a pending submission with no target rows gets them on this first read, from its own snapshot; a second read changes nothing", async () => {
    seed(0);
    const first = (await page()).json();
    expect(first.targets.map((t: { position: number; mediaUrl: string }) => [t.position, t.mediaUrl])).toEqual([[1, "/uploads/a.png"], [2, "/uploads/b.png"], [3, "/uploads/c.png"]]);
    expect(fakeReview.writes).toEqual(["reviewSlideTarget.createMany"]);
    fakeReview.writes = [];
    expect((await page()).json().targets).toEqual(first.targets);
    expect(fakeReview.writes).toEqual([]);
  });

  it("existing targets are never rewritten, even when the snapshot would build others", async () => {
    seed(1);
    const res = await page();
    expect(res.json().targets).toHaveLength(1);
    expect(fakeReview.writes).toEqual([]);
  });

  it("no targetable media (text only): no targets, and nothing invented", async () => {
    seed(0);
    fakeReview.subs[0].content = { title: "Text only" };
    expect((await page()).json().targets).toEqual([]);
  });

  it("a resubmission: Revision #n, and the previous rejection is the latest EARLIER one with a note (never a newer one, never comments)", async () => {
    seed(3);
    Object.assign(fakeReview.subs[0], { id: "s2", number: 3 });
    fakeReview.subs.push(
      sub({ id: "s0", number: 1, status: "changes_requested", note: "Slide 1: the oldest" }),
      sub({ id: "s1", number: 2, status: "changes_requested", note: "Slide 2: the previous one" }),
      sub({ id: "s4", number: 4, status: "changes_requested", note: "a later one" }),
    );
    fakeReview.comments.push({ id: "old", workspaceId: "ws-1", submissionId: "s1", targetId: "tx", authorId: "dian", body: "old comment", createdAt: AT });
    const json = (await page()).json();
    expect(json.submission).toMatchObject({ number: 3, isResubmission: true, revision: 2 });
    expect(json.previousRejection).toEqual({ submissionId: "s1", number: 2, text: "Slide 2: the previous one" });
    expect(json.comments).toEqual([]);
  });

  it("an earlier rejection without a note (an erased one) is skipped for the one before it; none at all is null", async () => {
    seed(3);
    fakeReview.subs[0].number = 3;
    fakeReview.subs.push(
      sub({ id: "s0", number: 1, status: "changes_requested", note: "Old pre-feature note" }),
      sub({ id: "s1", number: 2, status: "changes_requested", note: null }),
      sub({ id: "s9", number: 0, status: "approved", note: "an approval is not a rejection" }),
    );
    expect((await page()).json().previousRejection).toEqual({ submissionId: "s0", number: 1, text: "Old pre-feature note" });
    fakeReview.subs.splice(1, 1);
    expect((await page()).json().previousRejection).toBeNull();
  });

  it("path and designer follow My Task: a design request is B with its designer, a Studio design is A, a direct upload has neither", async () => {
    seed(3, { designRequest: { assignee: { name: "Dewi K." } } });
    expect((await page()).json()).toMatchObject({ path: "B", designer: "Dewi K." });
    fakeReview.posts[0].designRequest = null;
    fakeReview.posts[0].content = JSON.stringify({ title: "T", canvasInstanceId: "c1" });
    expect((await page()).json()).toMatchObject({ path: "A", designer: null });
  });

  it("revision counts earlier REVIEW rounds only: publish_ready snapshots share the numbering but do not count", async () => {
    seed(3);
    fakeReview.subs[0].number = 3;
    fakeReview.subs.push(sub({ id: "pr1", number: 1, status: "publish_ready" }), sub({ id: "pr2", number: 2, status: "publish_ready" }));
    // only publish_ready before it: the first review round, however high its number
    expect((await page()).json().submission).toMatchObject({ number: 3, isResubmission: false, revision: 0 });
    fakeReview.subs.push(sub({ id: "r1", number: 2.5, status: "changes_requested", note: "x" }));
    expect((await page()).json().submission).toMatchObject({ isResubmission: true, revision: 1 });
  });

  it("when the slide targets cannot be created the page still answers (read-only, canDecide false) and the error is logged, not thrown", async () => {
    seed(0);
    fakeReview.failTargets = true;
    const res = await page();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ submission: { id: "s2" }, targets: [], comments: [], canDecide: false });
    expect(fakeReview.targets).toEqual([]);
    fakeReview.failTargets = false;
    expect((await page()).json()).toMatchObject({ canDecide: true });
  });

  it("a whitespace-only canvasInstanceId is no Studio design (path null), like the review origin reads it", async () => {
    seed(3);
    fakeReview.posts[0].content = JSON.stringify({ title: "T", canvasInstanceId: "   " });
    expect((await page()).json().path).toBeNull();
  });

  it("a submitter whose account is gone gets a name fallback", async () => {
    seed(3);
    fakeReview.subs[0].submittedByUserId = "deleted-user";
    expect((await page()).json().submission.submitter).toEqual({ name: "Former member" });
  });
});

describe("GET /jobs/:id/submissions/:submissionId/review", () => {
  const history = (submissionId = "s1", id = "p1") => app.inject({ method: "GET", url: `/jobs/${id}/submissions/${submissionId}/review` });
  /** s1: a rejected first round with comments on slides 1 and 3 (listed out of order); s2: the pending resubmission with fresh targets. */
  function twoRounds() {
    seed(0);
    fakeReview.subs.push(sub({ id: "s1", number: 1, status: "changes_requested", note: "Slide 1: Logo\nSlide 3: Text" }));
    Object.assign(fakeReview.subs[0], { id: "s2", number: 2 });
    fakeReview.targets.push(
      target("h3", 3, { submissionId: "s1" }), target("h1", 1, { submissionId: "s1" }), target("h2", 2, { submissionId: "s1" }),
      target("n1", 1), target("n2", 2),
    );
    fakeReview.comments.push(
      { id: "c3", workspaceId: "ws-1", submissionId: "s1", targetId: "h3", authorId: "dian", body: "Text", categories: ["design", "text_data"], createdAt: new Date("2030-03-05T02:00:00Z") },
      { id: "c1", workspaceId: "ws-1", submissionId: "s1", targetId: "h1", authorId: "gone-admin", body: "Logo", categories: ["design"], createdAt: new Date("2030-03-05T01:00:00Z") },
    );
  }

  it("a historical submission: read-only, its own targets in slide order and its comments in slide order, authors by name with a fallback", async () => {
    twoRounds();
    const res = await history();
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.canDecide).toBe(false);
    expect(json.submission).toMatchObject({ id: "s1", number: 1, status: "changes_requested", note: "Slide 1: Logo\nSlide 3: Text", isResubmission: false });
    expect(json.targets.map((t: { id: string }) => t.id)).toEqual(["h1", "h2", "h3"]);
    expect(json.comments).toEqual([
      { id: "c1", targetId: "h1", position: 1, body: "Logo", categories: ["design"], authorName: "Former member", createdAt: "2030-03-05T01:00:00.000Z", anchorX: null, anchorY: null },
      { id: "c3", targetId: "h3", position: 3, body: "Text", categories: ["text_data", "design"], authorName: "Dian P.", createdAt: "2030-03-05T02:00:00.000Z", anchorX: null, anchorY: null },
    ]);
    expect(res.body).not.toContain("sourceKey");
  });

  it("history stays isolated: the resubmission has its own targets and an empty cycle; the earlier comments are not copied forward", async () => {
    twoRounds();
    const json = (await history("s2")).json();
    expect(json.canDecide).toBe(false);
    expect(json.targets.map((t: { id: string }) => t.id)).toEqual(["n1", "n2"]);
    expect(json.comments).toEqual([]);
    expect(json.previousRejection).toEqual({ submissionId: "s1", number: 1, text: "Slide 1: Logo\nSlide 3: Text" });
    // nothing was lazily created or written by a read of a historical page
    expect(fakeReview.writes).toEqual([]);
  });

  it("owner, admin and Marketing read it; the designer and an unknown role get 403", async () => {
    twoRounds();
    for (const role of ["owner", "admin", "member"]) {
      h.role = role;
      expect((await history()).statusCode).toBe(200);
    }
    for (const role of ["designer", null]) {
      h.role = role;
      const res = await history();
      expect([res.statusCode, res.json().code]).toEqual([403, "FORBIDDEN"]);
    }
  });

  it("Marketing cannot see a post it may not see, but a post in review is visible to it", async () => {
    twoRounds();
    h.role = "admin";
    h.approvalRequired = true;
    fakeReview.posts[0].approvalStatus = null; // somebody else's plain draft: an admin does not see it...
    expect((await history()).statusCode).toBe(404);
    h.role = "member"; // ...Marketing does
    expect((await history()).statusCode).toBe(200);
  });

  it("another workspace's post, a submission of another post and an unknown submission are 404s", async () => {
    twoRounds();
    expect((await history("nope")).statusCode).toBe(404);
    fakeReview.subs.push(sub({ id: "s-other", postJobId: "p9" }));
    expect((await history("s-other")).statusCode).toBe(404);
    fakeReview.subs.push(sub({ id: "s-ws2", workspaceId: "ws-2" }));
    expect((await history("s-ws2")).statusCode).toBe(404);
    fakeReview.posts[0].workspaceId = "ws-2";
    expect((await history()).statusCode).toBe(404);
  });

  it("a pending submission is read-only here too (no decision, no lazy targets)", async () => {
    seed(0);
    const json = (await history("s2")).json();
    expect(json).toMatchObject({ canDecide: false, targets: [] });
    expect(fakeReview.writes).toEqual([]);
  });
});

describe("the review reads carry the structured feedback", () => {
  const FIELDS = { revisionCategories: [], generalNote: null, textSuggestions: null };

  it("a pending page and a legacy decision (no categories, only the old note and comments) read as [] / null / null; the note and comments stay as they were", async () => {
    seed(3);
    expect((await app.inject({ method: "GET", url: "/jobs/p1/review" })).json().submission).toMatchObject(FIELDS);
    fakeReview.subs.push(sub({ id: "s1", number: 0, status: "changes_requested", note: "Slide 1: old" }));
    fakeReview.targets.push(target("h1", 1, { submissionId: "s1" }));
    fakeReview.comments.push({ id: "old", workspaceId: "ws-1", submissionId: "s1", targetId: "h1", authorId: "dian", body: "old", categories: ["text_data", "design"], createdAt: AT });
    const json = (await app.inject({ method: "GET", url: "/jobs/p1/submissions/s1/review" })).json();
    expect(json.submission).toMatchObject({ ...FIELDS, note: "Slide 1: old" });
    expect(json.comments).toHaveLength(1);
  });

  it("the decided submission returns its categories (canonical), General Note and suggestions, plus the legacy note and each comment's categories", async () => {
    seed(3);
    await both({ revisionCategories: ["design", "text_data"], generalNote: "Redo", textSuggestions: { title: "New" }, comments: [{ targetId: "t2", body: "b" }, { targetId: "t1", body: "a" }] });
    const json = (await app.inject({ method: "GET", url: "/jobs/p1/submissions/s2/review" })).json();
    expect(json.submission).toMatchObject({ status: "changes_requested", note: "Redo", revisionCategories: ["text_data", "design"], generalNote: "Redo", textSuggestions: { title: "New" } });
    expect(json.comments.map((c: { targetId: string; categories: string[] }) => [c.targetId, c.categories])).toEqual([["t1", ["design"]], ["t2", ["design"]]]);
  });

  it("a Text / Data-only decision still reads: no comments, the summary as the note", async () => {
    seed(3);
    await textData({ textSuggestions: { text: "Better" } });
    const json = (await app.inject({ method: "GET", url: "/jobs/p1/submissions/s2/review" })).json();
    expect(json.submission).toMatchObject({ note: "Text / Data suggestions: Caption.", revisionCategories: ["text_data"], generalNote: null, textSuggestions: { text: "Better" } });
    expect(json.comments).toEqual([]);
  });

  it("the Marketing and Admin roles read it; the designer is still refused", async () => {
    seed(3);
    await textData({ generalNote: "x" });
    for (const role of ["owner", "admin", "member"]) {
      h.role = role;
      expect((await app.inject({ method: "GET", url: "/jobs/p1/submissions/s2/review" })).statusCode).toBe(200);
    }
    h.role = "designer";
    expect((await app.inject({ method: "GET", url: "/jobs/p1/submissions/s2/review" })).statusCode).toBe(403);
  });
});

describe("anchored comments on the review reads", () => {
  const targetsShape = (ids: string[]) => ids.map((id, i) => ({
    id, position: i + 1, kind: "image", mediaUrl: `/uploads/${i + 1}.png`, posterUrl: null, width: 1080, height: 1350, slideId: `canvas-slide-${i + 1}`,
  }));
  /** s2 is a decided submission: two targets, three comments on h1 (anchors + legacy null, two sharing createdAt) and one anchored on h2. */
  function pinned() {
    seed(0);
    Object.assign(fakeReview.subs[0], { status: "changes_requested", note: "Slide 1: pins", revisionCategories: ["design"] });
    fakeReview.targets.push(target("h1", 1, { submissionId: "s2" }), target("h2", 2, { submissionId: "s2" }));
    fakeReview.comments.push(
      { id: "c2", workspaceId: "ws-1", submissionId: "s2", targetId: "h1", authorId: "dian", body: "later pin", categories: ["design"], anchorX: 0.25, anchorY: 0.75, createdAt: new Date("2030-03-05T02:00:00Z") },
      { id: "c1", workspaceId: "ws-1", submissionId: "s2", targetId: "h1", authorId: "dian", body: "early pin", categories: ["design"], anchorX: 0, anchorY: 1, createdAt: new Date("2030-03-05T01:00:00Z") },
      { id: "c4", workspaceId: "ws-1", submissionId: "s2", targetId: "h2", authorId: "budi", body: "second slide", categories: ["design"], anchorX: 1, anchorY: 0, createdAt: new Date("2030-03-05T00:30:00Z") },
      { id: "c3", workspaceId: "ws-1", submissionId: "s2", targetId: "h1", authorId: "dian", body: "legacy", categories: ["design"], createdAt: new Date("2030-03-05T01:00:00Z") },
    );
  }
  const history = () => app.inject({ method: "GET", url: "/jobs/p1/submissions/s2/review" });

  it("Admin and Marketing member read the same anchored comments, in slide then creation order, with stable shape", async () => {
    pinned();
    h.role = "admin";
    const adminRes = await history();
    expect(adminRes.statusCode).toBe(200);
    h.role = "member";
    const memberRes = await history();
    expect(memberRes.statusCode).toBe(200);
    const admin = adminRes.json();
    const member = memberRes.json();
    expect(member.comments).toEqual(admin.comments);
    expect(admin.comments).toEqual([
      { id: "c1", targetId: "h1", position: 1, body: "early pin", categories: ["design"], authorName: "Dian P.", createdAt: "2030-03-05T01:00:00.000Z", anchorX: 0, anchorY: 1 },
      { id: "c3", targetId: "h1", position: 1, body: "legacy", categories: ["design"], authorName: "Dian P.", createdAt: "2030-03-05T01:00:00.000Z", anchorX: null, anchorY: null },
      { id: "c2", targetId: "h1", position: 1, body: "later pin", categories: ["design"], authorName: "Dian P.", createdAt: "2030-03-05T02:00:00.000Z", anchorX: 0.25, anchorY: 0.75 },
      { id: "c4", targetId: "h2", position: 2, body: "second slide", categories: ["design"], authorName: "Budi", createdAt: "2030-03-05T00:30:00.000Z", anchorX: 1, anchorY: 0 },
    ]);
    expect(admin.targets).toEqual(targetsShape(["h1", "h2"]));
    expect(adminRes.body).not.toContain("sourceKey");
    expect(memberRes.body).not.toContain("sourceKey");
  });

  it("GET /jobs/:id/review on a pending submission still returns the target shape and an empty comment list", async () => {
    seed(2);
    const res = await app.inject({ method: "GET", url: "/jobs/p1/review" });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.comments).toEqual([]);
    expect(json.targets).toEqual(targetsShape(["t1", "t2"]));
  });
});

describe("after a send-back the feedback is immutable and a resubmission is a new row", () => {
  it("the decided submission's guarded write matches nothing a second time, so its feedback never changes (the DB trigger also refuses; see reviewRejectDb)", async () => {
    seed(3);
    await both({ generalNote: "First", textSuggestions: { title: "One" }, comments: [{ targetId: "t1", body: "a" }] });
    const before = structuredClone(fakeReview.subs[0]);
    await both({ generalNote: "Second", textSuggestions: { title: "Two" }, comments: [{ targetId: "t2", body: "b" }] });
    expect(fakeReview.subs[0]).toEqual(before);
    expect(fakeReview.subs).toHaveLength(1);
  });
});
