// Who may send Marketing AI context. Read-only: it never writes to the database or storage.
import { prisma } from "../prisma.js";
import { getWorkspaceAccess, isContentEditorRole, isDraftVisibleTo } from "../auth/withAuth.js";
import { canvasInstanceIdOf } from "../canvasInstanceId.js";
import type { MarketingContext } from "./marketingContext.js";

/** Whether this person is a content editor here (Marketing, or a solo owner/admin). The legacy `context.post` needs only this. Errors refuse. */
export async function mayEditContent(userId: string, workspaceId: string): Promise<boolean> {
  try {
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    return isContentEditorRole(role, approvalRequired);
  } catch {
    return false;
  }
}

/**
 * Whether this person may send this Marketing context: a content editor (Marketing, or a solo owner/admin; never the designer or an
 * approver in team mode), an ACTIVE design instance of their own in this workspace, and, when a post is named, a post they can see that
 * is linked to exactly that instance. Anything that fails or throws is a refusal.
 */
export async function authorizeMarketingContext(userId: string, workspaceId: string, marketing: MarketingContext): Promise<boolean> {
  try {
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    if (!isContentEditorRole(role, approvalRequired)) return false;

    const instance = await prisma.design.findFirst({
      where: { id: marketing.instanceId, workspaceId, kind: "instance", createdByUserId: userId, archivedAt: null },
      select: { id: true },
    });
    if (!instance) return false;
    if (marketing.postId === undefined) return true;

    const job = await prisma.postJob.findFirst({
      where: { id: marketing.postId, workspaceId },
      select: { status: true, approvalStatus: true, userId: true, content: true },
    });
    if (!job || !isDraftVisibleTo(role, userId, job, approvalRequired)) return false;
    let linked: unknown;
    try {
      linked = (JSON.parse(job.content) as { canvasInstanceId?: unknown } | null)?.canvasInstanceId;
    } catch {
      return false;
    }
    return canvasInstanceIdOf(linked) === marketing.instanceId; // exact: a padded or partial id is not a link
  } catch {
    return false;
  }
}
