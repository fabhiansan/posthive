// Marketing's My Task (member): the person's own posts that need something from them, or that wait for someone else. The types
// of what GET /my-tasks sends, the call, and the words of the page. The API sends data (who, when, why); the sentences are
// written here.
import { apiFetch } from "./api";
import { formatTime, wibDateKey } from "./datetime";
import { formatPlanDate } from "./import-rows";
import { shortName } from "./dashboard-format";
import type { ContentStatusKey } from "./content-status";
import { platformLabel } from "./platforms";
import { isPastQuarter } from "./quarter";

export type MyTaskState = "sent_back" | "design_ready" | "failed" | "draft" | "in_review" | "with_designer" | "scheduled" | "published";
export type MyTaskTab = "todo" | "waiting" | "done" | "all";

export const MY_TASK_TABS: { id: MyTaskTab; label: string }[] = [
  { id: "todo", label: "To do" },
  { id: "waiting", label: "Waiting" },
  { id: "done", label: "Done" },
  { id: "all", label: "All" },
];

export interface MyTaskCounts {
  todo: number;
  waiting: number;
  done: number;
  all: number;
  /** Inside To do: the approver sent them back. */
  sentBack: number;
  /** Inside To do: the designer's work is here, ready to send. */
  designReady: number;
}

export interface MyTaskItem {
  id: string;
  title: string;
  scheduledFor: string | null;
  channels: string[];
  path: "A" | "B" | null;
  state: MyTaskState;
  postStatus: string;
  reviewer: string | null;
  note: string | null;
  designer: string | null;
  deadline: string | null;
  failedOn: string[];
}

export interface MyTaskList {
  counts: MyTaskCounts;
  tab: MyTaskTab;
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  items: MyTaskItem[];
}

export const fetchMyTasks = (tab: MyTaskTab, page: number) => apiFetch<MyTaskList>(`/my-tasks?tab=${tab}&page=${page}`);

// ── The table ───────────────────────────────────────────────────────────────

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The pill of each state, in the Content List's colours: yellow in review, red sent back or failed, green for a design that came back. */
export const MY_TASK_PILL: Record<MyTaskState, ContentStatusKey> = {
  sent_back: "changes",
  design_ready: "approved",
  failed: "failed",
  draft: "brief",
  in_review: "review",
  with_designer: "design",
  scheduled: "scheduled",
  published: "published",
};
export const MY_TASK_LABEL: Record<MyTaskState, string> = {
  sent_back: "Changes requested",
  design_ready: "Design ready",
  failed: "Failed",
  draft: "Draft",
  in_review: "In review",
  with_designer: "With designer",
  scheduled: "Scheduled",
  published: "Published",
};

/** The states where the person has something to do: the ones the To do tab holds. */
const TODO = new Set<MyTaskState>(["sent_back", "design_ready", "failed", "draft"]);
export const isTodo = (item: Pick<MyTaskItem, "state">): boolean => TODO.has(item.state);

/** Where the design came from. A post with neither a Studio design nor a designer's request carries the image Marketing uploaded. */
export const pathLabel = (path: MyTaskItem["path"]): string => (path === "A" ? "Path A · Studio" : path === "B" ? "Path B · Designer" : "Own upload");

/**
 * Where a row goes. A post the person must fix, send or finish opens the editor, which is where that is done. A failed post
 * opens the drawer (its Retry button is there), and a post that waits or is finished opens the drawer to read it. So does a post
 * of a quarter that is over: the editor would only say it is read-only.
 */
export const rowHref = (item: Pick<MyTaskItem, "id" | "state" | "scheduledFor">, now: Date = new Date()): string | null =>
  // a post the Admin sent back opens its Revision page (what to fix, and where); the others open the editor
  isTodo(item) && item.state !== "failed" && !isPastQuarter(item.scheduledFor, now) ? `/jobs/${encodeURIComponent(item.id)}/${item.state === "sent_back" ? "revision" : "edit"}` : null;

