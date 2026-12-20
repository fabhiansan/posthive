// Marketing's "My Task": the posts of the person that need something from them, or that wait for someone else. A row is a post
// they wrote, sent for review, or asked a designer for. Pure, so the rules are tested without a database; routes/myTasks.ts runs
// the queries. Like the other list views, a post leaves the server only as these fields: the content JSON never does.
import type { Prisma } from "@prisma/client";
import { channelsOf } from "./contentList.js";
import { contentOf, plainDraft, realDate, titleOf } from "./dashboardData.js";
import { STATUS_GROUPS } from "./jobFilters.js";
import { pendingWhere, rejectedWhere } from "./reviewTasks.js";

/** Rows in a page of the table, as in the approver's My Task. */
export const MY_TASK_PAGE_SIZE = 10;
/** An own draft that goes live within this many days (or already should have) is something to do: send it. */
export const DUE_DAYS = 7;
/** The longest an approver's note shows in a row; the full note is in the drawer. */
const NOTE_PREVIEW = 160;

export const MY_TASK_TABS = ["todo", "waiting", "done", "all"] as const;
export type MyTaskTab = (typeof MY_TASK_TABS)[number];
export const isMyTaskTab = (value: unknown): value is MyTaskTab => MY_TASK_TABS.includes(value as MyTaskTab);

/** What a post is waiting for, in the order a row is classified. */
export type MyTaskState = "sent_back" | "design_ready" | "failed" | "draft" | "in_review" | "with_designer" | "scheduled" | "published";

type Where = Prisma.PostJobWhereInput;

/** The posts of one person: the one they wrote, the one they sent for review, the one they asked a designer for. */
export function mineWhere(me: string): Where {
  return { OR: [{ userId: me }, { submittedById: me }, { designRequest: { is: { createdById: me } } }] };
}

const withRequest = (status: string): Where => ({ designRequest: { is: { status } } });

/** A plain draft the designer delivered: the next step is to send it. */
// (revision_submitted on a plain draft: the post was reopened after the designer answered a revision, so the design is here too;
// while it is still rejected it is sent back, which plainDraft leaves out)
export const designReadyWhere: Where = { AND: [plainDraft, { OR: [withRequest("done"), withRequest("revision_submitted")] }] };
/** A plain draft with the designer: nothing to do until it comes back. */
const withDesignerWhere: Where = { AND: [plainDraft, withRequest("sent")] };
const failedWhere: Where = { status: { in: [...STATUS_GROUPS.failed] } };
const scheduledWhere: Where = { status: { in: [...STATUS_GROUPS.pending] } };
const publishedWhere: Where = { status: { in: [...STATUS_GROUPS.done] } };

/**
 * A plain draft, not with a designer and not delivered by one, that goes live within a week or whose time has passed.
 * No date, and the epoch the public API and MCP store for "no date", are not due. A past draft that came in with a plan file
 * is an archive on purpose (the import saves old dates as drafts), so it is left out, as the dashboard does.
 */
export function dueDraftWhere(now: Date): Where {
  return {
    AND: [
      plainDraft,
      { NOT: { designRequest: { is: { status: { in: ["sent", "done", "revision_submitted"] } } } } },
      {
        OR: [
          { scheduledFor: { gte: now, lt: new Date(now.getTime() + DUE_DAYS * 86_400_000) } },
          { importKey: null, scheduledFor: { gt: new Date(1), lt: now } },
        ],
      },
    ],
  };
}

/** Sent back, the design is here, it failed, or it is due: what the person has to do. */
export const todoWhere = (now: Date): Where => ({ OR: [rejectedWhere, designReadyWhere, failedWhere, dueDraftWhere(now)] });
/** Sent for review, or with the designer: the ball is in someone else's court. */
export const waitingWhere: Where = { OR: [pendingWhere, withDesignerWhere] };
/** Scheduled or published: nothing left to do. */
export const doneWhere: Where = { OR: [scheduledWhere, publishedWhere] };

/** Every post of the person that is one of the three tabs, plus a plain draft that is not due yet (the Content List lists it too). */
export const allWhere = (now: Date): Where => ({ OR: [todoWhere(now), waitingWhere, doneWhere, plainDraft] });

