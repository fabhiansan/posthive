import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { getUser, getWorkspaceAccess, getWorkspaceId, getWorkspaceRole, isDraftVisibleTo } from "../lib/auth/withAuth.js";
import { contentFields } from "../lib/canvasSnapshot.js";
import { toStoredUrl } from "../lib/mediaUrl.js";
import { readSupportingAssets } from "../lib/supportingAssets.js";
import { resolveCopyApply } from "../lib/canvasCopyApply.js";
// `withAuth` here is the gated one: the same authentication, plus the Canvas auth gate's outcome recording (lib/canvasAuthGate.ts).
import { canvasWithAuth as withAuth, registerCanvasAuthGate, type CanvasAuthGate } from "../lib/canvasAuthGate.js";
import { prisma } from "../lib/prisma.js";
import type { StorageAdapter } from "../lib/storage.js";
import { AssetRejected, CANVAS_PRIVATE_DIR, MAX_ASSET_BYTES, isPrivateAssetStorage, processAsset } from "../lib/canvasAssets.js";
import { getOrCreateSupportingCanvasAsset } from "../lib/canvasSupportingAsset.js";
import {
  BLANK_DOCUMENT,
  DEFAULT_DESIGN_NAME,
  EMPTY_INSTANCE_OVERRIDES,
  LIMITS,
  MAX_SLIDES,
  MIN_SLIDES,
  RevisionUnreadable,
  attachBody,
  buildDeckManifest,
  buildManifest,
  canvasAssetIds,
  canvasDocument,
  createBody,
  createForTemplateBody,
  createInstanceBody,
  decodeCursor,
  deckManifestSchema,
  deckWriteEnabled,
  designName,
  documentAssetIds,
  deriveSlideIds,
  encodeCursor,
  firstIssue,
  hiddenMessage,
  hasAdded,
  hasPaintArrays,
  instanceOverrides,
  isCanvasDeck,
  overrideAssetIds,
  paintStateWouldChange,
  paintWriteEnabled,
  parseLimit,
  publishBody,
  readCanvasDeck,
  readInstanceOverrides,
  sameInstanceOverrides,
  saveBody,
  saveInstanceBody,
  resolveBackgroundTarget,
  validateBackgroundDelta,
  validateInstanceDeck,
  validateInstanceOverrides,
  type CanvasArtJson,
  type CanvasDeckJson,
  type CanvasDocumentJson,
  type InstanceOverrides,
  NOT_REVISION_BASE,
} from "../lib/canvas.js";
import { lockDesign } from "../lib/canvasLock.js";
import { SOURCE_SELECT, hasFigmaSource, hasUsableSource, lockTemplate, revisionPreviews, sourceOf } from "../lib/templates.js";
import { linkedInstanceRefusal, LINK_SELECT } from "../lib/revisionStudioState.js";
import { ARCHIVED, INSTANCE, KIND, ORDINARY, YOURS, contentEditorOnly, designerOnly, errorCode, invalidBody, isRefusal, jsonOnly, lockInstance, notFound, refuse, wellFormedId } from "../lib/canvasHttp.js";
import { APPROVED, IN_REVIEW, canEditJob } from "../lib/jobEditRules.js";
import { reviewSummary } from "../lib/canvasReview.js";
import { latestForInstances, latestSubmission } from "../lib/canvasReviewDb.js";
import { userLimit } from "../lib/userRateLimit.js";
import { canvasReviewRoutes } from "./canvasReview.js";
import { canvasDesignRoutes } from "./canvasDesigns.js";
import { FIG_LIMITS, FIG_MESSAGES, FigError } from "../lib/figImport/limits.js";
import { inspectFigWithWorker, tryAcquireFigSlot } from "../lib/figImport/inspect.js";
import { createFigStaging, deleteFigStaging, saveFigUpload, startFigStagingCleanup } from "../lib/figImport/staging.js";
import { beginFigPersist, convertImportFrame, endFigPersist, heartbeatFigImport, listImportFrames, openFigImport, previewSession, releaseFigImport, startFigNativeCleanup } from "../lib/figNative/session.js";
import { FIG_IMAGE_HASH, FigNativeError } from "../lib/figNative/types.js";
import type { ConversionPlan, ExtractedAsset, ImportWarning } from "../lib/figNative/types.js";
import { persistImportedDesign } from "../lib/figNative/persist.js";
import { claimImportOperation, completeImportOperation, failImportOperation, importOperationFingerprint, priorImportedDesign } from "../lib/figNative/operations.js";
import { buildImportArt, imageStoreFailed } from "../lib/figNative/art.js";
import { ensurePreviewAsset, readPreviewAsset } from "../lib/figNative/previewAssets.js";

const STORAGE_UNSUPPORTED = {
  error: "Canvas image assets need local storage (STORAGE_PROVIDER=local). R2 and Supabase private storage is not supported yet.",
  code: "CANVAS_STORAGE_UNSUPPORTED",
} as const;

const DESIGN_LIST_MAX = 200;

// POST /canvas/posts/:id/supporting-assets/canvas-asset: only the url of one of the post's own supporting assets.
const supportingAssetBridgeBody = z.object({ url: z.string().min(1).max(2048) }).strict();

// Figma ids look like "12:345" (or "I1:2;3:4" inside instances); a carousel import takes 1..MAX_SLIDES of them.
const FRAME_ID = /^[A-Za-z0-9:_-]{1,64}$/;
const IMPORT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{1,100}$/;
// Each frame has its own 60 s worker timeout; this is the whole request's budget, checked between frames.
const CONVERT_DEADLINE_MS = 240_000;
const sum = <T>(items: T[], pick: (item: T) => number) => items.reduce((total, item) => total + pick(item), 0);

// Rolling out a new stored shape: readers in this build accept v1 and v2, so a v2 writer is safe once every instance runs
// this build. deckWriteEnabled() reads CANVAS_DECK_WRITE per request; set CANVAS_DECK_WRITE=0 to keep carousel decks
// read-only while older instances are still being replaced.
const DECK_WRITE_OFF = refuse(409, "Carousel decks are read-only during this deployment. Try again once the rollout finishes.", "DECK_WRITE_DISABLED");
// F4.3 paint arrays: while CANVAS_PAINT_WRITE is off, a write that carries fills/strokes/blendMode is refused, so an
// instance whose readers predate F4.3 never stores a document they cannot render. A legacy document (only fill/stroke)
// still passes. Revisions and submissions are composed on the server and are never gated.
const PAINT_WRITE_OFF = refuse(409, "Paint settings (fills, strokes, blend modes) are read-only during this deployment. Try again once the rollout finishes.", "PAINT_WRITE_DISABLED");

// A design as the editor and the designer's list read it (never the document, except GET one): which template it is
// attached to, and its latest published revision, so the page can say whether Marketing could use it.
const SUMMARY = {
  id: true,
  name: true,
  format: true,
  version: true,
  updatedAt: true,
  template: { select: { id: true, category: true, published: true, format: true, slides: true } },
  // shortcut: Prisma applies this nested take in memory, so it reads the number, version and date of every revision of the
  // listed designs (never their documents). Fine for a few revisions each; switch to a grouped query when designs have thousands.
  revisions: { orderBy: { number: "desc" }, take: 1, select: { number: true, designVersion: true, createdAt: true, preview: { select: { urls: true } } } },
} as const;
// The generated previews ride along as a plain list (the wizard's default cover); the row itself is never sent.
const withLatestRevision = <T extends { revisions: Array<{ preview?: { urls: string[] } | null }> }>({ revisions, ...design }: T) => {
  const { preview, ...rev } = revisions[0] ?? {};
  return { ...design, latestRevision: revisions[0] ? { ...rev, previewUrls: preview?.urls ?? [] } : null };
};

const json = (doc: CanvasArtJson) => doc as unknown as Prisma.InputJsonObject;
const overridesJson = (overrides: InstanceOverrides) => overrides as unknown as Prisma.InputJsonObject;

// A design in "My designs": no document and no overrides, which are only read when one is opened.
const INSTANCE_SUMMARY = { id: true, name: true, version: true, createdAt: true, updatedAt: true, archivedAt: true, overrides: true, baseRevision: { select: { number: true } } } as const;

const DESIGN_LINKED = refuse(409, "This design is already attached to a template.", "DESIGN_LINKED");

function figError(error: unknown): FigError {
  if (error instanceof FigError) return error;
  if ((error as { statusCode?: number } | null)?.statusCode === 413) return new FigError("FIG_TOO_LARGE", 413);
  return new FigError("FIG_INVALID");
}

function nativeFailure(error: unknown): FigNativeError {
  if (error instanceof FigNativeError) return error;
  if (error instanceof FigError) {
    if (error.code === "FIG_UPLOAD_TIMEOUT") return new FigNativeError("FIG_TIMEOUT", 504, FIG_MESSAGES.FIG_UPLOAD_TIMEOUT);
    return new FigNativeError(error.code, error.status, FIG_MESSAGES[error.code]);
  }
  if ((error as { statusCode?: number } | null)?.statusCode === 413) return new FigNativeError("FIG_TOO_LARGE", 413, "The .fig is larger than 50 MB.");
  return new FigNativeError("FIG_CONVERT_FAILED", 500, "The Figma import failed. Try again.");
}

/**
 * A refusal's log fields. An expected Fig error keeps only its code: its message can name a file, a temp path or a hash.
 * An unexpected error keeps a short name/code/message summary, so a missing table or a database fault is not hidden.
 */
function refusalLog(error: unknown, failure: { code: string }): { code: string; err?: { name: string; code?: string; message: string } } {
  if (error instanceof FigError || error instanceof FigNativeError || (error as { statusCode?: number } | null)?.statusCode === 413) {
    return { code: failure.code };
  }
  const detail = error as { name?: unknown; code?: unknown; message?: unknown } | null;
  return {
    code: failure.code,
    err: {
      name: typeof detail?.name === "string" ? detail.name : "Error",
      ...(typeof detail?.code === "string" && { code: detail.code }),
      message: (typeof detail?.message === "string" ? detail.message : String(error)).slice(0, 300),
    },
  };
}

function nativeRefusal(reply: FastifyReply, failure: FigNativeError) {
  const body: { error: string; code: string; details?: Record<string, unknown> } = { error: failure.message, code: failure.code };
  if (failure.details) body.details = failure.details;
  if (failure.code === "FIG_BUSY") reply.header("Retry-After", "5");
  return reply.status(failure.status).send(body);
}

/**
 * The frames a convert or preview request names. { frameId } is the v1 single-frame request. { frameIds } is 1..20 frames of
 * one page, in slide order; one id is the same as { frameId }. A refusal is answered as { status, body }.
 */
