import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { getWorkspaceId, getWorkspaceAccess, getUser, withAuth } from "../lib/auth/withAuth.js";
import { canEditJob } from "../lib/jobEditRules.js";
import { attachUploads, mediaProblem, releaseMedia } from "../lib/mediaDelete.js";
import { toStoredUrl } from "../lib/mediaUrl.js";
import { LIMITS, isCanvasDeck, readInstanceOverrides } from "../lib/canvas.js";
import { INSTANCE } from "../lib/canvasHttp.js";
import { MAX_EXPORT_FILES, MAX_EXPORT_SLIDES, designExportOf, designExportProblem, designPreviewsOf, type DesignExport } from "../lib/designExport.js";
import type { StorageAdapter } from "../lib/storage.js";
import { logActivity } from "../lib/postActivity.js";

const fileBody = z.object({
  format: z.enum(["png", "jpeg", "pdf"]),
  mediaUrl: z.string().min(1).max(2048),
  slide: z.number().int().min(1).max(MAX_EXPORT_SLIDES).optional(),
  slideId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  hash: z.string().regex(/^[0-9a-f]{1,64}$/).optional(),
});
const attachBody = z.object({
  instanceId: z.string().regex(LIMITS.id),
  version: z.number().int().positive(),
  format: z.enum(["single", "carousel"]),
  slides: z.number().int().min(1).max(MAX_EXPORT_SLIDES),
  files: z.array(fileBody).min(1).max(MAX_EXPORT_FILES),
  /** The `exportVersion` the client read before drawing; 0 when the draft had no preview. */
  expectedExportVersion: z.number().int().min(0),
});

/** Two tabs saved the same draft's preview at once: the caller's set is stale and must not replace the newer one. */
class PreviewConflict extends Error {}

