/**
 * The Admin's saved Design comment drafts (ReviewCommentDraft) as the decisions see them, always inside the caller's transaction.
 * A draft lives only while its submission is pending: whoever answers or replaces that submission (Reject, Approve, a newer submission)
 * deletes the drafts in the SAME transaction, so none survives into history or a resubmission. Reject and the legacy note reject turn
 * them into immutable ReviewComment rows first, so a saved comment is never lost by a reject.
 */
import type { Prisma } from "@prisma/client";

/** What a draft is sent to the review page as (never the workspace, post, submission or author ids). */
export const DRAFT_SELECT = { id: true, targetId: true, body: true, anchorX: true, anchorY: true, version: true, createdAt: true, updatedAt: true } as const;
export type PublicDraft = { id: string; targetId: string; body: string; anchorX: number | null; anchorY: number | null; version: number; createdAt: Date; updatedAt: Date };
export const publicDraft = (d: PublicDraft): PublicDraft => ({ id: d.id, targetId: d.targetId, body: d.body, anchorX: d.anchorX ?? null, anchorY: d.anchorY ?? null, version: d.version, createdAt: d.createdAt, updatedAt: d.updatedAt });

/**
 * Locks the post's row until the transaction ends. A draft save and a decision both take it first, so they run one after the other: a
 * save never lands after the post was rejected or approved, and a decision always sees the drafts that were saved before it.
 */
export async function lockPost(tx: Prisma.TransactionClient, id: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "PostJob" WHERE "id" = ${id} FOR UPDATE`;
}

/** Every draft of one submission in a fixed order (creation, then id): the order their comments are written in. */
export const draftsOf = (tx: Prisma.TransactionClient, where: { workspaceId: string; postJobId: string; submissionId: string }) =>
  tx.reviewCommentDraft.findMany({ where, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

/** Deletes all the drafts of a post (only its pending submission has any). Same transaction as the answer that makes them useless. */
export const dropPostDrafts = (tx: Prisma.TransactionClient, workspaceId: string, postJobId: string) =>
  tx.reviewCommentDraft.deleteMany({ where: { workspaceId, postJobId } });

/**
 * The note-only reject (and the bulk reject) of a submission that has saved drafts: each one becomes a ReviewComment (author = the
 * rejecting reviewer, category design, like the structured reject), then every draft of the post is deleted.
 */
export async function convertPostDrafts(tx: Prisma.TransactionClient, input: { workspaceId: string; postJobId: string; submissionId: string; userId: string }): Promise<number> {
  const drafts = await draftsOf(tx, { workspaceId: input.workspaceId, postJobId: input.postJobId, submissionId: input.submissionId });
  if (drafts.length > 0) {
    await tx.reviewComment.createMany({
      data: drafts.map((d) => ({ workspaceId: input.workspaceId, submissionId: d.submissionId, targetId: d.targetId, authorId: input.userId, body: d.body, categories: ["design"], anchorX: d.anchorX, anchorY: d.anchorY })),
    });
  }
  await dropPostDrafts(tx, input.workspaceId, input.postJobId);
  return drafts.length;
}
