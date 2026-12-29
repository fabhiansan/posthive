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
import { RevisionUnreadable, canvasDocument, deriveSlideIds, isCanvasDeck, manifestSchema, readInstanceOverrides } from "../lib/canvas.js";
import { instancePages, loadLinkedPost, mapInstance, mappingRefusal, type CopyRefusal } from "../lib/canvasCopyApply.js";
import { DesignFieldError, designFieldSchema, runDesignField } from "../lib/ai/designField.js";
import { collectChatFields, designChatSchema, resolveChatScope, runDesignChat } from "../lib/ai/designChat.js";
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

  /**
   * Fix a field with AI (Step 8): new wording for ONE text layer the person may edit. Read-only like Generate: the Studio applies a
   * result itself (a normal, undoable Canvas edit). Same gates and quota as Generate, minus photos: one request, one unit.
   */
  app.post("/ai/design-field", { preHandler: [withAuth], config: userLimit(20) }, async (req, reply) => {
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

    const parsed = designFieldSchema.safeParse(req.body);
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

    let found;
    try {
      found = findEditableText(row, stored, input.slide, input.nodeId);
    } catch (err) {
      if (err instanceof RevisionUnreadable) throw new Error(`The revision behind design ${input.instanceId} cannot be read: ${err.message}`);
      throw err;
    }
    if (!found.ok) return reply.status(found.refusal.status).send(found.refusal.body);
    // The field must still say what the person is looking at; the model never works on text that has moved on.
    if (found.text !== input.fromText) return reply.status(422).send({ error: "This field changed. Reload or select it again.", code: "TARGET_STALE" });
    if (input.fromText.trim() === "") return reply.status(422).send({ error: "This field is empty. Type some text first, then ask the AI to change it.", code: "EMPTY_FIELD" });
    const target = { slide: input.slide, nodeId: input.nodeId, label: found.label, fromText: input.fromText, limit: found.limit };
    const slideCopy = activeCopySlides(post.format, post.copywriting.slides)[input.slide - 1];

    const reserved = await reserveAiRequest(workspaceId, new Date(), prisma);
    if (!reserved.ok) return reply.status(429).send({ error: QUOTA_EXCEEDED, code: "AI_QUOTA_EXCEEDED", usage: reserved.usage });
    const { reservation } = reserved;
    const release = () => reservation.release().catch((err) => req.log.error({ err }, "AI quota release failed"));
    let aborted = false;
    const gone = new AbortController();
    const onClose = () => {
      if (reply.raw.writableFinished) return;
      aborted = true;
      gone.abort();
      void release();
    };
    reply.raw.once("close", onClose);
    try {
      let results: string[];
      try {
        results = await runDesignField(createAiProvider(state.config), target, {
          action: input.action,
          ...(input.instruction ? { instruction: input.instruction } : {}),
          ...(slideCopy ? { context: { slideCopy } } : {}),
          signal: gone.signal,
        });
      } catch (err) {
        if (err instanceof DesignFieldError) {
          req.log.warn({ code: "AI_INVALID_RESPONSE" }, "AI field edit failed");
          return reply.status(502).send({ error: err.message, code: "AI_INVALID_RESPONSE" });
        }
        const failure = mapAiError(err);
        req.log.warn({ code: failure.code }, "AI field edit failed"); // never the error object: it could carry provider text
        return reply.status(failure.status).send({ error: failure.error, code: failure.code });
      }
      if (aborted) return reply.status(499).send({ error: "The request was cancelled.", code: "REQUEST_CANCELLED" });
      const usage = await reservation.settle();
      return reply.send({ action: input.action, slide: input.slide, nodeId: input.nodeId, limit: found.limit, results, usage });
    } finally {
      reply.raw.off("close", onClose);
      await release();
    }
  });

  /**
   * Ask the Assistant (Step 9): one message of the design-scoped chat. Read-only like the other AI routes: the history lives in the Studio
   * session and arrives with each message; the reply carries before -> after suggestions the Studio applies one by one. One message = one
   * request of the quota.
   */
  app.post("/ai/design-chat", { preHandler: [withAuth], config: userLimit(20) }, async (req, reply) => {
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

    const parsed = designChatSchema.safeParse(req.body);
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

    let base;
    try {
      base = instancePages(row, stored);
    } catch (err) {
      if (err instanceof RevisionUnreadable) throw new Error(`The revision behind design ${input.instanceId} cannot be read: ${err.message}`);
      throw err;
    }
    if (!base.ok) {
      const refusal = mappingRefusal(base.problems);
      return reply.status(refusal.status).send(refusal.body);
    }
    const collected = collectChatFields(base.pages);
    if (!collected.ok) return reply.status(collected.refusal.status).send({ error: collected.refusal.error, code: collected.refusal.code });
    const scope = resolveChatScope(base.pages, collected.fields, input.scope);
    if (!scope.ok) return reply.status(scope.refusal.status).send({ error: scope.refusal.error, code: scope.refusal.code });
    const fields = collected.fields;
    const context = {
      ...(post.title ? { title: post.title.slice(0, 500) } : {}),
      ...(post.caption ? { caption: post.caption.slice(0, 5000) } : {}),
      slides: activeCopySlides(post.format, post.copywriting.slides),
    };

    const reserved = await reserveAiRequest(workspaceId, new Date(), prisma);
    if (!reserved.ok) return reply.status(429).send({ error: QUOTA_EXCEEDED, code: "AI_QUOTA_EXCEEDED", usage: reserved.usage });
    const { reservation } = reserved;
    const release = () => reservation.release().catch((err) => req.log.error({ err }, "AI quota release failed"));
    let aborted = false;
    const gone = new AbortController();
    const onClose = () => {
      if (reply.raw.writableFinished) return;
      aborted = true;
      gone.abort();
      void release();
    };
    reply.raw.once("close", onClose);
    try {
      let answer;
      try {
        answer = await runDesignChat(createAiProvider(state.config), fields, { scope: input.scope, messages: input.messages, context, signal: gone.signal });
      } catch (err) {
        const failure = mapAiError(err);
        req.log.warn({ code: failure.code }, "AI design chat failed"); // never the error object: it could carry provider text
        return reply.status(failure.status).send({ error: failure.error, code: failure.code });
      }
      if (aborted) return reply.status(499).send({ error: "The request was cancelled.", code: "REQUEST_CANCELLED" });
      const usage = await reservation.settle();
      return reply.send({ instanceId: input.instanceId, instanceVersion: row.version, scope: input.scope, message: answer.message, suggestions: answer.suggestions, usage });
    } finally {
      reply.raw.off("close", onClose);
      await release();
    }
  });
}