function readFrameIds(raw: unknown): { frameIds: string[] } | { status: 400; body: { error: string; code: string } } {
  const body = raw as { frameId?: unknown; frameIds?: unknown } | null;
  const bad = (error: string, code = "INVALID_REQUEST") => ({ status: 400 as const, body: { error, code } });
  if (body?.frameIds !== undefined) {
    const list = body.frameIds;
    if (body.frameId !== undefined || !Array.isArray(list) || list.length === 0) return bad("Send the frames to import as { frameIds: string[] }.");
    if (list.length > MAX_SLIDES) return bad(`A carousel can have up to ${MAX_SLIDES} frames.`, "FRAME_NOT_IMPORTABLE");
    if (!list.every((item) => typeof item === "string" && FRAME_ID.test(item))) return bad("Send the frames to import as { frameIds: string[] }.");
    if (new Set(list).size !== list.length) return bad("Each frame can be chosen once.", "FRAME_NOT_IMPORTABLE");
    return { frameIds: list as string[] };
  }
  if (typeof body?.frameId !== "string" || !body.frameId || body.frameId.length > 200) return bad("Send the frame to import as { frameId }.");
  return { frameIds: [body.frameId] };
}

/**
 * The optional convert fields next to frameIds: { designId, version } together replace the document of the design an earlier
 * import made; keepSession (only `true` counts) leaves the import session open for the caller.
 */
function readConvertOptions(raw: unknown): { replace?: { designId: string; version: number }; keepSession: boolean } | { status: 400; body: { error: string; code: string } } {
  const body = (raw ?? {}) as { designId?: unknown; version?: unknown; keepSession?: unknown };
  const bad = (error: string) => ({ status: 400 as const, body: { error, code: "INVALID_REQUEST" } });
  if (body.keepSession !== undefined && typeof body.keepSession !== "boolean") return bad("keepSession must be true or false.");
  const keepSession = body.keepSession === true;
  if (body.designId === undefined && body.version === undefined) return { keepSession };
  if (typeof body.designId !== "string" || !LIMITS.id.test(body.designId) || typeof body.version !== "number" || !Number.isSafeInteger(body.version) || body.version < 1) {
    return bad("Send the design to replace as { designId, version }, together.");
  }
  return { replace: { designId: body.designId, version: body.version }, keepSession };
}

/** The write gates of a Figma import, shared by convert and preview. The size cap and the schema live in `buildImportArt`. */
function assertDeckWritable(multi: boolean): void {
  if (multi && !deckWriteEnabled()) throw new FigNativeError("DECK_WRITE_DISABLED", DECK_WRITE_OFF.status, DECK_WRITE_OFF.body.error);
}

function assertPaintWritable(plan: ConversionPlan): void {
  if (!paintWriteEnabled() && hasPaintArrays(plan.document)) throw new FigNativeError("PAINT_WRITE_DISABLED", 409, PAINT_WRITE_OFF.body.error);
}

/** A slide of a carousel must be a real frame on the same page as the first one. */
function checkDeckFrame(plan: ConversionPlan, first: ConversionPlan | undefined): void {
  if (plan.frameKind === "SECTION" || plan.frameKind === "COMPONENT_SET") {
    throw new FigNativeError("FRAME_NOT_IMPORTABLE", 400, `“${plan.frame.name}” is a ${plan.frameKind === "SECTION" ? "section" : "component set"}. Choose frames instead.`);
  }
  if (first && plan.pageId !== first.pageId) throw new FigNativeError("FRAME_NOT_IMPORTABLE", 400, "The frames must all be on the same page.");
}

function checkSameSize(plans: ConversionPlan[]): void {
  const first = plans[0].document;
  const odd = plans.filter((p) => Math.round(p.document.width) !== Math.round(first.width) || Math.round(p.document.height) !== Math.round(first.height));
  if (odd.length > 0) {
    throw new FigNativeError(
      "FRAME_SIZE_MISMATCH",
      422,
      `Every slide must be ${Math.round(first.width)}×${Math.round(first.height)}, like “${plans[0].frame.name}”. Different size: ${odd.map((p) => `“${p.frame.name}” (${Math.round(p.document.width)}×${Math.round(p.document.height)})`).join(", ")}.`,
    );
  }
}

/** Thrown inside a transaction to roll it back when the template changed under it; answered as a 409 outside. */
class TemplateChanged extends Error {}

/**
 * Rate limits, all Canvas routes: every route carries `userLimit` (one allowance per person per workspace, decided by the server
 * after authentication, never by a header or a token). What happens BEFORE authentication is the auth gate's job: it runs as
 * scope hooks registered here, so it covers every route of this plugin (and the review routes, registered below on the same app).
 * `gate: false` turns it off for a test that mocks authentication; production passes nothing and gets the default gate.
 */
