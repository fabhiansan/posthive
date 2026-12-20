// The notification drawer every role has (docs/design/designer/drawer-notifications). A row stores only the facts: who it is
// for, what happened, which post and who did it. The title, picture and note are read from the post when the drawer opens, so
// a renamed post is renamed here too. The web writes the sentence for each kind (lib/notifications.ts there).
import { prisma } from "./prisma.js";
import { MANAGE_ROLES } from "./auth/withAuth.js";
import { contentOf, images, text, titleOf } from "./dashboardData.js";
import { previewSubmission } from "./contentList.js";
import { artifactsOf, previewFiles } from "./publishedMedia.js";
import { designExportImages } from "./designExport.js";
import { videoPosterFor } from "./videoPosters.js";

export const NOTIFICATION_KINDS = [
  "design_revision",
  "task_assigned", // to the designer: Marketing sent a design request
  "task_cancelled", // to the designer: Marketing took it back
  "design_done", // to Marketing: the designer marked the design done
  "design_resubmitted", // to Marketing: the designer answered a revision request (the post stays in Revision Required)
  "review_submitted", // to owner/admin: a post is waiting for approval
  "post_approved", // to the person who sent it for review
  "post_sent_back", // to the same person, with the reviewer's note
  "post_failed", // to the author: the post did not publish
  "post_deleted", // to the author and the sender: an approver deleted the post (the row keeps its own title and reason)
  "repeat_stopped", // to the author: a repeating Canvas post could not make its next occurrence (the row's note says why)
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** The drawer shows the latest of these; shortcut: nothing deletes old rows, so add retention when the table grows. */
export const NOTIFICATION_LIMIT = 50;
/** Owners and admins who hear about a post waiting for review: a workspace has a handful. */
const ADMINS_MAX = 100;

export interface NotifyRow {
  workspaceId: string;
  /** The recipient. */
  userId: string | null | undefined;
  kind: NotificationKind;
  postJobId?: string | null;
  /** Who did it: nobody is told about their own action. */
  actorId?: string | null;
  /** For a post that no longer exists: its title and the reason, kept on the row itself. */
  title?: string | null;
  note?: string | null;
}

/**
 * Writes the rows. A notification is never worth failing the action that caused it, so an error is logged and swallowed;
 * the callers `await` it so a test (and the order of writes) stays plain.
 */
export async function notify(rows: NotifyRow[]): Promise<void> {
  const data = rows.flatMap((r) =>
    r.userId && r.userId !== r.actorId
      ? [{ workspaceId: r.workspaceId, userId: r.userId, kind: r.kind, postJobId: r.postJobId ?? null, actorId: r.actorId ?? null, title: r.title ?? null, note: r.note ?? null }]
      : [],
  );
  if (data.length === 0) return;
  try {
    await prisma.notification.createMany({ data });
  } catch (err) {
    console.warn("[notifications] could not write:", (err as Error).message);
  }
}

/** The most an approver can write when deleting a post. */
export const DELETE_REASON_MAX = 500;

export interface DeletedPost {
  userId: string;
  submittedById: string | null;
  content: string;
  designRequest: { status: string; assigneeId: string | null } | null;
}

/**
 * Who hears that an approver deleted a post: its author and whoever sent it for review (once each, never the person who deleted it),
 * and the designer of a request that was still with them (the task is gone). The post no longer exists, so every row carries the title
 * and the reason itself.
 */
export function deletionRows(workspaceId: string, actorId: string, post: DeletedPost, reason: string | null): NotifyRow[] {
  const title = titleOf(contentOf(post.content));
  const note = reason?.trim() || null;
  const marketing = [...new Set([post.userId, post.submittedById].filter((id): id is string => Boolean(id)))];
  return [
    ...marketing.map((userId) => ({ workspaceId, userId, kind: "post_deleted" as const, actorId, title, note })),
    ...(post.designRequest?.status === "sent" ? [{ workspaceId, userId: post.designRequest.assigneeId, kind: "task_cancelled" as const, actorId, title, note }] : []),
  ];
}

/** The same fact, for each post, for every owner and admin of the workspace (posts waiting for approval). */
export async function notifyAdmins(workspaceId: string, kind: NotificationKind, postJobIds: string[], actorId: string): Promise<void> {
  if (postJobIds.length === 0) return;
  try {
    const members = await prisma.workspaceMember.findMany({
      where: { workspaceId, role: { in: [...MANAGE_ROLES] } },
      take: ADMINS_MAX,
      select: { userId: true },
    });
    await notify(members.flatMap((m) => postJobIds.map((postJobId) => ({ workspaceId, userId: m.userId, kind, postJobId, actorId }))));
  } catch (err) {
    console.warn("[notifications] could not find the admins:", (err as Error).message);
  }
}

export interface NotificationRecord {
  id: string;
  kind: string;
  postJobId: string | null;
  readAt: Date | null;
  createdAt: Date;
  postJob: {
    content: string;
    reviewNote: string | null;
    // what the picture of a Canvas post is read from (see thumbnailOf); a caller without them gets the post's own media
    approvalStatus?: string | null;
    approvedSubmissionId?: string | null;
    publishingSubmissionId?: string | null;
    submissions?: { id: string; number: number; status: string; artifacts: unknown; canvasInstanceId: string | null }[];
  } | null;
  title: string | null;
  note: string | null;
  actor: { name: string } | null;
}

export interface NotificationView {
  id: string;
  kind: string;
  postId: string | null;
  /** The post's title now; a post that was deleted takes its notifications with it. */
  title: string;
  thumbnail: string | null;
  /** Who did it, when that is a person. */
  by: string | null;
  /** The reviewer's note for a post sent back, or the reason a post was deleted. */
  note: string | null;
  read: boolean;
  /** ISO instant. */
  at: string;
}

/**
 * The one picture of a post for the bell, or null (the web draws its placeholder). Preview only, like the Content List: the
 * submission the list previews (an image pack, never a PDF), else the Studio's saved export, else the post's own pictures, else the
 * still of a video. Every candidate passes images(), so a video, a private Canvas address or an odd path is never returned.
 */
export function thumbnailOf(content: Record<string, unknown>, post: NonNullable<NotificationRecord["postJob"]>): string | null {
  const artifacts = artifactsOf(previewSubmission({ approvalStatus: post.approvalStatus ?? null, approvedSubmissionId: post.approvedSubmissionId, publishingSubmissionId: post.publishingSubmissionId, submissions: post.submissions ?? [] })?.artifacts);
  const fromSubmission = artifacts.some((a) => a.format !== "pdf") ? previewFiles(content, artifacts) : [];
  return (
    images(fromSubmission)[0] ?? images(designExportImages(content.canvasExport))[0] ?? images(content.mediaUrls)[0] ?? videoPosterFor(content)
  );
}

export function toNotificationView(row: NotificationRecord): NotificationView {
  const content = row.postJob ? contentOf(row.postJob.content) : {};
  return {
    id: row.id,
    kind: row.kind,
    postId: row.postJobId,
    // a deleted post is gone: the row kept its own title
    title: row.postJob ? titleOf(content) : row.title?.trim() || titleOf(content),
    thumbnail: row.postJob ? thumbnailOf(content, row.postJob) : null,
    by: row.actor?.name ?? null,
    // A comment-cycle rejection stores its own excerpt at reject time (a later rejection overwrites reviewNote); older rows have no note and read the live one
    note: row.kind === "post_sent_back" ? (row.note ? row.note.slice(0, 300) : text(row.postJob?.reviewNote).slice(0, 300) || null) : row.kind === "post_deleted" || row.kind === "repeat_stopped" ? row.note?.slice(0, 500) || null : null,
    read: row.readAt !== null,
    at: row.createdAt.toISOString(),
  };
}
