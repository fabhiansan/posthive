import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";

// Track active SSE connections per userId — evicted on close
const sseConnections = new Map<string, number>();
const SSE_MAX_PER_USER = 3;
import { schedulePostJob, postJobQueue } from "../lib/queue.js";
import { withAuth, getUser, getWorkspaceId, getWorkspaceRole, isManageRole, requireManageRole, isContentEditorRole, getWorkspaceAccess, requireContentEditorRole, isDraftVisibleTo, isContentRole, jobVisibilityWhere, CONTENT_EDITOR_FORBIDDEN, CONTENT_ROLE_FORBIDDEN, MANAGE_FORBIDDEN_MSG, ACCESS_COOKIE_NAME } from "../lib/auth/withAuth.js";
import { authProvider } from "../lib/auth/index.js";
import { enforcePlan } from "../lib/enforcePlan.js";
import { MAX_POST_FILES, getPlan } from "../lib/plans.js";
import type { StorageAdapter } from "../lib/storage.js";
import { adapters } from "../adapters/index.js";
import { NO_COMMENT_PLATFORMS } from "../adapters/types.js";
import { spawnNextRepeat } from "../runner/jobRunner.js";
import { attachUploads, lockUploads, MediaUnavailable, mediaProblem, releaseMedia, withUploads } from "../lib/mediaDelete.js";
import { contentMediaUrls, mediaUrlList, toStoredUrl } from "../lib/mediaUrl.js";
import { normalizeVideoPosters, videoPostersOf } from "../lib/videoPosters.js";
import { bucketJobCounts, jobFilterWhere } from "../lib/jobFilters.js";
import { CANVAS_KEYS, CLEARED_REVIEW, IN_REVIEW, POST_CHANGED, PostChanged, canEditJob, changedSince, sameContent, shouldResetReview } from "../lib/jobEditRules.js";
import { promoteRefusal } from "../lib/promoteGate.js";
import { missingForReview, type MissingField } from "../lib/submitReadiness.js";
import { nextSubmission } from "../lib/submitStamp.js";
import { CATEGORIES, PILLARS, pillarFor, type Category, type Pillar } from "../lib/contentTypes.js";
import { safeLink, titleOf } from "../lib/contentList.js";
import { realDate } from "../lib/dashboardData.js";
import { PAST_QUARTER, isPastQuarter, pastQuarterMessage } from "../lib/quarter.js";
import { IN_DESIGN, NOT_IN_DESIGN, designRequestSelect, toDesignRequestView } from "../lib/designRequest.js";
import { LIMITS } from "../lib/canvas.js";
import { artifactUrls, submitBodySchema } from "../lib/contentSubmission.js";
import { SnapshotRefused, artifactsRefusal, createSnapshot, readinessInput, resolveDeck } from "../lib/canvasSnapshot.js";
import { canvasInstanceIdOf } from "../lib/canvasInstanceId.js";
import { reviewOriginOf, type ReviewOrigin } from "../lib/reviewTargets.js";
import { canvasInstanceOf, isCanvasJob } from "../runner/submissionMedia.js";
import { APPROVAL_DISABLED, CANVAS_RESEND_UNAVAILABLE, hasValidPublishBinding } from "../lib/canvasApproval.js";
import { reconcileExternalId } from "../lib/reconcileId.js";
import { isRefusal, type Refusal } from "../lib/canvasHttp.js";
import { resolveDesigns } from "../lib/canvasDesigns.js";
import { canvasDesignMetadataProblem, designsOfContent, isCanvasDesignUploadPath } from "../lib/designImage.js";
import { mediaProblems } from "../lib/platformMedia.js";
import { ACCOUNT_NOT_ALLOWED, accountsNotAllowed } from "../lib/accountAccess.js";
import { DELETE_REASON_MAX, deletionRows, notify, notifyAdmins } from "../lib/notifications.js";
import { emailAdminsReviewSubmitted } from "../lib/reviewEmail.js";
import { editEntry, logActivity, logActivityFor } from "../lib/postActivity.js";
import { rejectWithComments, submitterOf, hasNul, NUL_REFUSAL, INVALID_ANCHOR, codePoints, NOTE_MAX } from "../lib/reviewReject.js";
import { ALREADY_ANSWERED, SUBMISSION_MISSING, TARGET_SELECT, approvePost, contentFields, incompatible, isNoRow } from "../lib/approvePost.js";

// The approved Canvas designs on a post (T7): only the id of the approved submission and the picture's address are read from the client.
// What is stored (and the size in bytes) comes from the server's own records, see lib/canvasDesigns.ts. It is NOT in CONTENT_KEYS: PATCH
// resolves it together with mediaUrls so that it can never name a picture the post no longer has.
// video address -> the still the web captured at upload (the bell and lists draw it); checked against mediaUrls by normalizeVideoPosters
const videoPostersBody = z.record(z.string().max(2048), z.string().max(2048));
const canvasDesignsBody = z.array(z.object({ submissionId: z.string().regex(LIMITS.id), mediaUrl: z.string().max(2048) })).max(10);


/**
 * A draft that can be sent for review: not in review and not sent back. It is part of the WHERE of the send itself
 * (not only of the check before it), so two sends at the same moment cannot both win and count two rounds.
 * `OR`, not `not`: a Prisma `not` drops the rows whose approvalStatus is NULL.
 */
const SUBMITTABLE: Prisma.PostJobWhereInput[] = [{ approvalStatus: null }, { approvalStatus: "approved" }];

// What a submitted snapshot shows (Step 5). The admin reviews these, not the live content, which may have moved on.
const SUBMISSION_SELECT = {
  id: true, number: true, status: true, note: true,
  content: true, commentText: true, targets: true,
  canvasInstanceId: true, instanceVersion: true, artifacts: true, mediaUrls: true,
  submittedByUserId: true, submittedAt: true, reviewedByUserId: true, reviewedAt: true,
} as const;

const reconcileSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("published"), externalId: z.string().trim().min(1).max(500) }),
  z.object({ action: z.literal("not_published"), confirmDuplicateRisk: z.literal(true) }),
]);
/** A refusal found inside the retry transaction: throwing it rolls the whole retry back. */
class RetryRefused extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown>) { super(String(body.error)); }
}
/** A channel's outcome is unknown: only a person's check on the platform can settle it, so nothing is sent again meanwhile. */
const OUTCOME_UNKNOWN = {
  error: "One of this post's channels may already have published it. Open the post and use its check card to confirm what happened before sending anything again.",
  code: "OUTCOME_UNKNOWN",
};
/**
 * Whether the runner would have added a first comment to this channel (so a hand reconciliation must not claim it was added): the platform
 * takes comments and the comment the runner would use is not empty. A Canvas post uses its approved snapshot's comment; a plain one the
 * live comment, or this account's own override (a snapshot's per-account override is not read: shortcut, a rare gap that errs on "no comment owed").
 */
async function firstCommentOwed(job: { content: string; commentText: string | null; approvedSubmissionId: string | null; publishingSubmissionId: string | null }, accountId: string, platform: string): Promise<boolean> {
  if (NO_COMMENT_PLATFORMS.has(platform)) return false;
  let live: { perAccount?: Record<string, { commentText?: string }>; youtubeVisibility?: string } = {};
  try { live = JSON.parse(job.content) ?? {}; } catch { /* unreadable content: only the stored comment counts */ }
  if (platform === "youtube" && live.youtubeVisibility === "private") return false; // the runner skips these too
  // Either kind of bound snapshot (approved, or the publish_ready one of a workspace without review) carries the comment that goes out
  const snapshotId = job.approvedSubmissionId ?? job.publishingSubmissionId;
  const snapshot = snapshotId ? await prisma.contentSubmission.findUnique({ where: { id: snapshotId }, select: { commentText: true } }) : null;
  const override = snapshotId ? undefined : live.perAccount?.[accountId]?.commentText;
  return !!(override !== undefined ? override : snapshotId ? snapshot?.commentText : job.commentText)?.trim();
}
const perAccountOverrideSchema = z.object({
  text: z.string().optional(),
  commentText: z.string().optional(),
});

// Content type (docs/content-types.md). The pillar always follows the category; a
// pillar alone is allowed while the category is still undecided.
type ContentType = { pillar: Pillar | null; category: Category | null };

function contentType(pillar: Pillar | null | undefined, category: Category | null | undefined): ContentType | { error: string } {
  if (!category) return { pillar: pillar ?? null, category: null };
  const derived = pillarFor(category);
  if (pillar !== undefined && pillar !== derived) return { error: `${category} belongs to ${derived ?? "no pillar"}` };
  return { pillar: derived, category };
}

// The Figma (or any https) link to the customised design, or the copywriting / supporting-assets link; "" clears it
const designLink = z.string().trim().max(500).refine((v) => v === "" || (v.startsWith("https://") && safeLink(v) !== null), "Use an https link");

// The editor's explicit "direct upload" marker (Path A, own media, no template): never inferred, never backfilled
const designSourceBody = z.literal("direct_upload").optional();
const designSourceInvalid = (error: string) => ({ error, code: "DESIGN_SOURCE_INVALID" });
const hasMedia = (urls: unknown): boolean => Array.isArray(urls) && urls.some((u) => typeof u === "string" && u.trim() !== "");
/** A plain content object that names a template or Canvas design (a non-empty id or a non-empty canvasDesigns list). */
const hasCanvasLink = (c: unknown): boolean => {
  if (!c || typeof c !== "object") return false;
  const o = c as Record<string, unknown>;
  return ["canvasInstanceId", "canvasTemplateId"].some((k) => typeof o[k] === "string" && (o[k] as string).trim() !== "") ||
    (Array.isArray(o.canvasDesigns) && o.canvasDesigns.length > 0);
};

const DESIGN_PATH_MISSING = "Select a Design Path before sending for approval.";
const DESIGN_PATH_CONFLICT = "This post has conflicting Path A and Path B design data. Fix the Design Path before sending for approval.";
/** The review origin of a stored post from ALL its persisted signals (content Canvas link / template / designs, Studio gate, designSource, DesignRequest row). */
function jobReviewOrigin(job: { content: string; designSource?: string | null; requiresApprovedSubmission: boolean; designRequest: unknown }): ReviewOrigin {
  const c = contentFields(job.content);
  return reviewOriginOf({
    canvasInstanceId: c.canvasInstanceId, canvasTemplateId: c.canvasTemplateId, canvasDesigns: c.canvasDesigns,
    designSource: job.designSource, hasDesignRequest: Boolean(job.designRequest), requiresApprovedSubmission: job.requiresApprovedSubmission,
  });
}
/**
 * The post's persisted Design Path, read only from stored signals: Path A = direct upload marker, a Canvas/template link or
 * a Studio-gated post; Path B = a DesignRequest row; contradictory signals are a conflict. Media, category and client labels never count.
 */
