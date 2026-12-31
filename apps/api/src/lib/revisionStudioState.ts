// Revision Studio: "is this post (and this person's link to it) still in the state the pages were built for". ONE gate for the open and save
// routes and for the linked-instance routes of Canvas (GET / PUT), so none of them can keep working on a stale link.
import type { Prisma } from "@prisma/client";
import { CONTENT_EDITOR_FORBIDDEN, isContentEditorRole, isDraftVisibleTo } from "./auth/withAuth.js";
import { refuse, type Refusal } from "./canvasHttp.js";
import { contentFields } from "./canvasSnapshot.js";
import { canEditJob } from "./jobEditRules.js";
import { reviewOriginOf } from "./reviewTargets.js";
import { sameUrls } from "./revisionStudio.js";

export const STALE = refuse(409, "The pictures of this post changed. Open the Studio again from the post.", "REVISION_STUDIO_STALE");

export const POST_SELECT = {
  id: true, userId: true, content: true, status: true, approvalStatus: true, scheduledFor: true, designSource: true, requiresApprovedSubmission: true,
  designRequest: { select: { id: true } },
} as const;

/** What a link must show to be judged: read together with the design it belongs to (`instance` has no `select` of its own columns here). */
export const LINK_SELECT = {
  id: true, workspaceId: true, postJobId: true, submissionId: true, createdByUserId: true, mediaUrls: true, slideByTargetId: true, updatedAt: true,
  baseDesign: { select: { workspaceId: true } },
} as const;

type StateDb = Pick<Prisma.TransactionClient, "postJob" | "contentSubmission">;

/**
 * The post of a Revision Studio, in order: it exists in the workspace and the person may see it, edit it (role, approval mode, review
 * lock, past quarter), it is a direct upload that is a sent-back draft, and its NEWEST submission is the one that sent it back and asked
 * for a design revision. `storageOk` is false when the images are not on local disk (the Studio cannot open them).
 */
export async function revisionStudioPostState(
  db: StateDb,
  w: { userId: string; workspaceId: string; postJobId: string; role: string | null; approvalRequired: boolean; storageOk?: boolean },
) {
  const job = await db.postJob.findFirst({ where: { id: w.postJobId, workspaceId: w.workspaceId }, select: POST_SELECT });
  if (!job) return refuse(404, "Job not found");
  if (!isDraftVisibleTo(w.role, w.userId, job, w.approvalRequired)) return refuse(404, "Job not found");
  if (!isContentEditorRole(w.role, w.approvalRequired)) return refuse(403, CONTENT_EDITOR_FORBIDDEN.error, CONTENT_EDITOR_FORBIDDEN.code);
  const editable = canEditJob(w.role, job, w.approvalRequired);
  if (!editable.ok) return refuse(editable.status, editable.error, editable.code);
  if (w.storageOk === false) return refuse(501, "The Studio needs images stored on local disk.", "CANVAS_STORAGE_UNSUPPORTED");

  const content = contentFields(job.content);
  const origin = reviewOriginOf({
    canvasInstanceId: content.canvasInstanceId, canvasTemplateId: content.canvasTemplateId, canvasDesigns: content.canvasDesigns,
    designSource: job.designSource, hasDesignRequest: Boolean(job.designRequest), requiresApprovedSubmission: job.requiresApprovedSubmission,
  });
  if (origin !== "direct_upload") return refuse(409, "Only a direct upload can open its pictures in the Studio.", "NOT_DIRECT_UPLOAD");
  if (job.status !== "draft" || job.approvalStatus !== "rejected") return refuse(409, "Only a post sent back for changes can be revised in the Studio.", "NOT_REJECTED");
  const submission = await db.contentSubmission.findFirst({ where: { postJobId: w.postJobId, workspaceId: w.workspaceId }, orderBy: { number: "desc" }, select: { id: true, status: true, revisionCategories: true } });
  if (!submission || submission.status !== "changes_requested") return refuse(409, "Only a post sent back for changes can be revised in the Studio.", "NOT_REJECTED");
  if (submission.revisionCategories.length > 0 && !submission.revisionCategories.includes("design")) return refuse(409, "The admin did not ask for a design revision.", "NOT_DESIGN_REVISION");
  return { job, content, submission };
}

/**
 * The whole gate for a linked instance read or written by its owner (Canvas GET / PUT): the post state above, then the link against it.
 * Null means the pages still match the post. The caller has already refused an archived instance.
 */
export async function linkedInstanceRefusal(
  db: StateDb,
  w: { userId: string; workspaceId: string; role: string | null; approvalRequired: boolean },
  link: LinkForState,
): Promise<Refusal | null> {
  const state = await revisionStudioPostState(db, { ...w, postJobId: link.postJobId });
  if ("status" in state && "body" in state) return state;
  return revisionLinkProblem(link, { workspaceId: w.workspaceId, userId: w.userId, postJobId: link.postJobId }, state);
}

export interface LinkForState {
  workspaceId: string;
  postJobId: string;
  submissionId: string;
  createdByUserId: string;
  mediaUrls: unknown;
  baseDesign: { workspaceId: string };
}

/**
 * Why this link no longer applies, or null. A link of another workspace, person or post is "not found"; one built for an older
 * submission (a newer one came, or the admin sent the post back again) or for other pictures (they were changed outside the Studio) is
 * STALE: the pages would show comments and images that are not the post's now.
 */
export function revisionLinkProblem(
  link: LinkForState,
  w: { workspaceId: string; userId: string; postJobId: string },
  state: { submission: { id: string }; content: { mediaUrls?: unknown } },
): Refusal | null {
  if (link.workspaceId !== w.workspaceId || link.baseDesign.workspaceId !== w.workspaceId || link.createdByUserId !== w.userId || link.postJobId !== w.postJobId) {
    return refuse(404, "Design not found");
  }
  const current = Array.isArray(state.content.mediaUrls) ? (state.content.mediaUrls as string[]) : [];
  if (link.submissionId !== state.submission.id || !sameUrls(link.mediaUrls, current)) return STALE;
  return null;
}
