/**
 * Admin review feedback (docs/comments/02 §7, refined): the atomic Reject of ONE pending submission with structured feedback. Reached only
 * when the request carries `revisionCategories`, `generalNote`, `textSuggestions` or `comments`; the legacy `{ note }` reject (rejectPost in
 * routes/jobs.ts, also review-bulk) is untouched and writes no comment and no feedback field. The caller has already checked the role
 * (owner/admin). Nothing here is read from the client but ids and text.
 *
 *   revisionCategories  what Marketing must revise: text_data, design or both (required, stored canonically on the submission)
 *   generalNote         free note, any category, never a replacement for Design comments
 *   textSuggestions     { title?, text? }: only fields that differ from the submitted snapshot are kept; need text_data
 *   comments            [{ targetId, body, anchorX?, anchorY?, draftId? }]: per-slide Design feedback (many per target all allowed; optional normalized
 *                        anchor in [0,1], both present or both absent; stored with the legacy categories ["design"])
 * Saved drafts (ReviewCommentDraft, written by the review page before Reject): in the same transaction EVERY draft of the submission becomes a
 * comment exactly once (one named by a `draftId` takes that comment's text, the others their stored text; a named one whose text is blank is
 * dropped) and all of them are deleted. A refusal rolls everything back, so the drafts stay for the next try.
 */
import { prisma } from "./prisma.js";
import { ALREADY_ANSWERED, TARGET_SELECT, isNoRow } from "./approvePost.js";
import { logActivity } from "./postActivity.js";
import { notify } from "./notifications.js";
import { draftsOf, lockPost } from "./reviewDraftsTx.js";
import type { Refusal } from "./canvasHttp.js";
import type { Prisma } from "@prisma/client";

export const COMMENT_MAX = 2000;
/** The General Note limit (also the legacy note limit in routes/jobs.ts) and the excerpt a notification keeps. */
export const NOTE_MAX = 2000;
export const EXCERPT_MAX = 300;
/** A post's title limit (createJobBody / PATCH in routes/jobs.ts); the suggested title follows it. */
export const TITLE_MAX = 200;
/** accountDeletion.ts replaces a deleted person's id with this on immutable rows. */
const DELETED_USER = "deleted-user";

/** What an Admin asks Marketing to revise. Stored (and shown) in this order; both may be chosen. */
export const REVIEW_CATEGORIES = ["text_data", "design"] as const;
export type ReviewCategory = (typeof REVIEW_CATEGORIES)[number];
export const CATEGORY_LABEL: Record<ReviewCategory, string> = { text_data: "Text / Data", design: "Design" };

export interface RejectInput {
  submissionId: string;
  /** Read as unknown on purpose: the shape is checked after the target ids, so the answer order is fixed. */
  revisionCategories?: unknown;
  generalNote?: string | null;
  textSuggestions?: { title?: string; text?: string } | null;
  /** `draftId`: the saved draft (ReviewCommentDraft) this comment is the latest text of; it becomes the comment once, not twice. */
  comments?: { targetId: string; body: string; anchorX?: number | null; anchorY?: number | null; draftId?: string }[];
}

const refuse = (status: number, code: string, error: string): Refusal => ({ status, body: { error, code } });
const CATEGORY_REQUIRED = refuse(400, "CATEGORY_REQUIRED", "Choose what needs revision: Text / Data, Design, or both.");
const INVALID_CATEGORY = refuse(400, "INVALID_CATEGORY", "Choose Text / Data, Design, or both.");
const DESIGN_COMMENTS_NEED_DESIGN = refuse(400, "INVALID_CATEGORY", "Design comments require Design to be selected.");
const TEXT_DATA_REQUIRED = refuse(400, "TEXT_DATA_REQUIRED", "Change the title or caption, or write a General Note.");
const COMMENT_REQUIRED = refuse(400, "COMMENT_REQUIRED", "Write feedback for at least one slide to send this back.");
const SUGGESTION_NEEDS_TEXT_DATA = refuse(400, "INVALID_SUGGESTION", "Title and caption suggestions require Text / Data to be selected.");
export const INVALID_ANCHOR: Refusal = refuse(400, "INVALID_ANCHOR", "Anchor coordinates must both be present and between 0 and 1.");
/** Unicode code points, not UTF-16 units: an emoji is one. */
export const codePoints = (s: string): number => Array.from(s).length;

