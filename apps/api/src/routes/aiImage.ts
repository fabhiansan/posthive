import type { FastifyInstance } from "fastify";
import { withAuth, getUser, getWorkspaceId, getWorkspaceRole } from "../lib/auth/withAuth.js";
import { userLimit } from "../lib/userRateLimit.js";
import { isPrivateAssetStorage } from "../lib/canvasAssets.js";
import type { StorageAdapter } from "../lib/storage.js";
import { getImageConfig, type ImageConfig } from "../lib/ai/imageConfig.js";
import { createImageProvider, type ImageProvider } from "../lib/ai/imageProvider.js";
import { generateImagePreviews, generateImageSchema, mapImageError, requestProblem } from "../lib/ai/imageGeneration.js";
import { MARKETING_FORBIDDEN, imagePromptWithContext } from "../lib/ai/marketingContext.js";
import { authorizeMarketingContext } from "../lib/ai/marketingAccess.js";

const STORAGE_UNSUPPORTED = {
  error: "Canvas image assets need local storage (STORAGE_PROVIDER=local). R2 and Supabase private storage is not supported yet.",
  code: "CANVAS_STORAGE_UNSUPPORTED",
} as const;

/**
 * Canvas Studio "Generate image": stateless, four previews returned as data URLs, nothing is stored or applied.
 * The storage argument is only checked (the later apply step needs private local storage); nothing is ever uploaded here.
 */
export async function aiImageRoutes(
  app: FastifyInstance,
  opts: { storage: StorageAdapter; createProvider?: (config: ImageConfig) => ImageProvider },
): Promise<void> {
  const createProvider = opts.createProvider ?? ((config: ImageConfig) => createImageProvider(config));

  app.post("/ai/generate-image", { preHandler: [withAuth], config: userLimit(10) }, async (req, reply) => {
    const userId = getUser(req).id;
    let workspaceId: string | null = null;
    try {
      workspaceId = getWorkspaceId(req);
    } catch {
      /* the person has no workspace */
    }
    // Membership is re-checked here, not trusted from the header alone.
    if (!workspaceId || !(await getWorkspaceRole(userId, workspaceId))) {
      return reply.status(403).send({ error: "You don't have access to this workspace.", code: "WORKSPACE_FORBIDDEN" });
    }

    const parsed = generateImageSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: requestProblem(parsed.error), code: "INVALID_REQUEST" });

    const state = getImageConfig(process.env);
    if (state.status === "disabled") {
      return reply.status(503).send({ error: "AI image generation is currently disabled.", code: "AI_DISABLED" });
    }
    if (state.status === "not_configured") {
      return reply.status(503).send({ error: "AI image generation is not configured yet.", code: "AI_NOT_CONFIGURED" });
    }

    // Before any provider work (and cost): a result nobody can later store is not worth generating.
    if (!isPrivateAssetStorage(opts.storage)) return reply.status(501).send(STORAGE_UNSUPPORTED);

    // Marketing context is only for the owner of an active Marketing design: checked before any provider work, never from a client flag.
    const marketing = parsed.data.context?.marketing;
    if (marketing && !(await authorizeMarketingContext(userId, workspaceId, marketing))) {
      req.log.warn({ code: MARKETING_FORBIDDEN.code }, "AI marketing context refused"); // never the context itself
      return reply.status(403).send(MARKETING_FORBIDDEN);
    }
    // The explicit prompt stays first and whole; the post's words are appended as bounded background. No context: the prompt as sent.
    const { prompt, style, aspectRatio } = parsed.data;
    const input = { prompt: imagePromptWithContext(prompt, marketing), style, aspectRatio };

    const clientGone = new AbortController();
    const onRequestAborted = () => clientGone.abort();
    const onResponseClose = () => {
      if (!reply.raw.writableEnded) clientGone.abort();
    };
    req.raw.once("aborted", onRequestAborted);
    reply.raw.once("close", onResponseClose);
    try {
      const payload = await generateImagePreviews(createProvider(state.config), input, { signal: clientGone.signal });
      return reply.header("Cache-Control", "no-store").send(payload);
    } catch (err) {
      const mapped = mapImageError(err);
      req.log.warn({ code: mapped.code }, "AI image generation failed"); // never the error object: it could carry provider text
      return reply.status(mapped.status).send({ error: mapped.error, code: mapped.code });
    } finally {
      req.raw.off("aborted", onRequestAborted);
      reply.raw.off("close", onResponseClose);
    }
  });
}
