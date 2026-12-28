/**
 * Saved Design comment drafts of the Admin's review page (ReviewCommentDraft): the Admin's per-slide comments on the PENDING submission,
 * kept on the server before Reject so a reload or a second reviewer finds them. They are read with the page (GET /jobs/:id/review, never the
 * history route) and written here. Owner/admin only (`isManageRole`); drafts are shared by them, not private to the author. Reject turns
 * them into immutable comments, Approve and a newer submission delete them (lib/reviewDraftsTx.ts, lib/reviewReject.ts).
 *
 *   POST   /jobs/:id/review/drafts             { submissionId, targetId, clientKey, body, anchorX?, anchorY? } -> 201 { draft } (200 + the stored one on a repeated clientKey)
 *   PATCH  /jobs/:id/review/drafts/:draftId    { submissionId, version, body, anchorX?, anchorY? } -> { draft }; 409 STALE_DRAFT when the version moved
 *   DELETE /jobs/:id/review/drafts/:draftId?submissionId=...   -> { deleted: true }; 404 DRAFT_NOT_FOUND
 *
 * Every write runs in one transaction that locks the post first (like Reject and Approve): the post must still be waiting for review
 * (409 NOT_PENDING) and `submissionId` must be its current pending submission (409 STALE_SUBMISSION), so a save never lands after a decision.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { withAuth, getUser, getWorkspaceId, getWorkspaceAccess, isManageRole, isDraftVisibleTo, MANAGE_FORBIDDEN_MSG } from "../lib/auth/withAuth.js";
import { refuse, isRefusal, type Refusal } from "../lib/canvasHttp.js";
import { COMMENT_MAX, INVALID_ANCHOR, NUL_REFUSAL, codePoints, hasNul } from "../lib/reviewReject.js";
import { DRAFT_SELECT, lockPost, publicDraft } from "../lib/reviewDraftsTx.js";
import type { Prisma } from "@prisma/client";

/** Most saved drafts one submission may hold (the Reject request takes 200 comments). */
export const DRAFTS_MAX = 200;

const FORBIDDEN = { error: MANAGE_FORBIDDEN_MSG, code: "FORBIDDEN" };
const NOT_FOUND = { error: "Job not found" };
const DRAFT_NOT_FOUND = refuse(404, "This comment was not found. Reload the page to see the saved comments.", "DRAFT_NOT_FOUND");
const INVALID_REQUEST = { error: "The comment could not be read.", code: "INVALID_REQUEST" };

const anchors = { anchorX: z.number().finite().nullish(), anchorY: z.number().finite().nullish() };
const createBody = z.object({ submissionId: z.string().min(1), targetId: z.string().min(1), clientKey: z.string().min(1).max(100), body: z.string(), ...anchors }).strict();
const updateBody = z.object({ submissionId: z.string().min(1), version: z.number().int().min(1), body: z.string(), ...anchors }).strict();
const deleteQuery = z.object({ submissionId: z.string().min(1) });

/** Trimmed text of 1..2000 code points without NUL, and an anchor pair that is both-or-none within [0,1]; else the refusal. */
function content(input: { body: string; anchorX?: number | null; anchorY?: number | null }): Refusal | { body: string; anchorX: number | null; anchorY: number | null } {
  const body = input.body.trim();
  if (body === "") return refuse(400, "Write the comment before saving it.", "COMMENT_REQUIRED");
  if (hasNul(body)) return NUL_REFUSAL;
  if (codePoints(body) > COMMENT_MAX) return refuse(400, `A comment can be at most ${COMMENT_MAX} characters.`, "COMMENT_TOO_LONG");
  const x = input.anchorX ?? null;
  const y = input.anchorY ?? null;
  if (x === null && y === null) return { body, anchorX: null, anchorY: null };
  const ok = typeof x === "number" && typeof y === "number" && x >= 0 && x <= 1 && y >= 0 && y <= 1;
  return ok ? { body, anchorX: x, anchorY: y } : INVALID_ANCHOR;
}

/** A refusal found inside the transaction (throwing it rolls the transaction back). */
class Refused extends Error {
  constructor(readonly refusal: Refusal) { super(refusal.body.error); }
}

type Ctx = { userId: string; workspaceId: string; approvalRequired: boolean; role: string | null };
type Scope = { workspaceId: string; postJobId: string };

