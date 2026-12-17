// The approver's My Task (owner and admin): the posts Marketing sent for review, and what the approver answered. The types
// of what GET /review-tasks sends, the calls, and the words of the page. The API sends data (who, when, how many); the
// sentences are written here.
import { apiFetch } from "./api";
import { formatTime, wibDateKey } from "./datetime";
import { formatPlanDate } from "./import-rows";
import { shortName } from "./dashboard-format";
import type { ContentStatusKey } from "./content-status";

export type ReviewState = "pending" | "approved" | "rejected";
export type ReviewTab = ReviewState | "all";

export const REVIEW_TABS: { id: ReviewTab; label: string }[] = [
  { id: "pending", label: "Pending approval" },
  { id: "approved", label: "Approved" },
  { id: "rejected", label: "Rejected" },
  { id: "all", label: "All" },
];

export interface ReviewCounts {
  pending: number;
  approved: number;
  rejected: number;
  all: number;
  approvedThisWeek: number;
  /** Pending posts that go live within a day, or already should have. */
  urgent: number;
}

export interface ReviewItem {
  id: string;
  title: string;
  scheduledFor: string | null;
  channels: string[];
  path: "A" | "B" | null;
  review: ReviewState;
  postStatus: string;
  submittedBy: string | null;
  submitCount: number;
  designer: string | null;
  attachments: { platform: string; format: string }[];
  reviewedBy: string | null;
  reviewedAt: string | null;
  note: string | null;
}

export interface ReviewList {
  counts: ReviewCounts;
  tab: ReviewTab;
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  items: ReviewItem[];
}

export interface BulkReviewResult {
  done: string[];
  skipped: { id: string; title: string; code: string; error: string }[];
}

export const fetchReviewTasks = (tab: ReviewTab, page: number) => apiFetch<ReviewList>(`/review-tasks?tab=${tab}&page=${page}`);

export const reviewBulk = (ids: string[], action: "approve" | "reject", note?: string) =>
  apiFetch<BulkReviewResult>("/jobs/review-bulk", { method: "POST", body: JSON.stringify({ ids, action, ...(note ? { note } : {}) }) });

// ── The table ───────────────────────────────────────────────────────────────

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The status key of each state, so the pill has the colours of the Content List: yellow, green, red. */
export const REVIEW_PILL: Record<ReviewState, ContentStatusKey> = { pending: "review", approved: "approved", rejected: "changes" };
export const REVIEW_LABEL: Record<ReviewState, string> = { pending: "Pending approval", approved: "Approved", rejected: "Rejected" };

/** Where the design came from. A post with neither a Studio design nor a designer's request carries the image Marketing uploaded. */
export const pathLabel = (path: ReviewItem["path"]): string => (path === "A" ? "Path A · Studio" : path === "B" ? "Path B · Designer" : "Own upload");

/**
 * A pending post whose go-live date is under a day away or has passed: the approver's urgent work. Mirrors the server's
 * `urgentWhere`, so a row is red exactly when it is counted on the card. No date is never urgent.
 */
export function isUrgent(item: Pick<ReviewItem, "review" | "scheduledFor">, now: Date): boolean {
  if (item.review !== "pending" || !item.scheduledFor) return false;
  const at = new Date(item.scheduledFor).getTime();
  return !Number.isNaN(at) && at - now.getTime() < DAY;
}

/** "Overdue" for a pending post whose time has passed, else nothing: the date itself says the rest. */
export const overdue = (item: Pick<ReviewItem, "review" | "scheduledFor">, now: Date): boolean =>
  item.review === "pending" && item.scheduledFor !== null && new Date(item.scheduledFor).getTime() < now.getTime();

/** "07 Mar 2026" and "08:00 WIB" as the two lines of the due cell; null for a post with no date. */
export function dueDate(iso: string | null): { day: string; time: string } | null {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  return { day: formatPlanDate(wibDateKey(at)), time: `${formatTime(at)} WIB` };
}

/** "LinkedIn PDF + Instagram PNG attached" from the package's files, or "" when there is none. */
export function attachedLine(attachments: ReviewItem["attachments"]): string {
  if (attachments.length === 0) return "";
  const name = (p: string) => (p === "linkedin" ? "LinkedIn" : p === "instagram" ? "Instagram" : p.charAt(0).toUpperCase() + p.slice(1));
  return `${attachments.map((a) => `${name(a.platform)} ${a.format.toUpperCase()}`).join(" + ")} attached`;
}