export function myTaskTabWhere(tab: MyTaskTab, now: Date): Where {
  switch (tab) {
    case "todo":
      return todoWhere(now);
    case "waiting":
      return waitingWhere;
    case "done":
      return doneWhere;
    default:
      return allWhere(now);
  }
}

/** What is due soonest first (no date last); a finished post, the latest first. */
export function myTaskOrder(tab: MyTaskTab): Prisma.PostJobOrderByWithRelationInput[] {
  if (tab === "done") return [{ scheduledFor: { sort: "desc", nulls: "last" } }, { id: "asc" }];
  return [{ scheduledFor: { sort: "asc", nulls: "last" } }, { id: "asc" }];
}

export interface MyTaskCounts {
  todo: number;
  waiting: number;
  done: number;
  all: number;
  /** Inside To do: sent back by the approver. */
  sentBack: number;
  /** Inside To do: the designer's work is here, ready to send. */
  designReady: number;
}

export const MY_TASK_SELECT = {
  id: true,
  status: true,
  approvalStatus: true,
  scheduledFor: true,
  content: true,
  reviewNote: true,
  reviewedBy: { select: { name: true } },
  targets: { select: { status: true, account: { select: { platform: true } } } },
  designRequest: { select: { status: true, deadline: true, assignee: { select: { name: true } } } },
} satisfies Prisma.PostJobSelect;

export type MyTaskRow = Prisma.PostJobGetPayload<{ select: typeof MY_TASK_SELECT }>;

export interface MyTaskItem {
  id: string;
  title: string;
  /** ISO instant; null for a post with no date. */
  scheduledFor: string | null;
  channels: string[];
  /** A: a Studio design. B: a designer's request. null: Marketing uploaded its own image. */
  path: "A" | "B" | null;
  state: MyTaskState;
  /** The post's own status, for the drawer's wording. */
  postStatus: string;
  /** The approver who sent it back, with the start of their note. */
  reviewer: string | null;
  note: string | null;
  designer: string | null;
  /** ISO instant: when the designer owes the design. */
  deadline: string | null;
  /** The platforms that did not publish. */
  failedOn: string[];
}

/** One word for what the post is waiting for. A draft is classified by the approval first, then by the design request. */
export function stateOf(row: Pick<MyTaskRow, "status" | "approvalStatus" | "designRequest">): MyTaskState {
  if (row.status === "draft") {
    if (row.approvalStatus === "rejected") return "sent_back";
    if (row.approvalStatus === "pending") return "in_review";
    if (row.designRequest?.status === "done" || row.designRequest?.status === "revision_submitted") return "design_ready";
    if (row.designRequest?.status === "sent") return "with_designer";
    return "draft";
  }
  if ((STATUS_GROUPS.failed as readonly string[]).includes(row.status)) return "failed";
  if ((STATUS_GROUPS.done as readonly string[]).includes(row.status)) return "published";
  return "scheduled";
}

export function toMyTaskItem(row: MyTaskRow): MyTaskItem {
  const content = contentOf(row.content);
  const designed = Array.isArray(content.canvasDesigns) && content.canvasDesigns.length > 0;
  const state = stateOf(row);
  return {
    id: row.id,
    title: titleOf(content),
    scheduledFor: realDate(row.scheduledFor)?.toISOString() ?? null,
    channels: channelsOf(content, row.targets),
    path: row.designRequest ? "B" : content.canvasInstanceId || designed ? "A" : null,
    state,
    postStatus: row.status,
    reviewer: state === "sent_back" ? row.reviewedBy?.name ?? null : null,
    note: state === "sent_back" && row.reviewNote ? row.reviewNote.slice(0, NOTE_PREVIEW) : null,
    designer: row.designRequest?.assignee?.name ?? null,
    deadline: row.designRequest?.deadline ? row.designRequest.deadline.toISOString() : null,
    failedOn: state === "failed" ? [...new Set(row.targets.filter((t) => t.status === "post_failed" || t.status === "comment_failed" || t.status === "post_unknown").flatMap((t) => (t.account ? [t.account.platform] : [])))] : [],
  };
}