export async function reviewDraftRoutes(app: FastifyInstance): Promise<void> {
  /** The role comes first (nobody else learns how the body is read): owner/admin, else the 403 is sent and null comes back. */
  async function gate(req: FastifyRequest, reply: FastifyReply): Promise<Ctx | null> {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    if (!isManageRole(role)) { reply.status(403).send(FORBIDDEN); return null; }
    return { userId, workspaceId, approvalRequired, role };
  }

  /**
   * The shared start of the three writes: the post, then ONE transaction that locks the post and checks that it waits for review and that
   * `submissionId` is its pending submission before `fn` runs. null = a refusal was already sent.
   */
  async function write<T>(
    ctx: Ctx, reply: FastifyReply, ids: { postId: string; submissionId: string },
    fn: (tx: Prisma.TransactionClient, sub: { id: string }, scope: Scope) => Promise<T>,
  ): Promise<{ result: T } | null> {
    const { userId, workspaceId } = ctx;
    const post = await prisma.postJob.findFirst({ where: { id: ids.postId, workspaceId }, select: { status: true, approvalStatus: true, userId: true } });
    if (!post || !isDraftVisibleTo(ctx.role, userId, post, ctx.approvalRequired)) { reply.status(404).send(NOT_FOUND); return null; }
    try {
      const result = await prisma.$transaction(async (tx) => {
        await lockPost(tx, ids.postId);
        const fresh = await tx.postJob.findFirst({ where: { id: ids.postId, workspaceId }, select: { status: true, approvalStatus: true } });
        if (!fresh) throw new Refused({ status: 404, body: NOT_FOUND });
        const sub = fresh.status === "draft" && fresh.approvalStatus === "pending"
          ? await tx.contentSubmission.findFirst({ where: { postJobId: ids.postId, workspaceId, status: "pending" }, orderBy: { number: "desc" }, select: { id: true } })
          : null;
        if (!sub) throw new Refused(refuse(409, "This post is not waiting for review.", "NOT_PENDING"));
        if (sub.id !== ids.submissionId) throw new Refused(refuse(409, "This post was sent for review again. Reload the page to see the latest submission.", "STALE_SUBMISSION"));
        return fn(tx, sub, { workspaceId, postJobId: ids.postId });
      }, { timeout: 15_000 });
      return { result };
    } catch (err) {
      if (err instanceof Refused) { reply.status(err.refusal.status).send(err.refusal.body); return null; }
      throw err;
    }
  }

  const limit = { rateLimit: { max: 120, timeWindow: "1 minute" } };

  app.post("/jobs/:id/review/drafts", { preHandler: [withAuth], config: limit }, async (req, reply) => {
    const ctx = await gate(req, reply);
    if (!ctx) return reply;
    const { id } = req.params as { id: string };
    const parsed = createBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send(INVALID_REQUEST);
    const text = content(parsed.data);
    if (isRefusal(text)) return reply.status(text.status).send(text.body);
    const { submissionId, targetId, clientKey } = parsed.data;

    const out = await write(ctx, reply, { postId: id, submissionId }, async (tx, sub, scope) => {
      const target = await tx.reviewSlideTarget.findFirst({ where: { id: targetId, submissionId: sub.id, ...scope }, select: { id: true } });
      if (!target) throw new Refused(refuse(400, "This slide does not belong to the submission.", "INVALID_TARGET"));
      // a repeated first save (a retry after a lost answer) returns the draft already stored, whatever text the retry carries
      const existing = await tx.reviewCommentDraft.findUnique({ where: { submissionId_clientKey: { submissionId: sub.id, clientKey } }, select: { ...DRAFT_SELECT } });
      if (existing) {
        if (existing.targetId !== targetId) throw new Refused(refuse(409, "This comment key is already used for another slide.", "CLIENT_KEY_CONFLICT"));
        return { created: false, draft: existing };
      }
      if ((await tx.reviewCommentDraft.count({ where: { submissionId: sub.id } })) >= DRAFTS_MAX) throw new Refused(refuse(409, `A submission can hold at most ${DRAFTS_MAX} saved comments.`, "TOO_MANY_DRAFTS"));
      const draft = await tx.reviewCommentDraft.create({ data: { ...scope, submissionId: sub.id, targetId, authorId: ctx.userId, clientKey, ...text }, select: DRAFT_SELECT });
      return { created: true, draft };
    });
    if (!out) return reply;
    return reply.status(out.result.created ? 201 : 200).send({ draft: publicDraft(out.result.draft) });
  });

  app.patch("/jobs/:id/review/drafts/:draftId", { preHandler: [withAuth], config: limit }, async (req, reply) => {
    const ctx = await gate(req, reply);
    if (!ctx) return reply;
    const { id, draftId } = req.params as { id: string; draftId: string };
    const parsed = updateBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send(INVALID_REQUEST);
    const text = content(parsed.data);
    if (isRefusal(text)) return reply.status(text.status).send(text.body);
    const { submissionId, version } = parsed.data;

    const out = await write(ctx, reply, { postId: id, submissionId }, async (tx, sub, scope) => {
      const where = { id: draftId, submissionId: sub.id, ...scope };
      if (!(await tx.reviewCommentDraft.findFirst({ where, select: { id: true } }))) throw new Refused(DRAFT_NOT_FOUND);
      // the version it was read at: someone saved it since -> no row, nothing written
      const moved = await tx.reviewCommentDraft.updateMany({ where: { ...where, version }, data: { ...text, authorId: ctx.userId, version: { increment: 1 } } });
      if (moved.count !== 1) throw new Refused(refuse(409, "This comment was changed by someone else. Reload the page to see the latest text.", "STALE_DRAFT"));
      return tx.reviewCommentDraft.findFirstOrThrow({ where, select: DRAFT_SELECT });
    });
    if (!out) return reply;
    return reply.send({ draft: publicDraft(out.result) });
  });

  app.delete("/jobs/:id/review/drafts/:draftId", { preHandler: [withAuth], config: limit }, async (req, reply) => {
    const ctx = await gate(req, reply);
    if (!ctx) return reply;
    const { id, draftId } = req.params as { id: string; draftId: string };
    const parsed = deleteQuery.safeParse(req.query);
    if (!parsed.success) return reply.status(400).send(INVALID_REQUEST);

    const out = await write(ctx, reply, { postId: id, submissionId: parsed.data.submissionId }, async (tx, sub, scope) => {
      const gone = await tx.reviewCommentDraft.deleteMany({ where: { id: draftId, submissionId: sub.id, ...scope } });
      if (gone.count !== 1) throw new Refused(DRAFT_NOT_FOUND);
      return { deleted: true };
    });
    if (!out) return reply;
    return reply.send(out.result);
  });
}