/** "28 Mar, 10:00" in WIB. */
const shortWhen = (iso: string): string => {
  const d = new Date(iso);
  return `${formatPlanDate(wibDateKey(d)).replace(/ \d{4}$/, "")}, ${formatTime(d)}`;
};

const PUBLISHED = new Set(["done", "post_done", "comment_done"]);
const FAILED = new Set(["failed", "post_failed", "comment_failed"]);

/** Where an approved post stands: scheduled for its time, published, failed, or being published right now. */
function afterApproval(item: ReviewItem): string {
  if (PUBLISHED.has(item.postStatus)) return "published";
  if (FAILED.has(item.postStatus)) return "failed to post";
  if (item.postStatus === "running" || item.postStatus === "posting") return "publishing now";
  if (item.postStatus === "post_unknown") return "needs a check";
  return item.scheduledFor ? `scheduled for ${shortWhen(item.scheduledFor)}` : "scheduled";
}

/**
 * The "Brief / notes" cell: what the approver needs to know about this row in one line.
 *  - pending: who sent it (and which round), who designed it (a designer's request), what is attached.
 *  - approved: who approved it, and where it stands now.
 *  - rejected: who sent it back, and the start of the note.
 */
export function briefLine(item: ReviewItem): string {
  const sender = item.submittedBy ? shortName(item.submittedBy) : "Marketing";
  if (item.review === "approved") {
    const by = item.reviewedBy ? ` by ${shortName(item.reviewedBy)}` : "";
    return `Approved${by} · ${afterApproval(item)}`;
  }
  if (item.review === "rejected") {
    const by = item.reviewedBy ? ` by ${shortName(item.reviewedBy)}` : "";
    return item.note ? `Sent back${by}: ${item.note}` : `Sent back${by}`;
  }
  const parts = [item.submitCount > 1 ? `Resubmitted by ${sender} after revision #${item.submitCount - 1}` : `Submitted by ${sender}`];
  if (item.designer) parts.push(`design by ${shortName(item.designer)}`);
  const attached = attachedLine(item.attachments);
  if (attached) parts.push(attached);
  return parts.join(" · ");
}

// ── Words of the page ───────────────────────────────────────────────────────

/** The line under "My tasks". */
export function reviewSubtitle(c: ReviewCounts): string {
  const head = c.pending === 0 ? "Nothing is waiting for your approval" : `${plural(c.pending, "post", "posts")} ${c.pending === 1 ? "is" : "are"} waiting for your approval`;
  return `${head} · Only owners and admins can approve or reject`;
}

/** The yellow banner above the table: shown only while something is waiting. */
export function reviewBanner(c: ReviewCounts): { title: string; body: string } | null {
  if (c.pending === 0) return null;
  return {
    title: `${plural(c.pending, "post", "posts")} ${c.pending === 1 ? "is" : "are"} waiting for your approval`,
    body: "Approve to schedule posting, or reject with a comment — the revision goes back to Marketing only.",
  };
}

/** "Showing 10 of 14 posts · sorted by go-live date" (the approved tab is sorted by when it was approved). */
export function reviewFooter(shown: number, total: number, tab: ReviewTab): string {
  return `Showing ${shown} of ${plural(total, "post", "posts")} · sorted by ${tab === "approved" ? "approval date" : "go-live date"}`;
}

/** What the row's checkbox and the bar say: "2 selected · 3 pending approval". */
export const barLine = (selected: number, pending: number): string => `${selected} selected · ${pending} pending approval`;

/** The toast after a bulk answer: what went through, and the first reason for what did not. */
export function bulkResultText(result: BulkReviewResult, action: "approve" | "reject"): { done: string | null; skipped: string | null } {
  const n = result.done.length;
  const done = n === 0 ? null : action === "approve" ? `Approved ${plural(n, "post", "posts")}: scheduled for their go-live dates.` : `Sent ${plural(n, "post", "posts")} back to Marketing with your note.`;
  const first = result.skipped[0];
  const skipped = first
    ? `Skipped ${result.skipped.length}: “${first.title}” — ${first.error}${result.skipped.length > 1 ? " and more." : ""}`
    : null;
  return { done, skipped };
}
