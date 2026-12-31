// What the Content List page says and how it groups: the API's answer, the six statuses a post can be in, the tabs
// a role sees, and the short texts (the subtitle, the banner, a link shortened for a table cell).
// Pure, so it is tested without a screen; the page and components/content-list read it.
import type { SupportingAsset } from "@/lib/post-editor";
import { productionOf, publicationOf } from "./dashboard-data";
import { visibleDays, type CalendarView } from "./calendar-range";
import type { ContentStatusKey } from "./content-status";
import { formatPlanDate } from "./import-rows";
import { monthTitle, shortName } from "./dashboard-format";
import { isPastQuarter, quarterIsOver, quarterLabel, quarterSpan } from "./quarter";
import { formatTime, wibDateKey } from "./datetime";
import type { MissingField } from "./submitReadiness";

// ── The API's answer ────────────────────────────────────────────────────────

export type ListFilter = "all" | "draft" | "review" | "rejected" | "pending" | "done" | "failed";

export type ListCounts = Record<ListFilter, number>;

export interface ListItem {
  id: string;
  status: string;
  approvalStatus: string | null;
  scheduledFor: string | null;
  title: string;
  caption: string;
  channels: string[];
  sourceRow: number | null;
  link: string | null;
  designCopy: string;
  copywritingHeadline?: string;
  category: string | null;
}

/** One quarter pill of the list: "2026-Q1" and the posts dated in it. */
export interface QuarterPill {
  key: string;
  count: number;
}

/** The plan a list is about: the file, who imported it when, and how many of its posts the person sees. */
export interface PlanCardData {
  id: string;
  name: string;
  fileName: string;
  importedAt: string;
  importedBy: { name: string; avatarUrl: string | null } | null;
  count: number;
}