/** `Text / Data, Design` (canonical order). */
export const categoryLabels = (categories: readonly ReviewCategory[]): string => categories.map((c) => CATEGORY_LABEL[c]).join(", ");

/**
 * The legacy note of a Design-only cycle, one line per comment in slide order: `Slide N [Design]: body`; `[Design] body` for a
 * submission with one target. (A {note}-only reject writes no rollup.)
 */
export function rollupNote(rows: readonly { position: number; body: string }[], targetCount: number): string {
  const sorted = [...rows].sort((a, b) => a.position - b.position);
  const tag = categoryLabels(["design"]);
  return sorted.map((r) => (targetCount === 1 ? `[${tag}] ${r.body}` : `Slide ${r.position} [${tag}]: ${r.body}`)).join("\n");
}

/** null = not a valid choice (not a list, an unknown or repeated value, more than two); else the choice in canonical order ([] when none was sent). */
export function canonicalCategories(raw: unknown): ReviewCategory[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > REVIEW_CATEGORIES.length) return null;
  if (raw.some((c) => !REVIEW_CATEGORIES.includes(c as ReviewCategory)) || new Set(raw).size !== raw.length) return null;
  return REVIEW_CATEGORIES.filter((c) => raw.includes(c));
}

/** The first 300 characters, never cutting an emoji (a surrogate pair) in half. */
export function excerptOf(s: string, max = EXCERPT_MAX): string {
  const cut = s.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) && s.length > max ? cut.slice(0, -1) : cut;
}

/** Postgres text cannot hold NUL: such a text is a 400 here, never a database error. */
export const hasNul = (s: string): boolean => s.includes("\u0000");
export const NUL_REFUSAL: Refusal = refuse(400, "INVALID_TEXT", "The text contains a character that cannot be saved.");

/** The person a "sent back" notice goes to: the submitter of the rejected snapshot, or null when that account is gone (nobody else is told instead). */
export const submitterOf = (id: string | null | undefined): string | null => (id && id !== DELETED_USER ? id : null);

/** A refusal found inside the transaction: throwing it rolls back every write made so far. */
class Refused extends Error {
  constructor(readonly refusal: Refusal) { super(refusal.body.error); }
}

const SUGGESTION_FIELDS = [["title", "Content title"], ["text", "Caption"]] as const;
const asText = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Both absent -> non-spatial (null, null); otherwise both finite numbers in [0,1]; anything else is refused. */
function anchorOf(c: { anchorX?: number | null; anchorY?: number | null }): { anchorX: number | null; anchorY: number | null } {
  const x = c.anchorX ?? null;
  const y = c.anchorY ?? null;
  if (x === null && y === null) return { anchorX: null, anchorY: null };
  const ok = typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1;
  if (!ok) throw new Refused(INVALID_ANCHOR);
  return { anchorX: x, anchorY: y };
}

