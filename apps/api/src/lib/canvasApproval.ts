/**
 * A Canvas post (Path A) is published only from an immutable ContentSubmission snapshot, bound to the post by ONE of two pointers:
 * `approvedSubmissionId` (an owner/admin approved it: a team workspace with Marketing, lib/auth/teamMode.ts `approvalRequired`) or
 * `publishingSubmissionId` (a `publish_ready` snapshot made when the post was scheduled in a workspace WITHOUT review, so nobody was
 * asked). Outside team mode nothing can approve a new Canvas post: it is scheduled from a fresh publish_ready snapshot, and every other
 * way of scheduling or changing one is refused here, before the queue and the worker. A post that already holds a valid snapshot keeps
 * working whatever Team Mode says now: the pointer's kind decides, never the current setting.
 */
import { prisma } from "./prisma.js";
import { approvedPublishSource } from "../runner/submissionMedia.js";

export const APPROVAL_DISABLED_MESSAGE =
  "This Canvas post is already scheduled: only its date can be changed, and only while it keeps its saved design snapshot. To change anything else, or if the snapshot is gone, delete the post and create a new one from the template.";

/** The 409 a change to a scheduled Canvas post answers (HTTP routes send it as is; MCP throws the message). The code is kept for clients. */
export const APPROVAL_DISABLED = { status: 409, body: { error: APPROVAL_DISABLED_MESSAGE, code: "APPROVAL_DISABLED" } } as const;

/** A failed Canvas post that holds no usable snapshot cannot be sent again, and scheduling cannot repair a post that already went out once. */
export const CANVAS_RESEND_UNAVAILABLE_MESSAGE =
  "This Canvas post cannot be sent again because it no longer holds the design snapshot it was published from. Delete it and create a new post from the template.";
export const CANVAS_RESEND_UNAVAILABLE = { status: 409, body: { error: CANVAS_RESEND_UNAVAILABLE_MESSAGE, code: "APPROVAL_DISABLED" } } as const;

/** A Canvas draft in a workspace without review is scheduled from Edit Content: its Schedule Post sends the final files that become the snapshot. */
export const CANVAS_SNAPSHOT_REQUIRED_MESSAGE = "This Canvas post needs its final design saved with the schedule. Open the post in Edit Content and use Schedule Post there.";
export const CANVAS_SNAPSHOT_REQUIRED = { status: 409, body: { error: CANVAS_SNAPSHOT_REQUIRED_MESSAGE, code: "CANVAS_SNAPSHOT_REQUIRED" } } as const;

/**
 * True when the post holds a snapshot that is exactly its own: the exact bound row (never "the latest"), of this post and workspace,
 * `approved` through the approved pointer or `publish_ready` through the publishing pointer (never both pointers), and for the Canvas
 * design the post uses now (the same rule the worker publishes by).
 */
export async function hasValidPublishBinding(job: {
  id: string;
  workspaceId: string | null;
  content: string;
  approvedSubmissionId?: string | null;
  publishingSubmissionId?: string | null;
  requiresApprovedSubmission?: boolean | null;
}): Promise<boolean> {
  if (job.approvedSubmissionId && job.publishingSubmissionId) return false; // both pointers: invalid, fail closed
  const ref = job.approvedSubmissionId ?? job.publishingSubmissionId ?? null;
  if (!ref) return false;
  let content: { canvasInstanceId?: unknown } = {};
  try {
    const parsed: unknown = JSON.parse(job.content);
    if (typeof parsed === "object" && parsed !== null) content = parsed as typeof content;
  } catch { /* unreadable content: no Canvas link, so the binding cannot match */ }
  const submission = await prisma.contentSubmission.findUnique({
    where: { id: ref },
    select: { id: true, workspaceId: true, postJobId: true, status: true, canvasInstanceId: true, artifacts: true, content: true, commentText: true },
  });
  const source = approvedPublishSource({ job, content, submission });
  return source.ok && source.pathA;
}