export interface ListAnswer {
  items: ListItem[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  counts: ListCounts;
  /** The quarter the list is about ("2026-Q1"); null when it is about one plan. */
  quarter: string | null;
  /** Only when asked for (meta=1): the quarter pills, newest first. */
  quarters?: QuarterPill[];
  /** Only when asked for: the plan of the quarter (or the asked plan); null = none. */
  plan?: PlanCardData | null;
}

export interface ActivityEntry {
  /** `needs_check`: a channel may have published it but did not say so (not a failure). */
  kind: "imported" | "created" | "approved" | "revision" | "failed" | "needs_check";
  by: string | null;
  at: string | null;
  note: string | null;
  channel: string | null;
}

export interface MediaItem { url: string; kind: "image" | "video"; poster?: string }

const VIDEO_FILE = /\.(mp4|mov|m4v|webm)(\?.*)?$/i;
const SAFE_FILE = /^(?:\/uploads\/(?:[\w-]+\/)?[\w-]+\.\w+|https?:\/\/.*)$/i;
const safeFile = (url: unknown): url is string => {
  if (typeof url !== "string" || url.length > 500 || !SAFE_FILE.test(url) || url.includes(".canvas-private")) return false;
  try { return !new URL(url, "http://x").pathname.startsWith("/canvas/"); } catch { return false; }
};

/** What a Direct Upload post's preview draws, in order: the server's items (else its pictures), minus anything unsafe or private. */
export function directUploadItems(post: Pick<PostDetail, "media" | "mediaItems">): MediaItem[] {
  const items: MediaItem[] = post.mediaItems ?? post.media.map((url) => ({ url, kind: "image" as const }));
  return items.flatMap((m): MediaItem[] => {
    if (!safeFile(m.url) || VIDEO_FILE.test(m.url) !== (m.kind === "video")) return [];
    if (m.kind === "image") return [{ url: m.url, kind: "image" }];
    return [safeFile(m.poster) && !VIDEO_FILE.test(m.poster) ? { url: m.url, kind: "video", poster: m.poster } : { url: m.url, kind: "video" }];
  });
}

export interface PostDetail extends ListItem {
  assets?: { link: string | null; text: string };
  supportingAssets?: SupportingAsset[];
  copywritingBody?: string;
  copywritingDescription?: string;
  designPath?: "A" | "B" | null;
  /** Explicit server value from the editor; null/absent for legacy, other, import and API posts. */
  designSource?: "direct_upload" | null;
  /** Has a Studio design: it is sent from the editor, which draws the design's files. */
  studio?: boolean;
  designInfo?: { brief: string; referenceUrl: string | null; sentAt: string | null; revisionNote: string | null; designerNote: string | null; inProgress: boolean; history: { kind: "submitted" | "revision" | "review_submitted" | "approved" | "returned"; at: string; by: string | null; figmaUrl: string | null; note: string | null }[] } | null;
  pillar: string | null;
  owner: string | null;
  accounts: { platform: string; displayName: string }[];
  caption: string;
  captionLength: number;
  commentText: string | null;
  media: string[];
  /** Direct Upload only: the post's files in saved order, a video with its still when it has one. */
  mediaItems?: MediaItem[];
  reviewNote: string | null;
  source: { fileName: string; importedAt: string } | null;
  activity: ActivityEntry[];
  /** Who changed what and when (owner, admin and Marketing only; the design team gets none). */
  history?: HistoryEntry[];
  /** The viewer made this post. */
  mine: boolean;
  /** What the post still lacks before it can be sent for review (the server's own rule); empty = complete. */
  missing: MissingField[];
  format: "single" | "carousel" | null;
  /** The link to the customised design that Marketing saved. */
  designFigmaUrl: string | null;
  /** The request to a designer, when there is one; `deadline` is an ISO instant, or null (a saved brief may have none). `doneAt` only for a done one. */
  designRequest: { status: string; assignee: string | null; deadline: string | null; doneAt: string | null } | null;
  /** Sends whose outcome is unknown (target status `post_unknown`): a person must check the platform. Absent from an older server. */
  checks?: PublishCheck[];
  /** Path A (Canvas Studio) is exactly `requiresApprovedSubmission === true`; `approvedSubmissionId` only says which submission was approved. */
  requiresApprovedSubmission?: boolean;
  approvedSubmissionId?: string | null;
  /** The immutable snapshot a no-approval Canvas post publishes (status `publish_ready`); never an approval. */
  publishingSubmissionId?: string | null;
  /** The server's effective policy for this post's workspace; absent from an older server. */
  approvalRequired?: boolean;
  /** The source template's designer, as the server resolved it. */
  canvasDesignerName?: string | null;
  /** Newest number first from the server; read defensively. `artifacts` is unchecked JSON (see lib/design-preview.ts). */
  submissions?: PostSubmission[];
}

/**
 * A workspace without review has no approval to show. Old pending/rejected fields on a draft, and the approved mark of a
 * post scheduled from a publish_ready snapshot, are not an admin's decision: they are read as "no review". `false` is the
 * server's word; absent (an older server) keeps the post as it came. A plain (Path B) draft that was sent back stays sent back:
 * the server refuses to schedule it until its content is edited, so its note and Revision requested are real.
 */
export function withoutStaleReview(post: PostDetail): PostDetail {
  if (post.approvalRequired !== false) return post;
  const pathA = post.requiresApprovedSubmission === true || post.studio === true;
  const stale = post.approvalStatus === "pending" || (post.approvalStatus === "rejected" && pathA) || (post.approvalStatus === "approved" && Boolean(post.publishingSubmissionId));
  if (!stale) return post;
  return { ...post, approvalStatus: null, reviewNote: null, activity: post.activity.filter((e) => e.kind !== "approved"), submissions: Array.isArray(post.submissions) ? post.submissions.filter((s) => s.status === "publish_ready") : post.submissions };
}

export interface PostSubmission {
  id: string;
  number: number;
  status: string;
  artifacts: unknown;
  canvasInstanceId: string | null;
}

export interface PublishCheck {
  targetId: string;
  platform: string;
  account: string;
  error: string | null;
}

// ── The six statuses ────────────────────────────────────────────────────────

/** The names of the content list's statuses. The dashboard's "In review" is "In Review" here, as in the design. */
export const LIST_STATUS: Record<ListFilter, string> = {
  all: "All content",
  draft: "Draft",
  review: "In Review",
  rejected: "Revision Required",
  pending: "Ready to Publish",
  done: "Published",
  failed: "Failed",
};

/** The tab a post is under, which is also its status in this list. */
export function filterOf(post: { status: string; approvalStatus: string | null }): Exclude<ListFilter, "all"> {
  const outcome = publicationOf(post);
  if (outcome === "scheduled") return "pending";
  if (outcome === "published") return "done";
  if (outcome === "failed") return "failed";
  const stage = productionOf(post);
  return stage === "review" ? "review" : stage === "changes" ? "rejected" : "draft";
}

/** The dashboard's status key for each status of the list: its pill's colour and dot. The calendar's legend reads the same map. */
export const PILL_OF: Record<Exclude<ListFilter, "all">, ContentStatusKey> = {
  draft: "brief",
  review: "review",
  rejected: "changes",
  pending: "approved",
  done: "published",
  failed: "failed",
};

/**
 * A post's card on the calendar: the colour of its status's dot as a full 1px stroke, and a soft tint of it behind. The
 * card carries the same colour as its dot, so the status reads across a whole month. Written out so Tailwind sees every
 * class; the card adds `border` for the width.
 */
export const CARD_TONE: Record<Exclude<ListFilter, "all">, string> = {
  draft: "border-neutral-200 bg-neutral-200/15",
  review: "border-brand-600 bg-brand-600/8",
  rejected: "border-status-changes bg-status-changes/8",
  pending: "border-green-600 bg-green-600/8",
  done: "border-blue-600 bg-blue-600/8",
  failed: "border-red-600 bg-red-600/8",
};

/** The dashboard's status key for the same post, for its pill (colour and dot). */
export const pillOf = (post: { status: string; approvalStatus: string | null }): ContentStatusKey => PILL_OF[filterOf(post)];

/** The status as the list names it. */
export const statusOfPost = (post: { status: string; approvalStatus: string | null }): string => LIST_STATUS[filterOf(post)];

// ── What a role sees ────────────────────────────────────────────────────────

export interface RoleView {
  canEditContent: boolean;
  canReview: boolean;
  canSubmitOwn: boolean;
}

/**
 * The statuses a role has cards and tabs for, in the order of the design. Review-only roles (the design team) make
 * no drafts, so they have no Draft; Revision Required is the maker's, so only the people who submit see it.
 */
export function visibleFilters(role: RoleView): Exclude<ListFilter, "all">[] {
  return [
    ...(role.canEditContent ? (["draft"] as const) : []),
    ...(role.canReview || role.canSubmitOwn ? (["review"] as const) : []),
    ...(role.canSubmitOwn ? (["rejected"] as const) : []),
    "pending",
    "done",
    "failed",
  ];
}

/** The tab a link asks for (`/jobs?filter=review`): only one this role has, else All. */
export function filterFromQuery(raw: string | null, filters: readonly ListFilter[]): ListFilter {
  return raw !== null && (filters as readonly string[]).includes(raw) ? (raw as ListFilter) : "all";
}

// ── Short texts ─────────────────────────────────────────────────────────────

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "docs.google.com/.../env-enforcement": an address short enough for one line of a cell. */
export function shortLink(url: string): string {
  try {
    const u = new URL(url);
    const parts = u.pathname.split("/").filter(Boolean);
    const last = parts.at(-1);
    return `${u.hostname}${last ? `/…/${last}` : ""}`;
  } catch {
    return url;
  }
}

/** "07 Mar 2026 · 08:00" in WIB. */
export function listDate(iso: string): string {
  const d = new Date(iso);
  return `${formatPlanDate(wibDateKey(d))} · ${formatTime(d)}`;
}

/** The line under the title: the quarter the list is about ("44 posts from your Q1 2026 plan · Jan – Mar 2026"), or the plan. */
export function listSubtitle(counts: ListCounts, quarter: string | null, plan: PlanCardData | null | undefined): string {
  // no quarter: one plan, or (no plan card) Revision Required across every quarter
  if (quarter === null) return plan ? `${plural(counts.all, "post", "posts")} from ${plan.name}.` : `${plural(counts.all, "post", "posts")} across all your quarters.`;
  if (counts.all === 0) return `No posts are dated in ${quarterLabel(quarter)} yet · ${quarterSpan(quarter)}`;
  return `${plural(counts.all, "post", "posts")} from your ${quarterLabel(quarter)} plan · ${quarterSpan(quarter)}`;
}

/** The yellow banner shows while everything of the plan on screen is still a draft, and its quarter is not over (nothing can be edited after). */
export const showDraftBanner = (counts: ListCounts, plan: PlanCardData | null | undefined, quarter: string | null, now: Date = new Date()): boolean =>
  Boolean(plan) && counts.all > 0 && counts.draft === counts.all && !(quarter !== null && quarterIsOver(quarter, now));

/** "60 Draft", "2 In Review": how the posts split over the statuses, the ones that have any. */
const statusSplit = (counts: ListCounts): string[] =>
  (["draft", "review", "rejected", "pending", "done", "failed"] as const).filter((f) => counts[f] > 0).map((f) => `${counts[f]} ${LIST_STATUS[f]}`);

/** The footer of the table: "Showing 10 of 60 posts · 60 Draft". */
export function footerLine(shown: number, total: number, filter: ListFilter, counts: ListCounts): string {
  const parts = [`Showing ${shown} of ${plural(total, "post", "posts")}`];
  if (filter === "all") parts.push(...statusSplit(counts));
  return parts.join(" · ");
}

// ── The other two views: calendar and Kanban ────────────────────────────────

/** The three ways to see the list. */
export type ListView = "table" | "calendar" | "kanban";

/** The statuses a Kanban column has: the same six as the tabs, so a post is in the column its pill names. */
export type BoardFilter = Exclude<ListFilter, "all">;

/** Cards a Kanban column lists before "+ N more": a few, so six columns fit one screen height. */
export const BOARD_CARDS = 4;
/** Cards of the one column that is left when a status tab is picked. */
export const BOARD_CARDS_ALONE = 12;

/** The parts of a "YYYY-MM-DD" key, named as the calendar names them: "Sat", "Saturday", "Mar", 7. */
function keyParts(key: string) {
  const d = new Date(`${key}T00:00:00Z`);
  const name = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", { ...o, timeZone: "UTC" });
  return { day: d.getUTCDate(), month: name({ month: "short" }), year: d.getUTCFullYear(), weekday: name({ weekday: "short" }), weekdayLong: name({ weekday: "long" }) };
}

/** "Sat" */
export const weekdayName = (key: string): string => keyParts(key).weekday;

/** A "YYYY-MM-DD" key that falls on a Saturday or a Sunday (the calendar draws its posts at 55%). */
export const isWeekend = (key: string): boolean => new Date(`${key}T00:00:00Z`).getUTCDay() % 6 === 0;

/** "Sat, 7 Mar 2026" */
export function dayLabel(key: string): string {
  const p = keyParts(key);
  return `${p.weekday}, ${p.day} ${p.month} ${p.year}`;
}

/** "Thu 12 Mar" */
export function shortDayLabel(key: string): string {
  const p = keyParts(key);
  return `${p.weekday} ${p.day} ${p.month}`;
}

/** The title over the grid: "March 2026", "23 – 29 Mar 2026", "Saturday, 7 Mar 2026". A week may cross a month or a year. */
export function rangeLabel(view: CalendarView, anchor: string): string {
  if (view === "month") return monthTitle(anchor);
  if (view === "day") {
    const p = keyParts(anchor);
    return `${p.weekdayLong}, ${p.day} ${p.month} ${p.year}`;
  }
  const days = visibleDays("week", anchor);
  const a = keyParts(days[0]);
  const b = keyParts(days[days.length - 1]);
  if (a.year !== b.year) return `${a.day} ${a.month} ${a.year} – ${b.day} ${b.month} ${b.year}`;
  return a.month === b.month ? `${a.day} – ${b.day} ${b.month} ${b.year}` : `${a.day} ${a.month} – ${b.day} ${b.month} ${b.year}`;
}

/** The hour of an instant in WIB, 0–23: the row of the week and day grids it sits in. */
export const hourOf = (iso: string): number => Number(formatTime(new Date(iso)).slice(0, 2));

/** The hours the week and day grids list: 08:00 to 17:00 as the design draws them, wider when a post falls outside. */
export function timeRows(postHours: number[]): number[] {
  const first = Math.max(0, Math.min(8, ...postHours.map((h) => h - 1)));
  const last = Math.min(23, Math.max(17, ...postHours.map((h) => h + 1)));
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

/** "08:00" */
export const hourLabel = (hour: number): string => `${String(hour).padStart(2, "0")}:00`;

/** The channels the calendar's filter always lists, as the design draws it. */
const BASE_CHANNELS = ["instagram", "linkedin"];

/**
 * What the calendar's channel filter offers: All and the two channels of the design, any other channel a post in view
 * goes to, and the one picked (so moving to a month without it leaves the filter with something selected).
 */
export function channelOptions(items: { channels: string[] }[], picked: string): string[] {
  const options = new Set(["all", ...BASE_CHANNELS]);
  for (const item of items) for (const channel of item.channels) options.add(channel);
  options.add(picked);
  return [...options];
}

/** The posts by their WIB day, in the order they came (the API sends them by time). Posts with no date are left out. */
export function groupByDay(items: ListItem[]): Map<string, ListItem[]> {
  const map = new Map<string, ListItem[]>();
  for (const item of items) {
    if (!item.scheduledFor) continue;
    const day = wibDateKey(new Date(item.scheduledFor));
    const list = map.get(day);
    if (list) list.push(item);
    else map.set(day, [item]);
  }
  return map;
}

/** The key of one cell of the week and day grids: a WIB day and an hour. */
export const cellKey = (day: string, hour: number): string => `${day} ${hour}`;

/**
 * The posts of the week and day grids by cell, and the hours the grid lists. Each post's day and hour are worked out
 * once here, not once per cell.
 */
export function placeByHour(items: ListItem[]): { cells: Map<string, ListItem[]>; hours: number[] } {
  const cells = new Map<string, ListItem[]>();
  const postHours: number[] = [];
  for (const item of items) {
    if (!item.scheduledFor) continue;
    const hour = hourOf(item.scheduledFor);
    const key = cellKey(wibDateKey(new Date(item.scheduledFor)), hour);
    const list = cells.get(key);
    if (list) list.push(item);
    else cells.set(key, [item]);
    postHours.push(hour);
  }
  return { cells, hours: timeRows(postHours) };
}

/** "1 post", "3 posts", or "No posts": what a day's header says. */
export const postsLabel = (n: number): string => (n === 0 ? "No posts" : plural(n, "post", "posts"));

/** "LinkedIn + Instagram": the channels of a post in one line. */
export const channelsLine = (channels: string[], name: (platform: string) => string): string => channels.map(name).join(" + ");

/** The line in the Day view's header: "1 post · LinkedIn + Instagram · Draft · source Row 1". A day of several posts leaves out what differs between them. */
export function dayLine(items: ListItem[], channelName: (platform: string) => string): string {
  const parts = [postsLabel(items.length)];
  const channels = [...new Set(items.flatMap((i) => i.channels))];
  if (channels.length > 0) parts.push(channelsLine(channels, channelName));
  if (items.length === 1) {
    parts.push(statusOfPost(items[0]));
    if (items[0].sourceRow !== null) parts.push(`source Row ${items[0].sourceRow}`);
  }
  return parts.join(" · ");
}

/** The footer under the calendar: how many posts the grid shows, and the status split of the whole list. */
export function calendarFooter(view: CalendarView, anchor: string, shown: number, filter: ListFilter, counts?: ListCounts): string {
  const where = view === "month" ? `in ${monthTitle(anchor)}` : view === "week" ? `in the week of ${rangeLabel("week", anchor)}` : `on ${dayLabel(anchor)}`;
  const parts = [`Showing ${plural(shown, "post", "posts")} ${where}`];
  if (filter === "all" && counts) parts.push(...statusSplit(counts));
  // the grid places posts by their date: a draft made without one is only in the table
  parts.push("click a post to preview", "posts with no date are in the table");
  return parts.join(" · ");
}

/** The footer under the board: the posts on its cards out of the posts of the list. */
export function boardFooter(shown: number, total: number): string {
  return `Showing ${shown} of ${plural(total, "post", "posts")} · grouped by status · scroll sideways for the rest`;
}

/** What a Kanban column says while it is empty: why nothing is there, not a mood. */
export const BOARD_EMPTY: Record<BoardFilter, string> = {
  draft: "Imported and new posts start here.",
  review: "Submit a draft for review to move it here.",
  rejected: "Posts sent back with reviewer notes.",
  pending: "Approved posts wait here for their time.",
  done: "Posts that went out show up here.",
  failed: "Posts that could not be published show up here.",
};

/** The Day view's "Next step" card: what the person does with the post that is on screen, by its status and their role. */
export function nextStep(post: Pick<ListItem, "status" | "approvalStatus" | "scheduledFor">, role: RoleView, now: Date = new Date()): string {
  // a quarter that is over: nothing to do with the post but read it (the editor and the API refuse it)
  if (isPastQuarter(post.scheduledFor, now) && ["draft", "review", "rejected"].includes(filterOf(post))) return "This post is from a quarter that is over. Open it to read it; it can no longer be changed.";
  if (post.status === "post_unknown") return "A platform did not confirm this post. Open it and check there before doing anything.";
  switch (filterOf(post)) {
    case "draft":
      return role.canSubmitOwn
        ? "Open the post and fill in what it lacks, then submit it for review to move it to In Review."
        : "Open the post to read or edit its content.";
    case "review":
      return role.canReview ? "Open the post to approve it or send it back with a note." : "Waiting for the review. Open the post to see where it stands.";
    case "rejected":
      return role.canSubmitOwn ? "Revision requested. Edit the content to send it for review again." : "Sent back with a note. Open the post to read it.";
    case "pending":
      return post.scheduledFor ? `Approved. It goes out on ${listDate(post.scheduledFor)} WIB.` : "Approved and waiting for its time.";
    case "done":
      return "Published. Open the post to see where it went.";
    case "failed":
      return "Publishing failed. Open the post to see why and try again.";
  }
}

// ── What the drawer says about a post ───────────────────────────────────────

/** "Imported as Draft by Putri A. · 13 Nov 2026, 10:42": what is recorded, in words. */
export function activityText(entry: ActivityEntry, channelName: (platform: string) => string): string {
  const who = entry.by ? shortName(entry.by) : null;
  const at = entry.at ? new Date(entry.at) : null;
  const when = at ? `${formatPlanDate(wibDateKey(at))}, ${formatTime(at)}` : null;
  const lead =
    entry.kind === "imported"
      ? `Imported as Draft${who ? ` by ${who}` : ""}`
      : entry.kind === "created"
        ? `Created${who ? ` by ${who}` : ""}`
        : entry.kind === "approved"
          ? `Approved${who ? ` by ${who}` : ""}`
          : entry.kind === "revision"
            ? `Revision requested${who ? ` by ${who}` : ""}`
            : entry.kind === "needs_check"
              ? `Needs a check on ${entry.channel ? channelName(entry.channel) : "a channel"}`
              : `Failed on ${entry.channel ? channelName(entry.channel) : "a channel"}`;
  return [lead + (entry.note ? `: ${entry.note}` : ""), when].filter(Boolean).join(" · ");
}

// ── The tiles of the drawer ─────────────────────────────────────────────────

/** The approval line: a draft nobody sent is "Not submitted"; a post made without the review flow needs none. */
export function approvalLabel(post: { status: string; approvalStatus: string | null }, approvalRequired?: boolean): string {
  if (post.approvalStatus === "pending") return "In review";
  if (post.approvalStatus === "rejected") return "Revision requested";
  if (post.approvalStatus === "approved") return "Approved";
  // `false` is the server's word that this workspace has no review step; absent keeps the old reading
  return post.status === "draft" && approvalRequired !== false ? "Not submitted" : "Not required";
}

/** The publishing line: where the post is in getting out. */
export function publishingLabel(post: { status: string; approvalStatus: string | null }): string {
  if (post.status === "post_unknown") return "Needs check";
  const f = filterOf(post);
  return f === "pending" ? "Scheduled" : f === "done" ? "Published" : f === "failed" ? "Failed" : "Not scheduled";
}

/** "Sat, 07 Mar 2026": the day of a post in WIB. */
export function longDate(iso: string): string {
  const d = new Date(iso);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jakarta", weekday: "short" }).format(d);
  return `${weekday}, ${formatPlanDate(wibDateKey(d))}`;
}

// ── The history of a post (the server's PostActivity) ────────────────────────

/** One row of the history, as GET /jobs/:id/detail sends it (oldest first). */
export interface HistoryEntry {
  id: string;
  action: string;
  /** The person's name; null when it is not found (the person left). */
  by: string | null;
  at: string;
  fields: string[];
  changes: Record<string, { from: unknown; to: unknown }> | null;
  note: string | null;
}

/** What each field is called on the Edit Content page. A field this table does not know keeps its own name. */
const FIELD_WORDS: Record<string, string> = {
  title: "title",
  text: "caption",
  commentText: "first comment",
  pillar: "pillar",
  category: "category",
  format: "format",
  mediaUrls: "pictures",
  scheduledFor: "publishing date",
  accounts: "channels",
  designFigmaUrl: "design link",
  designCopy: "design copy link",
  assetNotes: "asset link",
  perAccount: "per-channel text",
  canvasDesigns: "design pictures",
  youtubeTags: "YouTube tags",
};
const FIELD_TITLES: Record<string, string> = { ...FIELD_WORDS, mediaUrls: "Pictures", text: "Caption" };
const fieldWord = (f: string) => FIELD_WORDS[f] ?? f;

const ACTION_WORDS: Record<string, string> = {
  created: "Created",
  submitted: "Sent for approval",
  approved: "Approved",
  scheduled: "Scheduled",
  rejected: "Sent back",
  design_saved: "Design saved from the Studio",
  design_resubmitted: "Revised design sent",
  deleted: "Deleted",
};

/** The sentence of one row: "Edited the title and caption by Dewi K.", "Sent back by Dewi K.: Fix the hook". */
export function historyLead(e: HistoryEntry): string {
  const who = e.by ? shortName(e.by) : "Someone";
  const known = e.fields.every((f) => f in FIELD_WORDS);
  const edited = e.fields.length === 0 ? "the post" : `${known ? "the " : ""}${listWords(e.fields.map(fieldWord))}`;
  const lead = e.action === "edited" ? `Edited ${edited} by ${who}` : `${ACTION_WORDS[e.action] ?? e.action} by ${who}`;
  return e.note ? `${lead}: ${e.note}` : lead;
}

const listWords = (words: string[]) => (words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

const isDateField = (f: string) => f === "scheduledFor";

/** A value written plainly: text in quotes, a list by its length, a date in WIB, nothing as "empty". */
function plain(field: string, v: unknown): string | null {
  if (v === null || v === undefined || v === "") return "empty";
  if (typeof v === "string") {
    if (isDateField(field) && !Number.isNaN(Date.parse(v))) return `${formatPlanDate(wibDateKey(new Date(v)))}, ${formatTime(new Date(v))}`;
    return `“${v}”`;
  }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) return String(v.length);
  return null; // an object or a mixed list: not dumped as JSON
}

/** "Title: “Old” → “New”", or "Channels: changed" when a value cannot be said plainly. */
export function historyChange(field: string, c: { from: unknown; to: unknown }): string {
  const title = (FIELD_TITLES[field] ?? field).replace(/^./, (x) => x.toUpperCase());
  const from = plain(field, c.from);
  const to = plain(field, c.to);
  return from === null || to === null || field === "accounts" ? `${title}: changed` : `${title}: ${from} → ${to}`;
}

/** "08:00 WIB" */
export const timeWib = (iso: string): string => `${formatTime(new Date(iso))} WIB`;

/**
 * The most characters the post's caption may have on its channels: the smallest limit among them, which is the one
 * that decides whether it can go out everywhere. Null when none of its channels has a known limit.
 */
export function captionLimit(channels: string[], limits: Record<string, number>): number | null {
  const known = channels.flatMap((c) => (limits[c] ? [limits[c]] : []));
  return known.length > 0 ? Math.min(...known) : null;
}
