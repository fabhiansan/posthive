import type { FastifyInstance } from "fastify";
import { withAuth, getUser, getWorkspaceId, getWorkspaceAccess, isContentEditorRole, CONTENT_EDITOR_FORBIDDEN } from "../lib/auth/withAuth.js";
import { prisma } from "../lib/prisma.js";
import { userLimit } from "../lib/userRateLimit.js";
import { getAiConfig, getDesignVisionConfig } from "../lib/ai/config.js";
import { createAiProvider } from "../lib/ai/provider.js";
import { mapAiError, requestProblem } from "../lib/ai/generateText.js";
import { DesignResultError, PhotoUnusableError, generateDesignSchema, runGenerateDesign, type PhotoInput } from "../lib/ai/generateDesign.js";
import { loadDesignPhotos } from "../lib/ai/designPhotos.js";
import { isPrivateAssetStorage } from "../lib/canvasAssets.js";
import { getOrCreateSupportingCanvasAsset } from "../lib/canvasSupportingAsset.js";
import type { StorageAdapter } from "../lib/storage.js";
import { ARCHIVED, YOURS } from "../lib/canvasHttp.js";
import { RevisionUnreadable, deriveSlideIds, isCanvasDeck, readInstanceOverrides } from "../lib/canvas.js";
import { loadLinkedPost, mapInstance, mappingRefusal } from "../lib/canvasCopyApply.js";
import { BINDING_LABELS, activeCopySlides } from "../lib/copywriting.js";
import { getAiUsage, reserveAiRequest } from "../lib/ai/quota.js";

const NO_PHOTOS = { error: "This post has no usable photo. Upload a PNG or JPG in Supporting assets to fill the design's Photo layer.", code: "NO_ELIGIBLE_PHOTOS" } as const;
const VISION_UNSUPPORTED = { error: "The configured AI model cannot read images. Configure a vision-capable model to select photos.", code: "AI_VISION_UNSUPPORTED" } as const;
const STORAGE_UNSUPPORTED = { error: "Canvas image assets need local storage (STORAGE_PROVIDER=local). R2 and Supabase private storage is not supported yet.", code: "CANVAS_STORAGE_UNSUPPORTED" } as const;
const QUOTA_EXCEEDED = "This workspace has used all its AI requests this month. The limit resets at the start of next month.";

/**
 * Generate Design: candidate Copywriting for the bound text layers of one of the person's own designs. Read-only: nothing is saved
 * or applied here (Keep is PUT /canvas/instances/:id with `copyApply`). The post's SAVED Copywriting is the source, read fresh;
 * the response carries its version so Keep can tell whether it changed since.
 */