export async function canvasRoutes(app: FastifyInstance, { storage, gate }: { storage: StorageAdapter; gate?: CanvasAuthGate | false }): Promise<void> {
  if (gate !== false) registerCanvasAuthGate(app, gate);
  startFigStagingCleanup();
  startFigNativeCleanup();
  const local = isPrivateAssetStorage(storage);
  if (!local) app.log.warn("Canvas image assets are disabled: they need STORAGE_PROVIDER=local (private delivery is only built for local disk).");

  // Fail closed, before auth or storage is touched: on any other provider the files could be public.
  const needsLocalStorage = async (_req: unknown, reply: FastifyReply) => {
    if (!local) return reply.status(501).send(STORAGE_UNSUPPORTED);
  };

  // F1 inspects one native .fig without creating a Design, revision or asset. The worker owns all parsing; this
  // process only streams the upload to private staging and relays a bounded, sanitised summary.
  app.post("/canvas/imports/inspect", { preHandler: [withAuth, designerOnly], config: userLimit(10) }, async (req, reply) => {
    const release = tryAcquireFigSlot();
    if (!release) return reply.code(503).header("Retry-After", "5").send({ error: FIG_MESSAGES.FIG_BUSY, code: "FIG_BUSY" });
    let staged: string | undefined;
    try {
      const file = await req.file({ limits: { fileSize: FIG_LIMITS.uploadBytes, files: 1 } });
      if (!file) return reply.status(400).send({ error: "No file uploaded. Send it as the multipart field 'file'.", code: "FIG_INVALID" });
      if (file.fieldname !== "file" || !/\.fig$/i.test(file.filename ?? "")) {
        return reply.status(400).send({ error: "Send one .fig file as the multipart field 'file'.", code: "FIG_INVALID" });
      }
      staged = await createFigStaging();
      await saveFigUpload(file, staged);
      return await inspectFigWithWorker(staged, file.filename ?? "upload.fig");
    } catch (error) {
      const failure = figError(error);
      req.log.warn(refusalLog(error, failure), "Figma inspection refused");
      return reply.status(failure.status).send({ error: FIG_MESSAGES[failure.code], code: failure.code });
    } finally {
      release();
      if (staged) await deleteFigStaging(staged);
    }
  });

  // F3 native import. The staged file is opened into one parser session; the session owns it only after open
  // succeeds. Every route is designer-only and bound to the session's workspace and person. The F1 inspect route
  // above is unchanged.
  app.post("/canvas/imports", { preHandler: [needsLocalStorage, withAuth, designerOnly], config: userLimit(10) }, async (req, reply) => {
    let staged: string | undefined;
    let openedId: string | undefined;
    let released = false;
    const scope = { userId: getUser(req).id, workspaceId: getWorkspaceId(req) };
    const clientGone = new AbortController();
    const releaseOpened = async () => {
      if (!openedId || released) return;
      released = true;
      try {
        await releaseFigImport(openedId, scope);
      } catch (error) {
        req.log.warn({ code: nativeFailure(error).code }, "Figma import abort cleanup failed");
      }
    };
    const onRequestAborted = () => clientGone.abort();
    const onResponseClose = () => {
      if (reply.raw.writableEnded) return;
      clientGone.abort();
      void releaseOpened();
    };
    req.raw.once("aborted", onRequestAborted);
    reply.raw.once("close", onResponseClose);
    const started = performance.now();
    try {
      const file = await req.file({ limits: { fileSize: FIG_LIMITS.uploadBytes, files: 1 } });
      if (!file) return reply.status(400).send({ error: "No file uploaded. Send it as the multipart field 'file'.", code: "FIG_INVALID" });
      if (file.fieldname !== "file" || !/\.fig$/i.test(file.filename ?? "")) {
        return reply.status(400).send({ error: "Send one .fig file as the multipart field 'file'.", code: "FIG_INVALID" });
      }
      staged = await createFigStaging();
      await saveFigUpload(file, staged);
      const stagingMs = Math.round(performance.now() - started);
      const opened = await openFigImport({
        userId: scope.userId,
        workspaceId: scope.workspaceId,
        stagedPath: staged,
        fileName: file.filename ?? "upload.fig",
        sha256: "",
        sizeBytes: 0,
        signal: clientGone.signal,
      });
      openedId = opened.importId;
      staged = undefined; // the open session owns the staged file from here; release deletes it
      if (clientGone.signal.aborted) {
        await releaseOpened();
        throw new FigNativeError("FIG_ABORTED", 499, "The import was cancelled.");
      }
      const timings = { ...opened.timings, stagingMs, totalMs: Math.round(performance.now() - started) };
      req.log.info(timings, "Figma import opened");
      return { ...opened, timings };
    } catch (error) {
      const failure = nativeFailure(error);
      req.log.warn(refusalLog(error, failure), "Figma import refused");
      return nativeRefusal(reply, failure);
    } finally {
      req.raw.off("aborted", onRequestAborted);
      reply.raw.off("close", onResponseClose);
      if (staged) await deleteFigStaging(staged);
    }
  });

  app.get(
    "/canvas/imports/:id/pages/:pageId/frames",
    { preHandler: [withAuth, designerOnly], config: userLimit(60) },
    async (req, reply) => {
      const { id, pageId } = req.params as { id: string; pageId: string };
      if (!id || id.length > 100 || !pageId || pageId.length > 200) {
        return reply.status(404).send({ error: "Import not found. Start the import again.", code: "FIG_NOT_FOUND" });
      }
      try {
        return await listImportFrames(id, { userId: getUser(req).id, workspaceId: getWorkspaceId(req) }, pageId);
      } catch (error) {
        const failure = nativeFailure(error);
        req.log.warn(refusalLog(error, failure), "Figma frame list refused");
        return nativeRefusal(reply, failure);
      }
    },
  );

  app.post(
    "/canvas/imports/:id/convert",
    { preHandler: [needsLocalStorage, withAuth, designerOnly, jsonOnly], config: userLimit(10) },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!id || id.length > 100) return reply.status(404).send({ error: "Import not found. Start the import again.", code: "FIG_NOT_FOUND" });
      const parsed = readFrameIds(req.body);
      if ("status" in parsed) return reply.status(parsed.status).send(parsed.body);
      const { frameIds } = parsed;
      const options = readConvertOptions(req.body);
      if ("status" in options) return reply.status(options.status).send(options.body);
      const { replace, keepSession } = options;
      const multi = frameIds.length > 1;
      const scope = { userId: getUser(req).id, workspaceId: getWorkspaceId(req) };
      // Idempotency: the header (a UUID from the web client, one per frame selection) or, for an old client, the server's own
      // fingerprint of the request. A retry of a finished conversion answers the stored body and never touches the session.
      const headerKey = req.headers["idempotency-key"];
      if (headerKey !== undefined && (typeof headerKey !== "string" || !IDEMPOTENCY_KEY.test(headerKey))) {
        return reply.status(400).send({ error: "Idempotency-Key must be 1 to 100 letters, digits, - or _.", code: "INVALID_REQUEST" });
      }
      const fingerprint = importOperationFingerprint({ importId: id, frameIds, replace });
      let claim: Awaited<ReturnType<typeof claimImportOperation>>;
      try {
        claim = await claimImportOperation({
          ...scope,
          importId: id,
          key: headerKey ?? fingerprint,
          fingerprint,
          frameIds,
          designId: replace?.designId,
          designVersion: replace?.version,
        });
      } catch (error) {
        const failure = nativeFailure(error);
        req.log.warn(refusalLog(error, failure), "Figma frame import claim refused");
        return nativeRefusal(reply, failure);
      }
      if (claim.kind === "replay") return reply.send(claim.result);
      if (claim.kind === "busy") {
        return reply.status(409).header("Retry-After", "5").send({ error: "This import is already being converted.", code: "IMPORT_IN_PROGRESS" });
      }
      const operation = claim.operation;
      // A client that left before persistence starts gets nothing created; once persistence starts it always finishes,
      // so the completed design stays discoverable. Either way the finally below releases the session.
      const clientGone = new AbortController();
      const onRequestAborted = () => clientGone.abort();
      const onResponseClose = () => {
        if (!reply.raw.writableEnded) clientGone.abort();
      };
      req.raw.once("aborted", onRequestAborted);
      reply.raw.once("close", onResponseClose);
      try {
        assertDeckWritable(multi);
        // One RPC per frame (never one batch): each frame gets its own worker timeout and lease refresh. The deadline is
        // checked between frames, so a slow selection ends in a 504 with nothing persisted instead of a half deck.
        const started = Date.now();
        const plans: ConversionPlan[] = [];
        for (const frameId of frameIds) {
          if (clientGone.signal.aborted) throw new FigNativeError("FIG_ABORTED", 499, "The import was cancelled.");
          if (plans.length > 0 && Date.now() - started > CONVERT_DEADLINE_MS) {
            throw new FigNativeError("IMPORT_TIMEOUT", 504, "Importing these frames took too long. Select fewer frames and try again.");
          }
          const plan = await convertImportFrame(id, scope, frameId);
          // The one write that bypasses the save gate: refuse before persistImportedDesign, so no Design row and no
          // asset is created. The plan's document is a superset of the finalized one in paint keys (finalize only swaps
          // an image hash for an asset id or drops the node), so this is the conservative check, and it covers the
          // converted shape whatever the frame holds. Every frame of a carousel passes it, not only the first.
          assertPaintWritable(plan);
          if (multi) checkDeckFrame(plan, plans[0]);
          plans.push(plan);
        }
        if (multi) checkSameSize(plans);
        if (clientGone.signal.aborted) throw new FigNativeError("FIG_ABORTED", 499, "The import was cancelled.");
        // A new selection of an import that already made a design updates that design instead of making a second one.
        let target = replace;
        if (!target) {
          const prior = await priorImportedDesign(scope.workspaceId, scope.userId, id);
          const design = prior
            ? await prisma.design.findFirst({
                where: { id: prior, workspaceId: scope.workspaceId, kind: "template", ...NOT_REVISION_BASE },
                select: { version: true, createdByUserId: true, template: { select: { id: true } }, _count: { select: { revisions: true } } },
              })
            : null;
          if (prior && design) {
            if (design.createdByUserId !== scope.userId) throw new FigNativeError("DESIGN_NOT_FOUND", 404, "Design not found");
            if (design.template) throw new FigNativeError("DESIGN_LINKED", 409, "This design is attached to a template, so it cannot be replaced by an import.");
            if (design._count.revisions > 0) throw new FigNativeError("DESIGN_PUBLISHED", 409, "This design has a published revision, so it cannot be replaced by an import.");
            target = { designId: prior, version: design.version };
          }
        }
        const [first] = plans;
        // The parts of the answer that do not depend on persist, built first.
        const resultBase = {
          unsupported: plans.flatMap((p) => p.unsupported),
          timings: multi
            ? { loadPageMs: sum(plans, (p) => p.timings.loadPageMs), buildIrMs: sum(plans, (p) => p.timings.buildIrMs), convertMs: sum(plans, (p) => p.timings.convertMs) }
            : first.timings,
          frame: first.frame,
          frames: plans.map((p) => ({
            id: p.frame.id,
            name: p.frame.name,
            width: p.frame.width,
            height: p.frame.height,
            nodeCount: p.frame.nodeCount,
            textNodes: p.counts.textNodes,
            imageNodes: p.counts.imageNodes,
            warningCount: p.counts.warningCount,
          })),
        };
        // The same body is stored with the design (one transaction) and answered, so a retry replays exactly this.
        const answer = (saved: Awaited<ReturnType<typeof persistImportedDesign>>) => ({
          designId: saved.designId,
          version: saved.version,
          format: saved.format,
          warnings: saved.warnings,
          warningSummary: saved.warningSummary,
          counts: saved.counts,
          unsupported: resultBase.unsupported,
          assets: saved.assets,
          timings: resultBase.timings,
          frame: resultBase.frame,
          frames: resultBase.frames,
          // The saved deck's slide ids in request order (slide-1..N); [] when one frame was imported (a v1 document has none).
          slides: saved.slideIds,
        });
        beginFigPersist(id, scope);
        let stored: ReturnType<typeof answer> | undefined;
        try {
          const saved = await persistImportedDesign({
            workspaceId: scope.workspaceId,
            userId: scope.userId,
            plans,
            storage,
            replace: target,
            record: async (tx, row) => {
              const response = answer(row);
              await completeImportOperation(tx, operation, response as unknown as Prisma.InputJsonObject);
              stored = response;
            },
          });
          return stored ?? answer(saved);
        } finally {
          endFigPersist(id);
        }
      } catch (error) {
        const failure = nativeFailure(error);
        req.log.warn(refusalLog(error, failure), "Figma frame import refused");
        try {
          await failImportOperation(operation, { code: failure.code, status: failure.status, message: failure.message });
        } catch (markError) {
          req.log.warn({ code: nativeFailure(markError).code }, "Figma import operation could not be marked failed");
        }
        return nativeRefusal(reply, failure);
      } finally {
        req.raw.off("aborted", onRequestAborted);
        reply.raw.off("close", onResponseClose);
        // One-shot unless the caller keeps the session (Review restore): success, refusal and a failed persist all end it.
        // A cleanup failure is logged, never allowed to replace the answer the caller already earned.
        if (!keepSession) {
          try {
            await releaseFigImport(id, scope);
          } catch (error) {
            req.log.warn({ code: nativeFailure(error).code }, "Figma import release failed");
          }
        }
      }
    },
  );

  // Renders what the convert would save, without saving it: the same per-frame conversion, then in-memory images and the
  // thumbnail renderer. It never persists and never releases the session (a refusal here leaves it usable); only the real
  // convert ends it. shortcut: the images are held in memory for the request (each is capped at 10 MB, one session at a time).
  app.post(
    "/canvas/imports/:id/preview",
    { preHandler: [needsLocalStorage, withAuth, designerOnly, jsonOnly], config: userLimit(10) },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!id || id.length > 100) return reply.status(404).send({ error: "Import not found. Start the import again.", code: "FIG_NOT_FOUND" });
      const parsed = readFrameIds(req.body);
      if ("status" in parsed) return reply.status(parsed.status).send(parsed.body);
      const { frameIds } = parsed;
      const multi = frameIds.length > 1;
      const scope = { userId: getUser(req).id, workspaceId: getWorkspaceId(req) };
      const clientGone = new AbortController();
      const onRequestAborted = () => clientGone.abort();
      const onResponseClose = () => {
        if (!reply.raw.writableEnded) clientGone.abort();
      };
      req.raw.once("aborted", onRequestAborted);
      reply.raw.once("close", onResponseClose);
      try {
        // Refuses exactly when convert would, so the preview never shows what cannot be saved.
        assertDeckWritable(multi);
        const started = Date.now();
        const plans: ConversionPlan[] = [];
        for (const frameId of frameIds) {
          if (clientGone.signal.aborted) throw new FigNativeError("FIG_ABORTED", 499, "The import was cancelled.");
          if (plans.length > 0 && Date.now() - started > CONVERT_DEADLINE_MS) {
            throw new FigNativeError("IMPORT_TIMEOUT", 504, "Importing these frames took too long. Select fewer frames and try again.");
          }
          const plan = await convertImportFrame(id, scope, frameId);
          assertPaintWritable(plan);
          if (multi) checkDeckFrame(plan, plans[0]);
          plans.push(plan);
        }
        if (multi) checkSameSize(plans);

        // One prepared copy per image, kept on disk in the session folder; the hash doubles as the asset id the art carries,
        // and GET /canvas/imports/:id/assets/:hash serves it.
        const session = previewSession(id, scope);
        const unique = new Map<string, ExtractedAsset>();
        for (const plan of plans) for (const asset of plan.assets) if (!unique.has(asset.hash)) unique.set(asset.hash, asset);
        const ready = new Map<string, string>();
        const storeWarnings: ImportWarning[] = [];
        for (const asset of unique.values()) {
          // An image that cannot be read is left out (finalize warns "could not be stored"), as the real import does.
          if (await ensurePreviewAsset(session.previewAssets, session.dir, asset)) ready.set(asset.hash, asset.hash);
          else storeWarnings.push(imageStoreFailed(asset.hash));
        }
        // The same builder convert uses: the same art, the same refusals (invalid document, DECK_TOO_LARGE).
        const built = buildImportArt(plans, ready, storeWarnings);
        if (clientGone.signal.aborted) throw new FigNativeError("FIG_ABORTED", 499, "The import was cancelled.");

        const counts = { ...plans[0].counts };
        for (const key of Object.keys(counts) as Array<keyof typeof counts>) counts[key] = sum(plans, (p) => p.counts[key] ?? 0);
        counts.convertedNodes = built.nodeCount;
        counts.warningCount += built.warnings.length - sum(plans, (p) => p.warnings.length);
        return {
          art: built.art,
          frameIds: plans.map((p) => p.frame.id),
          warnings: built.warnings.slice(0, 200),
          counts,
          // The unique image hashes convert would store (saved) and the ones that could not be prepared (failed).
          assets: { saved: ready.size, failed: unique.size - ready.size },
        };
      } catch (error) {
        const failure = nativeFailure(error);
        req.log.warn(refusalLog(error, failure), "Figma frame preview refused");
        return nativeRefusal(reply, failure);
      } finally {
        req.raw.off("aborted", onRequestAborted);
        reply.raw.off("close", onResponseClose);
      }
    },
  );

  // One prepared image of the preview, by the hash the art carries as its asset id. Only a hash this session prepared is served,
  // from a server-named file; every unknown, foreign or expired case is the same 404 and the session is never released here.
  app.get(
    "/canvas/imports/:id/assets/:hash",
    { preHandler: [needsLocalStorage, withAuth, designerOnly], config: userLimit(300) },
    async (req, reply) => {
      const { id, hash } = req.params as { id: string; hash: string };
      const gone = () => reply.status(404).send({ error: "Import not found. Start the import again.", code: "FIG_NOT_FOUND" });
      if (!IMPORT_ID.test(id) || !FIG_IMAGE_HASH.test(hash)) return gone();
      try {
        const session = previewSession(id, { userId: getUser(req).id, workspaceId: getWorkspaceId(req) });
        const png = await readPreviewAsset(session.previewAssets, session.dir, hash);
        if (!png) return gone();
        return reply
          .header("Content-Type", "image/png")
          .header("X-Content-Type-Options", "nosniff")
          .header("Cache-Control", "private, no-store")
          .header("Content-Disposition", "inline")
          .send(png);
      } catch (error) {
        return nativeRefusal(reply, nativeFailure(error));
      }
    },
  );

  // Renews the idle lease (never past the hard expiry) without touching the worker. An unknown, foreign or expired id is the same 404.
  app.post("/canvas/imports/:id/heartbeat", { preHandler: [withAuth, designerOnly], config: userLimit(30) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!id || id.length > 100) return reply.status(404).send({ error: "Import not found. Start the import again.", code: "FIG_NOT_FOUND" });
    try {
      return heartbeatFigImport(id, { userId: getUser(req).id, workspaceId: getWorkspaceId(req) });
    } catch (error) {
      return nativeRefusal(reply, nativeFailure(error));
    }
  });

  app.delete("/canvas/imports/:id", { preHandler: [withAuth, designerOnly], config: userLimit(30) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (id && id.length <= 100) {
      try {
        await releaseFigImport(id, { userId: getUser(req).id, workspaceId: getWorkspaceId(req) });
      } catch (error) {
        req.log.warn({ code: nativeFailure(error).code }, "Figma import cancel cleanup failed");
      }
    }
    return reply.status(204).send(); // no import with that id, or another workspace's, is the same answer
  });

  // Any workspace member may import: Marketing replaces images and Designers build with them.
  app.post(
    "/canvas/assets",
    { preHandler: [needsLocalStorage, withAuth], config: userLimit(30) },
    async (req, reply) => {
      const { id: userId } = getUser(req);
      const workspaceId = getWorkspaceId(req);

      const file = await req.file({ limits: { fileSize: MAX_ASSET_BYTES, files: 1 } });
      if (!file) return reply.status(400).send({ error: "No file uploaded. Send it as the multipart field 'file'." });
      let raw: Buffer;
      try {
        raw = await file.toBuffer();
      } catch {
        return reply.status(413).send({ error: "The file is larger than 10 MB." });
      }

      let asset;
      try {
        asset = await processAsset(raw);
      } catch (err) {
        if (err instanceof AssetRejected) {
          if (err.cause) req.log.warn({ err: err.cause }, "canvas asset could not be processed"); // the user gets a plain message; the real reason goes here
          return reply.status(400).send({ error: err.message, code: "ASSET_REJECTED" });
        }
        throw err;
      }

      const storageRef = await storage.upload(asset.png, "image/png", `${CANVAS_PRIVATE_DIR}/${workspaceId}`);
      try {
        const row = await prisma.designAsset.create({
          data: { workspaceId, storageRef, width: asset.width, height: asset.height, bytes: asset.png.length, sourceFormat: asset.sourceFormat, createdByUserId: userId },
          select: { id: true, width: true, height: true },
        });
        // Fields are picked one by one, not spread: the private storage path must not depend on the query's select.
        // The url is API-relative: the browser resolves it against the API base, never the web origin.
        return reply.status(201).send({ id: row.id, width: row.width, height: row.height, url: `/canvas/assets/${row.id}/content` });
      } catch (err) {
        await storage.delete(storageRef).catch(() => {}); // no row, so nothing would ever point at the file
        throw err;
      }
    },
  );

  // Generate Design: a PNG or JPG the post already holds as a Supporting Asset, made renderable as a private Canvas asset (JPG becomes
  // PNG). Nothing is fetched by address: the url must be one of THIS post's stored supporting assets AND the url of an Upload row the
  // post's own writer accepted. The post is read with the same visibility and edit rules as editing it; the original file is untouched.
  app.post(
    "/canvas/posts/:id/supporting-assets/canvas-asset",
    { preHandler: [needsLocalStorage, withAuth, wellFormedId("Post"), jsonOnly], config: userLimit(30) },
    async (req, reply) => {
      const { id: userId } = getUser(req);
      const workspaceId = getWorkspaceId(req);
      const { id } = req.params as { id: string };
      const body = supportingAssetBridgeBody.safeParse(req.body);
      if (!body.success) return reply.status(400).send({ error: "Send the url of one of the post's supporting assets.", code: "INVALID_REQUEST" });

      const post = await prisma.postJob.findFirst({ where: { id, workspaceId }, select: { id: true, status: true, approvalStatus: true, userId: true, scheduledFor: true, content: true } });
      const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
      if (!post || !isDraftVisibleTo(role, userId, post, approvalRequired)) return reply.status(404).send({ error: "Post not found.", code: "POST_NOT_FOUND" });
      const editable = canEditJob(role, post, approvalRequired);
      if (!editable.ok) return reply.status(editable.status).send({ error: editable.error, code: editable.code ?? "FORBIDDEN" });

      const url = toStoredUrl(body.data.url);
      const entry = readSupportingAssets(contentFields(post.content).supportingAssets).find((a) => a.url === url);
      if (!entry) return reply.status(404).send({ error: "That file is not one of this post's supporting assets.", code: "SUPPORTING_ASSET_NOT_FOUND" });
      if (entry.type !== "image/png" && entry.type !== "image/jpeg") {
        return reply.status(422).send({ error: "Only PNG and JPG supporting assets can be used as photos.", code: "SUPPORTING_ASSET_NOT_PHOTO" });
      }
      const unavailable = { error: "That photo is no longer available. Upload it again.", code: "SUPPORTING_ASSET_UNAVAILABLE" };
      // One private asset per workspace and photo: asking again answers the same id (200), the first time 201.
      const made = await getOrCreateSupportingCanvasAsset(prisma, storage, { workspaceId, userId, url });
      if (!made.ok && made.reason === "unavailable") return reply.status(404).send(unavailable);
      if (!made.ok) {
        if (made.cause) req.log.warn({ err: made.cause }, "supporting asset could not be processed");
        return reply.status(400).send({ error: made.message, code: "ASSET_REJECTED" });
      }
      const { id: assetId, width, height } = made.asset;
      return reply.status(made.created ? 201 : 200).send({ id: assetId, width, height, url: `/canvas/assets/${assetId}/content` });
    },
  );

  app.get(
    "/canvas/assets/:id/content",
    { preHandler: [needsLocalStorage, withAuth, wellFormedId("Asset")], config: userLimit(300) },
    async (req, reply) => {
      const workspaceId = getWorkspaceId(req);
      const { id } = req.params as { id: string };

      const asset = await prisma.designAsset.findFirst({ where: { id, workspaceId }, select: { storageRef: true } });
      if (!asset) return reply.status(404).send({ error: "Asset not found" });

      let png: Buffer;
      try {
        png = await storage.getBuffer(asset.storageRef);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return reply.status(404).send({ error: "Asset not found" });
        throw err;
      }

      // No max-age, ETag or Last-Modified: immutable bytes are not immutable authorization. After a member
      // is removed the browser has nothing to reuse, so the next request is refused.
      return reply
        .header("Cache-Control", "private, no-store")
        .header("Content-Type", "image/png")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Disposition", "inline")
        .send(png);
    },
  );

  // ── Designs (phase 3) ───────────────────────────────────────────────────────
  // The designer's saved working copies. Designer only. Every query names the workspace and the kind, so another
  // workspace's id is a 404, and nothing in a request decides the kind, the workspace or the author. They work on
  // every storage provider: only image *bytes* need local disk, and a document holds just asset ids.
  // (designerOnly, notFound, jsonOnly and wellFormedId are in lib/canvasHttp.ts, shared with the review routes.) Creating
  // takes a JSON object: only `{}` (no name) means "Untitled design".

  app.get("/canvas/designs", { preHandler: [withAuth, designerOnly], config: userLimit(120) }, async (req, reply) => {
    // shortcut: the newest 200 designs, no paging (the page says when it shows that many); add paging when a workspace gets there.
    const designs = await prisma.design.findMany({
      where: { workspaceId: getWorkspaceId(req), kind: KIND, revisionStudioAsBase: { none: {} } }, // a Revision Studio base is hidden
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: DESIGN_LIST_MAX,
      select: SUMMARY,
    });
    return reply.header("Cache-Control", "no-store").send({ designs: designs.map(withLatestRevision) });
  });

  app.post("/canvas/designs", { preHandler: [withAuth, designerOnly, jsonOnly], config: userLimit(30) }, async (req, reply) => {
    const parsed = createBody.safeParse(req.body); // no `?? {}`: a missing or null body is refused, not defaulted
    if (!parsed.success) return reply.status(400).send(invalidBody(parsed.error));
    const design = await prisma.design.create({
      data: { workspaceId: getWorkspaceId(req), kind: KIND, name: parsed.data.name ?? DEFAULT_DESIGN_NAME, document: json(BLANK_DOCUMENT), createdByUserId: getUser(req).id },
      select: SUMMARY,
    });
    return reply.status(201).send({ design: withLatestRevision(design) });
  });

  app.get("/canvas/designs/:id", { preHandler: [withAuth, designerOnly, wellFormedId("Design")], config: userLimit(120) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const design = await prisma.design.findFirst({ where: { id, workspaceId: getWorkspaceId(req), kind: KIND, ...NOT_REVISION_BASE }, select: { ...SUMMARY, document: true } });
    if (!design) return notFound(reply);
    return reply.header("Cache-Control", "no-store").send({ design: withLatestRevision(design) });
  });

  // Autosave. The body names the version it was based on; the write only happens while that is still the stored
  // one, in a single UPDATE ... WHERE version = ?, so two designers (or two tabs) can never overwrite each other.
  app.put("/canvas/designs/:id", { preHandler: [withAuth, designerOnly, wellFormedId("Design"), jsonOnly], config: userLimit(120) }, async (req, reply) => {
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };

    const parsed = saveBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send(invalidBody(parsed.error));
    const { version, document, name } = parsed.data;
    if (document.schemaVersion === 2 && !deckWriteEnabled()) return reply.status(DECK_WRITE_OFF.status).send(DECK_WRITE_OFF.body);
    // Refused before any read or write, so nothing changes when the answer is no.
    if (!paintWriteEnabled() && hasPaintArrays(document)) return reply.status(PAINT_WRITE_OFF.status).send(PAINT_WRITE_OFF.body);

    // Every save, not only a publish: an image layer may only point at an asset of this workspace.
    const assetIds = canvasAssetIds(document);
    if (assetIds.length > 0) {
      const owned = await prisma.designAsset.count({ where: { id: { in: assetIds }, workspaceId } });
      if (owned !== assetIds.length) return reply.status(400).send({ error: "An image in this design is not available in this workspace.", code: "UNKNOWN_ASSET" });
    }

    // An editor from before paint arrays can read a design and save it without the arrays it does not know. Claiming
    // the capability skips this read; a stale client that would drop existing paint is refused instead of losing it.
    if (req.headers["x-canvas-paint"] !== "1") {
      const stored = await prisma.design.findFirst({ where: { id, workspaceId, kind: KIND, ...NOT_REVISION_BASE }, select: { document: true } });
      if (stored && paintStateWouldChange(stored.document, document)) {
        return reply.status(409).send({ error: "This design has paint settings from a newer editor. Reload the page before saving so they are not lost.", code: "PAINT_CLIENT_STALE" });
      }
    }

    const { count } = await prisma.$transaction(async (tx) => {
      const updated = await tx.design.updateMany({
        // A single-document save may only replace a single document: over a stored deck (a tab opened before the design became
        // a carousel) it would drop slides 2..N. Part of the same conditional UPDATE, so there is no read-then-write gap.
        where: { id, workspaceId, kind: KIND, ...NOT_REVISION_BASE, version, ...(document.schemaVersion === 1 ? { document: { path: ["schemaVersion"], equals: 1 } } : {}) },
        data: { document: json(document), ...(name === undefined ? {} : { name }), version: { increment: 1 } },
      });
      // The attached template's count is metadata for the same deck Marketing opens. Keep it with the deck, in the same
      // transaction, so Add/Delete cannot leave a published template claiming the wrong number of slides.
      if (updated.count > 0 && document.schemaVersion === 2) {
        await tx.template.updateMany({ where: { designId: id, workspaceId }, data: { slides: document.slides.length } });
      }
      return updated;
    });
    if (count === 0) {
      const exists = await prisma.design.findFirst({ where: { id, workspaceId, kind: KIND, ...NOT_REVISION_BASE }, select: { document: true } });
      if (!exists) return notFound(reply);
      if (document.schemaVersion === 1 && isCanvasDeck(exists.document)) {
        return reply.status(409).send({ error: "This design is a carousel. Reopen it before saving so no slides are lost.", code: "DECK_COLLAPSE" });
      }
      return reply.status(409).send({ error: "This design was changed somewhere else.", code: "VERSION_CONFLICT" }); // the editor asks for the latest design itself
    }
    // The new version is known without reading it back: the UPDATE only matched the version that was sent. A
    // second read could return a later save by someone else, and the editor would then take it for its own.
    return reply.send({ version: version + 1 });
  });

  // A design that a template is made from cannot be deleted: unlink it first (that is refused while it is the template's
  // only source). Neither can one that Marketing made designs from: each of those pins one of its revisions, which this
  // delete would take with it. An unlinked design nobody used goes with its revisions. The foreign keys are the backstop
  // for a link or an instance made in between.
  const inUse = (count: number) => refuse(409, `Marketing has made ${count} ${count === 1 ? "design" : "designs"} from this design's published revisions, so it cannot be deleted.`, "DESIGN_IN_USE");
  // Instances count even when archived (an archived design still pins its revision). If there are none, a submission that
  // pins one of its revisions still protects it: the database says the same through DesignSubmission_baseRevisionId_fkey.
  const pinned = async (id: string, workspaceId: string) =>
    (await prisma.design.count({ where: { workspaceId, kind: INSTANCE, baseRevision: { designId: id } } })) ||
    (await prisma.designSubmission.count({ where: { workspaceId, baseRevision: { designId: id } } }));
  app.delete("/canvas/designs/:id", { preHandler: [withAuth, designerOnly, wellFormedId("Design")], config: userLimit(30) }, async (req, reply) => {
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    // A hidden Revision Studio base is no design of the designer's: 404 before the in-use checks below (its instance would answer 409).
    if (!(await prisma.design.findFirst({ where: { id, workspaceId, kind: KIND, ...NOT_REVISION_BASE }, select: { id: true } }))) return notFound(reply);
    if (await prisma.template.findFirst({ where: { designId: id, workspaceId }, select: { id: true } })) return reply.status(DESIGN_LINKED.status).send(DESIGN_LINKED.body);
    const used = await pinned(id, workspaceId);
    if (used > 0) return reply.status(409).send(inUse(used).body);
    let count: number;
    try {
      ({ count } = await prisma.design.deleteMany({ where: { id, workspaceId, kind: KIND, ...NOT_REVISION_BASE } }));
    } catch (err) {
      if (errorCode(err) === "P2003") {
        // A template linked it, or Marketing made a design from it, just now. The phase 4 answer stays the default; the
        // instance is named only when one is really there, as the checks above would have.
        const made = await pinned(id, workspaceId);
        return reply.status(409).send(made > 0 ? inUse(made).body : DESIGN_LINKED.body);
      }
      throw err;
    }
    if (count === 0) return notFound(reply);
    return reply.send({ ok: true }); // the images stay: there is no asset clean-up yet
  });

  // The Studio exports one PNG per slide in the browser and uploads each here; publish then freezes the URLs with the
  // revision. The server never renders. The folder is the design's, so publish can check a URL belongs to it. A file
  // uploaded and never published stays in that folder (orphan: no clean-up job yet).
  const PREVIEW_TYPES = new Set(["image/png", "image/jpeg"]);
  const PREVIEW_MAX_BYTES = 10_000_000;
  app.post(
    "/canvas/designs/:id/previews",
    { preHandler: [withAuth, designerOnly, wellFormedId("Design")], config: userLimit(60) },
    async (req, reply) => {
      const workspaceId = getWorkspaceId(req);
      const { id } = req.params as { id: string };

      const file = await req.file({ limits: { fileSize: PREVIEW_MAX_BYTES, files: 1 } });
      if (!file) return reply.status(400).send({ error: "No file uploaded. Send it as the multipart field 'file'." });
      if (!PREVIEW_TYPES.has(file.mimetype)) return reply.status(400).send({ error: "A preview must be a PNG or JPEG image.", code: "PREVIEW_TYPE" });
      let raw: Buffer;
      try {
        raw = await file.toBuffer();
      } catch {
        return reply.status(413).send({ error: "The file is larger than 10 MB." });
      }
      if (raw.length === 0) return reply.status(400).send({ error: "The file is empty." });

      if (!(await prisma.design.findFirst({ where: { id, workspaceId, kind: KIND, ...NOT_REVISION_BASE }, select: { id: true } }))) return notFound(reply);
      const url = await storage.upload(raw, file.mimetype, `canvas-previews/${id}`); // the adapter names it <folder>/<uuid>.<ext>
      return reply.status(201).send({ url });
    },
  );

  // ── Publishing a revision (phase 4) ─────────────────────────────────────────
  // A revision is an immutable copy of the saved design plus the manifest of the layers Marketing may change. The body
  // names only the version the editor saved: the document, the manifest, the number and the author all come from the
  // server. Revisions are only ever inserted, so a new one can never overwrite an earlier one. It does not make
  // anything visible to Marketing: that is the template's own Publish.
  app.post(
    "/canvas/designs/:id/publish",
    { preHandler: [withAuth, designerOnly, wellFormedId("Design"), jsonOnly], config: userLimit(10) },
    async (req, reply) => {
      const workspaceId = getWorkspaceId(req);
      const userId = getUser(req).id;
      const { id } = req.params as { id: string };

      const parsed = publishBody.safeParse(req.body);
      if (!parsed.success) return reply.status(400).send(invalidBody(parsed.error));

      const { previews } = parsed.data;
      let provided: string[] = []; // set once the URLs pass the checks; the only files the catch may delete
      let outcome;
      try {
        outcome = await prisma.$transaction(async (tx) => {
          // The design's row stays locked until the end: a second publish waits, and what is read below is what is stored.
          if (!(await lockDesign(tx, id, workspaceId))) return refuse(404, "Design not found");
          const design = await tx.design.findFirst({ where: { id, workspaceId, kind: KIND, ...NOT_REVISION_BASE }, select: { version: true, document: true, format: true } });
          if (!design) return refuse(404, "Design not found");
          if (design.version !== parsed.data.version) return refuse(409, "This design changed since the editor last saved it. Wait for the save to finish and try again.", "VERSION_CONFLICT");

          // The stored design is checked again, like on every save, because it is what gets frozen. A carousel template
          // freezes the whole deck (a legacy one-slide carousel is materialized to its slide count first); a single-image
          // template freezes one v1 document, exactly as before.
          const template = await tx.template.findFirst({ where: { designId: id, workspaceId }, select: { format: true, slides: true } });
          // A linked template's format decides; before the template exists (Publish Revision from Studio), the Figma
          // import's frame-count format decides. Manual designs carry none, so an unlinked manual deck is still refused.
          const carousel = template ? template.format === "carousel" : design.format === "carousel";
          let storedDocument: CanvasArtJson;
          let manifest: unknown;
          let hidden: ReturnType<typeof buildManifest>["hidden"];
          if (carousel) {
            if (!deckWriteEnabled()) return DECK_WRITE_OFF;
            const deck = readCanvasDeck(design.document, template?.slides ?? MIN_SLIDES);
            if (!deck) return refuse(400, "The saved design is not a valid carousel deck.", "INVALID_DOCUMENT");
            // An unlinked Figma design has no template slide count yet: its own deck decides how many slides it has.
            if (template) {
              const expected = Math.min(MAX_SLIDES, Math.max(MIN_SLIDES, template.slides ?? MIN_SLIDES));
              if (deck.slides.length !== expected) {
                return refuse(409, `This template has ${expected} slides, but the design has ${deck.slides.length}. Change the slide count in the design first.`, "SLIDE_COUNT");
              }
            }
            storedDocument = deck;
            ({ manifest, hidden } = buildDeckManifest(deck));
          } else {
            const stored = canvasDocument.safeParse(design.document);
            if (!stored.success) return refuse(400, isCanvasDeck(design.document) ? "A carousel deck can only be published for a carousel template." : `The saved design is not valid: ${firstIssue(stored.error).message}`, "INVALID_DOCUMENT");
            storedDocument = stored.data;
            ({ manifest, hidden } = buildManifest(stored.data));
          }
          const assetIds = canvasAssetIds(storedDocument);
          if (assetIds.length > 0 && (await tx.designAsset.count({ where: { id: { in: assetIds }, workspaceId } })) !== assetIds.length) {
            return refuse(400, "An image in this design is not available in this workspace.", "UNKNOWN_ASSET");
          }

          if (hidden.length > 0) return refuse(400, hiddenMessage(hidden), "INVALID_PUBLISH");

          const existing = await tx.designRevision.findFirst({
            where: { designId: id, designVersion: design.version },
            select: { id: true },
          });
          // NO_CHANGES touches nothing: no preview row or file is read, written or deleted (a retry after a lost response must not harm the first publish).
          if (existing) return refuse(409, "Nothing changed since the last revision. Change the design first.", "NO_CHANGES");

          // One Studio-exported PNG per slide, uploaded to this design's preview folder. This is a shape check only: the
          // server does not fetch or decode the files.
          const slideCount = isCanvasDeck(storedDocument) ? storedDocument.slides.length : 1;
          if (!previews || previews.length !== slideCount) {
            return refuse(400, `Publishing needs one preview image per slide (${slideCount}).`, "PREVIEWS_REQUIRED");
          }
          const folder = `/canvas-previews/${id}/`;
          if (!previews.every((url) => url.includes(folder) && !url.includes(".."))) {
            return refuse(400, "A preview image was not uploaded for this design.", "PREVIEWS_INVALID");
          }
          provided = previews; // validated: only these may be removed if the write fails

          const latest = await tx.designRevision.findFirst({ where: { designId: id }, orderBy: { number: "desc" }, select: { number: true } });
          const revisionId = randomUUID();
          const manifestWithPreviews = { ...(manifest as object), previews };
          const revision = await tx.designRevision.create({
            data: { id: revisionId, designId: id, number: (latest?.number ?? 0) + 1, designVersion: design.version, document: storedDocument as unknown as Prisma.InputJsonValue, manifest: manifestWithPreviews as Prisma.InputJsonObject, createdByUserId: userId },
            select: { number: true, designVersion: true, createdAt: true },
          });
          await tx.revisionPreview.upsert({ where: { revisionId }, create: { revisionId, urls: previews }, update: { urls: previews } });
          return { revision };
        }, { timeout: 30_000 });
      } catch (err) {
        if (errorCode(err) === "P2002") return reply.status(409).send({ error: "Nothing changed since the last revision. Change the design first.", code: "NO_CHANGES" }); // the unique key is the backstop; files stay
        await Promise.all(provided.map((url) => storage.delete(url).catch(() => {})));
        throw err;
      }
      if (isRefusal(outcome)) return reply.status(outcome.status).send(outcome.body);
      return reply.status(201).send(outcome);
    },
  );

  // ── Attaching a design to a template (phase 4) ──────────────────────────────
  // Template-first: the Master Template page creates or picks the design. Both rows are locked, the template first and
  // then the design, so two requests can never attach the same design to two templates. The unique index on
  // Template.designId stays as the database's own backstop.
  const CAN_STRAND = "This template is published and has no Figma link or Canvas revision yet. Publish a revision of the design first, or unpublish the template.";

  // "Create Canvas design" on the template page: the design is made and attached in ONE transaction, so a failure leaves
  // no unlinked design behind. A new design has no revision, so R4 applies to it exactly as to a design with none. The
  // body has no fields: the document is blank and the name is the template's category, both chosen here, never sent.
  app.post("/canvas/templates/:id/design", { preHandler: [withAuth, designerOnly, wellFormedId("Template"), jsonOnly], config: userLimit(30) }, async (req, reply) => {
    const workspaceId = getWorkspaceId(req);
    const userId = getUser(req).id;
    const { id } = req.params as { id: string };
    const parsed = createForTemplateBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send(invalidBody(parsed.error));

    // Thrown, never returned, once the design exists: a returned refusal would COMMIT the design that was just created. A throw rolls
    // it back, and the 409 is answered below, outside the transaction.
    let outcome;
    try {
      outcome = await prisma.$transaction(async (tx) => {
        if (!(await lockTemplate(tx, id, workspaceId))) return refuse(404, "Template not found");
        const template = await tx.template.findFirst({ where: { id, workspaceId }, select: { ...SOURCE_SELECT, category: true } });
        if (!template) return refuse(404, "Template not found");
        if (template.designId) return refuse(409, "This template already has a Canvas design. Remove it first to attach another.", "TEMPLATE_HAS_DESIGN");
        if (template.published && !hasUsableSource(sourceOf(template))) return refuse(409, CAN_STRAND, "DESIGN_NEEDS_REVISION");

        const name = designName.safeParse(template.category ?? "");
        const design = await tx.design.create({
          data: { workspaceId, kind: KIND, name: name.success ? name.data : DEFAULT_DESIGN_NAME, document: json(BLANK_DOCUMENT), createdByUserId: userId },
          select: { id: true, name: true, version: true },
        });
        // Where the link is written (guarded by `designId: null`); if it matches nothing the template changed under the lock's feet.
        const { count } = await tx.template.updateMany({ where: { id, workspaceId, designId: null }, data: { designId: design.id } });
        if (count === 0) throw new TemplateChanged();
        return { design };
      });
    } catch (err) {
      if (err instanceof TemplateChanged) return reply.status(409).send({ error: "This template was changed while its design was being created. Reload the page and try again.", code: "TEMPLATE_CHANGED" });
      throw err;
    }
    if (isRefusal(outcome)) return reply.status(outcome.status).send(outcome.body);
    return reply.status(201).send(outcome);
  });

  app.put("/canvas/templates/:id/design", { preHandler: [withAuth, designerOnly, wellFormedId("Template"), jsonOnly], config: userLimit(30) }, async (req, reply) => {
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const parsed = attachBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send(invalidBody(parsed.error));
    const { designId } = parsed.data;

    let outcome;
    try {
      outcome = await prisma.$transaction(async (tx) => {
        if (!(await lockTemplate(tx, id, workspaceId))) return refuse(404, "Template not found");
        if (!(await lockDesign(tx, designId, workspaceId))) return refuse(404, "Design not found");
        const template = await tx.template.findFirst({ where: { id, workspaceId }, select: { ...SOURCE_SELECT, format: true } });
        if (!template) return refuse(404, "Template not found");
        if (template.designId) return refuse(409, "This template already has a Canvas design. Remove it first to attach another.", "TEMPLATE_HAS_DESIGN");
        // Checked again now that both locks are held: a request that linked this design a moment ago has committed.
        if (await tx.template.findFirst({ where: { designId }, select: { id: true } })) return DESIGN_LINKED;
        // A deck (an imported carousel) only fits a carousel template, and the template's slide count follows the deck.
        const stored = await tx.design.findFirst({ where: { id: designId, workspaceId, kind: KIND, ...NOT_REVISION_BASE }, select: { document: true } });
        const deck = stored && isCanvasDeck(stored.document) ? stored.document : null;
        if (deck && template.format !== "carousel") return refuse(409, "This design is a carousel. Attach it to a carousel template.", "CAROUSEL_REQUIRED");
        const revision = await tx.designRevision.findFirst({ where: { designId }, select: { id: true } });
        // R4: a published template with nothing to show must not become one that Marketing can no longer see.
        if (template.published && !hasUsableSource(sourceOf(template)) && !revision) return refuse(409, CAN_STRAND, "DESIGN_NEEDS_REVISION");
        const { count } = await tx.template.updateMany({ where: { id, workspaceId, designId: null }, data: { designId, ...(deck ? { slides: deck.slides.length } : {}) } });
        if (count === 0) return refuse(409, "This template already has a Canvas design. Remove it first to attach another.", "TEMPLATE_HAS_DESIGN");
        return { designId };
      });
    } catch (err) {
      if (errorCode(err) === "P2002") return reply.status(DESIGN_LINKED.status).send(DESIGN_LINKED.body); // two attaches raced past the locks: the unique index decided
      throw err;
    }
    if (isRefusal(outcome)) return reply.status(outcome.status).send(outcome.body);
    return reply.send(outcome);
  });

  // Detaching keeps the design and its revisions. A published template cannot lose the Canvas revision that is its only source.
  app.delete("/canvas/templates/:id/design", { preHandler: [withAuth, designerOnly, wellFormedId("Template")], config: userLimit(30) }, async (req, reply) => {
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const outcome = await prisma.$transaction(async (tx) => {
      if (!(await lockTemplate(tx, id, workspaceId))) return refuse(404, "Template not found");
      const template = await tx.template.findFirst({ where: { id, workspaceId }, select: SOURCE_SELECT });
      if (!template) return refuse(404, "Template not found");
      if (!template.designId) return refuse(404, "This template has no Canvas design.");
      // R2: it had a usable source (its revision) and, without a Figma link, would have none.
      if (template.published && hasUsableSource(sourceOf(template)) && !hasFigmaSource(template.linkUrl)) {
        return refuse(409, "This template is published and its Canvas design is its only source. Add a Figma link first, or unpublish the template.", "SOURCE_REQUIRED");
      }
      await tx.template.updateMany({ where: { id, workspaceId }, data: { designId: null } });
      return { ok: true as const };
    });
    if (isRefusal(outcome)) return reply.status(outcome.status).send(outcome.body);
    return reply.send(outcome);
  });

  // ── Marketing's designs: instances (phase 5) ────────────────────────────────
  // An instance is a Design row of kind "instance". It has no document: it pins ONE published revision (baseRevisionId,
  // chosen here, never by the client, and never changed) and stores only `overrides`, the text and images that revision's
  // manifest lets Marketing change. The base revision and its document are never copied or modified, and the effective
  // document (base + overrides) is composed in memory by the editor; nothing here ever stores it. Content editors only
  // (owner, admin, member): a designer makes templates, not designs from them. An instance is PERSONAL: every query names
  // its creator, so another person's instance, an admin's included, is a plain 404.
  //
  // Unpublishing a template is NOT a way to take back designs Marketing already made. Creating needs a template that is
  // Published right now; once an instance exists it is unaffected by anything the design team does to the template
  // afterwards (unpublish, detach, delete, a newer revision), because it pins an immutable revision.
  //
  // Phase 6: a design that has been submitted for review is never hard-deleted. Deleting it archives it instead (archivedAt),
  // and an archived design is frozen: edits, new submissions and the editor's own read answer 404 DESIGN_ARCHIVED. Its
  // submission history stays readable by its owner (routes/canvasReview.ts).
  const NO_REVISION = refuse(409, "This template has no published Canvas design to customize.", "NO_CANVAS_REVISION");

  // Customize a template. ONE transaction, with the same lock order as every other writer of a template (the Template row,
  // then its Design), so that it cannot race an unpublish: whichever takes the Template lock first wins, and the other
  // waits and then re-reads. Creation first: valid, the unpublish waits. Unpublish first: creation re-reads it as unpublished
  // (404). The revision is read while the Design is locked, and is the one the instance is created pinned to.
  app.post("/canvas/instances", { preHandler: [withAuth, contentEditorOnly, jsonOnly], config: userLimit(30) }, async (req, reply) => {
    const workspaceId = getWorkspaceId(req);
    const userId = getUser(req).id;
    const parsed = createInstanceBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send(invalidBody(parsed.error));
    const { templateId } = parsed.data;

    let outcome;
    try {
      outcome = await prisma.$transaction(async (tx) => {
        if (!(await lockTemplate(tx, templateId, workspaceId))) return refuse(404, "Template not found");
        // Read only now, under the lock: a Draft, and a template unpublished a moment ago, are the same 404.
        const template = await tx.template.findFirst({ where: { id: templateId, workspaceId, published: true, category: { not: null } }, select: { designId: true, category: true, format: true, slides: true } });
        if (!template) return refuse(404, "Template not found");
        if (!template.designId) return NO_REVISION; // a Figma-only or legacy template, or one whose design was just detached
        if (!(await lockDesign(tx, template.designId, workspaceId))) return NO_REVISION;
        const revision = await tx.designRevision.findFirst({ where: { designId: template.designId }, orderBy: { number: "desc" }, select: { id: true, number: true, createdAt: true, document: true, manifest: true } });
        if (!revision) return NO_REVISION;
        const format = template.format === "carousel" ? "carousel" : "single";
        const name = designName.safeParse(template.category ?? "");
        let document: Prisma.InputJsonValue | undefined;
        let overrides: Prisma.InputJsonObject;
        if (format === "carousel") {
          // The published revision is the source: an authored deck is cloned exactly, while a legacy one-document
          // carousel is materialised to the template's count as before. Either way the instance owns a frozen copy.
          const deck = isCanvasDeck(revision.document) ? revision.document : readCanvasDeck(revision.document, template.slides ?? 2);
          if (!deck) return refuse(409, "This carousel's published design cannot be read as a slide deck.", "INVALID_DECK");
          if (isCanvasDeck(revision.document)) {
            const publishedManifest = deckManifestSchema.safeParse(revision.manifest);
            if (!publishedManifest.success || publishedManifest.data.slides.length !== deck.slides.length || publishedManifest.data.slideIds.some((id, i) => id !== deck.slideIds[i])) {
              return refuse(409, "This carousel's published slides and manifest do not line up.", "INVALID_DECK");
            }
          }
          document = json(deck);
          overrides = overridesJson(instanceOverrides("carousel", deck.slides.length, deck.slideIds)) as unknown as Prisma.InputJsonObject;
        } else {
          // A single image keeps the old one-list JSON (a client from before carousels reads it).
          overrides = { schemaVersion: 1, fields: [] } as unknown as Prisma.InputJsonObject;
        }
        const instance = await tx.design.create({
          data: { workspaceId, kind: INSTANCE, name: name.success ? name.data : DEFAULT_DESIGN_NAME, overrides, ...(document === undefined ? {} : { document }), baseRevisionId: revision.id, createdByUserId: userId },
          select: { id: true, name: true, version: true, createdAt: true },
        });
        return { instance: { ...instance, baseRevision: { number: revision.number, createdAt: revision.createdAt } } };
      });
    } catch (err) {
      if (errorCode(err) === "P2003") return reply.status(NO_REVISION.status).send(NO_REVISION.body); // the revision's design went away in between
      throw err;
    }
    if (isRefusal(outcome)) return reply.status(outcome.status).send(outcome.body);
    return reply.status(201).send(outcome);
  });

  // My designs, newest first by CREATION time (an autosave changes updatedAt, so that could not be a stable order).
  app.get("/canvas/instances", { preHandler: [withAuth, contentEditorOnly], config: userLimit(120) }, async (req, reply) => {
    const workspaceId = getWorkspaceId(req);
    const userId = getUser(req).id;
    const { limit: rawLimit, cursor: rawCursor, archived: rawArchived } = req.query as { limit?: unknown; cursor?: unknown; archived?: unknown };
    const limit = parseLimit(rawLimit);
    if (limit === null) return reply.status(400).send({ error: `limit must be a whole number from 1 to 100`, code: "INVALID_LIMIT" });
    const boundary = rawCursor === undefined ? null : decodeCursor(rawCursor);
    if (rawCursor !== undefined && boundary === null) return reply.status(400).send({ error: "cursor is not valid. Start again from the first page.", code: "INVALID_CURSOR" });
    // Active designs by default; ?archived=1 lists the archived ones (their history stays readable).
    if (rawArchived !== undefined && rawArchived !== "0" && rawArchived !== "1") return reply.status(400).send({ error: "archived must be 0 or 1", code: "INVALID_ARCHIVED" });

    // A Revision Studio instance belongs to a post's revision, not to "My designs": it is opened from the post.
    const mine = { workspaceId, kind: INSTANCE, createdByUserId: userId, archivedAt: rawArchived === "1" ? { not: null } : null, revisionStudioAsInstance: null };
    const after = boundary ? new Date(boundary.t) : null;
    const rows = await prisma.design.findMany({
      where: boundary && after ? { AND: [mine, { OR: [{ createdAt: { lt: after } }, { createdAt: after, id: { lt: boundary.i } }] }] } : mine,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1, // one more than the page, only to know whether there is a next one
      select: INSTANCE_SUMMARY,
    });
    const page = rows.slice(0, limit);
    // From the last row actually returned, never from the extra one: the next page starts strictly after it.
    const nextCursor = rows.length > limit ? encodeCursor(page[page.length - 1]) : null;
    // Each design's review state: the newest submission of the whole page in one query. The overrides were read only to compare
    // them with it, and are not sent. shortcut: a page reads up to 100 override sets; the version check skips the comparison
    // for a design saved since nothing, and a damaged set reads as empty here (it fails closed where it is written).
    const latest = await latestForInstances(page.map((i) => i.id));
    const instances = page.map(({ overrides, ...i }) => ({ ...i, review: reviewSummary(latest.get(i.id) ?? null, { version: i.version, name: i.name, overrides: readInstanceOverrides(overrides) ?? EMPTY_INSTANCE_OVERRIDES }) }));
    return reply.header("Cache-Control", "no-store").send({ instances, nextCursor });
  });

  // One of mine, ready to draw: its overrides, and the base revision's document and manifest.
  app.get("/canvas/instances/:id", { preHandler: [withAuth, contentEditorOnly, wellFormedId("Design")], config: userLimit(120) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await prisma.design.findFirst({
      where: YOURS(id, getWorkspaceId(req), getUser(req).id),
      select: { id: true, name: true, version: true, createdAt: true, updatedAt: true, archivedAt: true, overrides: true, document: true, baseRevision: { select: { number: true, createdAt: true, document: true, manifest: true } }, revisionStudioAsInstance: { select: LINK_SELECT } },
    });
    if (!row) return notFound(reply);
    // The editor never gets an archived design; its history is read through /canvas/instances/:id/submissions.
    if (row.archivedAt) return reply.status(ARCHIVED.status).send(ARCHIVED.body);
    const { revisionStudioAsInstance: link, ...design } = row;
    // A Revision Studio design is shown only while its post is still the one it was built for (else 404 / 409 STALE, never stale metadata).
    if (link) {
      const { role, approvalRequired } = await getWorkspaceAccess(getUser(req).id, getWorkspaceId(req));
      const refusal = await linkedInstanceRefusal(prisma, { userId: getUser(req).id, workspaceId: getWorkspaceId(req), role, approvalRequired }, link);
      if (refusal) return reply.status(refusal.status).send(refusal.body);
    }
    // saved: the link was last written (a Save moved it) at or after the last autosave of the pages, so nothing is waiting to be saved to the post.
    const revisionStudio = link ? { postJobId: link.postJobId, submissionId: link.submissionId, slideByTargetId: link.slideByTargetId, saved: link.updatedAt >= row.updatedAt } : null;
    const overrides = readInstanceOverrides(design.overrides);
    // The check constraint and the foreign key make both of these impossible; a row that has them is damaged, not missing.
    if (!design.baseRevision || !overrides) throw new Error(`Design ${id} is not a valid instance.`);
    const { baseRevision, archivedAt: _active, document: instanceDocument, ...rest } = design;
    const latest = await latestSubmission(prisma, id);
    const review = reviewSummary(latest, { version: design.version, name: design.name, overrides });
    // What was last submitted, so the editor can tell at once (as the person types, before anything is saved) whether there is
    // more to submit. It is the person's own design: nothing here is the reviewer's or anyone else's.
    const submittedDeck = latest ? readInstanceOverrides(latest.overrides) ?? EMPTY_INSTANCE_OVERRIDES : null;
    // A one-slide deck is sent in the v1 flat shape too, so a client from before carousels keeps reading it; the web
    // normalizes both. A deck with a layer of the person's own is always the v2 deck: the flat shape cannot hold one.
    const wire = <T extends InstanceOverrides>(o: T) => (o.format === "single" && o.slides === 1 && !hasAdded(o) ? o.fields[0] : o);
    const submitted = latest && submittedDeck ? { name: latest.name, overrides: wire(submittedDeck) } : null;
    // A cloned carousel returns every base slide, in order, beside the first slide's old fields for older clients. A legacy
    // instance with no clone falls back to its pinned revision exactly as before.
    const clone = isCanvasDeck(instanceDocument) ? instanceDocument : null;
    // Legacy decks have no per-slide ids: derive them so the editor can identify a preview slide. A carousel keeps them
    // with the deck from the next save on; a single image always has the one stable id `slide-1`.
    const withSlideIds = <T extends InstanceOverrides>(o: T): T => (o.slideIds ? o : { ...o, slideIds: deriveSlideIds(o, clone?.slideIds) });
    const publishedManifest = clone ? deckManifestSchema.safeParse(baseRevision.manifest) : null;
    const cloneManifest = clone
      ? publishedManifest?.success && publishedManifest.data.slides.length === clone.slides.length && publishedManifest.data.slideIds.every((slideId, i) => slideId === clone.slideIds[i])
        ? publishedManifest.data
        : buildDeckManifest(clone).manifest
      : null;
    const slides = clone && cloneManifest ? clone.slides.map((slide, i) => ({ id: clone.slideIds[i], document: slide, manifest: cloneManifest.slides[i] })) : undefined;
    const document = clone && cloneManifest ? clone.slides[0] : baseRevision.document;
    const manifest = cloneManifest ? cloneManifest.slides[0] : baseRevision.manifest;
    // Where the instance's images came from when they are the workspace's Supporting Assets (asset id -> stored URL).
    const assetIds = [...new Set([
      ...(clone ? clone.slides.flatMap(documentAssetIds) : documentAssetIds(baseRevision.document as CanvasDocumentJson)),
      ...overrideAssetIds(overrides.fields),
      ...(overrides.added ?? []).flat().flatMap((n) => (n.type === "image" ? [n.assetId] : [])),
    ])];
    const sourceRows = assetIds.length === 0 ? [] : await prisma.designAsset.findMany({
      where: { workspaceId: getWorkspaceId(req), id: { in: assetIds } },
      select: { id: true, sourceUploadUrl: true },
    });
    const assetSources: Record<string, string> = {};
    for (const row of sourceRows) if (row.sourceUploadUrl) assetSources[row.id] = row.sourceUploadUrl;
    return reply.header("Cache-Control", "no-store").send({
      // A linked Revision Studio keeps its slide ids even for a single page, so spatial comments map to `slide-1`.
      instance: { ...rest, overrides: link ? withSlideIds(overrides) : wire(withSlideIds(overrides)), review, submitted, baseRevision: { number: baseRevision.number, createdAt: baseRevision.createdAt }, document, manifest, ...(slides ? { slides } : {}), ...(Object.keys(assetSources).length > 0 ? { assetSources } : {}), ...(revisionStudio ? { revisionStudio } : {}) },
    });
  });

  // Autosave of an instance. The body is the COMPLETE override set (not a patch): a field left out goes back to the base
  // revision's value. It is checked against the pinned revision's stored manifest and document, never against the client.
  app.put("/canvas/instances/:id", { preHandler: [withAuth, contentEditorOnly, wellFormedId("Design"), jsonOnly], config: userLimit(120) }, async (req, reply) => {
    const workspaceId = getWorkspaceId(req);
    const userId = getUser(req).id;
    const { id } = req.params as { id: string };

    const parsed = saveInstanceBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send(invalidBody(parsed.error));
    const { version, name, backgroundApply, copyApply } = parsed.data;
    if (copyApply && backgroundApply) return reply.status(422).send({ error: "A save cannot apply Copywriting and a background together.", code: "COPY_APPLY_INVALID" });
    // Older clients (and the single-image tests) send the flat v1 list; the route stores the v2 one-slide deck.
    const overrides: InstanceOverrides = Array.isArray(parsed.data.overrides)
      ? { schemaVersion: 2, format: "single", slides: 1, fields: [parsed.data.overrides] }
      : parsed.data.overrides;

    // shortcut: each save reads the base revision's document (typically tens of KB, at most about 0.9 MB) by primary key.
    // Revisions are immutable, so a cache keyed by revision id would be exactly right if saves ever show up in profiling.
    const row = await prisma.design.findFirst({
      where: YOURS(id, workspaceId, userId),
      select: { version: true, name: true, overrides: true, document: true, archivedAt: true, baseRevision: { select: { document: true, manifest: true } }, revisionStudioAsInstance: { select: LINK_SELECT } },
    });
    if (!row) return notFound(reply);
    if (row.archivedAt) return reply.status(ARCHIVED.status).send(ARCHIVED.body); // frozen: the database refuses the update too (Design_archived_frozen)
    // A Revision Studio design is linked to its post by a row, not by the post's content (which never names it): the post decides,
    // and only the post it was built for (newest sent-back submission, same pictures): else 404 / 409 STALE, nothing is written.
    if (row.revisionStudioAsInstance) {
      const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
      const refusal = await linkedInstanceRefusal(prisma, { userId, workspaceId, role, approvalRequired }, row.revisionStudioAsInstance);
      if (refusal) return reply.status(refusal.status).send(refusal.body);
    }
    // A member cannot change a deck whose post is already decided: the review must see what was submitted, and an
    // approved post must stay exactly what the admin approved (Step 5).
    if ((await getWorkspaceRole(userId, workspaceId)) === "member") {
      const decided = await prisma.postJob.findFirst({
        where: { workspaceId, content: { contains: id }, OR: [{ approvalStatus: "pending" }, { status: { not: "draft" } }] },
        select: { approvalStatus: true },
      });
      if (decided) {
        const refusal = decided.approvalStatus === "pending" ? IN_REVIEW : APPROVED;
        return reply.status(refusal.status).send(refusal.body);
      }
    }
    const stored = readInstanceOverrides(row.overrides);
    if (!row.baseRevision || !stored) throw new Error(`Design ${id} is not a valid instance.`);
    const clone = isCanvasDeck(row.document) ? row.document : null;
    // The stored deck may predate slide ids; compare against what a read would return, so an unchanged save stays a no-op.
    const storedDeck: InstanceOverrides = stored.slideIds ? stored : { ...stored, slideIds: deriveSlideIds(stored, clone?.slideIds) };

    let checked;
    let background: ReturnType<typeof resolveBackgroundTarget> | null = null;
    try {
      if (clone) {
        // Each slide is checked against the cloned slide its baseSlideIds names, never against one shared document.
        const published = deckManifestSchema.safeParse(row.baseRevision.manifest);
        const deckManifest = published.success && published.data.slides.length === clone.slides.length && published.data.slideIds.every((slideId, i) => slideId === clone.slideIds[i])
          ? published.data
          : buildDeckManifest(clone).manifest;
        checked = validateInstanceDeck(clone, deckManifest, overrides);
        if (checked.ok && backgroundApply) background = resolveBackgroundTarget({ deck: clone, manifest: deckManifest }, backgroundApply, checked.overrides);
      } else {
        checked = validateInstanceOverrides(row.baseRevision, overrides);
        if (checked.ok && backgroundApply) background = resolveBackgroundTarget({ revision: row.baseRevision }, backgroundApply, checked.overrides);
      }
    } catch (err) {
      if (err instanceof RevisionUnreadable) throw new Error(`The revision behind design ${id} cannot be read: ${err.message}`); // fails closed: nothing is written
      throw err;
    }
    if (!checked.ok) return reply.status(400).send({ error: checked.error, code: checked.code, slide: checked.slide });
    // The background target must be eligible in the pinned base before the version check: an ineligible apply writes nothing.
    if (background && !background.ok) return reply.status(400).send({ error: background.error, code: background.code, slide: background.slide });
    // A deck saved before slide ids existed gets them once, derived; the client's own ids are kept when it sent them.
    let confirmed: InstanceOverrides = checked.overrides.slideIds ? checked.overrides : { ...checked.overrides, slideIds: deriveSlideIds(checked.overrides, clone?.slideIds) };

    if (row.version !== version) return reply.status(409).send({ error: "This design was changed somewhere else.", code: "VERSION_CONFLICT" });
    // Generate Design: the server makes the change itself, from the stored deck and the post's CURRENT saved Copywriting (the body's
    // overrides are only checked to be the stored ones, or the same result). Nothing is written unless every target checks out.
    // The rest is one function so a copyApply runs it in ONE transaction: the post's row lock (taken by resolveCopyApply, first), the
    // fresh read of its Copywriting, every check and the design write. A plain save runs it without a transaction, as before.
    const access = copyApply ? await getWorkspaceAccess(userId, workspaceId) : null;
    const finish = async (db: Prisma.TransactionClient): Promise<{ status: number; body: unknown }> => {
      if (copyApply && access) {
        let applied;
        try {
          applied = await resolveCopyApply(db, { who: { workspaceId, userId, ...access }, instanceId: id, row, stored: storedDeck, apply: copyApply });
        } catch (err) {
          if (err instanceof RevisionUnreadable) throw new Error(`The revision behind design ${id} cannot be read: ${err.message}`);
          throw err;
        }
        // Every copyApply refusal is a 422 with its own safe code: the editor's autosave reads 409 as a version conflict, 404 as a deleted
        // design and 403 as lost access, and would stop saving. Only VERSION_CONFLICT (above and below) is a 409.
        if (!applied.ok) return { status: 422, body: applied.refusal.body };
        const built: InstanceOverrides = applied.overrides.slideIds ? applied.overrides : { ...applied.overrides, slideIds: deriveSlideIds(applied.overrides, clone?.slideIds) };
        if (!sameInstanceOverrides(confirmed, storedDeck) && !sameInstanceOverrides(confirmed, built)) {
          return { status: 422, body: { error: "Save your other changes before applying the Copywriting.", code: "COPY_APPLY_INVALID" } };
        }
        confirmed = built;
      }
      // Only against the current version does the stored deck mean anything: the "only the image changes" delta is checked now.
      if (background?.ok) {
        const delta = validateBackgroundDelta(background.target, storedDeck, checked.overrides);
        if (!delta.ok) return { status: 400, body: { error: delta.error, code: delta.code, slide: delta.slide } };
      }
      // Nothing to write: the same deck (already normalized and checked when it was stored) under the same name. R3: no version bump.
      if (sameInstanceOverrides(confirmed, storedDeck) && (name === undefined || name === row.name)) return { status: 200, body: { version } };

      // Images: each one must be an asset of this workspace, like a designer's. Every image in the deck is asked about, not only
      // the new ones: one query, and an image that was valid when it was stored is still valid. A layer the person added and a
      // whole-layer override are checked here too, since both name their image the same way.
      const assetIds = [...new Set([...overrideAssetIds(confirmed.fields), ...(confirmed.added ?? []).flat().flatMap((n) => (n.type === "image" ? [n.assetId] : []))])];
      if (assetIds.length > 0 && (await db.designAsset.count({ where: { id: { in: assetIds }, workspaceId } })) !== assetIds.length) {
        return { status: 400, body: { error: "An image in this design is not available in this workspace.", code: "UNKNOWN_ASSET" } };
      }

      // Only overrides, the name and the version are ever written; the pinned revision, the kind, the owner and the dates never are.
      const { count } = await db.design.updateMany({
        where: { ...YOURS(id, workspaceId, userId), version, archivedAt: null }, // archived between the read and here: no row, not an edit
        // A single image keeps the old flat JSON, unless it carries a layer of the person's own (the flat shape cannot hold one).
        data: {
          overrides: (confirmed.format === "single" && confirmed.slides === 1 && !hasAdded(confirmed)
            ? { schemaVersion: 1, fields: confirmed.fields[0] }
            : overridesJson(confirmed)) as unknown as Prisma.InputJsonObject,
          ...(name === undefined ? {} : { name }),
          version: { increment: 1 },
        },
      });
      if (count === 0) {
        const exists = await db.design.findFirst({ where: YOURS(id, workspaceId, userId), select: { archivedAt: true } });
        if (!exists) return { status: 404, body: { error: "Design not found" } };
        if (exists.archivedAt) return ARCHIVED;
        return { status: 409, body: { error: "This design was changed somewhere else.", code: "VERSION_CONFLICT" } };
      }
      return { status: 200, body: { version: version + 1 } };
    };
    const done = copyApply ? await prisma.$transaction((tx) => finish(tx)) : await finish(prisma);
    return reply.status(done.status).send(done.body);
  });

  // Deleting one of my designs. A design that was NEVER submitted is deleted for good. One that has at least one submission,
  // pending or decided, is ARCHIVED instead: it can no longer be edited or submitted, and its submissions and reviews stay
  // exactly as they were (the foreign key from DesignSubmission refuses the delete in the database too). ONE transaction that
  // takes the instance's row lock first, the lock submit takes, so a submission cannot appear between the count and the delete.
  // Asking again for an archived design answers the same: it is archived. 404 only for one that is not mine or is not there.
  app.delete("/canvas/instances/:id", { preHandler: [withAuth, contentEditorOnly, wellFormedId("Design")], config: userLimit(30) }, async (req, reply) => {
    const workspaceId = getWorkspaceId(req);
    const userId = getUser(req).id;
    const { id } = req.params as { id: string };
    const attempt = () =>
      prisma.$transaction(async (tx) => {
        const locked = await lockInstance(tx, id, workspaceId, userId);
        if (!locked) return refuse(404, "Design not found");
        // A Revision Studio design is removed with its post (lib/revisionStudio.ts), never here: its hidden base would stay behind.
        if (!(await tx.design.findFirst({ where: ORDINARY(id, workspaceId, userId), select: { id: true } }))) return refuse(404, "Design not found");
        if (locked.archivedAt) return { ok: true as const, archived: true as const };
        if ((await tx.designSubmission.count({ where: { instanceId: id } })) === 0) {
          await tx.design.deleteMany({ where: ORDINARY(id, workspaceId, userId) });
          return { ok: true as const }; // the images stay: there is no asset clean-up yet
        }
        await tx.design.updateMany({ where: { ...ORDINARY(id, workspaceId, userId), archivedAt: null }, data: { archivedAt: new Date() } });
        return { ok: true as const, archived: true as const };
      });
    let outcome;
    try {
      outcome = await attempt();
    } catch (err) {
      if (errorCode(err) !== "P2003") throw err;
      outcome = await attempt(); // the foreign key refused the delete: a submission exists after all, so this time it archives
    }
    if (isRefusal(outcome)) return reply.status(outcome.status).send(outcome.body);
    return reply.send(outcome);
  });

  await canvasReviewRoutes(app);
  await canvasDesignRoutes(app, { storage });
}
