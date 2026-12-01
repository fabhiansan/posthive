// Who may edit a post, and when an edit sends it back out of design review.
// Pure so the rules are testable without the database.
import { PAST_QUARTER, isPastQuarter, pastQuarterMessage } from "./quarter.js";

export interface EditableJobState {
  status: string;
  approvalStatus: string | null;
  /** Dated in a quarter that is over: read-only (lib/quarter.ts). Left out, nothing is locked. */
  scheduledFor?: Date | null;
}

export type EditCheck = { ok: true } | { ok: false; status: 403 | 409; error: string; code?: string };

const MANAGE = new Set(["owner", "admin", "designer"]);

/** What every write path answers when Marketing tries to change a post that is waiting for the admin (Step 5). */
export const IN_REVIEW_MESSAGE = "This post is in review. It is read-only until the admin approves it or sends it back.";
export const IN_REVIEW = { status: 403, body: { error: IN_REVIEW_MESSAGE, code: "IN_REVIEW" } };

/** And once the admin approved it: the post is queued, so Marketing cannot change it any more. */
const APPROVED_MESSAGE = "Approved posts are locked. Ask an admin to change them.";
export const APPROVED = { status: 403, body: { error: APPROVED_MESSAGE, code: "FORBIDDEN" } };

/**
 * Admin/owner: any draft or scheduled post, but only while the workspace has approval off: with approval on they review
 * and Marketing edits.
 * Marketing (member): any draft, whoever made it, and only before approval — draft, in review or rejected. A quarter
 * plan is imported by one person and kept by the team, so a draft belongs to the workspace, not to its uploader.
 * Design team and unknown roles: never.
 */
export function canEditJob(role: string | null | undefined, job: EditableJobState, approvalRequired: boolean): EditCheck {
  if (job.status !== "pending" && job.status !== "draft") {
    return { ok: false, status: 409, error: `Cannot edit a job with status "${job.status}"` };
  }
  if (role !== "member" && !((role === "owner" || role === "admin") && !approvalRequired)) {
    return { ok: false, status: 403, error: "Your role cannot edit content.", code: "FORBIDDEN" };
  }
  // A quarter that is over: its posts can be read (Plan Quartal) but not changed, by anyone who edits
  if (isPastQuarter(job.scheduledFor)) {
    return { ok: false, status: 409, error: pastQuarterMessage(job.scheduledFor as Date), code: PAST_QUARTER };
  }
  if (role === "member" && job.status === "pending") {
    return { ok: false, status: 403, error: APPROVED_MESSAGE, code: "FORBIDDEN" };
  }
  // In review: read-only for Marketing until the admin decides. The page hides the form too, but the rule lives here so a
  // stale tab, a Studio autosave or a hand-made request cannot slip through (Step 5).
  if (role === "member" && job.approvalStatus === "pending") {
    return { ok: false, status: 403, error: IN_REVIEW_MESSAGE, code: "IN_REVIEW" };
  }
  return { ok: true };
}

/**
 * The Canvas design a post opened from a template. Opening the Studio saves these two; that is not an edit of the post, so it
 * never sends it back out of review (`sameContent` ignores them). A COPY of a post must not keep them: two posts would share
 * one Studio design, and editing it for one would change the other.
 */
export const CANVAS_KEYS = ["canvasInstanceId", "canvasTemplateId"] as const;

/** The content JSON without the Studio link; the very same string when it has none (a copy is not re-formatted). */
export function withoutCanvasKeys(content: string): string {
  try {
    const parsed = JSON.parse(content) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return content;
    const copy = { ...(parsed as Record<string, unknown>) };
    if (!CANVAS_KEYS.some((k) => k in copy)) return content;
    for (const k of CANVAS_KEYS) delete copy[k];
    return JSON.stringify(copy);
  } catch {
    return content;
  }
}

// Drops empty values and sorts keys, so `perAccount: {}` or `mediaUrls: []` that the
// edit form always sends does not count as a change against content that omits them.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = canonical((value as Record<string, unknown>)[key]);
      const empty = v === undefined || v === null || v === "" ||
        (Array.isArray(v) && v.length === 0) ||
        (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0);
      if (!empty) out[key] = v;
    }
    return out;
  }
  return value;
}

/** True when two content JSON strings carry the same meaningful values, leaving out the top-level `ignore` keys. */
export function sameContent(a: string, b: string, ignore: readonly string[] = []): boolean {
  const without = (json: string): unknown => {
    const v = JSON.parse(json) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const copy = { ...(v as Record<string, unknown>) };
      for (const key of ignore) delete copy[key];
      return copy;
    }
    return v;
  };
  try {
    return JSON.stringify(canonical(without(a))) === JSON.stringify(canonical(without(b)));
  } catch {
    return a === b;
  }
}

/**
 * Changing content (title, caption, media, accounts, type) pulls a submitted or rejected draft
 * back to a plain draft, so it must be re-sent. A date-only change never does.
 * Manage roles edit without resetting the review.
 */
export function shouldResetReview(role: string | null | undefined, job: EditableJobState, contentChanged: boolean): boolean {
  if (!contentChanged) return false;
  if (role && MANAGE.has(role)) return false;
  return job.status === "draft" && (job.approvalStatus === "pending" || job.approvalStatus === "rejected");
}