function designPathStatus(job: { content: string; designSource?: string | null; requiresApprovedSubmission: boolean; designRequest: unknown }): "A" | "B" | "missing" | "conflict" {
  const origin = jobReviewOrigin(job);
  if (origin === "conflict") return "conflict";
  if (origin === "path_b") return "B";
  return origin === "other" ? "missing" : "A";
}

// Content keys PATCH /jobs/:id may change. A key that is not sent keeps its stored value; null or "" clears it.
const CONTENT_KEYS = [
  "text", "mediaUrls", "mediaType", "youtubeType", "youtubeVideoMode", "youtubeVideoUrl", "youtubeThumbnailUrl",
  "pixelfedSensitive", "pixelfedVisibility", "youtubeVisibility", "youtubeTags", "youtubeMadeForKids",
  "linkedinVisibility", "blueskyLanguage", "blueskyContentWarning", "perAccount",
  "format", "designFigmaUrl", "designCopy", "assetNotes", "canvasInstanceId", "canvasTemplateId", "videoPosters",
] as const;

const createJobBody = z.object({
  scheduledFor: z.string().datetime().optional(),
  draft: z.boolean().default(false),
  content: z.object({
    text: z.string().default(""),
    mediaUrls: z.array(z.string()).max(MAX_POST_FILES).default([]),
    altTexts: z.array(z.string()).optional(),
    mediaType: z.enum(["post", "reel", "story"]).optional(),
    youtubeType: z.enum(["short", "video"]).optional(),
    youtubeVideoMode: z.enum(["upload", "url"]).optional(),
    youtubeVideoUrl: z.string().optional(),
    youtubeThumbnailUrl: z.string().optional(),
    locationId: z.string().optional(),
    userTags: z.array(z.string()).optional(),
    collaborators: z.array(z.string()).optional(),
    pixelfedSensitive: z.boolean().optional(),
    pixelfedVisibility: z.enum(["public", "unlisted", "private"]).optional(),
    youtubeVisibility: z.enum(["public", "unlisted", "private"]).optional(),
    youtubeTags: z.array(z.string()).optional(),
    youtubeMadeForKids: z.boolean().optional(),
    linkedinVisibility: z.enum(["PUBLIC", "CONNECTIONS"]).optional(),
    blueskyLanguage: z.string().optional(),
    blueskyContentWarning: z.string().optional(),
    perAccount: z.record(z.string().cuid(), perAccountOverrideSchema).optional(),
    title: z.string().max(200).optional(),
    pillar: z.enum(PILLARS).nullable().optional(),
    category: z.enum(CATEGORIES).nullable().optional(),
    format: z.enum(["single", "carousel"]).nullable().optional(),
    designFigmaUrl: designLink.optional(),
    canvasDesigns: canvasDesignsBody.optional(),
    videoPosters: videoPostersBody.optional(),
    designCopy: designLink.optional(),
    assetNotes: designLink.optional(),
  }),
  commentText: z.string().optional(),
  designSource: designSourceBody,
  // A draft may have no account yet (the Edit Content page saves one before a channel is picked); scheduling needs one
  accountIds: z.array(z.string().cuid()).default([]),
  dryRun: z.boolean().default(false),
  repeatInterval: z.enum(["daily", "weekly", "monthly"]).optional(),
  repeatEndsAt: z.string().datetime().optional(),
});

/** Send a post waiting in review back to its author with a note: shared by the single route and the bulk one. */
async function rejectPost(userId: string, workspaceId: string, id: string, note: string): Promise<Refusal | { job: unknown }> {
  const job = await prisma.postJob.findFirst({ where: { id, workspaceId }, select: { status: true, approvalStatus: true, userId: true, submittedById: true } });
  if (!job) return { status: 404, body: { error: "Job not found" } };
  if (job.status !== "draft" || job.approvalStatus !== "pending") {
    return { status: 409, body: { error: "Only posts awaiting review can be rejected" } };
  }

  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.postJob.update({
      where: { id, status: "draft", approvalStatus: "pending" },
      data: {
        approvalStatus: "rejected",
        approvedSubmissionId: null,
        publishingSubmissionId: null,
        reviewNote: note,
        reviewedByUserId: userId,
        reviewedAt: new Date(),
      },
      include: { targets: { select: TARGET_SELECT } },
    });
    // The person who sent the snapshot that is waiting (read after the post's lock, before it is answered)
    const waiting = await tx.contentSubmission.findFirst({ where: { postJobId: id, status: "pending" }, orderBy: { number: "desc" }, select: { submittedByUserId: true } });
    // Only the snapshot that was waiting is answered. An older one keeps the note it was sent back with.
    await tx.contentSubmission.updateMany({
      where: { postJobId: id, status: "pending" },
      data: { status: "changes_requested", note, reviewedByUserId: userId, reviewedAt: new Date() },
    });
    return { updated, waiting };
  }, { timeout: 30_000 }).catch((err) => {
    if (isNoRow(err)) return null;
    throw err;
  });
  if (!result) return ALREADY_ANSWERED;
  await logActivity({ workspaceId, postJobId: id, actorId: userId, entries: [{ action: "rejected", note }] });
  // Only the submitter of the rejected snapshot is told; one whose account is gone is told nobody. A post with NO snapshot row (sent before
  // snapshots existed) has no other name to give, so the post's own sender is kept for it.
  const recipient = result.waiting ? submitterOf(result.waiting.submittedByUserId) : (job.submittedById ?? job.userId);
  if (recipient) await notify([{ workspaceId, userId: recipient, kind: "post_sent_back", postJobId: id, actorId: userId }]);
  return { job: result.updated };
}

