import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { getUser, getWorkspaceAccess, getWorkspaceId, withAuth } from "../lib/auth/withAuth.js";
import { LIMITS, MAX_SLIDES, instanceOverrides, overridesJson } from "../lib/canvas.js";
import { ARCHIVED, KIND, INSTANCE, errorCode, isRefusal, refuse } from "../lib/canvasHttp.js";
import { isPrivateAssetStorage } from "../lib/canvasAssets.js";
import { getOrCreateSupportingCanvasAsset } from "../lib/canvasSupportingAsset.js";
import { contentFields } from "../lib/canvasSnapshot.js";
import { attachUploads, mediaProblem, releaseMedia } from "../lib/mediaDelete.js";
import { toStoredUrl } from "../lib/mediaUrl.js";
import { editEntry, logActivity } from "../lib/postActivity.js";
import { REVISION_STUDIO_UNSUPPORTED, RevisionStudioUnsupported, buildRevisionArt, mediaHash, removeRevisionStudio, revisionMediaProblem, sameUrls, slideByTarget, type RevisionArt } from "../lib/revisionStudio.js";
import { LINK_SELECT, STALE, revisionLinkProblem, revisionStudioPostState } from "../lib/revisionStudioState.js";
import type { StorageAdapter } from "../lib/storage.js";
import { userLimit } from "../lib/userRateLimit.js";

const UNSUPPORTED = (message: string) => refuse(422, message, REVISION_STUDIO_UNSUPPORTED);
const NAME = "Revision pages";

const saveBody = z.object({ instanceId: z.string().regex(LIMITS.id), mediaUrls: z.array(z.string().min(1).max(2048)).min(1).max(MAX_SLIDES) }).strict();

type Db = Pick<Prisma.TransactionClient, "revisionStudioLink">;

/**
 * This person's links for the post, split: the one that still applies (built for the newest sent-back submission, holding exactly the
 * post's pictures now, its instance not archived) and the stale ones (an older submission, pictures changed outside the Studio, archived).
 */
const links = async (db: Db, w: { workspaceId: string; postJobId: string; userId: string; submissionId: string; content: { mediaUrls?: unknown } }) => {
  const rows = await db.revisionStudioLink.findMany({
    where: { workspaceId: w.workspaceId, postJobId: w.postJobId, createdByUserId: w.userId },
    select: { ...LINK_SELECT, instanceId: true, instance: { select: { archivedAt: true } } },
    take: 50,
  });
  const good = (l: (typeof rows)[number]) => !l.instance.archivedAt && revisionLinkProblem(l, { workspaceId: w.workspaceId, userId: w.userId, postJobId: w.postJobId }, { submission: { id: w.submissionId }, content: w.content }) === null;
  return { found: rows.find(good) ?? null, stale: rows.filter((l) => !good(l)).map((l) => l.id) };
};

class Stale extends Error {}

/**
 * Revision Studio (Path A direct upload): the admin's Design comments on a sent-back direct upload open in the Studio as image pages.
 * Open builds (once, idempotently) a hidden base design + revision + instance for the caller and links them to the sent-back submission;
 * Save puts the Studio's exported pictures back as the post's `mediaUrls`. Nothing here ever writes `canvasInstanceId` / `canvasTemplateId`
 * into the post (that would make it Path A Canvas), a comment, a submission or a review request, and the uploaded originals stay as they are.
 */