/** A draft that goes live within a day, or whose time has passed: the date is red, like the approver's urgent rows. */
export function isUrgent(item: Pick<MyTaskItem, "state" | "scheduledFor">, now: Date): boolean {
  if (!isTodo(item) || item.state === "failed" || !item.scheduledFor) return false;
  const at = new Date(item.scheduledFor).getTime();
  return !Number.isNaN(at) && at - now.getTime() < DAY;
}

/** "Overdue" for a draft or a post to fix whose go-live time has passed. */
export const overdue = (item: Pick<MyTaskItem, "state" | "scheduledFor">, now: Date): boolean =>
  isTodo(item) && item.state !== "failed" && item.scheduledFor !== null && new Date(item.scheduledFor).getTime() < now.getTime();

/** "07 Mar 2026" and "08:00 WIB" as the two lines of the due cell; null for a post with no date. */
export function dueDate(iso: string | null): { day: string; time: string } | null {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  return { day: formatPlanDate(wibDateKey(at)), time: `${formatTime(at)} WIB` };
}

/** "25 Mar" in WIB. */
const shortDay = (iso: string): string => formatPlanDate(wibDateKey(new Date(iso))).replace(/ \d{4}$/, "");

/**
 * The "Next step" cell: what the person does next, or what the post waits for, in one line.
 *  - sent back: the approver's note; design ready and a draft: send it (or schedule it when nobody approves);
 *  - failed: which platform and that Retry is in the drawer; in review and with a designer: who has it;
 *  - scheduled and published: nothing to do.
 */
export function nextStep(item: MyTaskItem, approvalRequired: boolean): string {
  const send = approvalRequired ? "send it for review" : "schedule it";
  switch (item.state) {
    case "sent_back": {
      const by = item.reviewer ? shortName(item.reviewer) : "The approver";
      return item.note ? `Fix: ${item.note} (${by})` : `Fix what ${by} asked for and send it again`;
    }
    case "design_ready":
      return `${item.designer ? `${shortName(item.designer)} sent the design` : "The design is ready"}: check it, then ${send}`;
    case "failed": {
      const where = item.failedOn.length > 0 ? ` on ${item.failedOn.map(platformLabel).join(", ")}` : "";
      return `Failed${where}: open it to retry`;
    }
    case "draft":
      return `Finish the post and ${send}`;
    case "in_review":
      return "Waiting for approval";
    case "with_designer": {
      const who = item.designer ? shortName(item.designer) : "the designer";
      return item.deadline ? `With ${who} · due ${shortDay(item.deadline)}` : `With ${who}`;
    }
    case "scheduled":
      return item.scheduledFor ? `Goes out ${shortDay(item.scheduledFor)}, ${formatTime(new Date(item.scheduledFor))}` : "Scheduled";
    default:
      return "Published";
  }
}

// ── Words of the page ───────────────────────────────────────────────────────

/** The line under "My tasks". */
export function myTaskSubtitle(c: MyTaskCounts): string {
  if (c.todo === 0) return "Nothing needs you right now · Posts you wrote or sent for review show here";
  return `${plural(c.todo, "post", "posts")} ${c.todo === 1 ? "needs" : "need"} your action · Posts you wrote or sent for review`;
}

/** The yellow banner above the table: what to do first. Shown only while something needs the person. */
export function myTaskBanner(c: MyTaskCounts): { title: string; body: string } | null {
  if (c.todo === 0) return null;
  const parts: string[] = [];
  if (c.sentBack > 0) parts.push(`${plural(c.sentBack, "post was", "posts were")} sent back with a note`);
  if (c.designReady > 0) parts.push(`${plural(c.designReady, "design is", "designs are")} ready`);
  return {
    title: `${plural(c.todo, "post", "posts")} ${c.todo === 1 ? "needs" : "need"} your action`,
    body: parts.length > 0 ? `${parts.join(" and ")}. Open a row to fix it and send it on.` : "Open a row to finish it and send it on.",
  };
}

/** "Showing 10 of 14 posts · soonest go-live first" (the done tab shows the latest first). */
export function myTaskFooter(shown: number, total: number, tab: MyTaskTab): string {
  return `Showing ${shown} of ${plural(total, "post", "posts")} · ${tab === "done" ? "latest go-live first" : "soonest go-live first"}`;
}
