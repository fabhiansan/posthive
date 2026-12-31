import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { getUser, getWorkspaceAccess, getWorkspaceId, isContentEditorRole, isDraftVisibleTo, withAuth, CONTENT_EDITOR_FORBIDDEN } from "../lib/auth/withAuth.js";
import { CLEARED_REVIEW, POST_CHANGED, PostChanged, canEditJob, shouldResetReview } from "../lib/jobEditRules.js";
import { attachUploads, mediaProblem, releaseMedia } from "../lib/mediaDelete.js";
import { SUPPORTING_ASSET_PDF, newSupportingAssetsSchema, readSupportingAssets, supportingAssetsSchema, withoutSupportingAsset, type SupportingAsset } from "../lib/supportingAssets.js";
import { editEntry, logActivity } from "../lib/postActivity.js";
import { toStoredUrl } from "../lib/mediaUrl.js";
import type { StorageAdapter } from "../lib/storage.js";

// `.strict()` and a non-empty list; PNG/JPG only is checked below (a PDF gets its own code). No count rule, like the rest of Supporting assets.
const appendBody = z.object({ assets: supportingAssetsSchema.min(1) }).strict();

const removeBody = z.object({ url: z.string().trim().min(1).max(2048) }).strict();

const contentOf = (json: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(json) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/**
 * Adds files to a post's Supporting assets without replacing the list (the Studio's Photos upload). PATCH /jobs/:id replaces the whole
 * list from what the page holds, and the Studio only holds the PNG/JPG ones: saving through it would drop a legacy PDF and race with the
 * editor's own save. Here the stored list is re-read under the post's lock and the new files are appended after it (existing entries, legacy
 * PDFs included, are never touched; a url already in the list is skipped). Only a plain draft takes photos. Like PATCH, a content change
 * voids a review decision, except that Marketing's sent-back post stays "rejected" (the Studio is where it is corrected).
 */
export async function supportingAssetsRoutes(app: FastifyInstance, { storage }: { storage: Pick<StorageAdapter, "delete"> }): Promise<void> {
  app.post("/jobs/:id/supporting-assets", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const parsed = appendBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "Send assets: a list of at least one file.", code: "INVALID_SUPPORTING_ASSETS" });
    if (parsed.data.assets.some((a) => a.type === "application/pdf")) return reply.status(400).send(SUPPORTING_ASSET_PDF);
    const sent = newSupportingAssetsSchema.parse(parsed.data.assets);

    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      select: { status: true, approvalStatus: true, approvedSubmissionId: true, publishingSubmissionId: true, scheduledFor: true, userId: true, content: true },
    });
    if (!job) return reply.status(404).send({ error: "Job not found" });
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    if (!isContentEditorRole(role, approvalRequired)) return reply.status(403).send(CONTENT_EDITOR_FORBIDDEN);
    if (!isDraftVisibleTo(role, userId, job, approvalRequired)) return reply.status(404).send({ error: "Job not found" });
    const editable = canEditJob(role, job, approvalRequired);
    if (!editable.ok) return reply.status(editable.status).send({ error: editable.error, ...(editable.code ? { code: editable.code } : {}) });
    if (job.status !== "draft") return reply.status(409).send({ error: "Photos can only be added to a draft.", code: "NOT_A_DRAFT" });

    const before = readSupportingAssets(contentOf(job.content).supportingAssets);
    // the same file twice in one request counts once; a file the post already holds stays as it is
    const seen = new Set(before.map((a) => a.url));
    const added = sent.filter((a) => (seen.has(a.url) ? false : (seen.add(a.url), true)));

    let result: { assets: SupportingAsset[]; changed: boolean };
    try {
      result = await prisma.$transaction(
        async (tx) => {
          // Upload rows first, then the post: the same order as PATCH /jobs/:id and the design export, so they cannot deadlock.
          await attachUploads(tx, added.map((a) => a.url), { userId });
          if (!process.env.DATABASE_URL?.startsWith("file:")) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
          const fresh = await tx.postJob.findFirst({ where: { id, workspaceId }, select: { content: true } });
          if (!fresh) throw new PostChanged();
          const base = contentOf(fresh.content);
          const stored = Array.isArray(base.supportingAssets) ? (base.supportingAssets as unknown[]) : [];
          const held = new Set(readSupportingAssets(stored).map((a) => a.url));
          const append = added.filter((a) => !held.has(a.url));
          if (append.length === 0) return { assets: readSupportingAssets(stored), changed: false };
          const merged = [...stored, ...append]; // entries that cannot be read are carried over untouched too
          const reset = shouldResetReview(role, job, true);
          const keepRejected = role === "member" && approvalRequired && job.approvalStatus === "rejected";
          const review = !reset ? {} : keepRejected ? { approvedSubmissionId: null, publishingSubmissionId: null } : CLEARED_REVIEW;
          // the state this was checked in: someone who sent, approved or moved the post meanwhile makes this find no row
          const written = await tx.postJob.updateMany({
            where: { id, workspaceId, status: job.status, approvalStatus: job.approvalStatus },
            data: { content: JSON.stringify({ ...base, supportingAssets: merged }), ...review },
          });
          if (written.count !== 1) throw new PostChanged();
          return { assets: readSupportingAssets(merged), changed: true };
        },
        { timeout: 30_000 },
      );
    } catch (err) {
      if (err instanceof PostChanged) return reply.status(409).send(POST_CHANGED);
      const problem = mediaProblem(err);
      if (problem) return reply.status(problem.status).send(problem.body);
      throw err;
    }

    if (result.changed) {
      await logActivity({
        workspaceId,
        postJobId: id,
        actorId: userId,
        entries: [editEntry({ before: { supportingAssets: before }, after: { supportingAssets: result.assets } })],
      });
    }
    return reply.status(201).send({ supportingAssets: result.assets });
  });

  /**
   * Removes ONE file from the list, atomically: the stored list is re-read under the post's lock (the same one the append takes) and only
   * the entries of this url leave it, so a file a concurrent Studio/editor append added is never dropped (PATCH /jobs/:id replaces the whole
   * list from what the page holds). Like the PATCH it needs no draft: whoever may edit the post may remove (canEditJob). A url the post does
   * not hold is a no-op 200. Answers the whole stored list. The file itself goes only when nothing else uses it (releaseMedia, best effort).
   */
  app.delete("/jobs/:id/supporting-assets", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const parsed = removeBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "Send the url of the file to remove.", code: "INVALID_SUPPORTING_ASSETS" });
    const url = toStoredUrl(parsed.data.url);

    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      select: { status: true, approvalStatus: true, approvedSubmissionId: true, publishingSubmissionId: true, scheduledFor: true, userId: true, content: true },
    });
    if (!job) return reply.status(404).send({ error: "Job not found" });
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    if (!isContentEditorRole(role, approvalRequired)) return reply.status(403).send(CONTENT_EDITOR_FORBIDDEN);
    if (!isDraftVisibleTo(role, userId, job, approvalRequired)) return reply.status(404).send({ error: "Job not found" });
    const editable = canEditJob(role, job, approvalRequired);
    if (!editable.ok) return reply.status(editable.status).send({ error: editable.error, ...(editable.code ? { code: editable.code } : {}) });

    let result: { before: SupportingAsset[]; after: SupportingAsset[]; changed: boolean };
    try {
      result = await prisma.$transaction(
        async (tx) => {
          if (!process.env.DATABASE_URL?.startsWith("file:")) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
          const fresh = await tx.postJob.findFirst({ where: { id, workspaceId }, select: { content: true } });
          if (!fresh) throw new PostChanged();
          const base = contentOf(fresh.content);
          const before = readSupportingAssets(base.supportingAssets);
          const { list, removed } = withoutSupportingAsset(base.supportingAssets, url);
          if (removed === 0) return { before, after: before, changed: false };
          const reset = shouldResetReview(role, job, true);
          const keepRejected = role === "member" && approvalRequired && job.approvalStatus === "rejected";
          const review = !reset ? {} : keepRejected ? { approvedSubmissionId: null, publishingSubmissionId: null } : CLEARED_REVIEW;
          const written = await tx.postJob.updateMany({
            where: { id, workspaceId, status: job.status, approvalStatus: job.approvalStatus },
            data: { content: JSON.stringify({ ...base, supportingAssets: list }), ...review },
          });
          if (written.count !== 1) throw new PostChanged();
          return { before, after: readSupportingAssets(list), changed: true };
        },
        { timeout: 30_000 },
      );
    } catch (err) {
      if (err instanceof PostChanged) return reply.status(409).send(POST_CHANGED);
      throw err;
    }

    if (result.changed) {
      // After the commit and outside it: the reference is gone, so releaseMedia's own locked scan decides whether the file may go.
      try {
        await releaseMedia(storage, [url], [job.userId, userId]);
      } catch (err) {
        req.log.warn({ err }, "a removed supporting asset was not cleaned up");
      }
      await logActivity({
        workspaceId,
        postJobId: id,
        actorId: userId,
        entries: [editEntry({ before: { supportingAssets: result.before }, after: { supportingAssets: result.after } })],
      });
    }
    return reply.status(200).send({ supportingAssets: result.after });
  });
}