export async function aiDesignRoutes(app: FastifyInstance, opts: { storage: StorageAdapter }) {
  // The workspace's AI usage this WIB month (real counts, for the Studio's usage indicator). Same people as Generate: those who write content.
  app.get("/ai/usage", { preHandler: [withAuth], config: userLimit(60) }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const userId = getUser(req).id;
    let workspaceId: string | null = null;
    try {
      workspaceId = getWorkspaceId(req);
    } catch {
      /* the person has no workspace */
    }
    const access = workspaceId ? await getWorkspaceAccess(userId, workspaceId) : null;
    if (!workspaceId || !access?.role) {
      return reply.status(403).send({ error: "You don't have access to this workspace.", code: "WORKSPACE_FORBIDDEN" });
    }
    if (!isContentEditorRole(access.role, access.approvalRequired)) return reply.status(403).send(CONTENT_EDITOR_FORBIDDEN);
    return reply.send({ usage: await getAiUsage(workspaceId, new Date(), prisma) });
  });

  app.post("/ai/generate-design", { preHandler: [withAuth], config: userLimit(10) }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const userId = getUser(req).id;
    let workspaceId: string | null = null;
    try {
      workspaceId = getWorkspaceId(req);
    } catch {
      /* the person has no workspace */
    }
    // Membership is re-checked here, not trusted from the header alone.
    const access = workspaceId ? await getWorkspaceAccess(userId, workspaceId) : null;
    if (!workspaceId || !access?.role) {
      return reply.status(403).send({ error: "You don't have access to this workspace.", code: "WORKSPACE_FORBIDDEN" });
    }

    const parsed = generateDesignSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: requestProblem(parsed.error), code: "INVALID_REQUEST" });
    const input = parsed.data;

    const state = getAiConfig(process.env, "generate_design");
    if (state.status === "disabled") return reply.status(503).send({ error: "AI design generation is currently disabled.", code: "AI_DISABLED" });
    if (state.status === "not_configured") return reply.status(503).send({ error: "AI design generation is not configured yet.", code: "AI_NOT_CONFIGURED" });

    if (!isContentEditorRole(access.role, access.approvalRequired)) return reply.status(403).send(CONTENT_EDITOR_FORBIDDEN);

    const row = await prisma.design.findFirst({
      where: YOURS(input.instanceId, workspaceId, userId),
      select: { version: true, overrides: true, document: true, archivedAt: true, baseRevision: { select: { document: true, manifest: true } } },
    });
    if (!row) return reply.status(404).send({ error: "Design not found" });
    if (row.archivedAt) return reply.status(ARCHIVED.status).send(ARCHIVED.body);
    if (row.version !== input.instanceVersion) return reply.status(409).send({ error: "This design was changed somewhere else.", code: "VERSION_CONFLICT" });
    const stored = readInstanceOverrides(row.overrides);
    if (!row.baseRevision || !stored) throw new Error(`Design ${input.instanceId} is not a valid instance.`);

    const post = await loadLinkedPost(prisma, { workspaceId, userId, ...access }, input.postId, input.instanceId, stored.format);
    if (!post.ok) return reply.status(post.refusal.status).send(post.refusal.body);

    const clone = isCanvasDeck(row.document) ? row.document : null;
    const storedDeck = stored.slideIds ? stored : { ...stored, slideIds: deriveSlideIds(stored, clone?.slideIds) };
    let mapped;
    try {
      mapped = mapInstance(row, storedDeck, post);
    } catch (err) {
      if (err instanceof RevisionUnreadable) throw new Error(`The revision behind design ${input.instanceId} cannot be read: ${err.message}`);
      throw err;
    }
    if (!mapped.ok) {
      const refusal = mappingRefusal(mapped.problems);
      return reply.status(refusal.status).send(refusal.body);
    }

    // A Photo layer needs the post's photos, a model that can see them and local storage for the Canvas asset. All checked before the quota
    // and the provider, so none of these costs anything.
    let photos: PhotoInput[] = [];
    if (mapped.mapping.slides.some((s) => s.photo)) {
      if (post.photos.length === 0) return reply.status(422).send(NO_PHOTOS);
      if (!isPrivateAssetStorage(opts.storage)) return reply.status(501).send(STORAGE_UNSUPPORTED);
      if (getDesignVisionConfig(process.env).status !== "ready") return reply.status(503).send(VISION_UNSUPPORTED);
      photos = await loadDesignPhotos(opts.storage, post.photos);
      if (photos.length === 0) return reply.status(422).send(NO_PHOTOS);
    }

    // One request = one unit of the workspace's monthly quota, whatever the number of variants. Taken after every check that does not need
    // the provider, and given back on any failure or when the person's connection closes (the result is then never delivered).
    const reserved = await reserveAiRequest(workspaceId, new Date(), prisma);
    if (!reserved.ok) return reply.status(429).send({ error: QUOTA_EXCEEDED, code: "AI_QUOTA_EXCEEDED", usage: reserved.usage });
    const { reservation } = reserved;
    const release = () => reservation.release().catch((err) => req.log.error({ err }, "AI quota release failed"));
    let aborted = false;
    const gone = new AbortController(); // stops the provider call when the person goes away
    const onClose = () => {
      if (reply.raw.writableFinished) return;
      aborted = true;
      gone.abort();
      void release();
    };
    reply.raw.once("close", onClose);
    try {
      let variants;
      try {
        variants = await runGenerateDesign(createAiProvider(state.config), mapped.mapping, {
          copyMode: input.copyMode,
          variants: input.variants,
          ...(input.direction ? { direction: input.direction } : {}),
          ...(input.regenerateInstruction ? { regenerateInstruction: input.regenerateInstruction } : {}),
          basicInfo: input.basicInfo,
          signal: gone.signal,
          photos,
          resolveAsset: async (url) => {
            const made = await getOrCreateSupportingCanvasAsset(prisma, opts.storage, { workspaceId, userId, url });
            if (!made.ok) throw new PhotoUnusableError("photo unusable");
            return made.asset.id;
          },
        });
      } catch (err) {
        if (err instanceof PhotoUnusableError) return reply.status(422).send(NO_PHOTOS);
        if (err instanceof DesignResultError) {
          req.log.warn({ code: "AI_INVALID_RESPONSE" }, "AI design generation failed");
          return reply.status(502).send({ error: err.message, code: "AI_INVALID_RESPONSE" });
        }
        const failure = mapAiError(err);
        req.log.warn({ code: failure.code }, "AI design generation failed"); // never the error object: it could carry provider text
        return reply.status(failure.status).send({ error: failure.error, code: failure.code });
      }
      if (aborted) return reply.status(499).send({ error: "The request was cancelled.", code: "REQUEST_CANCELLED" }); // nobody is waiting for it: not counted
      const usage = await reservation.settle();
      return reply.send({
        instanceId: input.instanceId,
        postId: input.postId,
        instanceVersion: row.version,
        format: storedDeck.format,
        copyMode: input.copyMode,
        copywritingVersion: post.version,
        copywriting: post.copywriting,
        supportingAssetsVersion: post.supportingAssetsVersion,
        variants,
        usage,
      });
    } finally {
      reply.raw.off("close", onClose);
      await release(); // a no-op once settled
    }
  });
}