/**
 * The text layer a Step 8 request names, on that page of the pinned revision: it must be a text layer Marketing may edit (its
 * `permission` is text AND the stored manifest lists it), so a protected, hidden, non-text or added layer is never reachable.
 * `text` is what it shows now (the revision's text with the person's change).
 */
function findEditableText(
  row: Parameters<typeof instancePages>[0],
  stored: NonNullable<ReturnType<typeof readInstanceOverrides>>,
  slide: number,
  nodeId: string,
): { ok: true; text: string; label: string; limit: number | null } | { ok: false; refusal: CopyRefusal } {
  const refuse = (status: number, code: string, error: string) => ({ ok: false as const, refusal: { status, body: { error, code } } });
  const base = instancePages(row, stored);
  if (!base.ok) return { ok: false, refusal: mappingRefusal(base.problems) };
  const page = base.pages[slide - 1];
  if (!page) return refuse(404, "FIELD_NOT_FOUND", `This design has no slide ${slide}.`);
  const doc = canvasDocument.safeParse(page.document);
  const manifest = manifestSchema.safeParse(page.manifest);
  if (!doc.success || !manifest.success) return refuse(422, "PAGE_UNREADABLE", `Slide ${slide}: the template page cannot be read. Ask the design team to publish it again.`);
  const node = doc.data.nodes.find((n) => n.id === nodeId);
  if (!node) return refuse(404, "FIELD_NOT_FOUND", "This field is not on that slide.");
  if (node.type !== "text") return refuse(422, "FIELD_NOT_TEXT", "AI can only change text fields.");
  if (node.permission !== "text" || !manifest.data.fields.some((f) => f.nodeId === nodeId && f.kind === "text")) return refuse(422, "FIELD_NOT_EDITABLE", "This field is locked by the design team.");
  const entry = page.overrides?.find((o) => o.nodeId === nodeId);
  const text = entry && "text" in entry ? entry.text : entry && "node" in entry && entry.node.type === "text" ? entry.node.text : node.text;
  return { ok: true, text, label: node.marketingBinding ? BINDING_LABELS[node.marketingBinding] : node.name.slice(0, 60), limit: node.maxChars ?? null };
}
