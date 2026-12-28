/**
 * The review page's reads (docs/comments/02 §8). Both answers have the same shape; only `canDecide`, the lazy targets and who may ask
 * differ. They are read-only: the one write is POST /jobs/:id/reject (routes/jobs.ts, lib/reviewReject.ts). A target leaves the server only
 * through publicReviewTarget (its Canvas slide id is the public `slideId`, null when unverified; no `sourceKey`, workspace or submission id).
 *
 * {
 *   submission: { id, number, status, note, revisionCategories, generalNote, textSuggestions, submittedAt, submitter: { name }, isResubmission, revision },
 *     // note: the legacy reject note of a decided submission (General Note, else the Design rollup, else the Text / Data summary), else null
 *     // revisionCategories: [] | ["text_data"] | ["design"] | ["text_data","design"]; generalNote: string | null; textSuggestions: { title?, text? } | null (only fields that differ from the submission)
 *     // all three are [] / null / null for a pending page and for a decision made before they existed
 *   post: { id, scheduledFor }, content, commentText, channels, artifacts, path, designer,
 *   targets: [{ id, position, kind, mediaUrl, posterUrl, width, height, slideId }],
 *   previousRejection: { submissionId, number, text } | null,
 *   comments: [{ id, targetId, position, body, categories, authorName, createdAt, anchorX, anchorY }],   // categories: ["text_data"] | ["design"] | ["text_data","design"] (a comment from before categories existed has both); anchorX/anchorY: 0..1 or null; many per target, slide order then creation order; always [] for the pending page
 *   canDecide,
 *   drafts: [{ id, targetId, body, anchorX, anchorY, version, createdAt, updatedAt }]   // ONLY GET /jobs/:id/review (the pending page, owner/admin): the saved Design comment drafts (routes/reviewDrafts.ts), creation order; never in the history read
 * }
 */
import type { FastifyInstance } from "fastify";
import { prisma } from "../lib/prisma.js";
import { withAuth, getUser, getWorkspaceId, getWorkspaceAccess, isManageRole, isDraftVisibleTo, MANAGE_FORBIDDEN_MSG } from "../lib/auth/withAuth.js";
import { contentFields } from "../lib/canvasSnapshot.js";
import { contentOf, realDate } from "../lib/dashboardData.js";
import { ensureReviewTargets, publicReviewTarget, reviewOriginOf } from "../lib/reviewTargets.js";
import { reviewPathOf } from "../lib/reviewTasks.js";
import { REVIEW_CATEGORIES } from "../lib/reviewReject.js";
import { DRAFT_SELECT, publicDraft } from "../lib/reviewDraftsTx.js";

/** A stored choice in canonical order (the CHECK allows nothing else, so this only guards a fake or a bad row). */
const canonicalCategories = (stored: readonly string[]) => REVIEW_CATEGORIES.filter((c) => stored.includes(c));

const FORBIDDEN = { error: MANAGE_FORBIDDEN_MSG, code: "FORBIDDEN" };
const NOT_FOUND = { error: "Job not found" };
/** An author or submitter whose account is gone (no row, or the id replaced by accountDeletion.ts). */
const FORMER_MEMBER = "Former member";

const POST_SELECT = {
  id: true, status: true, approvalStatus: true, userId: true, scheduledFor: true, content: true,
  designSource: true, requiresApprovedSubmission: true,
  designRequest: { select: { assignee: { select: { name: true } } } },
} as const;

const SUBMISSION_SELECT = {
  id: true, workspaceId: true, postJobId: true, number: true, status: true, content: true, commentText: true, targets: true, note: true,
  revisionCategories: true, generalNote: true, textSuggestions: true,
  canvasInstanceId: true, instanceVersion: true, artifacts: true, submittedByUserId: true, submittedAt: true,
} as const;

type Post = NonNullable<Awaited<ReturnType<typeof loadPost>>>;
const loadPost = (id: string, workspaceId: string) => prisma.postJob.findFirst({ where: { id, workspaceId }, select: POST_SELECT });

async function namesOf(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name?.trim() || FORMER_MEMBER]));
}

/** The most recent EARLIER rejection of this post that left a note (an old pre-feature note, an explicit one or the rollup); never a copy of comments. */
async function previousRejectionOf(postJobId: string, workspaceId: string, number: number) {
  const prev = await prisma.contentSubmission.findFirst({
    where: { postJobId, workspaceId, status: "changes_requested", number: { lt: number }, AND: [{ note: { not: null } }, { note: { not: "" } }] },
    orderBy: { number: "desc" },
    select: { id: true, number: true, note: true },
  });
  return prev?.note ? { submissionId: prev.id, number: prev.number, text: prev.note } : null;
}