const parseContent = (content: string): Record<string, unknown> => {
  try {
    const value = JSON.parse(content) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** The page count of the PDF this app writes (`/Type /Pages ... /Count N`); null when it cannot be read. */
function pdfPageCount(buffer: Buffer): number | null {
  const match = buffer.toString("latin1").match(/\/Type\s*\/Pages[^>]*\/Count\s+(\d+)/);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/**
 * The Studio's export on a compose draft (Path A). It writes ONE content key, `canvasExport`, with an atomic
 * jsonb_set: the compose tab's caption, date and pictures are never read or rewritten here, so a Studio save and a
 * compose save cannot overwrite each other's fields. The files are ordinary uploads (claimed and locked like any
 * other media); a re-save replaces the previous export, whose files are released when nothing else uses them.
 *
 * Only a plain draft takes an export, and only the instance the post still points at: a stale Studio tab is refused.
 * A Carousel is one PDF and/or one ordered image per slide; the instance's own deck is the authority for the count.
 */
export async function designExportRoutes(app: FastifyInstance, { storage }: { storage: StorageAdapter }): Promise<void> {
  app.post("/jobs/:id/design-export", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const parsed = attachBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "Send one PDF and/or one image per slide, with the design's format and slide count.", code: "INVALID_DESIGN_EXPORT" });

    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      select: { id: true, content: true, status: true, approvalStatus: true, scheduledFor: true, userId: true },
    });
    if (!job) return reply.status(404).send({ error: "Job not found" });
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    const editable = canEditJob(role, job, approvalRequired);
    if (!editable.ok) return reply.status(editable.status).send({ error: editable.error, ...(editable.code ? { code: editable.code } : {}) });
    if (job.status !== "draft" || job.approvalStatus === "pending") {
      return reply.status(409).send({ error: "A Studio design can only be attached to a plain draft. Send the post back to Draft first.", code: "NOT_A_DRAFT" });
    }

    const current = parseContent(job.content);
    if (current.canvasInstanceId !== parsed.data.instanceId) {
      return reply.status(409).send({ error: "This design is no longer the one this post uses. Open the Studio again from the draft.", code: "STALE_INSTANCE" });
    }
    const previous = designExportOf(current.canvasExport);
    const expectedExportVersion = previous?.exportVersion ?? 0;
    if (parsed.data.expectedExportVersion !== expectedExportVersion) {
      return reply.status(409).send({ error: "The draft's preview changed in another tab. Save again to refresh it.", code: "PREVIEW_CONFLICT" });
    }

    const { instanceId, version, format, slides } = parsed.data;
    const instance = await prisma.design.findFirst({
      where: { id: instanceId, workspaceId, kind: INSTANCE, createdByUserId: userId },
      select: { version: true, overrides: true, document: true, baseRevision: { select: { document: true } }, template: { select: { id: true } } },
    });
    if (!instance) return reply.status(404).send({ error: "Design not found" });
    if (instance.version !== version) {
      return reply.status(409).send({ error: "The design changed since it was exported. Save it again.", code: "VERSION_CONFLICT" });
    }
    const stored = readInstanceOverrides(instance.overrides);
    if (!stored || stored.format !== format || stored.slides !== slides) {
      return reply.status(409).send({ error: "The export does not match the saved design. Save it again.", code: "VERSION_CONFLICT" });
    }

    const files = parsed.data.files.map((f) => ({
      format: f.format,
      mediaUrl: toStoredUrl(f.mediaUrl),
      ...(f.slide === undefined ? {} : { slide: f.slide }),
      ...(f.slideId === undefined ? {} : { slideId: f.slideId }),
      ...(f.hash === undefined ? {} : { hash: f.hash }),
    }));
    const problem = designExportProblem(files, format, slides);
    if (problem) return reply.status(400).send({ error: problem, code: "INVALID_DESIGN_EXPORT" });

    // The rendition must be the design's own size; a PDF must have one page per slide. The bytes are read from the
    // storage adapter (the upload route already checked the type/signature) and never decoded into a picture here.
    // A carousel instance stores its cloned deck in `document` (and its pinned revision is that same deck shape); a
    // single-image or older instance falls back to the revision's one document.
    const art = instance.document ?? instance.baseRevision?.document;
    const document = (isCanvasDeck(art) ? art.slides[0] : art) as { width?: unknown; height?: unknown } | null;
    if (!document || typeof document.width !== "number" || typeof document.height !== "number") {
      return reply.status(409).send({ error: "This design cannot be read. Open the Studio again.", code: "VERSION_CONFLICT" });
    }
    const sharp = files.some((f) => f.format !== "pdf") ? (await import("sharp")).default : null;
    for (const file of files) {
      let buffer: Buffer;
      try {
        buffer = await storage.getBuffer(file.mediaUrl);
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === "ENOENT" || code === "EINVALIDKEY") return reply.status(409).send({ error: "A generated file is no longer available. Save the design again.", code: "MEDIA_UNAVAILABLE" });
        throw err;
      }
      if (file.format === "pdf") {
        if (pdfPageCount(buffer) !== slides) return reply.status(400).send({ error: `The PDF must have ${slides} page${slides === 1 ? "" : "s"}.`, code: "PDF_PAGE_COUNT" });
      } else if (sharp) {
        const meta = await sharp(buffer).metadata().catch(() => null);
        if (!meta || meta.width !== document.width || meta.height !== document.height) {
          return reply.status(400).send({ error: "A generated image does not match the design's size.", code: "DESIGN_IMAGE_INVALID" });
        }
      }
    }

    const value: DesignExport = { instanceId, version, format, slides, files, exportVersion: expectedExportVersion + 1 };
    const urls = files.map((f) => f.mediaUrl);
    const previousUrls = previous?.files.map((f) => f.mediaUrl) ?? [];
    // Path A keeps one saved design per template, beside the post's own export: the card of a template shows the design
    // made from it, whatever template is picked now. The template comes from the instance itself, never from the client.
    // The map lives in content, so its files stay referenced and a re-save of another template does not release them.
    const templateId = instance.template?.id ?? null;
    const previews = designPreviewsOf(current.canvasPreviews);
    if (templateId) previews[templateId] = value;

    try {
      await prisma.$transaction(
        async (tx) => {
          // Upload rows first, then the post: the same order as the compose PATCH, so the two cannot deadlock. A reused
          // preview is kept (it is still referenced by the export being replaced), never claimed again.
          await attachUploads(tx, urls, { userId, keep: previousUrls });
          if (!process.env.DATABASE_URL?.startsWith("file:")) {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
          }
          // Re-read under the lock: two tabs may have passed the check above, but only the first may write.
          const locked = await tx.postJob.findFirst({ where: { id, workspaceId }, select: { content: true } });
          const latest = designExportOf(parseContent(locked?.content ?? "").canvasExport)?.exportVersion ?? 0;
          if (latest !== expectedExportVersion) throw new PreviewConflict();
          await tx.$executeRaw`
            UPDATE "PostJob"
            SET "content" = jsonb_set("content"::jsonb, '{canvasExport}'::text[], ${JSON.stringify(value)}::jsonb, true)::text,
                "updatedAt" = NOW()
            WHERE "id" = ${id} AND "workspaceId" = ${workspaceId}`;
          if (templateId) {
            await tx.$executeRaw`
              UPDATE "PostJob"
              SET "content" = jsonb_set("content"::jsonb, '{canvasPreviews}'::text[], ${JSON.stringify(previews)}::jsonb, true)::text,
                  "updatedAt" = NOW()
              WHERE "id" = ${id} AND "workspaceId" = ${workspaceId}`;
          }
        },
        { timeout: 30_000 },
      );
    } catch (err) {
      if (err instanceof PreviewConflict) return reply.status(409).send({ error: "The draft's preview changed in another tab. Save again to refresh it.", code: "PREVIEW_CONFLICT" });
      const media = mediaProblem(err);
      if (media) return reply.status(media.status).send(media.body);
      throw err;
    }

    const dropped = previousUrls.filter((url) => !urls.includes(url));
    if (dropped.length > 0) {
      try {
        await releaseMedia(storage, dropped, [job.userId, userId]);
      } catch (err) {
        req.log.warn({ err }, "the previous design export was not cleaned up");
      }
    }
    await logActivity({ workspaceId, postJobId: id, actorId: userId, entries: [{ action: "design_saved" }] });
    return reply.status(201).send({ canvasExport: value });
  });

  app.delete("/jobs/:id/design-export", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };

    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      select: { id: true, content: true, status: true, approvalStatus: true, scheduledFor: true, userId: true },
    });
    if (!job) return reply.status(404).send({ error: "Job not found" });
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    const editable = canEditJob(role, job, approvalRequired);
    if (!editable.ok) return reply.status(editable.status).send({ error: editable.error, ...(editable.code ? { code: editable.code } : {}) });
    if (job.status !== "draft" || job.approvalStatus === "pending") {
      return reply.status(409).send({ error: "A Studio design can only be removed from a plain draft. Send the post back to Draft first.", code: "NOT_A_DRAFT" });
    }

    const query = req.query as Record<string, unknown>;
    const { mediaUrl: target, slideId, expectedExportVersion } = query;
    if (target !== undefined && (typeof target !== "string" || !target || target.length > 2048)) {
      return reply.status(400).send({ error: "Name one preview file to remove.", code: "INVALID_DESIGN_EXPORT" });
    }
    if (slideId !== undefined && (typeof slideId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(slideId))) {
      return reply.status(400).send({ error: "Name one preview slide to remove.", code: "INVALID_DESIGN_EXPORT" });
    }
    const expected = typeof expectedExportVersion === "string" && /^\d+$/.test(expectedExportVersion) ? Number(expectedExportVersion) : null;
    if (expected === null || !Number.isSafeInteger(expected)) {
      return reply.status(400).send({ error: "Say which preview version this removal is based on.", code: "INVALID_DESIGN_EXPORT" });
    }

    const previous = designExportOf(parseContent(job.content).canvasExport);
    if ((previous?.exportVersion ?? 0) !== expected) {
      return reply.status(409).send({ error: "The draft's preview changed in another tab. Reload it and try again.", code: "PREVIEW_CONFLICT" });
    }
    // A selector removes one preview (a slide id on new files, a URL for a legacy file); without one the whole preview
    // set goes. Removing a preview never touches the Canvas design: only the draft's `canvasExport` key changes.
    const matches = (f: { mediaUrl: string; slideId?: string }) => (typeof slideId === "string" ? f.slideId === slideId : typeof target === "string" ? f.mediaUrl === target : false);
    const selector = typeof slideId === "string" || typeof target === "string";
    const kept = previous && selector ? { ...previous, files: previous.files.filter((f) => !matches(f)) } : null;
    if (previous && selector && kept && kept.files.length === previous.files.length) return reply.send({ ok: true, canvasExport: previous }); // already gone
    const next = previous && selector ? (kept && kept.files.length > 0 ? { ...previous, files: kept.files, exportVersion: expected + 1 } : null) : null;
    // The per-template map follows the post's own export: the entry of this design is replaced by what remains of it, or
    // dropped with it. Other templates' saved designs are left alone.
    const previews = designPreviewsOf(parseContent(job.content).canvasPreviews);
    const previewKey = previous ? Object.keys(previews).find((key) => previews[key].instanceId === previous.instanceId) : undefined;
    if (previewKey !== undefined) {
      if (next) previews[previewKey] = next;
      else delete previews[previewKey];
    }

    try {
      await prisma.$transaction(async (tx) => {
        if (!process.env.DATABASE_URL?.startsWith("file:")) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
        }
        const locked = await tx.postJob.findFirst({ where: { id, workspaceId }, select: { content: true } });
        const latest = designExportOf(parseContent(locked?.content ?? "").canvasExport)?.exportVersion ?? 0;
        if (latest !== expected) throw new PreviewConflict();
        if (next) {
          await tx.$executeRaw`
            UPDATE "PostJob"
            SET "content" = jsonb_set("content"::jsonb, '{canvasExport}'::text[], ${JSON.stringify(next)}::jsonb, true)::text,
                "updatedAt" = NOW()
            WHERE "id" = ${id} AND "workspaceId" = ${workspaceId}`;
        } else {
          await tx.$executeRaw`
            UPDATE "PostJob"
            SET "content" = ("content"::jsonb - 'canvasExport')::text,
                "updatedAt" = NOW()
            WHERE "id" = ${id} AND "workspaceId" = ${workspaceId}`;
        }
        if (previewKey !== undefined) {
          await tx.$executeRaw`
            UPDATE "PostJob"
            SET "content" = jsonb_set("content"::jsonb, '{canvasPreviews}'::text[], ${JSON.stringify(previews)}::jsonb, true)::text,
                "updatedAt" = NOW()
            WHERE "id" = ${id} AND "workspaceId" = ${workspaceId}`;
        }
      });
    } catch (err) {
      if (err instanceof PreviewConflict) return reply.status(409).send({ error: "The draft's preview changed in another tab. Reload it and try again.", code: "PREVIEW_CONFLICT" });
      throw err;
    }

    const keptUrls = new Set(next?.files.map((f) => f.mediaUrl) ?? []);
    const dropped = previous?.files.map((f) => f.mediaUrl).filter((url) => !keptUrls.has(url)) ?? [];
    if (dropped.length > 0) {
      try {
        await releaseMedia(storage, dropped, [job.userId, userId]);
      } catch (err) {
        req.log.warn({ err }, "the removed design export was not cleaned up");
      }
    }
    return reply.send({ ok: true, ...(next ? { canvasExport: next } : {}) });
  });
}