export async function revisionStudioRoutes(app: FastifyInstance, { storage }: { storage: StorageAdapter }): Promise<void> {
  /** Every gate both routes share, in order. Returns the post and the sent-back submission, or the refusal to send. */
  async function gate(userId: string, workspaceId: string, id: string) {
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    return revisionStudioPostState(prisma, { userId, workspaceId, postJobId: id, role, approvalRequired, storageOk: isPrivateAssetStorage(storage) });
  }

  app.post("/jobs/:id/revision-studio", { preHandler: [withAuth], config: userLimit(30) }, async (req, reply) => {
    const userId = getUser(req).id;
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const g = await gate(userId, workspaceId, id);
    if (isRefusal(g)) return reply.status(g.status).send(g.body);
    const { content, submission } = g;

    const urls = (Array.isArray(content.mediaUrls) ? content.mediaUrls : []) as string[];
    const problem = revisionMediaProblem(urls);
    if (problem) return reply.status(422).send(UNSUPPORTED(problem).body);
    const hash = mediaHash(urls);
    const who = { workspaceId, postJobId: id, submissionId: submission.id, userId, content };

    const { found } = await links(prisma, who);
    if (found) return reply.send({ instanceId: found.instanceId });

    // One private Canvas asset per picture (made once per workspace, the original untouched). A repeated picture reuses its asset.
    const assets = new Map<string, { id: string; width: number; height: number }>();
    for (const url of new Set(urls)) {
      const result = await getOrCreateSupportingCanvasAsset(prisma, storage, { workspaceId, userId, url });
      if (!result.ok) return reply.status(422).send(UNSUPPORTED(result.reason === "unavailable" ? "A picture of this post is no longer available." : result.message).body);
      assets.set(url, result.asset);
    }
    let built: RevisionArt;
    try {
      built = buildRevisionArt(urls.map((u) => ({ assetId: assets.get(u)!.id, width: assets.get(u)!.width, height: assets.get(u)!.height })));
    } catch (err) {
      if (err instanceof RevisionStudioUnsupported) return reply.status(422).send(UNSUPPORTED(err.message).body);
      throw err;
    }

    const isDeck = built.slideIds.length > 1;
    const create = () =>
      prisma.$transaction(async (tx) => {
        if (!process.env.DATABASE_URL?.startsWith("file:")) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`revision-studio:${id}:${userId}`}))`;
        const again = await links(tx, who); // a second tab got here first
        if (again.found) return again.found.instanceId;
        // Links built for an older submission or for other pictures never serve again: their hidden rows go before the new ones are made.
        if (again.stale.length) await removeRevisionStudio(tx, { id: { in: again.stale } });
        const document = built.art as unknown as Prisma.InputJsonObject;
        const base = await tx.design.create({ data: { workspaceId, kind: KIND, name: NAME, document, createdByUserId: userId }, select: { id: true } });
        const revision = await tx.designRevision.create({
          data: { designId: base.id, number: 1, designVersion: 1, document, manifest: built.manifest as unknown as Prisma.InputJsonObject, createdByUserId: userId },
          select: { id: true },
        });
        const overrides = isDeck ? overridesJson(instanceOverrides("carousel", built.slideIds.length, built.slideIds)) : { schemaVersion: 1, fields: [] };
        const instance = await tx.design.create({
          data: { workspaceId, kind: INSTANCE, name: NAME, overrides: overrides as unknown as Prisma.InputJsonObject, ...(isDeck ? { document } : {}), baseRevisionId: revision.id, createdByUserId: userId },
          select: { id: true },
        });
        // A direct upload's targets have no slide key: they are matched to the pages by position.
        // ... and only when the target's picture is the page's picture (a replaced or reordered one stays unmapped).
        const targets = await tx.reviewSlideTarget.findMany({ where: { submissionId: submission.id, workspaceId }, orderBy: { position: "asc" }, select: { id: true, mediaUrl: true } });
        await tx.revisionStudioLink.create({
          data: {
            workspaceId, postJobId: id, submissionId: submission.id, instanceId: instance.id, baseDesignId: base.id, createdByUserId: userId,
            baseMediaHash: hash, mediaUrls: urls, slideByTargetId: slideByTarget(targets, built.slideIds, urls),
          },
        });
        return instance.id;
      }, { timeout: 30_000 });

    let instanceId: string;
    try {
      instanceId = await create();
    } catch (err) {
      if (errorCode(err) !== "P2002") throw err;
      const { found: winner } = await links(prisma, who); // lost the unique-key race: the winner's rows are the ones to use
      if (!winner) return reply.status(STALE.status).send(STALE.body); // a stale link that could not be removed holds the key: open again from the post
      instanceId = winner.instanceId;
    }
    return reply.send({ instanceId });
  });

  app.post("/jobs/:id/revision-studio/save", { preHandler: [withAuth], config: userLimit(60) }, async (req, reply) => {
    const userId = getUser(req).id;
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const parsed = saveBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "Send the instanceId and 1 to 20 exported pictures.", code: "INVALID_REVISION_STUDIO" });

    const g = await gate(userId, workspaceId, id);
    if (isRefusal(g)) return reply.status(g.status).send(g.body);
    const link = await prisma.revisionStudioLink.findFirst({
      where: { instanceId: parsed.data.instanceId, workspaceId, postJobId: id, createdByUserId: userId },
      select: { ...LINK_SELECT, instance: { select: { archivedAt: true } } },
    });
    if (!link) return reply.status(404).send({ error: "Design not found" });
    if (link.instance.archivedAt) return reply.status(ARCHIVED.status).send(ARCHIVED.body);
    // The newest sent-back submission, the post's pictures and the person: a link that no longer matches is stale, never saved to.
    const stale = revisionLinkProblem(link, { workspaceId, userId, postJobId: id }, g);
    if (stale) return reply.status(stale.status).send(stale.body);

    const urls = parsed.data.mediaUrls.map((u) => toStoredUrl(u));
    const problem = revisionMediaProblem(urls);
    if (problem) return reply.status(422).send(UNSUPPORTED(problem).body);

    const current = (Array.isArray(g.content.mediaUrls) ? g.content.mediaUrls : []) as string[];
    if (sameUrls(current, urls)) return reply.send({ mediaUrls: urls }); // already saved (the link holds the post's pictures, checked above)

    try {
      await prisma.$transaction(async (tx) => {
        // Upload rows first, then the post: the same order as the compose PATCH. The pictures being replaced stay referenced by the sent-back submission.
        await attachUploads(tx, urls, { userId, keep: current });
        if (!process.env.DATABASE_URL?.startsWith("file:")) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
        const locked = await tx.postJob.findFirst({ where: { id, workspaceId }, select: { content: true, status: true, approvalStatus: true } });
        const held = await tx.revisionStudioLink.findFirst({ where: { id: link.id }, select: { mediaUrls: true } });
        const lockedUrls = contentFields(locked?.content ?? "{}").mediaUrls;
        if (!locked || locked.status !== "draft" || locked.approvalStatus !== "rejected" || !held || !sameUrls(lockedUrls, held.mediaUrls as string[])) throw new Stale();
        await tx.$executeRaw`
          UPDATE "PostJob"
          SET "content" = jsonb_set("content"::jsonb, '{mediaUrls}'::text[], ${JSON.stringify(urls)}::jsonb, true)::text,
              "updatedAt" = NOW()
          WHERE "id" = ${id} AND "workspaceId" = ${workspaceId}`;
        await tx.revisionStudioLink.update({ where: { id: link.id }, data: { mediaUrls: urls } });
      }, { timeout: 30_000 });
    } catch (err) {
      if (err instanceof Stale) return reply.status(STALE.status).send(STALE.body);
      const media = mediaProblem(err);
      if (media) return reply.status(media.status).send(media.body);
      throw err;
    }
    await logActivity({ workspaceId, postJobId: id, actorId: userId, entries: [editEntry({ before: { mediaUrls: current }, after: { mediaUrls: urls } })] });
    // The pictures this Save replaced go if nothing references them any more (an earlier export, never the originals: the sent-back
    // submission and its review targets still hold those, and releaseMedia keeps whatever is referenced). Best effort, after the commit.
    try {
      await releaseMedia(storage, current.filter((u) => !urls.includes(u)), [userId]);
    } catch (err) {
      req.log.warn({ err }, "pictures replaced by a Revision Studio save were not cleaned up");
    }
    return reply.send({ mediaUrls: urls });
  });
}