async function pagePayload(post: Post, sub: { id: string; number: number; status: string; note: string | null; revisionCategories?: string[] | null; generalNote?: string | null; textSuggestions?: unknown; submittedAt: Date; submittedByUserId: string; content: unknown; commentText: string | null; targets: unknown; artifacts: unknown }, workspaceId: string, canDecide: boolean) {
  const rows = await prisma.reviewSlideTarget.findMany({
    where: { submissionId: sub.id, workspaceId },
    orderBy: { position: "asc" },
    select: {
      id: true, position: true, kind: true, mediaUrl: true, posterUrl: true, width: true, height: true, sourceKey: true,
      comments: {
        select: { id: true, body: true, categories: true, authorId: true, createdAt: true, anchorX: true, anchorY: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
    },
  });
  // A pending page has no comments yet; a decided one shows its own cycle only (comments belong to the submission, never copied forward)
  const commented = rows.flatMap((r) => r.comments.map((comment) => ({ row: r, comment })));
  const names = await namesOf([sub.submittedByUserId, ...commented.map((c) => c.comment.authorId)]);
  const content = contentOf(post.content);
  // publish_ready snapshots (a Canvas post scheduled with no review) share the numbering but are not review rounds: count real earlier rounds
  const revision = await prisma.contentSubmission.count({ where: { postJobId: post.id, workspaceId, number: { lt: sub.number }, status: { not: "publish_ready" } } });
  return {
    submission: {
      id: sub.id, number: sub.number, status: sub.status, note: sub.note ?? null, submittedAt: sub.submittedAt,
      // the Admin's structured feedback; [] / null / null while pending and for a decision from before it existed
      revisionCategories: canonicalCategories(sub.revisionCategories ?? []), generalNote: sub.generalNote ?? null, textSuggestions: sub.textSuggestions ?? null,
      submitter: { name: names.get(sub.submittedByUserId) ?? FORMER_MEMBER },
      isResubmission: revision > 0, revision,
    },
    post: { id: post.id, scheduledFor: realDate(post.scheduledFor)?.toISOString() ?? null },
    content: sub.content && typeof sub.content === "object" && !Array.isArray(sub.content) ? sub.content : {},
    commentText: sub.commentText,
    channels: sub.targets,
    artifacts: sub.artifacts,
    path: reviewPathOf(content, Boolean(post.designRequest)),
    designer: post.designRequest?.assignee?.name ?? null,
    targets: rows.map(publicReviewTarget),
    previousRejection: await previousRejectionOf(post.id, workspaceId, sub.number),
    comments: commented.map(({ row, comment }) => ({
      id: comment.id, targetId: row.id, position: row.position, body: comment.body, categories: canonicalCategories(comment.categories),
      authorName: names.get(comment.authorId) ?? FORMER_MEMBER, createdAt: comment.createdAt,
      anchorX: comment.anchorX ?? null, anchorY: comment.anchorY ?? null,
    })),
    canDecide,
  };
}

export async function reviewPageRoutes(app: FastifyInstance): Promise<void> {
  // The page's payload: the post's PENDING submission. Owner/admin only (the people who may decide).
  app.get("/jobs/:id/review", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    if (!isManageRole(role)) return reply.status(403).send(FORBIDDEN);

    const post = await loadPost(id, workspaceId);
    if (!post || !isDraftVisibleTo(role, userId, post, approvalRequired)) return reply.status(404).send(NOT_FOUND);
    const sub = post.status === "draft" && post.approvalStatus === "pending"
      ? await prisma.contentSubmission.findFirst({ where: { postJobId: id, workspaceId, status: "pending" }, orderBy: { number: "desc" }, select: SUBMISSION_SELECT })
      : null;
    if (!sub) return reply.status(409).send({ error: "This post is not waiting for review.", code: "NOT_PENDING" });

    // A submission sent before targets existed gets them on this first read (idempotent; existing rows are never rewritten)
    const c = contentFields(post.content);
    const origin = reviewOriginOf({
      canvasInstanceId: c.canvasInstanceId, canvasTemplateId: c.canvasTemplateId, canvasDesigns: c.canvasDesigns,
      designSource: post.designSource, hasDesignRequest: Boolean(post.designRequest), requiresApprovedSubmission: post.requiresApprovedSubmission,
    });
    // A failure here (it never rewrites a row) leaves the page readable with whatever targets exist; it just cannot be decided with comments
    let ready = true;
    try {
      await ensureReviewTargets(prisma, sub, origin);
    } catch (err) {
      ready = false;
      req.log.error({ err, id, submissionId: sub.id }, "review page: slide targets could not be created");
    }
    // The reviewers' saved Design comment drafts of this pending submission: only here, never in the history read below or for Marketing
    const drafts = await prisma.reviewCommentDraft.findMany({
      where: { submissionId: sub.id, workspaceId, postJobId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: DRAFT_SELECT,
    });
    return reply.send({ ...(await pagePayload(post, sub, workspaceId, ready)), drafts: drafts.map(publicDraft) });
  });

  // Any submission of a visible post, read-only, with its saved comments: Admin, and Marketing for the posts it may see. Never the designer.
  app.get("/jobs/:id/submissions/:submissionId/review", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id, submissionId } = req.params as { id: string; submissionId: string };
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    if (!isManageRole(role) && role !== "member") return reply.status(403).send(FORBIDDEN);

    const post = await loadPost(id, workspaceId);
    if (!post || !isDraftVisibleTo(role, userId, post, approvalRequired)) return reply.status(404).send(NOT_FOUND);
    const sub = await prisma.contentSubmission.findFirst({ where: { id: submissionId, postJobId: id, workspaceId }, select: SUBMISSION_SELECT });
    if (!sub) return reply.status(404).send(NOT_FOUND);
    return reply.send(await pagePayload(post, sub, workspaceId, false));
  });
}