export async function jobRoutes(app: FastifyInstance, { storage }: { storage: StorageAdapter }): Promise<void> {

  // Design-approval gate — in team mode (the workspace has Marketing: lib/auth/teamMode.ts) non-manage
  // roles (marketing members) cannot schedule directly; their posts become
  // drafts awaiting review instead of entering the queue.
  const needsReviewGate = async (userId: string, workspaceId: string): Promise<boolean> => {
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    return !isManageRole(role) && approvalRequired;
  };

  // Create a new scheduled job
  app.post("/jobs", { preHandler: [withAuth], config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);

    // Tim Desain is read-only on content (docs/role-access-matrix.md)
    const roleBlocked = await requireContentEditorRole(userId, workspaceId);
    if (roleBlocked) return reply.status(403).send(roleBlocked);

    const parsed = createJobBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });

    const { scheduledFor, draft, content, commentText, accountIds, dryRun, repeatInterval, repeatEndsAt, designSource } = parsed.data;

    if (!draft && !scheduledFor) {
      return reply.status(400).send({ error: "scheduledFor is required when not saving as draft" });
    }
    if (!draft && accountIds.length === 0) {
      return reply.status(400).send({ error: "Pick at least one account" });
    }
    // With approval on, Marketing never schedules a new post straight away: it goes out only after an admin approves it, and
    // Send for Approval (POST /jobs/:id/submit) is what keeps the snapshot and the Studio's files. Creating it here as "in
    // review" would leave a post in the admin's queue with neither.
    if (!draft && (await needsReviewGate(userId, workspaceId))) {
      return reply.status(403).send({ error: "Save this post as a draft, then send it for approval. An admin schedules it.", code: "SUBMIT_REQUIRED" });
    }
    const { pillar, category, canvasDesigns: sentDesigns, ...postContent } = content;
    const type = pillar !== undefined || category !== undefined ? contentType(pillar, category) : null;
    if (type && "error" in type) return reply.status(400).send({ error: type.error });
    // The address of an upload may arrive with the API's own origin in front (the docs show it): stored, it is always the path the upload gave
    const listed = mediaUrlList(postContent.mediaUrls ?? []);
    if (listed === null) return reply.status(400).send({ error: "mediaUrls must be a list of addresses of at most 2048 characters", code: "INVALID_MEDIA_URL" });
    postContent.mediaUrls = listed;
    if (postContent.videoPosters) {
      const checked = normalizeVideoPosters(postContent.videoPosters, listed);
      if ("error" in checked) return reply.status(400).send({ error: checked.error, code: "INVALID_VIDEO_POSTER" });
      if (Object.keys(checked.posters).length > 0) postContent.videoPosters = checked.posters;
      else delete postContent.videoPosters;
    }
    if (postContent.youtubeThumbnailUrl) postContent.youtubeThumbnailUrl = toStoredUrl(postContent.youtubeThumbnailUrl);
    if (postContent.youtubeVideoUrl) postContent.youtubeVideoUrl = toStoredUrl(postContent.youtubeVideoUrl);
    // Approved Canvas designs: checked on the server from its own records, and only for pictures the post really has (a subset of mediaUrls)
    const resolved = await resolveDesigns({ sent: sentDesigns ?? [], stored: [], mediaUrls: postContent.mediaUrls, userId, workspaceId, db: prisma, storage });
    if (isRefusal(resolved)) return reply.status(resolved.status).send(resolved.body);
    // The schema strips unknown keys, so the raw body is checked too: a direct upload names no template and no Canvas design
    if (designSource === "direct_upload") {
      if (!hasMedia(postContent.mediaUrls)) return reply.status(400).send(designSourceInvalid("A direct upload needs at least one uploaded file."));
      if (resolved.designs.length > 0 || hasCanvasLink((req.body as { content?: unknown } | null)?.content)) {
        return reply.status(400).send(designSourceInvalid("A direct upload cannot be linked to a template or a Canvas design."));
      }
    }
    const storedContent = resolved.designs.length > 0 ? { ...postContent, canvasDesigns: resolved.designs } : postContent;
    const metadataProblem = canvasDesignMetadataProblem(storedContent);
    if (metadataProblem) return reply.status(400).send({ error: metadataProblem, code: "DESIGN_METADATA_REQUIRED" });

    // Non-scheduling gates (reels, overrides, images) — no race risk, check outside tx
    if (content.mediaType === "reel" || content.mediaType === "story") {
      const reelBlocked = await enforcePlan(userId, workspaceId, "reels");
      if (reelBlocked) return reply.status(402).send(reelBlocked);
    }
    if (content.perAccount && Object.keys(content.perAccount).length > 0) {
      const overrideBlocked = await enforcePlan(userId, workspaceId, "overrides");
      if (overrideBlocked) return reply.status(402).send(overrideBlocked);
    }
    if (content.mediaUrls.length > 0) {
      const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { plan: true } });
      const planCfg = getPlan(ws?.plan ?? "cancelled");
      if (content.mediaUrls.length > planCfg.maxImagesPerPost) {
        return reply.status(402).send({
          error: `Your ${planCfg.name} plan does not allow posts with ${planCfg.maxImagesPerPost === 0 ? "files" : `more than ${planCfg.maxImagesPerPost} files`}.`,
          code: "PLAN_LIMIT",
          upgradeRequired: true,
        });
      }
    }

    // Verify accounts belong to this workspace
    const accounts = await prisma.account.findMany({
      where: { id: { in: accountIds }, workspaceId },
      select: { id: true, platform: true },
    });
    if (accounts.length !== accountIds.length) {
      return reply.status(400).send({ error: "One or more accountIds not found" });
    }
    // A person limited to some account groups posts only to the accounts of those groups
    if ((await accountsNotAllowed(userId, workspaceId, accountIds)).length > 0) return reply.status(403).send(ACCOUNT_NOT_ALLOWED);
    if (!draft) {
      const blocked = incompatible(storedContent, accounts.map((a) => a.platform));
      if (blocked) return reply.status(blocked.status).send(blocked.body);
    }

    // Wrap plan-limit check + job creation in a transaction with an advisory lock
    // so concurrent bulk-CSV requests can't all pass the count check simultaneously.
    let planError: Awaited<ReturnType<typeof enforcePlan>> = null;
    // The pictures are locked, checked (each is an upload of this person that still exists, or the post is refused) and claimed in the
    // SAME transaction that stores the post, so a delete of the file cannot slip in between (lib/mediaDelete.ts)
    const attached = [...postContent.mediaUrls, ...Object.values(postContent.videoPosters ?? {}), ...(postContent.youtubeThumbnailUrl ? [postContent.youtubeThumbnailUrl] : [])];
    const external = postContent.youtubeVideoUrl ? [postContent.youtubeVideoUrl] : [];
    let job;
    try {
      job = await prisma.$transaction(async (tx) => {
      await attachUploads(tx, [...attached, ...external], { userId, external });
      if (!draft) {
        // Lock per workspace — serializes concurrent scheduling requests (Postgres only)
        if (!process.env.DATABASE_URL?.startsWith("file:")) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workspaceId}))`;
        }
        planError = await enforcePlan(userId, workspaceId, "scheduling", tx);
        if (planError) return null;
      }
      return tx.postJob.create({
        data: {
          scheduledFor: scheduledFor ? new Date(scheduledFor) : null,
          status: draft ? "draft" : "pending",
          // Pillar is derived from the category, never trusted from the client
          content: JSON.stringify(type ? { ...storedContent, ...type } : storedContent),
          commentText: commentText ?? null,
          dryRun,
          ...(designSource ? { designSource } : {}),
          userId,
          workspaceId,
          repeatInterval: repeatInterval ?? null,
          repeatEndsAt: repeatEndsAt ? new Date(repeatEndsAt) : null,
          targets: { create: accountIds.map((accountId) => ({ accountId })) },
        },
        include: { targets: { select: TARGET_SELECT } },
      });
      }, { timeout: 30_000 });
    } catch (err) {
      const problem = mediaProblem(err);
      if (problem) return reply.status(problem.status).send(problem.body);
      throw err;
    }

    if (planError) return reply.status(402).send(planError);
    if (!job) return reply.status(500).send({ error: "Failed to create job" });

    if (!draft) {
      await schedulePostJob(job.id, new Date(scheduledFor!));
    }
    await logActivity({ workspaceId, postJobId: job.id, actorId: userId, entries: [{ action: "created" }] });

    return reply.status(201).send(job);
  });

  // SSE stream — scoped to current user.
  // EventSource can't send cookies cross-origin so auth token comes via ?token= query param.
  app.get("/jobs/stream", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const origin = req.headers.origin ?? process.env.WEB_URL ?? "http://localhost:3000";
    const sseHeaders: Record<string, string> = {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
    };

    const token = (req.query as Record<string, string>)?.token ?? req.cookies?.[ACCESS_COOKIE_NAME];
    const user = token ? await authProvider.validateAccessToken(token) : null;

    if (!user) {
      reply.raw.writeHead(401, sseHeaders);
      reply.raw.write(`data: ${JSON.stringify({ error: "unauthorized" })}\n\n`);
      reply.raw.end();
      return;
    }

    const { id: userId } = user;

    // Enforce per-user SSE connection limit
    const activeConns = sseConnections.get(userId) ?? 0;
    if (activeConns >= SSE_MAX_PER_USER) {
      reply.raw.writeHead(429, { ...sseHeaders, "Retry-After": "10" });
      reply.raw.write(`data: ${JSON.stringify({ error: "too_many_connections" })}\n\n`);
      reply.raw.end();
      return;
    }
    sseConnections.set(userId, activeConns + 1);

    // Resolve workspaceId for stream scoping — same logic as withAuth
    const dbUser = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        activeWorkspaceId: true,
        workspaceMembers: { orderBy: { joinedAt: "asc" }, take: 1, select: { workspaceId: true } },
      },
    });
    const streamWorkspaceId = dbUser?.activeWorkspaceId ?? dbUser?.workspaceMembers[0]?.workspaceId ?? null;

    // Draft visibility — see jobVisibilityWhere; secure default for non-members
    const streamAccess = streamWorkspaceId ? await getWorkspaceAccess(userId, streamWorkspaceId) : { role: null, approvalRequired: true };

    reply.raw.writeHead(200, sseHeaders);

    const fetchJobs = async () => {
      const jobs = await prisma.postJob.findMany({
        where: streamWorkspaceId
          ? { workspaceId: streamWorkspaceId, ...jobVisibilityWhere(streamAccess.role, userId, streamAccess.approvalRequired) }
          : { userId },
        orderBy: { scheduledFor: "desc" },
        take: 20,
        select: {
          id: true, status: true, scheduledFor: true, content: true, commentText: true,
          createdAt: true, updatedAt: true, workspaceId: true, userId: true,
          approvalStatus: true, reviewNote: true,
          repeatInterval: true, repeatEndsAt: true, repeatParentId: true,
          targets: { select: TARGET_SELECT },
        },
      });
      return JSON.stringify(jobs);
    };

    let lastPayload = "";
    try {
      lastPayload = await fetchJobs();
      reply.raw.write(`data: ${lastPayload}\n\n`);
    } catch { /* ignore */ }

    const poll = setInterval(async () => {
      try {
        const payload = await fetchJobs();
        if (payload !== lastPayload) { lastPayload = payload; reply.raw.write(`data: ${payload}\n\n`); }
      } catch { /* ignore */ }
    }, 30_000);

    const keepAlive = setInterval(() => { reply.raw.write(": ping\n\n"); }, 25000);

    req.raw.on("close", () => {
      clearInterval(poll);
      clearInterval(keepAlive);
      const cur = sseConnections.get(userId) ?? 1;
      if (cur <= 1) sseConnections.delete(userId);
      else sseConnections.set(userId, cur - 1);
    });
    await new Promise<void>((resolve) => req.raw.on("close", resolve));
  });

  // List jobs for current workspace — cursor-paginated.
  // Plain drafts are hidden from owner/admin (they only see their own); in-review
  // items stay visible to approvers; Marketing sees everything.
  app.get("/jobs", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const query = req.query as { cursor?: string; limit?: string; status?: string; review?: string; platform?: string };
    const limit = Math.min(Number(query.limit ?? 50), 100);
    const cursor = query.cursor ?? undefined;
    // `review=pending` is the legacy spelling of `status=review`
    const statusFilter = query.review === "pending" ? "review" : query.status;

    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    // Visibility and filter both may use OR — combine with AND so neither overrides the other
    const and: Prisma.PostJobWhereInput[] = [jobVisibilityWhere(role, userId, approvalRequired)];
    if (statusFilter) and.push(jobFilterWhere(statusFilter) ?? { status: statusFilter });
    if (query.platform) and.push({ targets: { some: { account: { platform: query.platform } } } });
    const where: Prisma.PostJobWhereInput = { workspaceId, AND: and };

    const jobs = await prisma.postJob.findMany({
      where,
      orderBy: { scheduledFor: "desc" },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true, status: true, scheduledFor: true, content: true, commentText: true,
        createdAt: true, updatedAt: true, workspaceId: true, userId: true,
        approvalStatus: true, reviewNote: true, reviewedByUserId: true, reviewedAt: true,
        reviewedBy: { select: { name: true } },
        repeatInterval: true, repeatEndsAt: true, repeatParentId: true,
        targets: { select: TARGET_SELECT },
        submissions: { orderBy: { number: "desc" }, select: SUBMISSION_SELECT },
      },
    });

    const hasMore = jobs.length > limit;
    const items = hasMore ? jobs.slice(0, limit) : jobs;
    const nextCursor = hasMore ? items[items.length - 1].id : null;

    return reply.send({ items, nextCursor, hasMore });
  });

  // Per-filter counts for the Posts chips. Computed over every visible job, so
  // they never depend on the active status filter or sort — only on the platform.
  app.get("/jobs/counts", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { platform } = req.query as { platform?: string };
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    const and: Prisma.PostJobWhereInput[] = [jobVisibilityWhere(role, userId, approvalRequired)];
    if (platform) and.push({ targets: { some: { account: { platform } } } });
    const rows = await prisma.postJob.groupBy({
      by: ["status", "approvalStatus"],
      where: { workspaceId, AND: and },
      _count: true,
    });
    return reply.send(bucketJobCounts(rows));
  });

  // Single job detail — scoped to workspace. Hidden drafts 404 so they can't
  // be probed by URL (no existence leak).
  app.get("/jobs/:id", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      include: { targets: { select: TARGET_SELECT }, designRequest: { select: designRequestSelect(workspaceId) }, submissions: { orderBy: { number: "desc" }, select: SUBMISSION_SELECT } },
    });
    if (!job) return reply.status(404).send({ error: "Job not found" });
    if (!isDraftVisibleTo(role, userId, job, approvalRequired)) return reply.status(404).send({ error: "Job not found" });
    const { designRequest, ...rest } = job;
    // approvalRequired is today's policy, for display only (how a Canvas post is published follows its own snapshot pointer)
    return reply.send({ ...rest, approvalRequired, designRequest: designRequest ? toDesignRequestView(designRequest) : null });
  });

  // Update a pending job (content, commentText, scheduledFor — all optional)
  app.patch("/jobs/:id", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const body = z.object({
      scheduledFor: z.string().datetime().optional(),
      title: z.string().max(200).optional(),
      text: z.string().optional(),
      commentText: z.string().optional(),
      mediaUrls: z.array(z.string()).max(MAX_POST_FILES).optional(),
      mediaType: z.enum(["post", "reel", "story"]).optional(),
      youtubeType: z.enum(["short", "video"]).optional(),
      youtubeVideoMode: z.enum(["upload", "url"]).optional(),
      youtubeVideoUrl: z.string().optional(),
      youtubeThumbnailUrl: z.string().optional(),
      pixelfedSensitive: z.boolean().optional(),
      pixelfedVisibility: z.enum(["public", "unlisted", "private"]).optional(),
      youtubeVisibility: z.enum(["public", "unlisted", "private"]).optional(),
      youtubeTags: z.array(z.string()).optional(),
      youtubeMadeForKids: z.boolean().optional(),
      linkedinVisibility: z.enum(["PUBLIC", "CONNECTIONS"]).optional(),
      blueskyLanguage: z.string().optional(),
      blueskyContentWarning: z.string().optional(),
      accountIds: z.array(z.string().cuid()).optional(),
      perAccount: z.record(z.string().cuid(), perAccountOverrideSchema).optional(),
      // Sent together; category null clears both
      pillar: z.enum(PILLARS).nullable().optional(),
      category: z.enum(CATEGORIES).nullable().optional(),
      format: z.enum(["single", "carousel"]).nullable().optional(),
      designFigmaUrl: designLink.nullable().optional(),
      designCopy: designLink.optional(),
      assetNotes: designLink.optional(),
      // The Canvas design the post opened from its template; saved when the Studio is opened
      canvasInstanceId: z.string().cuid().nullable().optional(),
      canvasTemplateId: z.string().cuid().nullable().optional(),
      canvasDesigns: canvasDesignsBody.optional(),
      videoPosters: videoPostersBody.optional(),
      designSource: designSourceBody,
      // Top-level, never content: a revision edit of a post sent back keeps it rejected (see keepRejected below)
      preserveRejection: z.boolean().optional(),
    }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() });
    if (body.data.mediaUrls) {
      const listed = mediaUrlList(body.data.mediaUrls);
      if (listed === null) return reply.status(400).send({ error: "mediaUrls must be a list of addresses of at most 2048 characters", code: "INVALID_MEDIA_URL" });
      body.data.mediaUrls = listed;
    }
    if (body.data.youtubeThumbnailUrl) body.data.youtubeThumbnailUrl = toStoredUrl(body.data.youtubeThumbnailUrl);
    if (body.data.youtubeVideoUrl) body.data.youtubeVideoUrl = toStoredUrl(body.data.youtubeVideoUrl);
    const typeChanged = body.data.pillar !== undefined || body.data.category !== undefined;
    const type = typeChanged ? contentType(body.data.pillar, body.data.category) : null;
    if (type && "error" in type) return reply.status(400).send({ error: type.error });

    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      select: { status: true, content: true, commentText: true, approvalStatus: true, approvedSubmissionId: true, publishingSubmissionId: true, requiresApprovedSubmission: true, scheduledFor: true, userId: true, designRequest: { select: { id: true } }, targets: { select: { accountId: true, account: { select: { platform: true } } } } },
    });
    if (!job) return reply.status(404).send({ error: "Job not found" });
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    // Tim Desain (and unknown roles) cannot edit content — read-only + approve/reject. With approval on, neither can the approvers.
    if (!isContentEditorRole(role, approvalRequired)) {
      return reply.status(403).send(CONTENT_EDITOR_FORBIDDEN);
    }
    // Marketing: any draft, before approval only. Admin/owner: any draft or scheduled post (approval off only).
    const editCheck = canEditJob(role, job, approvalRequired);
    if (!editCheck.ok) {
      return reply.status(editCheck.status).send({ error: editCheck.error, ...(editCheck.code ? { code: editCheck.code } : {}) });
    }
    // Only a plain draft (or one sent back) can be left with no account: a post in review or scheduled needs a channel
    if (body.data.accountIds?.length === 0 && (job.status !== "draft" || job.approvalStatus === "pending")) {
      return reply.status(400).send({ error: "Pick at least one account" });
    }
    // The new channels are checked BEFORE anything is written: a refusal leaves the content, the review state and the channels as they were.
    const wantedIds = body.data.accountIds ? [...new Set(body.data.accountIds)] : null;
    if (wantedIds) {
      const toAdd = wantedIds.filter((a) => !job.targets.some((t) => t.accountId === a));
      if (toAdd.length > 0) {
        const valid = await prisma.account.findMany({ where: { id: { in: toAdd }, workspaceId }, select: { id: true } });
        if (valid.length !== toAdd.length) return reply.status(400).send({ error: "One or more accountIds not found" });
        if ((await accountsNotAllowed(userId, workspaceId, toAdd)).length > 0) return reply.status(403).send(ACCOUNT_NOT_ALLOWED);
      }
    }

    const updateData: Record<string, unknown> = {};

    if (body.data.scheduledFor) {
      updateData.scheduledFor = new Date(body.data.scheduledFor);
    }
    const changes: Record<string, unknown> = {};
    for (const key of CONTENT_KEYS) if (body.data[key] !== undefined) changes[key] = body.data[key];
    if (body.data.title !== undefined) changes.title = body.data.title.trim();
    // Approved Canvas designs, resolved against the FINAL picture list: an entry never outlives its picture, and a new one is checked on the
    // server. What the post already holds is kept as it is (the author's own design may be a colleague's draft). The final media set is
    // computed for EVERY edit so a text-only write cannot resurrect a picture a concurrent edit removed.
    const current = (() => { try { return JSON.parse(job.content) as Record<string, unknown>; } catch { return {} as Record<string, unknown>; } })();
    const finalMedia = body.data.mediaUrls ?? (Array.isArray(current.mediaUrls) ? current.mediaUrls.filter((u): u is string => typeof u === "string").map((u) => toStoredUrl(u)) : []);
    // Stills of videos: a map that is sent must fit the final media list (400 otherwise); one that is only kept loses the entries of a video this edit removed
    if (body.data.videoPosters !== undefined) {
      const checked = normalizeVideoPosters(body.data.videoPosters, finalMedia);
      if ("error" in checked) return reply.status(400).send({ error: checked.error, code: "INVALID_VIDEO_POSTER" });
      body.data.videoPosters = changes.videoPosters = checked.posters;
    } else if (body.data.mediaUrls !== undefined) {
      const kept = videoPostersOf(current);
      const pruned = Object.fromEntries(Object.entries(kept).filter(([video]) => finalMedia.includes(video)));
      if (Object.keys(pruned).length !== Object.keys(kept).length) changes.videoPosters = pruned;
    }
    if (body.data.mediaUrls !== undefined || body.data.canvasDesigns !== undefined) {
      const stored = designsOfContent(current);
      const resolved = await resolveDesigns({ sent: body.data.canvasDesigns, stored, mediaUrls: finalMedia, userId, workspaceId, db: prisma, storage });
      if (isRefusal(resolved)) return reply.status(resolved.status).send(resolved.body);
      if (JSON.stringify(resolved.designs) !== JSON.stringify(stored)) changes.canvasDesigns = resolved.designs;
    }
    if (Object.keys(changes).length > 0 || typeChanged) {
      const existing = JSON.parse(job.content) as Record<string, unknown>;
      const merged: Record<string, unknown> = { ...existing, ...changes, ...(type ?? {}) };
      if (Array.isArray(merged.canvasDesigns) && merged.canvasDesigns.length === 0) delete merged.canvasDesigns; // no design left: no key left
      if (Object.keys(videoPostersOf(merged)).length === 0) delete merged.videoPosters;
      // The Studio writes content.canvasExport from its own tab (POST /jobs/:id/design-export). This form never edits that
      // key, so carry the stored one over: a save that read the content before the Studio's write must not drop the export.
      const latest = await prisma.postJob.findFirst({ where: { id, workspaceId }, select: { content: true } });
      const latestExport = latest ? (JSON.parse(latest.content) as { canvasExport?: unknown }).canvasExport : undefined;
      if (latestExport !== undefined) merged.canvasExport = latestExport;
      updateData.content = JSON.stringify(merged);
    }
    const metadataProblem = canvasDesignMetadataProblem(updateData.content ?? job.content);
    if (metadataProblem) return reply.status(409).send({ error: metadataProblem, code: "DESIGN_METADATA_REQUIRED" });
    // Written only when the editor sends it (absent keeps the stored value). Refused for a post that has, or ever had, a design path of its own.
    if (body.data.designSource !== undefined) {
      const resulting = updateData.content !== undefined ? (JSON.parse(updateData.content as string) as unknown) : current;
      if (job.designRequest) return reply.status(400).send(designSourceInvalid("This post has a design request, so it cannot be a direct upload."));
      if (job.requiresApprovedSubmission || hasCanvasLink(current) || hasCanvasLink(resulting)) {
        return reply.status(400).send(designSourceInvalid("This post is linked to a template or a Canvas design, so it cannot be a direct upload."));
      }
      if (!hasMedia(finalMedia)) return reply.status(400).send(designSourceInvalid("A direct upload needs at least one uploaded file."));
      updateData.designSource = body.data.designSource;
    }
    if (body.data.commentText !== undefined) {
      updateData.commentText = body.data.commentText || null;
    }
    // A scheduled or queued post is already moving toward publishing: an edit may not add a design a channel cannot take
    if (job.status !== "draft" && (updateData.content !== undefined || body.data.accountIds !== undefined)) {
      const platforms = body.data.accountIds
        ? (await prisma.account.findMany({ where: { id: { in: body.data.accountIds }, workspaceId }, select: { platform: true } })).map((a) => a.platform)
        : job.targets.flatMap((t) => (t.account ? [t.account.platform] : []));
      const blocked = incompatible((updateData.content as string | undefined) ?? job.content, platforms);
      if (blocked) return reply.status(blocked.status).send(blocked.body);
    }

    // Only a real content change (not the date, not a re-save of the same values)
    // sends a submitted/rejected draft back out of review.
    // wantedIds is the de-duplicated list: [A, A] on a post with [A] is no change
    const accountsChanged = wantedIds !== null &&
      (wantedIds.length !== job.targets.length ||
        wantedIds.some((a) => !job.targets.some((t) => t.accountId === a)));
    const contentChanged =
      (updateData.content !== undefined && !sameContent(updateData.content as string, job.content, CANVAS_KEYS)) ||
      (updateData.commentText !== undefined && updateData.commentText !== job.commentText) ||
      accountsChanged;
    // A Canvas link saved on the post makes it a Path A post for good; changing or clearing the link voids what was approved for the old one.
    const canvasOf = (json: string): string | null => { try { return canvasInstanceOf(JSON.parse(json) as { canvasInstanceId?: unknown }); } catch { return null; } };
    const nextCanvas = updateData.content !== undefined ? canvasOf(updateData.content as string) : canvasOf(job.content);
    if (nextCanvas) updateData.requiresApprovedSubmission = true;
    const canvasChanged = nextCanvas !== canvasOf(job.content);
    // Approval OFF, a post already scheduled: a changed Canvas post would need a new snapshot (or an approval nobody can give), so a change (or
    // a new Canvas link) is refused, and a date-only save passes only for a post that already holds its snapshot (approved or publish-ready).
    // A draft stays free to edit.
    if (!approvalRequired && job.status !== "draft" && (nextCanvas || isCanvasJob(job))) {
      if (contentChanged || canvasChanged || !(await hasValidPublishBinding({ ...job, id, workspaceId }))) return reply.status(APPROVAL_DISABLED.status).send(APPROVAL_DISABLED.body);
    }
    if (shouldResetReview(role, job, contentChanged || canvasChanged)) {
      // A revision edit of a post the admin sent back (the editor sends `preserveRejection`) keeps it rejected, with its note and reviewer,
      // until Marketing submits again. Only Marketing, approval on, a real content change that keeps the Canvas link, and a post whose latest
      // submission really is a changes-requested one; anything else clears the decision as before. No snapshot is made here.
      const keepRejected = body.data.preserveRejection === true && role === "member" && approvalRequired && job.status === "draft" && job.approvalStatus === "rejected" &&
        contentChanged && !canvasChanged &&
        (await prisma.contentSubmission.findFirst({ where: { postJobId: id, workspaceId }, orderBy: { number: "desc" }, select: { status: true } }))?.status === "changes_requested";
      Object.assign(updateData, keepRejected ? { approvedSubmissionId: null, publishingSubmissionId: null } : CLEARED_REVIEW);
    }

    // What this edit attaches. An edit resends every address the post already holds (those are only locked, not re-checked: an older post may
    // hold an address that predates these rules, and a draft is kept by the team, so a kept file may be a colleague's); a NEW one must be an
    // upload of this person that still exists, or an outside address where outside addresses are allowed (the YouTube video link).
    const held = new Set(contentMediaUrls(job.content).map((u) => toStoredUrl(u)));
    const canvasUrls = finalMedia.filter(isCanvasDesignUploadPath);
    const attached = [
      ...(body.data.mediaUrls !== undefined || canvasUrls.length > 0 ? finalMedia : []),
      ...Object.values(body.data.videoPosters ?? {}),
      ...(body.data.youtubeThumbnailUrl ? [body.data.youtubeThumbnailUrl] : []),
      ...(body.data.youtubeVideoUrl ? [body.data.youtubeVideoUrl] : []),
    ];
    const external = body.data.youtubeVideoUrl ? [body.data.youtubeVideoUrl] : [];
    const contentWrite = updateData.content !== undefined;
    let updated;
    try {
      updated = await withUploads(
        attached,
        async (tx) => {
          await attachUploads(tx, attached, { userId, keep: held, external });
          // A metadata-only edit still locks the final pictures. A Canvas picture must still have its Upload row once the lock is held;
          // otherwise a concurrent remove could delete it after resolveDesigns read it and this write would resurrect a dangling reference.
          if (canvasUrls.length > 0) {
            const rows = await lockUploads(tx, canvasUrls);
            if (canvasUrls.some((url) => !rows.has(url))) throw new MediaUnavailable();
          }
        },
        async (db) => {
          if (contentWrite) {
            // The Studio writes content.canvasExport from its own tab. Take the same per-post lock it takes, then merge the
            // changed keys into the content as it is NOW: a save that read the content before the Studio's write can never
            // drop the attachment. Uploads are locked first (in prepare), so the order is uploads → post on both writers.
            if (!process.env.DATABASE_URL?.startsWith("file:")) {
              await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
            }
            const fresh = await db.postJob.findFirst({ where: { id, workspaceId }, select: { content: true } });
            const base = fresh ? (JSON.parse(fresh.content) as Record<string, unknown>) : {};
            const merged: Record<string, unknown> = { ...base, ...changes, ...(type ?? {}) };
            if (Array.isArray(merged.canvasDesigns) && merged.canvasDesigns.length === 0) delete merged.canvasDesigns;
            if (Object.keys(videoPostersOf(merged)).length === 0) delete merged.videoPosters;
            updateData.content = JSON.stringify(merged);
          }
          // The write carries the state this edit was checked in (not updatedAt: the Studio's export bumps it). Someone who approved, sent
          // or moved the post meanwhile makes this find no row, and the editor reloads instead of undoing their step.
          // (an account-only edit has nothing else to write: touching updatedAt keeps this a real, row-locking write)
          const data = Object.keys(updateData).length > 0 ? updateData : { updatedAt: new Date() };
          const written = await db.postJob.updateMany({ where: { id, workspaceId, status: job.status, approvalStatus: job.approvalStatus }, data });
          if (written.count !== 1) throw new PostChanged();
          // The channels change in this same transaction, after the post's row is held: a send for review (which reads the post under that
          // row) sees either all of this edit or none of it. A channel that already ran (a recovery window) is never reset or dropped.
          if (wantedIds) {
            const present = await db.postJobTarget.findMany({ where: { postJobId: id }, select: { id: true, accountId: true, status: true } });
            const drop = present.filter((t) => !wantedIds.includes(t.accountId));
            const add = wantedIds.filter((a) => !present.some((t) => t.accountId === a));
            if ((drop.length > 0 || add.length > 0) && present.some((t) => t.status !== "pending")) throw new PostChanged();
            if (drop.length > 0) await db.postJobTarget.deleteMany({ where: { id: { in: drop.map((t) => t.id) } } });
            if (add.length > 0) await db.postJobTarget.createMany({ data: add.map((accountId) => ({ postJobId: id, accountId })) });
          }
          return db.postJob.findUniqueOrThrow({ where: { id } });
        },
        prisma,
        contentWrite || wantedIds !== null,
      );
    } catch (err) {
      if (err instanceof PostChanged) return reply.status(409).send(POST_CHANGED);
      const problem = mediaProblem(err);
      if (problem) return reply.status(problem.status).send(problem.body);
      throw err;
    }

    // Files this edit dropped: removed only when nothing else uses them (another post, a repeat or a duplicate, a Library item, a template),
    // under the same locks as the writers above. A draft is kept by the team, so the file may be a colleague's upload: the author's and the
    // editor's uploads go, anyone else's stays. Best effort: a failure leaves a file behind, never breaks the edit.
    if (body.data.mediaUrls !== undefined || body.data.youtubeThumbnailUrl !== undefined || body.data.videoPosters !== undefined) {
      try {
        const now = new Set(contentMediaUrls(updated.content));
        await releaseMedia(storage, [...held].filter((u) => !now.has(u)), [job.userId, userId]);
      } catch (err) {
        req.log.warn({ err }, "media of an edited post was not cleaned up");
      }
    }

    // The history of this edit: the content keys that changed (from and to), the date, the comment and the channels. Written
    // after the edit succeeded, from the content as it was read before (`current`) and as it is now.
    const after = (() => { try { return JSON.parse(updated.content) as Record<string, unknown>; } catch { return {} as Record<string, unknown>; } })();
    const keys = [...Object.keys(changes), ...(typeChanged ? ["pillar", "category"] : [])];
    await logActivity({
      workspaceId,
      postJobId: id,
      actorId: userId,
      entries: [editEntry({
        before: current,
        after: Object.fromEntries(keys.map((k) => [k, after[k]])),
        scheduledFor: body.data.scheduledFor ? { from: job.scheduledFor, to: new Date(body.data.scheduledFor) } : undefined,
        commentText: body.data.commentText !== undefined ? { from: job.commentText, to: body.data.commentText || null } : undefined,
        accounts: { from: job.targets.map((t) => t.account?.platform ?? t.accountId), changed: accountsChanged },
      })],
    });

    if (body.data.scheduledFor) {
      const blocked = await enforcePlan(userId, workspaceId, "scheduling");
      if (blocked) return reply.status(402).send(blocked);
      // Drafts (including those awaiting design approval) are never queued —
      // they enter the queue only via the approve endpoint.
      if (updated.status !== "draft") {
        await postJobQueue.remove(id);
        await schedulePostJob(id, new Date(body.data.scheduledFor));
      }
    }

    return reply.send(updated);
  });

  // Promote a draft to a scheduled job — this is the approve action.
  // Owner/admin approve; a draft awaiting review gets approvalStatus=approved before entering the queue. With approval OFF
  // Marketing schedules a draft it may edit too (the editor's Schedule Post on a saved draft): there is nobody to approve.
  app.post("/jobs/:id/schedule", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const body = z.object({ scheduledFor: z.string().datetime() }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: "scheduledFor is required" });
    // Only the Studio's files (and the version they were drawn at) are read from the client; a snapshot or approval id in the body is ignored.
    // They matter only to a Canvas draft in a workspace without review, whose snapshot is made here (lib/approvePost.ts).
    const pkg = submitBodySchema.safeParse(req.body ?? {});
    if (!pkg.success) return reply.status(400).send({ error: "The design's files could not be read.", code: "ARTIFACTS_INVALID" });

    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    if (!isManageRole(role)) {
      if (role !== "member" || approvalRequired) return reply.status(403).send({ error: MANAGE_FORBIDDEN_MSG, code: "FORBIDDEN" });
      const own = await prisma.postJob.findFirst({ where: { id, workspaceId }, select: { status: true, approvalStatus: true, scheduledFor: true, targets: { select: { accountId: true } } } });
      if (!own) return reply.status(404).send({ error: "Job not found" });
      // the same rule as an edit (a draft, not in review, not of a past quarter), and only to accounts this person may post to
      const editable = canEditJob(role, own, false);
      if (!editable.ok) return reply.status(editable.status).send({ error: editable.error, ...(editable.code ? { code: editable.code } : {}) });
      if ((await accountsNotAllowed(userId, workspaceId, own.targets.map((t) => t.accountId))).length > 0) return reply.status(403).send(ACCOUNT_NOT_ALLOWED);
    }
    const result = await approvePost(userId, workspaceId, role, approvalRequired, id, new Date(body.data.scheduledFor), { storage, instanceVersion: pkg.data.instanceVersion, artifacts: pkg.data.artifacts });
    if (isRefusal(result)) return reply.status(result.status).send(result.body);
    // approved and saved, but the queue could not take it now: the answer says so (the stuck-job cron queues it again)
    return reply.send(result.queued ? result.job : { ...(result.job as object), queued: false });
  });

  // Reject a post awaiting design approval — sent back to the creator with a note.
  app.post("/jobs/:id/reject", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    // The role first: nobody else may learn how the body is read
    const forbidden = await requireManageRole(userId, workspaceId);
    if (forbidden) return reply.status(403).send(forbidden);

    // Any feedback key present = the review page's atomic reject (docs/comments/02 §7); none = the legacy single note, no feedback rows
    const raw = req.body as Record<string, unknown> | null;
    if (raw && typeof raw === "object" && ["revisionCategories", "generalNote", "textSuggestions", "comments"].some((k) => raw[k] !== undefined)) {
      if (typeof raw.submissionId !== "string" || raw.submissionId === "") return reply.status(400).send({ error: "submissionId is required", code: "SUBMISSION_REQUIRED" });
      // Strict: an unknown key is a client bug, not something to ignore. A targetId of any text is accepted here and looked up (an empty or
      // too long one is simply no target of this submission: INVALID_TARGET); one that is missing or not text is the same answer.
      const withComments = z.object({
        submissionId: z.string(),
        // the categories are checked in rejectWithComments, after the target ids (CATEGORY_REQUIRED / INVALID_CATEGORY)
        revisionCategories: z.unknown().optional(),
        generalNote: z.string().nullish(),
        textSuggestions: z.object({ title: z.string().optional(), text: z.string().optional() }).strict().nullish(),
        comments: z.array(z.object({
          targetId: z.string(),
          body: z.string(),
          anchorX: z.number().finite().nullish(),
          anchorY: z.number().finite().nullish(),
        }).strict()).max(200).optional(),
      }).strict().safeParse(req.body);
      if (!withComments.success) {
        const badTarget = withComments.error.issues.some((i) => i.path[0] === "comments" && i.path[2] === "targetId");
        if (badTarget) return reply.status(400).send({ error: "One of the comments does not belong to this submission.", code: "INVALID_TARGET" });
        const badAnchor = withComments.error.issues.some((i) => i.path[0] === "comments" && (i.path[2] === "anchorX" || i.path[2] === "anchorY"));
        return badAnchor
          ? reply.status(INVALID_ANCHOR.status).send(INVALID_ANCHOR.body)
          : reply.status(400).send({ error: "The review feedback could not be read.", code: "INVALID_REQUEST" });
      }
      const done = await rejectWithComments(userId, workspaceId, id, withComments.data);
      if (isRefusal(done)) return reply.status(done.status).send(done.body);
      return reply.send(done.job);
    }

    if (typeof (req.body as { note?: unknown } | null)?.note === "string" && hasNul((req.body as { note: string }).note)) return reply.status(400).send(NUL_REFUSAL.body);
    // trim BEFORE min: a note of only spaces is no note (the limit counts characters, like a comment, not UTF-16 units)
    const body = z.object({ note: z.string().trim().min(1).refine((s) => codePoints(s) <= NOTE_MAX) }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: "A review note is required" });

    const result = await rejectPost(userId, workspaceId, id, body.data.note);
    if (isRefusal(result)) return reply.status(result.status).send(result.body);
    return reply.send(result.job);
  });

  // The approver's My Task: approve or reject many posts at once. Each post is answered on its own (the rules of the two
  // routes above), so one that cannot be approved never stops the rest: it comes back in "skipped" with its reason. An
  // approval schedules the post at ITS OWN go-live date: one with no date or a date that has passed is skipped, never
  // pushed to "now", or a pile of posts would go out at the same moment.
  app.post("/jobs/review-bulk", { preHandler: [withAuth], config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const body = z
      .object({
        ids: z.array(z.string().min(1).max(64)).min(1).max(50),
        action: z.enum(["approve", "reject"]),
        note: z.string().trim().min(1).max(2000).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: "Pick 1 to 50 posts and an action.", code: "INVALID_REQUEST" });
    if (body.data.action === "reject" && !body.data.note) return reply.status(400).send({ error: "A review note is required", code: "NOTE_REQUIRED" });

    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    if (!isManageRole(role)) return reply.status(403).send({ error: MANAGE_FORBIDDEN_MSG, code: "FORBIDDEN" });

    const ids = [...new Set(body.data.ids)];
    const rows = await prisma.postJob.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true, status: true, approvalStatus: true, scheduledFor: true, content: true } });
    const byId = new Map(rows.map((r) => [r.id, r]));

    const done: string[] = [];
    const skipped: { id: string; title: string; code: string; error: string }[] = [];
    for (const id of ids) {
      const row = byId.get(id);
      const title = row ? titleOf(contentFields(row.content)) : "Unknown post";
      const skip = (code: string, error: string) => skipped.push({ id, title, code, error });
      if (!row || row.status !== "draft" || row.approvalStatus !== "pending") {
        skip("NOT_PENDING", "It is not waiting for review any more.");
        continue;
      }
      try {
        let result: Refusal | { job: unknown };
        if (body.data.action === "reject") {
          result = await rejectPost(userId, workspaceId, id, body.data.note as string);
        } else {
          const when = realDate(row.scheduledFor);
          if (!when || when.getTime() <= Date.now()) {
            skip("DATE_PASSED", "It has no go-live date, or the date has passed. Approve it on its own to publish it in 5 minutes, or send it back for a new date.");
            continue;
          }
          result = await approvePost(userId, workspaceId, role, approvalRequired, id, when);
        }
        if (isRefusal(result)) skip(result.body.code ?? "REFUSED", result.body.error);
        else done.push(id);
      } catch (err) {
        req.log.error({ err, id }, "review-bulk: one post failed");
        skip("FAILED", "Something went wrong. Try it again from the post.");
      }
    }
    return reply.send({ done, skipped });
  });

  // Submit a draft for design approval (approval-enabled workspaces only). A post with a Canvas design sends the final
  // platform files drawn by the Studio (Step 5); the snapshot is stored before the lock, so the content never becomes
  // read-only without the media the admin is asked to review.
  app.post("/jobs/:id/submit", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };
    const body = submitBodySchema.safeParse(req.body ?? {});
    if (!body.success) return reply.status(400).send({ error: "The submission's files could not be read.", code: "ARTIFACTS_INVALID" });

    const access = await getWorkspaceAccess(userId, workspaceId);
    if (!access.approvalRequired) return reply.status(400).send({ error: "Approval is not enabled for this workspace" });

    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      select: { status: true, approvalStatus: true, requiresApprovedSubmission: true, scheduledFor: true, content: true, commentText: true, designSource: true, designRequest: { select: { status: true } }, targets: { select: { accountId: true, account: { select: { platform: true, displayName: true } } } } },
    });
    if (!job) return reply.status(404).send({ error: "Job not found" });
    if (job.status !== "draft") return reply.status(409).send({ error: "Only drafts can be submitted for review" });
    if (job.approvalStatus === "pending") return reply.status(409).send({ error: "Already awaiting review" });
    const role = access.role;
    // Submitting is a content-editor action (designer reviews, never submits)
    // Any draft of the workspace: a plan is imported by one person and kept by the team
    if (!isContentEditorRole(role, true)) return reply.status(403).send(CONTENT_EDITOR_FORBIDDEN);
    // A quarter that is over: the post can be read, no longer sent
    if (isPastQuarter(job.scheduledFor)) return reply.status(409).send({ error: pastQuarterMessage(job.scheduledFor as Date), code: PAST_QUARTER });
    // The design is with the designer: Marketing cancels the request or waits for the design
    if (job.designRequest?.status === "sent") return reply.status(409).send(IN_DESIGN);
    // Exactly one persisted Design Path, checked before anything else so an incomplete pathless post gets this answer too
    const path = designPathStatus(job);
    if (path === "missing" || path === "conflict") {
      return reply.status(400).send({ error: path === "missing" ? DESIGN_PATH_MISSING : DESIGN_PATH_CONFLICT, code: "DESIGN_PATH_REQUIRED" });
    }
    // Which slide targets the review gets: named from ALL the post's persisted signals (a DesignRequest row = Path B), never from its media
    const reviewOrigin = jobReviewOrigin(job);
    const missing = missingForReview(readinessInput(job));
    if (missing.length > 0) {
      return reply.status(422).send({ error: `Complete the required fields first: ${missing.join(", ")}.`, code: "INCOMPLETE", missing });
    }
    const designBlocked = incompatible(job.content, readinessInput(job).targetPlatforms);
    if (designBlocked) return reply.status(designBlocked.status).send(designBlocked.body);

    const stored = contentFields(job.content);
    const platforms = new Set(job.targets.flatMap((t) => (t.account ? [t.account.platform] : [])));
    // A post that opened a template in the Studio sends what the Studio drew, from the version it drew them at.
    const resolved = await resolveDeck({ workspaceId, content: stored, requiresApprovedSubmission: job.requiresApprovedSubmission, instanceVersion: body.data.instanceVersion });
    if (isRefusal(resolved)) return reply.status(resolved.status).send(resolved.body);
    const { instanceId, deck } = resolved;

    // Sent back by the reviewer: the same content is not sent again. A Canvas correction is saved to the design, not to
    // the post's fields, so a newer instance version than the last submission proves it — no caption edit needed.
    if (job.approvalStatus === "rejected") {
      const latest = await prisma.contentSubmission.findFirst({
        where: { postJobId: id },
        orderBy: { number: "desc" },
        select: { instanceVersion: true, status: true, content: true, commentText: true, targets: true },
      });
      // Or the post differs from the snapshot the admin sent back: its content (Studio link aside), its comment or its channels
      const corrected = (deck !== null && (typeof latest?.instanceVersion !== "number" || latest.instanceVersion < deck.version)) || changedSince(latest, job);
      if (!corrected) {
        return reply.status(409).send({ error: "Sent back for changes. Change the post before sending it again.", code: "NEEDS_CHANGES" });
      }
    }

    const artifacts = body.data.artifacts ?? [];
    if (deck) {
      const refused = await artifactsRefusal(storage, deck, platforms, artifacts);
      if (refused) return reply.status(refused.status).send(refused.body);
    }

    // A rejected post only reaches this write once a correction was proven above, so its guard widens for it alone.
    const submittableStatuses = job.approvalStatus === "rejected" ? [...SUBMITTABLE, { approvalStatus: "rejected" }] : SUBMITTABLE;

    try {
      const { updated, submission } = await prisma.$transaction(async (tx) => {
        // The files were uploaded moments ago and belong to nobody yet; claiming them here means a refused send leaves
        // nothing behind (the claim rolls back with the transaction).
        await attachUploads(tx, artifactUrls(artifacts), { userId: userId });
        const updated = await tx.postJob.update({
          // The WHERE is the concurrency guard: a second send (or the reviewer) makes this match no row.
          where: { id, workspaceId, status: "draft", OR: submittableStatuses, ...NOT_IN_DESIGN },
          data: { ...CLEARED_REVIEW, approvalStatus: "pending", ...(instanceId ? { requiresApprovedSubmission: true } : {}), ...nextSubmission(userId) },
          include: { targets: { select: TARGET_SELECT } },
        });
        // The update above holds the row, so an edit that arrives now waits and then finds the post in review (POST_CHANGED). What the
        // reviewer sees is built from the post as it is now, never from the read made before the transaction (lib/canvasSnapshot.ts).
        const submission = await createSnapshot(tx, { workspaceId, postJobId: id, userId, status: "pending", instanceId, platforms, deck, artifacts, reviewOrigin });
        return { updated, submission };
      }, { timeout: 30_000 });
      await logActivity({ workspaceId, postJobId: id, actorId: userId, entries: [{ action: "submitted" }] });
      await notifyAdmins(workspaceId, "review_submitted", [id], userId);
      void emailAdminsReviewSubmitted(workspaceId, [id], userId).catch(() => {}); // the nudge: never awaited, never fails the send
      return reply.send({ ...updated, submission });
    } catch (err) {
      if (err instanceof SnapshotRefused) return reply.status(err.status).send(err.body);
      // P2025: no row matches any more: another send (or the reviewer) got there between the check above and this write
      if ((err as { code?: string }).code === "P2025") return reply.status(409).send({ error: "Already awaiting review" });
      const media = mediaProblem(err);
      if (media) return reply.status(media.status).send(media.body);
      throw err;
    }
  });

  // Bulk "Send for Design Approval": complete drafts are submitted, the rest are skipped with a reason.
  app.post("/jobs/submit-bulk", { preHandler: [withAuth], config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const body = z.object({ ids: z.array(z.string().cuid()).min(1).max(100) }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: "ids must be 1-100 job ids" });

    const access = await getWorkspaceAccess(userId, workspaceId);
    if (!access.approvalRequired) return reply.status(400).send({ error: "Approval is not enabled for this workspace" });
    if (!isContentEditorRole(access.role, true)) return reply.status(403).send(CONTENT_EDITOR_FORBIDDEN);

    const jobs = await prisma.postJob.findMany({
      where: { id: { in: body.data.ids }, workspaceId },
      select: { id: true, status: true, approvalStatus: true, requiresApprovedSubmission: true, scheduledFor: true, content: true, designSource: true, designRequest: { select: { status: true } }, targets: { select: { account: { select: { platform: true } } } } },
    });
    const byId = new Map(jobs.map((j) => [j.id, j]));
    const submit: string[] = [];
    const skipped: { id: string; title: string; reason: string; missing?: MissingField[] }[] = [];

    for (const id of new Set(body.data.ids)) {
      const job = byId.get(id);
      if (!job) { skipped.push({ id, title: "Unknown post", reason: "Post not found" }); continue; }
      const title = readinessInput(job).title;
      if (job.status !== "draft") {
        skipped.push({ id, title, reason: "Not a draft" });
      } else if (job.approvalStatus === "pending") {
        skipped.push({ id, title, reason: "Already in review" });
      } else if (job.approvalStatus === "rejected") {
        skipped.push({ id, title, reason: "Sent back for changes: change it first" });
      } else if (isPastQuarter(job.scheduledFor)) {
        skipped.push({ id, title, reason: "From a quarter that is over: it can no longer be sent" });
      } else if (job.designRequest?.status === "sent") {
        skipped.push({ id, title, reason: "Design requested: waiting for the designer" });
      } else if (job.requiresApprovedSubmission || canvasInstanceIdOf(contentFields(job.content).canvasInstanceId) !== null) {
        // Its final files are drawn in the Studio, which a bulk send cannot do.
        skipped.push({ id, title, reason: "Open the post: its design is sent from the Studio" });
      } else if (designPathStatus(job) === "missing") {
        skipped.push({ id, title, reason: DESIGN_PATH_MISSING });
      } else if (designPathStatus(job) === "conflict") {
        skipped.push({ id, title, reason: DESIGN_PATH_CONFLICT });
      } else {
        const missing = missingForReview(readinessInput(job));
        const designProblems = mediaProblems(job.content, readinessInput(job).targetPlatforms);
        if (missing.length > 0) skipped.push({ id, title, reason: "Missing required fields", missing });
        else if (designProblems.length > 0) skipped.push({ id, title, reason: designProblems.join(" ") });
        else submit.push(id);
      }
    }

    // One guarded write per post: it carries the state (and the content and date) that was just checked, so a post edited, sent or handed
    // to a designer in between is skipped with a reason instead of being sent as something the checks never saw.
    const submitted: string[] = [];
    for (const id of submit) {
      const job = byId.get(id)!;
      const changed = "It changed while it was being sent. Open it and try again.";
      const platforms = new Set(job.targets.flatMap((t) => (t.account ? [t.account.platform] : [])));
      const reviewOrigin = jobReviewOrigin(job);
      try {
        // The guarded write and the immutable snapshot (with its review slide targets) are ONE transaction: a refused snapshot rolls the write back.
        const raced = await prisma.$transaction(async (tx) => {
          const sent = await tx.postJob.updateMany({
            where: { id, workspaceId, status: "draft", requiresApprovedSubmission: false, OR: SUBMITTABLE, content: job.content, scheduledFor: job.scheduledFor, ...NOT_IN_DESIGN },
            data: { approvalStatus: "pending", approvedSubmissionId: null, publishingSubmissionId: null, reviewNote: null, reviewedByUserId: null, reviewedAt: null, ...nextSubmission(userId) },
          });
          if (sent.count !== 1) return true;
          await createSnapshot(tx, { workspaceId, postJobId: id, userId, status: "pending", instanceId: null, platforms, deck: null, artifacts: [], reviewOrigin });
          return false;
        }, { timeout: 30_000 });
        if (raced) skipped.push({ id, title: readinessInput(job).title, reason: changed });
        else submitted.push(id);
      } catch (err) {
        if (!(err instanceof SnapshotRefused)) throw err;
        skipped.push({ id, title: readinessInput(job).title, reason: err.body.code === "POST_CHANGED" ? changed : String(err.body.error) });
      }
    }
    // Only the posts whose guarded write really went through: never a candidate that was skipped
    if (submitted.length > 0) {
      await logActivityFor({ workspaceId, postJobIds: submitted, actorId: userId, entries: [{ action: "submitted" }] });
      await notifyAdmins(workspaceId, "review_submitted", submitted, userId);
      void emailAdminsReviewSubmitted(workspaceId, submitted, userId).catch(() => {}); // one e-mail per admin for the whole batch
    }
    return reply.send({ submitted, skipped });
  });

  // Retry only the failed targets on a partially-failed job.
  // Tim Desain cannot retry (matrix US-16: Admin/Marketing); Marketing only retries own posts.
  app.post("/jobs/:id/retry-failed", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };

    // With approval on the approvers only approve or reject: a failed post is retried by Marketing
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    if (!isContentEditorRole(role, approvalRequired)) {
      return reply.status(403).send(CONTENT_ROLE_FORBIDDEN);
    }
    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      include: { targets: { select: { id: true, status: true } } },
    });
    if (!job) return reply.status(404).send({ error: "Job not found" });
    if (role === "member" && job.userId !== userId) {
      return reply.status(403).send({ error: "You can only retry your own posts.", code: "FORBIDDEN" });
    }
    if (job.status === "running") return reply.status(409).send({ error: "Job is currently running", code: "POST_BUSY" });

    // A channel that may already have published is never sent again by a retry (only a person's check settles it), but it does not block
    // the channels that really failed: those are retried and the unknown one is left alone.
    if (!job.targets.some((t) => t.status === "post_failed")) {
      return job.targets.some((t) => t.status === "post_unknown")
        ? reply.status(409).send(OUTCOME_UNKNOWN)
        : reply.status(400).send({ error: "No failed targets to retry" });
    }
    // A Canvas post is sent again only from the snapshot it holds (approved, or publish-ready): say so now, not through a failed worker run
    if (isCanvasJob(job) && !(await hasValidPublishBinding(job))) {
      return reply.status(409).send(approvalRequired ? SUBMISSION_MISSING.body : CANVAS_RESEND_UNAVAILABLE.body);
    }

    // One transaction: the post leaves "failed" only if it still is, and only failed targets are reset. `attempts` is never reset (it is
    // the claim's fence); a successful target is not touched, so it is not published twice.
    const scheduledFor = new Date(Date.now() + 5000); // 5s from now
    let retrying: number;
    try {
      retrying = await prisma.$transaction(async (tx) => {
        const moved = await tx.postJob.updateMany({ where: { id, workspaceId, status: "failed" }, data: { status: "pending", scheduledFor } });
        if (moved.count !== 1) throw new RetryRefused(409, { error: "This post is not in a failed state any more.", code: "POST_BUSY" });
        const reset = await tx.postJobTarget.updateMany({ where: { postJobId: id, status: "post_failed" }, data: { status: "pending", error: null, postRequestAt: null } });
        if (reset.count === 0) {
          const unknown = await tx.postJobTarget.count({ where: { postJobId: id, status: "post_unknown" } });
          throw unknown > 0 ? new RetryRefused(409, OUTCOME_UNKNOWN) : new RetryRefused(400, { error: "No failed targets to retry" });
        }
        return reset.count;
      });
    } catch (err) {
      if (err instanceof RetryRefused) return reply.status(err.status).send(err.body);
      throw err;
    }

    // Queued after the commit: a queue that is down leaves a pending post the stuck-job cron queues again, and the answer is the same
    try {
      await postJobQueue.remove(id).catch(() => {});
      await schedulePostJob(id, scheduledFor);
    } catch (err) {
      req.log.error({ err }, "retry-failed: committed but not queued");
    }

    return reply.status(200).send({ retrying });
  });

  // A person settles a channel whose outcome is unknown (post_unknown) after checking the platform by hand: it was published (the
  // post's id is recorded) or it was not (the channel is sent again). Audited in the same transaction.
  app.post("/jobs/:id/targets/:targetId/reconcile", { preHandler: [withAuth], config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id, targetId } = req.params as { id: string; targetId: string };
    const body = reconcileSchema.safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: "Say whether the post was published (with its id), or confirm that it was not.", code: "INVALID_REQUEST" });

    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    // Recording what the platform shows (published) is open to every content role, even an approver with approval on; sending it again
    // (not_published) is a retry and follows the retry route's rule exactly. The design team does neither. A member only on their own post.
    const allowed = body.data.action === "published" ? isContentRole(role) : isContentEditorRole(role, approvalRequired);
    if (!allowed) return reply.status(403).send(CONTENT_ROLE_FORBIDDEN);
    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      select: { userId: true, content: true, commentText: true, approvedSubmissionId: true, publishingSubmissionId: true, requiresApprovedSubmission: true, dryRun: true, targets: { where: { id: targetId }, select: { id: true, accountId: true, error: true, account: { select: { platform: true } } } } },
    });
    // Another person's post, and a target that is not this post's, are as good as missing
    if (!job || job.targets.length === 0 || (role === "member" && job.userId !== userId)) return reply.status(404).send({ error: "Job not found" });
    const target = job.targets[0]!;
    const platform = target.account.platform;

    let externalId: string | null = null;
    if (body.data.action === "published") {
      // LinkedIn: the person pastes the post's address or its urn; only the urn is kept
      externalId = reconcileExternalId(platform, body.data.externalId);
      if (!externalId) return reply.status(400).send({ error: "That is not the post's id. Paste the post's address or its urn:li:... id.", code: "INVALID_EXTERNAL_ID" });
    } else if (isCanvasJob(job) && !(await hasValidPublishBinding({ id, workspaceId, ...job }))) {
      // sending it again needs the snapshot it was published from (approved, or publish-ready)
      return reply.status(409).send(approvalRequired ? SUBMISSION_MISSING.body : CANVAS_RESEND_UNAVAILABLE.body);
    }

    // A first comment the post owed this channel cannot be claimed as added: a person recorded the post, not its comment. Honest state:
    // comment_failed with what to do (the post stays failed, as when the runner loses the reply context). Read before the lock; it only
    // decides the wording of a write the lock still guards.
    const commentOwed = body.data.action === "published" && (await firstCommentOwed(job, target.accountId, platform));

    const scheduledFor = new Date(Date.now() + 5000);
    let result: { jobStatus: string; targetStatus: string };
    try {
      result = await prisma.$transaction(async (tx) => {
        // The row lock serializes this with the runner's finalize and a second reconciliation
        const locked = await tx.$queryRaw<{ status: string }[]>`SELECT "status" FROM "PostJob" WHERE "id" = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
        if (locked[0]?.status !== "failed") throw new RetryRefused(409, { error: "This post is not waiting for a check any more.", code: "POST_BUSY" });
        const published = body.data.action === "published";
        const moved = await tx.postJobTarget.updateMany({
          where: { id: targetId, postJobId: id, status: "post_unknown" },
          data: published
            ? commentOwed
              ? { status: "comment_failed", platformPostId: externalId, replyContext: null, publishedAt: new Date(), error: "The post is published and its id is recorded, but its first comment was not added. Add the comment on the platform itself." }
              : { status: "comment_done", platformPostId: externalId, replyContext: null, publishedAt: new Date(), error: null }
            : { status: "pending", error: null, postRequestAt: null, platformPostId: null },
        });
        if (moved.count !== 1) throw new RetryRefused(409, { error: "This channel was already settled.", code: "TARGET_CHANGED" });
        let jobStatus = "failed";
        if (published) {
          const open = await tx.postJobTarget.count({ where: { postJobId: id, status: { notIn: ["post_done", "comment_done"] } } });
          if (open === 0) {
            const done = await tx.postJob.updateMany({ where: { id, workspaceId, status: "failed" }, data: { status: "done" } });
            if (done.count !== 1) throw new RetryRefused(409, { error: "This post is not waiting for a check any more.", code: "POST_BUSY" });
            jobStatus = "done";
          }
        } else {
          const again = await tx.postJob.updateMany({ where: { id, workspaceId, status: "failed" }, data: { status: "pending", scheduledFor } });
          if (again.count !== 1) throw new RetryRefused(409, { error: "This post is not waiting for a check any more.", code: "POST_BUSY" });
          jobStatus = "pending";
        }
        await tx.publishReconciliation.create({
          data: { workspaceId, postJobId: id, targetId, platform, action: body.data.action, externalId, previousError: target.error, byUserId: userId },
        });
        return { jobStatus, targetStatus: !published ? "pending" : commentOwed ? "comment_failed" : "comment_done" };
      });
    } catch (err) {
      if (err instanceof RetryRefused) return reply.status(err.status).send(err.body);
      throw err;
    }

    if (result.jobStatus === "pending") {
      try {
        await postJobQueue.remove(id).catch(() => {});
        await schedulePostJob(id, scheduledFor);
      } catch (err) {
        req.log.error({ err }, "reconcile: committed but not queued");
      }
    } else if (result.jobStatus === "done" && !job.dryRun) {
      await spawnNextRepeat(id).catch((err) => req.log.error({ err }, "reconcile: next repeat not created"));
    }
    return reply.send({ status: result.jobStatus, target: { id: targetId, status: result.targetStatus } });
  });

  // Delete a job and clean up associated media
  app.delete("/jobs/:id", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const { id } = req.params as { id: string };

    // The reason an approver gives Marketing; optional, and a body is not required (a DELETE usually sends none)
    const reason = z.object({ reason: z.string().trim().max(DELETE_REASON_MAX).optional() }).safeParse(req.body ?? {});
    if (!reason.success) return reply.status(400).send({ error: `The reason is at most ${DELETE_REASON_MAX} characters.`, code: "REASON_TOO_LONG" });

    const job = await prisma.postJob.findFirst({ where: { id, workspaceId }, select: { status: true, approvalStatus: true, content: true, userId: true, submittedById: true, designRequest: { select: { status: true, assigneeId: true } } } });
    if (!job) return reply.status(404).send({ error: "Job not found" });
    if (job.status === "running") return reply.status(409).send({ error: "Cannot delete a job that is currently running" });
    // Tim Desain is read-only on content (docs/role-access-matrix.md); with approval on so are the approvers (they approve or reject)
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    if (!isContentEditorRole(role, approvalRequired)) {
      return reply.status(403).send(CONTENT_ROLE_FORBIDDEN);
    }
    // In review: the snapshot the admin is looking at must not vanish under them (admins and the owner still can)
    if (role === "member" && job.approvalStatus === "pending") return reply.status(IN_REVIEW.status).send(IN_REVIEW.body);
    // Approved, scheduled or published: the person who made the post may still delete it. The approval lock (Step 5) holds
    // its fields, not its existence, so Marketing never needs an admin to take their own content down.
    if ((role !== "owner" && role !== "admin") && job.userId !== userId) {
      return reply.status(403).send({ error: "You can only delete your own posts.", code: "FORBIDDEN" });
    }

    // Remove from queue if pending
    if (job.status === "pending") await postJobQueue.remove(id).catch(() => {});

    // Targets are deleted automatically via onDelete: Cascade
    await prisma.postJob.delete({ where: { id } });
    await logActivity({ workspaceId, postJobId: id, actorId: userId, entries: [{ action: "deleted", note: reason.data.reason ?? null }] });

    // An approver deleted it: Marketing (and a designer still on it) are told, with the reason. Never the person's own delete.
    if (isManageRole(role)) await notify(deletionRows(workspaceId, userId, job, reason.data.reason ?? null));

    // The post no longer references its files, so they can be considered: each goes only if it is the author's (or the person deleting)
    // and nothing else uses it (a duplicate, a repeat, a Library item, a template, another post). Best effort, after the post is gone.
    try {
      await releaseMedia(storage, contentMediaUrls(job.content), [job.userId, userId]);
    } catch (err) {
      req.log.warn({ err }, "media of a deleted post was not cleaned up");
    }

    return reply.status(204).send();
  });

  // DELETE /jobs/bulk — delete up to 500 jobs in one request
  app.delete("/jobs/bulk", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);

    const parsed = z.object({
      ids: z.array(z.string().cuid()).min(1).max(500),
      reason: z.string().trim().max(DELETE_REASON_MAX).optional(),
    }).safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const { ids, reason } = parsed.data;

    // Fetch all jobs — verify ownership + skip running
    const jobs = await prisma.postJob.findMany({
      where: { id: { in: ids }, workspaceId },
      select: { id: true, status: true, content: true, userId: true, submittedById: true, approvalStatus: true, designRequest: { select: { status: true, assigneeId: true } } },
    });

    // Tim Desain is read-only on content (docs/role-access-matrix.md); with approval on so are the approvers (they approve or reject)
    const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
    if (!isContentEditorRole(role, approvalRequired)) {
      return reply.status(403).send(CONTENT_ROLE_FORBIDDEN);
    }
    const isAdmin = role === "owner" || role === "admin";

    const deletableIds: string[] = [];
    const mediaUrlsToDelete: string[] = [];
    const owners = new Set<string>([userId]);

    for (const job of jobs) {
      if (job.status === "running") continue;
      if (!isAdmin && job.userId !== userId) continue;
      // In review: the snapshot the admin is looking at must not vanish under them. An approved, scheduled or published
      // post of one's own goes like any other (Step 5 locks its fields, not its existence).
      if (!isAdmin && job.approvalStatus === "pending") continue;
      deletableIds.push(job.id);
      owners.add(job.userId);
      mediaUrlsToDelete.push(...contentMediaUrls(job.content));
    }

    if (!deletableIds.length) return reply.status(200).send({ deleted: 0 });

    // Remove pending jobs from queue in parallel
    const pendingIds = jobs.filter(j => j.status === "pending" && deletableIds.includes(j.id)).map(j => j.id);
    await Promise.allSettled(pendingIds.map(id => postJobQueue.remove(id)));

    // Bulk delete — targets cascade
    const { count } = await prisma.postJob.deleteMany({ where: { id: { in: deletableIds } } });
    await logActivityFor({ workspaceId, postJobIds: deletableIds, actorId: userId, entries: [{ action: "deleted", note: reason ?? null }] });

    // An approver deleted these: each author and sender is told, with the one shared reason
    if (isAdmin) await notify(jobs.filter((j) => deletableIds.includes(j.id)).flatMap((j) => deletionRows(workspaceId, userId, j, reason ?? null)));

    // Then the files, once the posts are gone: two of these posts may share a file (a duplicate, a repeat), and it goes only when the
    // last one is deleted (template designs and Library items that use a file keep it too)
    try {
      await releaseMedia(storage, mediaUrlsToDelete, owners);
    } catch (err) {
      req.log.warn({ err }, "media of deleted posts was not cleaned up");
    }

    return reply.status(200).send({ deleted: count });
  });

  // GET /jobs/targets/:targetId/analytics
  app.get("/jobs/targets/:targetId/analytics", { preHandler: [withAuth] }, async (req, reply) => {
    const workspaceId = getWorkspaceId(req);
    const { targetId } = req.params as { targetId: string };

    const target = await prisma.postJobTarget.findFirst({
      where: { id: targetId, postJob: { workspaceId } },
      select: {
        platformPostId: true,
        status: true,
        accountId: true,
        account: { select: { platform: true, credentials: true, expiresAt: true, warnedExpiryAt: true, createdAt: true, updatedAt: true, id: true, userId: true, workspaceId: true, displayName: true, avatarUrl: true, refreshToken: true } },
      },
    });

    if (!target) return reply.status(404).send({ error: "Target not found" });
    if (!target.platformPostId) return reply.status(400).send({ error: "Post not yet published" });

    const adapter = adapters.find(a => a.name === target.account.platform);
    if (!adapter?.getAnalytics) {
      return reply.status(400).send({ error: "Analytics not supported for this platform" });
    }

    try {
      const analytics = await adapter.getAnalytics(target.account, target.platformPostId);
      return reply.send(analytics);
    } catch (err) {
      return reply.status(502).send({ error: err instanceof Error ? err.message : "Failed to fetch analytics" });
    }
  });
}
