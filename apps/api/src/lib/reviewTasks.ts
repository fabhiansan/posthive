// The approver's side of the review flow: "My Task" for the owner and the admin. A row is a post that Marketing sent for
// review (pending), that the approver answered (approved, rejected). Pure, so the rules are tested without a database;
// routes/reviewTasks.ts runs the queries. Like the other list views, a post leaves the server only as these fields: the
// content JSON never does, it can hold a whole design copy.
import type { Prisma } from "@prisma/client";
import { canvasInstanceIdOf } from "./canvasInstanceId.js";
import { channelsOf } from "./contentList.js";
import { addDays, contentOf, realDate, titleOf, wibKey, wibStart } from "./dashboardData.js";

/** Rows in a page of the My Task table, as the design draws it. */
export const REVIEW_PAGE_SIZE = 10;
/** A post that goes live within this long (or already should have) and is still unanswered is urgent. */
export const URGENT_HOURS = 24;
/** The longest a sent-back note shows in a row; the full note is in the drawer. */
const NOTE_PREVIEW = 160;

export const REVIEW_TABS = ["pending", "approved", "rejected", "all"] as const;
export type ReviewTab = (typeof REVIEW_TABS)[number];
export const isReviewTab = (value: unknown): value is ReviewTab => REVIEW_TABS.includes(value as ReviewTab);

type Where = Prisma.PostJobWhereInput;

/** Waiting for the approver: still a draft, sent for review. */
export const pendingWhere: Where = { status: "draft", approvalStatus: "pending" };
/** Sent back with a note: a draft until Marketing edits it. */
export const rejectedWhere: Where = { status: "draft", approvalStatus: "rejected" };

export function reviewTabWhere(tab: ReviewTab): Where {
  switch (tab) {
    case "pending":
      return pendingWhere;
    case "approved":
      return { approvalStatus: "approved" };
    case "rejected":
      return rejectedWhere;
    default:
      return { OR: [pendingWhere, { approvalStatus: "approved" }, rejectedWhere] };
  }
}

/** Unanswered posts go live soonest first (no date last); approved ones newest approval first. */
export function reviewOrder(tab: ReviewTab): Prisma.PostJobOrderByWithRelationInput[] {
  if (tab === "approved") return [{ reviewedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }];
  return [{ scheduledFor: { sort: "asc", nulls: "last" } }, { id: "asc" }];
}

/**
 * Pending posts that go live within a day, or whose time has passed. The epoch is the MCP and the public API's "no date",
 * not 1 January 1970, so it is no deadline: a post with no date is never urgent.
 */
export function urgentWhere(now: Date): Where {
  return { ...pendingWhere, scheduledFor: { gt: new Date(1), lt: new Date(now.getTime() + URGENT_HOURS * 3_600_000) } };
}

/** Monday 00:00 WIB of the week `now` is in (the app plans in WIB, and a week starts on Monday). */
export function wibWeekStart(now: Date): Date {
  const key = wibKey(now);
  const sunday0 = new Date(`${key}T00:00:00Z`).getUTCDay();
  return wibStart(addDays(key, -((sunday0 + 6) % 7)));
}

export interface ReviewCounts {
  pending: number;
  approved: number;
  rejected: number;
  all: number;
  approvedThisWeek: number;
  urgent: number;
}

/** The three tab counts out of one `groupBy status, approvalStatus`; the rest are their own counts. */
export function bucketReview(groups: { status: string; approvalStatus: string | null; _count: number }[]): Pick<ReviewCounts, "pending" | "approved" | "rejected" | "all"> {
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  for (const g of groups) {
    if (g.approvalStatus === "approved") approved += g._count;
    else if (g.status === "draft" && g.approvalStatus === "pending") pending += g._count;
    else if (g.status === "draft" && g.approvalStatus === "rejected") rejected += g._count;
  }
  return { pending, approved, rejected, all: pending + approved + rejected };
}

export const REVIEW_SELECT = {
  id: true,
  status: true,
  approvalStatus: true,
  scheduledFor: true,
  content: true,
  submitCount: true,
  reviewNote: true,
  reviewedAt: true,
  submittedBy: { select: { name: true } },
  reviewedBy: { select: { name: true } },
  user: { select: { name: true } },
  targets: { select: { account: { select: { platform: true } } } },
  designRequest: { select: { assignee: { select: { name: true } } } },
  // the package the approver is asked about; an older, answered snapshot is not the row's business
  submissions: { where: { status: "pending" }, orderBy: { number: "desc" }, take: 1, select: { artifacts: true } },
} satisfies Prisma.PostJobSelect;

export type ReviewRow = Prisma.PostJobGetPayload<{ select: typeof REVIEW_SELECT }>;

export interface ReviewItem {
  id: string;
  title: string;
  /** ISO instant; null for a post with no date. */
  scheduledFor: string | null;
  channels: string[];
  /** A: a Studio design. B: a designer's request. null: Marketing uploaded its own image. */
  path: "A" | "B" | null;
  review: "pending" | "approved" | "rejected";
  /** The post's own status: for an approved one, whether it is scheduled, out or failed. */
  postStatus: string;
  /** The person who sent it for review; the author when that was not recorded. */
  submittedBy: string | null;
  /** How many times it was sent: 1 is the first. */
  submitCount: number;
  designer: string | null;
  /** What the pending package holds, one per channel. */
  attachments: { platform: string; format: string }[];
  reviewedBy: string | null;
  reviewedAt: string | null;
  /** The start of the sent-back note. */
  note: string | null;
}

/** The artifacts column is JSON: read the two words a row needs, and nothing else, from whatever is stored. */
export function attachmentsOf(artifacts: unknown): ReviewItem["attachments"] {
  if (!Array.isArray(artifacts)) return [];
  return artifacts.flatMap((a) => {
    const { platform, format } = (a ?? {}) as Record<string, unknown>;
    return typeof platform === "string" && typeof format === "string" ? [{ platform, format }] : [];
  });
}

/** A: a Studio design. B: a designer's request. null: Marketing uploaded its own image. Read from the post's live content. */
export function reviewPathOf(content: Record<string, unknown>, hasDesignRequest: boolean): "A" | "B" | null {
  const designed = Array.isArray(content.canvasDesigns) && content.canvasDesigns.length > 0;
  return hasDesignRequest ? "B" : canvasInstanceIdOf(content.canvasInstanceId) || designed ? "A" : null;
}

export function toReviewItem(row: ReviewRow): ReviewItem {
  const content = contentOf(row.content);
  return {
    id: row.id,
    title: titleOf(content),
    scheduledFor: realDate(row.scheduledFor)?.toISOString() ?? null,
    channels: channelsOf(content, row.targets),
    path: reviewPathOf(content, Boolean(row.designRequest)),
    review: row.approvalStatus === "approved" ? "approved" : row.approvalStatus === "rejected" ? "rejected" : "pending",
    postStatus: row.status,
    submittedBy: row.submittedBy?.name ?? row.user?.name ?? null,
    submitCount: row.submitCount,
    designer: row.designRequest?.assignee?.name ?? null,
    attachments: attachmentsOf(row.submissions[0]?.artifacts),
    reviewedBy: row.reviewedBy?.name ?? null,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    note: row.approvalStatus === "rejected" && row.reviewNote ? row.reviewNote.slice(0, NOTE_PREVIEW) : null,
  };
}
