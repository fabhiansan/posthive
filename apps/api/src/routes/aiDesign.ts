import type { FastifyInstance } from "fastify";
import { withAuth, getUser, getWorkspaceId, getWorkspaceAccess, isContentEditorRole, CONTENT_EDITOR_FORBIDDEN } from "../lib/auth/withAuth.js";
import { prisma } from "../lib/prisma.js";
import { userLimit } from "../lib/userRateLimit.js";
import { getAiConfig } from "../lib/ai/config.js";
import { createAiProvider } from "../lib/ai/provider.js";
import { mapAiError, requestProblem } from "../lib/ai/generateText.js";
import { DesignResultError, generateDesignSchema, runGenerateDesign } from "../lib/ai/generateDesign.js";
import { ARCHIVED, YOURS } from "../lib/canvasHttp.js";
import { RevisionUnreadable, deriveSlideIds, isCanvasDeck, readInstanceOverrides } from "../lib/canvas.js";
import { loadLinkedPost, mapInstance, mappingRefusal } from "../lib/canvasCopyApply.js";

/**
 * Generate Design: candidate Copywriting for the bound text layers of one of the person's own designs. Read-only: nothing is saved
 * or applied here (Keep is PUT /canvas/instances/:id with `copyApply`). The post's SAVED Copywriting is the source, read fresh;
 * the response carries its version so Keep can tell whether it changed since.
 */
export async function aiDesignRoutes(app: FastifyInstance) {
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

    try {
      const variants = await runGenerateDesign(createAiProvider(state.config), mapped.mapping, {
        copyMode: input.copyMode,
        variants: input.variants,
        ...(input.direction ? { direction: input.direction } : {}),
        basicInfo: input.basicInfo,
      });
      return reply.send({
        instanceId: input.instanceId,
        postId: input.postId,
        instanceVersion: row.version,
        format: storedDeck.format,
        copyMode: input.copyMode,
        copywritingVersion: post.version,
        copywriting: post.copywriting,
        variants,
      });
    } catch (err) {
      if (err instanceof DesignResultError) {
        req.log.warn({ code: "AI_INVALID_RESPONSE" }, "AI design generation failed");
        return reply.status(502).send({ error: err.message, code: "AI_INVALID_RESPONSE" });
      }
      const mapped = mapAiError(err);
      req.log.warn({ code: mapped.code }, "AI design generation failed"); // never the error object: it could carry provider text
      return reply.status(mapped.status).send({ error: mapped.error, code: mapped.code });
    }
  });
}