export async function rejectWithComments(userId: string, workspaceId: string, id: string, input: RejectInput): Promise<Refusal | { job: unknown }> {
  const job = await prisma.postJob.findFirst({ where: { id, workspaceId }, select: { status: true, approvalStatus: true } });
  if (!job) return { status: 404, body: { error: "Job not found" } };
  if (job.status !== "draft" || job.approvalStatus !== "pending") return refuse(409, "NOT_PENDING", "Only posts awaiting review can be rejected");

  let outcome: { updated: unknown; effective: string; recipient: string | null; entry: { fields: string[]; changes: Record<string, { from: unknown; to: unknown }> } };
  try {
    outcome = await prisma.$transaction(async (tx) => {
      // The post first (then the submission), like every decision: a draft save arriving now waits, and its draft is read below
      await lockPost(tx, id);
      const sub = await tx.contentSubmission.findFirst({
        where: { postJobId: id, workspaceId, status: "pending" },
        orderBy: { number: "desc" },
        select: { id: true, submittedByUserId: true, content: true },
      });
      if (!sub) throw new Refused(refuse(409, "NOT_PENDING", "This post has no submission waiting for review."));
      if (sub.id !== input.submissionId) throw new Refused(refuse(409, "STALE_SUBMISSION", "This post was sent for review again. Reload the page to see the latest submission."));

      const targets = await tx.reviewSlideTarget.findMany({
        where: { submissionId: sub.id, workspaceId, postJobId: id },
        orderBy: { position: "asc" },
        select: { id: true, position: true },
      });
      // Every id is checked first, empty bodies included: unknown or foreign (other submission or workspace) ids look the same.
      // Many comments may name the same target: only membership matters.
      const positionOf = new Map(targets.map((t) => [t.id, t.position]));
      const requested = input.comments ?? [];
      for (const c of requested) {
        if (!positionOf.has(c.targetId)) throw new Refused(refuse(400, "INVALID_TARGET", "One of the comments does not belong to this submission."));
      }
      // The saved drafts: a named one must be of this submission (once, on its own slide); every other one is added as it is stored
      const drafts = await draftsOf(tx, { workspaceId, postJobId: id, submissionId: sub.id });
      const draftById = new Map(drafts.map((d) => [d.id, d]));
      const named = new Set<string>();
      for (const c of requested) {
        if (c.draftId === undefined) continue;
        const d = draftById.get(c.draftId);
        if (!d || named.has(d.id) || d.targetId !== c.targetId) throw new Refused(refuse(400, "INVALID_DRAFT", "One of the saved comments does not belong to this submission."));
        named.add(d.id);
      }
      const sent = [...requested, ...drafts.filter((d) => !named.has(d.id)).map((d) => ({ targetId: d.targetId, body: d.body, anchorX: d.anchorX, anchorY: d.anchorY }))];

      // What to revise: required, then every text is checked (NUL, length), then what each category needs
      if (input.revisionCategories === undefined || input.revisionCategories === null) throw new Refused(CATEGORY_REQUIRED);
      const categories = canonicalCategories(input.revisionCategories);
      if (categories === null) throw new Refused(INVALID_CATEGORY);
      if (categories.length === 0) throw new Refused(CATEGORY_REQUIRED);
      const wantsText = categories.includes("text_data");
      const wantsDesign = categories.includes("design");

      const generalNote = (input.generalNote ?? "").trim();
      if (hasNul(generalNote)) throw new Refused(NUL_REFUSAL);
      if (codePoints(generalNote) > NOTE_MAX) throw new Refused(refuse(400, "NOTE_TOO_LONG", `The General Note can be at most ${NOTE_MAX} characters.`));

      // Suggested title / caption: trimmed, the post's own bounds, and only what differs from the submitted snapshot is kept
      const snapshot = sub.content && typeof sub.content === "object" && !Array.isArray(sub.content) ? (sub.content as Record<string, unknown>) : {};
      const suggestions: { title?: string; text?: string } = {};
      for (const [key] of SUGGESTION_FIELDS) {
        const value = input.textSuggestions?.[key];
        if (value === undefined) continue;
        const trimmed = value.trim();
        if (hasNul(trimmed)) throw new Refused(NUL_REFUSAL);
        if (key === "title" && trimmed.length > TITLE_MAX) throw new Refused(refuse(400, "INVALID_SUGGESTION", `The suggested title can be at most ${TITLE_MAX} characters.`));
        if (trimmed !== asText(snapshot[key])) suggestions[key] = trimmed;
      }
      const changedFields = SUGGESTION_FIELDS.filter(([key]) => suggestions[key] !== undefined);

      const prepared = sent.map((c) => ({ targetId: c.targetId, position: positionOf.get(c.targetId)!, body: c.body.trim(), anchorX: c.anchorX, anchorY: c.anchorY }));
      // A comment sent AND saved as a draft (the same text on the same spot, once with its draftId, once without) is stored once.
      const seen = new Set<string>();
      const kept = prepared.filter((c) => {
        const key = JSON.stringify([c.targetId, c.body, c.anchorX ?? null, c.anchorY ?? null]);
        return c.body !== "" && !seen.has(key) && !!seen.add(key);
      }).sort((a, b) => a.position - b.position);
      if (kept.some((c) => hasNul(c.body))) throw new Refused(NUL_REFUSAL);
      if (kept.some((c) => codePoints(c.body) > COMMENT_MAX)) throw new Refused(refuse(400, "COMMENT_TOO_LONG", `A comment can be at most ${COMMENT_MAX} characters.`));
      const anchored = kept.map((c) => ({ ...c, ...anchorOf(c) }));

      if (changedFields.length > 0 && !wantsText) throw new Refused(SUGGESTION_NEEDS_TEXT_DATA);
      if (wantsText && changedFields.length === 0 && generalNote === "") throw new Refused(TEXT_DATA_REQUIRED);
      if (wantsDesign && anchored.length === 0) throw new Refused(COMMENT_REQUIRED);
      if (!wantsDesign && anchored.length > 0) throw new Refused(DESIGN_COMMENTS_NEED_DESIGN);

      // The legacy note (PostJob.reviewNote and ContentSubmission.note, never empty): the General Note, else the Design rollup, else a Text / Data summary
      const effective = generalNote || (anchored.length > 0 ? rollupNote(anchored, targets.length) : `${CATEGORY_LABEL.text_data} suggestions: ${changedFields.map(([, label]) => label).join(", ")}.`);
      const textSuggestions = changedFields.length > 0 ? (suggestions as Prisma.InputJsonObject) : undefined;

      const at = new Date();
      // Lock order is the post THEN the submission, like approvePost and the legacy rejectPost: the opposite order can deadlock with them.
      const updated = await tx.postJob
        .update({
          where: { id, status: "draft", approvalStatus: "pending" },
          data: { approvalStatus: "rejected", approvedSubmissionId: null, publishingSubmissionId: null, reviewNote: effective, reviewedByUserId: userId, reviewedAt: at },
          include: { targets: { select: TARGET_SELECT } },
        })
        .catch((err) => {
          if (isNoRow(err)) throw new Refused(ALREADY_ANSWERED);
          throw err;
        });
      // The exact submission, answered once: a double click or a concurrent decision matches no row and writes nothing.
      const marked = await tx.contentSubmission.updateMany({
        where: { id: sub.id, postJobId: id, workspaceId, status: "pending" },
        data: { status: "changes_requested", note: effective, revisionCategories: categories, generalNote: generalNote || null, textSuggestions, reviewedByUserId: userId, reviewedAt: at },
      });
      if (marked.count !== 1) throw new Refused(ALREADY_ANSWERED);
      // every saved draft is consumed here, whether it became a comment or was cleared: none may outlive the answer
      await tx.reviewCommentDraft.deleteMany({ where: { workspaceId, postJobId: id, submissionId: sub.id } });
      if (anchored.length > 0) {
        await tx.reviewComment.createMany({ data: anchored.map((c) => ({ workspaceId, submissionId: sub.id, targetId: c.targetId, authorId: userId, body: c.body, categories: ["design"], anchorX: c.anchorX, anchorY: c.anchorY })) });
      }

      // The history entry: what was asked (the values are cut to 500 characters by logActivity; the full text is in the submission row)
      const changes: Record<string, { from: unknown; to: unknown }> = { revisionCategories: { from: null, to: categoryLabels(categories) } };
      if (generalNote) changes.generalNote = { from: null, to: generalNote };
      if (changedFields.length > 0) changes.textSuggestions = { from: null, to: changedFields.map(([, label]) => label).join(", ") };
      if (anchored.length > 0) changes.slideComments = { from: null, to: `${anchored.length} slide comment${anchored.length === 1 ? "" : "s"} (slide${anchored.length === 1 ? "" : "s"} ${anchored.map((c) => c.position).join(", ")}): ${excerptOf(rollupNote(anchored, targets.length).replace(/\s*\n\s*/g, " / "), 100)}` };
      // the exact person who sent this submission; an account that is gone is told nobody (never the post's sender or author: they may be someone else)
      const recipient = submitterOf(sub.submittedByUserId);
      return { updated, effective, recipient, entry: { fields: Object.keys(changes), changes } };
    }, { timeout: 30_000 });
  } catch (err) {
    if (err instanceof Refused) return err.refusal;
    throw err;
  }

  // After the commit only: neither a failed audit row nor a failed notification can undo the rejection (both swallow their errors)
  await logActivity({ workspaceId, postJobId: id, actorId: userId, entries: [{ action: "rejected", note: outcome.effective, ...outcome.entry }] });
  if (outcome.recipient) await notify([{ workspaceId, userId: outcome.recipient, kind: "post_sent_back", postJobId: id, actorId: userId, note: excerptOf(outcome.effective) }]);
  return { job: outcome.updated };
}
