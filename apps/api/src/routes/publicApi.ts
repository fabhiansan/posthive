import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { withApiKey } from "../lib/auth/withApiKey.js";
import { isManageRole, isContentEditorRole, isDraftVisibleTo, jobVisibilityWhere, CONTENT_EDITOR_FORBIDDEN, CONTENT_ROLE_FORBIDDEN } from "../lib/auth/withAuth.js";
import { designReference, findExternalTemplate, listExternalTemplates } from "../lib/templates.js";
import { firstSubmission } from "../lib/submitStamp.js";
import { CANVAS_COPY_REFUSED, CLEARED_REVIEW, POST_CHANGED, PostChanged, hasStaleReview, sameContent, withoutCanvasKeys } from "../lib/jobEditRules.js";
import { isCanvasJob } from "../runner/submissionMedia.js";
import { approvePost } from "../lib/approvePost.js";
import { isRefusal } from "../lib/canvasHttp.js";
import { APPROVAL_DISABLED, hasValidPublishBinding } from "../lib/canvasApproval.js";
import { schedulePostJob, postJobQueue } from "../lib/queue.js";
import { compressForPlatform } from "../lib/compress.js";
import { ALLOWED_IMAGE_TYPES, type StorageAdapter } from "../lib/storage.js";
import { attachUploads, lockForCopy, lockUploads, MediaUnavailable, mediaProblem, releaseMedia, withUploads } from "../lib/mediaDelete.js";
import { contentMediaUrls, mediaUrlList } from "../lib/mediaUrl.js";
import { canvasDesignMetadataProblem, designsOfContent, isCanvasDesignUploadPath, pruneDesigns } from "../lib/designImage.js";
import { mediaProblems } from "../lib/platformMedia.js";
import { deletionRows, notify } from "../lib/notifications.js";
import { editEntry, logActivity } from "../lib/postActivity.js";
import { deleteRevisionStudioForPosts } from "../lib/revisionStudio.js";
import { ACCOUNT_NOT_ALLOWED, accountsNotAllowed } from "../lib/accountAccess.js";
import { MAX_POST_FILES } from "../lib/plans.js";

const preHandler = [withApiKey];

const ALLOWED_VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/mov"];

// Normalize perAccount: accepts keyed object OR array [{accountId, text, commentText}] (Make.com format)
function normalizePerAccount(
  raw: Record<string, { text?: string; commentText?: string }> | Array<{ accountId: string; text?: string; commentText?: string }>
): Record<string, { text?: string; commentText?: string }> {
  if (Array.isArray(raw)) {
    return Object.fromEntries(raw.map(({ accountId, ...rest }) => [accountId, rest]));
  }
  return raw;
}
const MAX_VIDEO_SIZE_BYTES = 100_000_000;

export async function publicApiRoutes(
  app: FastifyInstance,
  { storage }: { storage: StorageAdapter }
): Promise<void> {
  // GET /api/v1/me — identify the authenticated user (used by CLI/MCP login)
  app.get("/api/v1/me", { preHandler }, async (req, reply) => {
    const { id: userId, workspaceId, plan, planStatus } = req.apiKeyUser!;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true },
    });
    if (!user) return reply.status(404).send({ error: "User not found" });
    return reply.send({ user: { ...user, plan, planStatus, workspaceId } });
  });

  // GET /api/v1/accounts — list connected social accounts
  app.get("/api/v1/accounts", { preHandler }, async (req, reply) => {
    const { workspaceId } = req.apiKeyUser!;
    const accounts = await prisma.account.findMany({
      where: { workspaceId },
      select: { id: true, platform: true, displayName: true, avatarUrl: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    });
    return reply.send({ accounts });
  });

  // POST /api/v1/posts — schedule or draft a post
  app.post("/api/v1/posts", { preHandler }, async (req, reply) => {
    const { id: userId, workspaceId, role, approvalRequired } = req.apiKeyUser!;
    // Content creation is Marketing's (Tim Desain is read-only; the approvers only review when approval is on)
    if (!isContentEditorRole(role, approvalRequired)) {
      return reply.status(403).send(CONTENT_EDITOR_FORBIDDEN);
    }
    const body = req.body as {
      content: string;
      accountIds: string[];
      scheduledFor?: string;
      draft?: boolean;
      commentText?: string;
      images?: string[];
      altTexts?: string[];
      mediaType?: "post" | "reel" | "story";
      youtubeType?: "short" | "video";
      dryRun?: boolean;
      perAccount?: Record<string, { text?: string; commentText?: string }> | Array<{ accountId: string; text?: string; commentText?: string }>;
      repeatInterval?: "daily" | "weekly" | "monthly";
      repeatEndsAt?: string;
    };

    if (!body.content?.trim()) return reply.status(400).send({ error: "content is required" });
    if (typeof body.content !== "string" || body.content.length > 50_000)
      return reply.status(400).send({ error: "content must be a string under 50,000 characters" });
    if (!Array.isArray(body.accountIds) || body.accountIds.length === 0)
      return reply.status(400).send({ error: "accountIds must be a non-empty array" });
    if (body.accountIds.length > 50)
      return reply.status(400).send({ error: "accountIds must contain at most 50 accounts" });
    if (body.images && (!Array.isArray(body.images) || body.images.length > MAX_POST_FILES))
      return reply.status(400).send({ error: `images must be an array of at most ${MAX_POST_FILES} URLs` });
    // Only files uploaded through POST /api/v1/upload by this key's owner may be attached (the docs: "Image URLs from POST /upload")
    const images = body.images === undefined ? undefined : mediaUrlList(body.images);
    if (images === null) return reply.status(400).send({ error: `images must be an array of at most ${MAX_POST_FILES} URLs` });
    const metadataProblem = canvasDesignMetadataProblem({ mediaUrls: images ?? [] });
    if (metadataProblem) return reply.status(400).send({ error: metadataProblem, code: "DESIGN_METADATA_REQUIRED" });

    const isDraft = body.draft === true;

    // Design-approval gate — member keys in approval-enabled workspaces can
    // never schedule directly; their posts become drafts awaiting review.
    const needsReview = !isDraft && approvalRequired && !isManageRole(role);
    const staysDraft = isDraft || needsReview;

    // scheduledFor required unless saving as draft
    let scheduledFor: Date | null = null;
    if (!staysDraft) {
      if (!body.scheduledFor) return reply.status(400).send({ error: "scheduledFor is required when draft is false" });
      scheduledFor = new Date(body.scheduledFor);
      if (isNaN(scheduledFor.getTime()) || scheduledFor <= new Date())
        return reply.status(400).send({ error: "scheduledFor must be a future ISO date string" });
    }

    if (body.mediaType && !["post", "reel", "story"].includes(body.mediaType))
      return reply.status(400).send({ error: "mediaType must be 'post', 'reel', or 'story'" });

    if (body.youtubeType && !["short", "video"].includes(body.youtubeType))
      return reply.status(400).send({ error: "youtubeType must be 'short' or 'video'" });

    const accounts = await prisma.account.findMany({
      where: { id: { in: body.accountIds }, workspaceId },
      select: { id: true },
    });
    if (accounts.length !== body.accountIds.length)
      return reply.status(400).send({ error: "One or more accountIds are invalid" });
    if ((await accountsNotAllowed(userId, workspaceId, body.accountIds)).length > 0) return reply.status(403).send(ACCOUNT_NOT_ALLOWED);

    const contentPayload = JSON.stringify({
      text: body.content,
      mediaUrls: images ?? [],
      ...(body.altTexts?.length ? { altTexts: body.altTexts } : {}),
      ...(body.mediaType ? { mediaType: body.mediaType } : {}),
      ...(body.youtubeType ? { youtubeType: body.youtubeType } : {}),
      ...(body.perAccount ? { perAccount: normalizePerAccount(body.perAccount) } : {}),
    });

    let job;
    try {
      // locked, checked (an upload of this key's owner that still exists) and CLAIMED in the transaction that stores the post: before this,
      // a picture attached through the API was never claimed and the 24 h orphan cleaner deleted it from under a live post
      job = await withUploads(
        images ?? [],
        (tx) => attachUploads(tx, images ?? [], { userId }),
        (db) =>
          db.postJob.create({
            data: {
              userId,
              workspaceId,
              scheduledFor: scheduledFor ?? new Date(0),
              status: staysDraft ? "draft" : "pending",
              approvalStatus: needsReview ? "pending" : null,
              ...(needsReview ? firstSubmission(userId) : {}),
              content: contentPayload,
              commentText: body.commentText ?? null,
              dryRun: body.dryRun ?? false,
              repeatInterval: body.repeatInterval ?? null,
              repeatEndsAt: body.repeatEndsAt ? new Date(body.repeatEndsAt) : null,
              targets: {
                create: body.accountIds.map((accountId) => ({ accountId })),
              },
            },
            include: {
              targets: { select: { id: true, accountId: true, status: true } },
            },
          }),
      );
    } catch (err) {
      const problem = mediaProblem(err);
      if (problem) return reply.status(problem.status).send(problem.body);
      throw err;
    }

    if (!staysDraft) await schedulePostJob(job.id, scheduledFor!);
    await logActivity({ workspaceId, postJobId: job.id, actorId: userId, entries: [{ action: "created" }] });

    return reply.status(201).send({
      id: job.id,
      scheduledFor: isDraft ? null : job.scheduledFor,
      status: job.status,
      draft: isDraft,
      pendingReview: needsReview,
      dryRun: job.dryRun,
      targets: job.targets,
    });
  });

  // GET /api/v1/posts — list scheduled/completed posts
  app.get("/api/v1/posts", { preHandler }, async (req, reply) => {
    const { workspaceId, id: userId, role, approvalRequired } = req.apiKeyUser!;
    const { status, limit: limitStr, cursor } = req.query as {
      status?: string;
      limit?: string;
      cursor?: string;
    };

    const VALID_STATUSES = ["pending", "draft", "running", "done", "failed"] as const;
    const statusFilter = status && (VALID_STATUSES as readonly string[]).includes(status) ? status : undefined;

    const take = Math.min(Number(limitStr ?? 20), 100);

    // Decode cursor: "scheduledFor_ISO|id"
    let cursorFilter = {};
    if (cursor) {
      const sep = cursor.lastIndexOf("|");
      if (sep !== -1) {
        const cursorDate = cursor.slice(0, sep);
        const cursorId = cursor.slice(sep + 1);
        cursorFilter = {
          OR: [
            { scheduledFor: { lt: new Date(cursorDate) } },
            { scheduledFor: new Date(cursorDate), id: { lt: cursorId } },
          ],
        };
      }
    }

    // Restricted roles (admin/designer/null) must not see other people's plain drafts.
    // Cursor and visibility both carry top-level OR clauses — combine them under AND.
    const visibility = jobVisibilityWhere(role, userId, approvalRequired) as Prisma.PostJobWhereInput;
    const andClauses: Prisma.PostJobWhereInput[] = [];
    if (cursor) andClauses.push(cursorFilter as Prisma.PostJobWhereInput);
    if (visibility.OR) andClauses.push({ OR: visibility.OR });

    const jobs = await prisma.postJob.findMany({
      where: {
        workspaceId,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(andClauses.length ? { AND: andClauses } : {}),
      },
      orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
      take,
      include: {
        targets: { select: { id: true, accountId: true, status: true, error: true } },
      },
    });

    const last = jobs.length === take ? jobs[jobs.length - 1] : null;
    const nextCursor = last?.scheduledFor ? `${last.scheduledFor.toISOString()}|${last.id}` : null;

    return reply.send({
      posts: jobs.map((j) => ({
        id: j.id,
        scheduledFor: j.scheduledFor,
        status: j.status,
        content: JSON.parse(j.content).text,
        targets: j.targets,
      })),
      nextCursor,
    });
  });

  // GET /api/v1/posts/:id — get a single post (hidden drafts 404 — no existence leak)
  app.get("/api/v1/posts/:id", { preHandler }, async (req, reply) => {
    const { workspaceId, id: userId, role, approvalRequired } = req.apiKeyUser!;
    const { id } = req.params as { id: string };

    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      include: { targets: { select: { id: true, accountId: true, status: true, error: true, platformPostId: true } } },
    });
    if (!job) return reply.status(404).send({ error: "Post not found" });
    if (!isDraftVisibleTo(role, userId, job, approvalRequired)) return reply.status(404).send({ error: "Post not found" });

    return reply.send({
      id: job.id,
      scheduledFor: job.scheduledFor,
      status: job.status,
      content: JSON.parse(job.content).text,
      commentText: job.commentText,
      targets: job.targets,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    });
  });

  // PATCH /api/v1/posts/:id — reschedule or update a pending post
  app.patch("/api/v1/posts/:id", { preHandler }, async (req, reply) => {
    const { workspaceId, id: userId, role, approvalRequired } = req.apiKeyUser!;
    const { id } = req.params as { id: string };
    const body = req.body as {
      scheduledFor?: string;
      content?: string;
      commentText?: string;
      accountIds?: string[];
      images?: string[];
      altTexts?: string[];
      mediaType?: "post" | "reel" | "story";
      youtubeType?: "short" | "video";
      perAccount?: Record<string, { text?: string; commentText?: string }> | Array<{ accountId: string; text?: string; commentText?: string }>;
    };

    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      include: { targets: { select: { accountId: true, account: { select: { platform: true } } } } },
    });
    if (!job) return reply.status(404).send({ error: "Post not found" });
    if (job.status !== "pending")
      return reply.status(409).send({ error: `Cannot update a post with status "${job.status}"` });

    // Tim Desain (and unknown roles) cannot edit content, nor the approvers when approval is on
    if (!isContentEditorRole(role, approvalRequired)) {
      return reply.status(403).send(CONTENT_EDITOR_FORBIDDEN);
    }
    if (role !== "owner" && role !== "admin" && job.userId !== userId) {
      return reply.status(403).send({ error: "You can only edit your own posts.", code: "FORBIDDEN" });
    }

    // Design-approval gate — approved posts are frozen for member keys
    if (approvalRequired && !isManageRole(role)) {
      return reply.status(403).send({
        error: "Approved posts can no longer be edited. Delete this post and submit a new draft.",
        code: "FORBIDDEN",
      });
    }

    if (body.mediaType && !["post", "reel", "story"].includes(body.mediaType))
      return reply.status(400).send({ error: "mediaType must be 'post', 'reel', or 'story'" });

    if (body.youtubeType && !["short", "video"].includes(body.youtubeType))
      return reply.status(400).send({ error: "youtubeType must be 'short' or 'video'" });

    // Validate a target change before any content write. The final platforms are needed for the T7 compatibility gate below.
    let nextAccountIds: string[] | undefined;
    let nextPlatforms: string[] | undefined;
    if (body.accountIds !== undefined) {
      if (!Array.isArray(body.accountIds) || body.accountIds.length === 0)
        return reply.status(400).send({ error: "accountIds must be a non-empty array" });
      const valid = await prisma.account.findMany({
        where: { id: { in: body.accountIds }, workspaceId },
        select: { id: true, platform: true },
      });
      if (valid.length !== body.accountIds.length)
        return reply.status(400).send({ error: "One or more accountIds are invalid" });
      if ((await accountsNotAllowed(userId, workspaceId, body.accountIds)).length > 0) return reply.status(403).send(ACCOUNT_NOT_ALLOWED);
      nextAccountIds = body.accountIds;
      nextPlatforms = valid.map((a) => a.platform);
    }

    const updateData: Record<string, unknown> = {};

    let images: string[] | undefined;
    if (body.images !== undefined) {
      const list = Array.isArray(body.images) && body.images.length <= MAX_POST_FILES ? mediaUrlList(body.images) : null;
      if (list === null) return reply.status(400).send({ error: `images must be an array of at most ${MAX_POST_FILES} URLs` });
      images = list;
    }

    if (body.scheduledFor !== undefined) {
      const scheduledFor = new Date(body.scheduledFor);
      if (isNaN(scheduledFor.getTime()) || scheduledFor <= new Date())
        return reply.status(400).send({ error: "scheduledFor must be a future ISO date string" });
      updateData.scheduledFor = scheduledFor;
    }

    const needsContentUpdate = body.content !== undefined || body.images !== undefined ||
      body.altTexts !== undefined || body.mediaType !== undefined ||
      body.youtubeType !== undefined || body.perAccount !== undefined;

    if (needsContentUpdate) {
      if (body.content !== undefined && !body.content.trim())
        return reply.status(400).send({ error: "content cannot be empty" });
      const existing = JSON.parse(job.content) as {
        text: string; mediaUrls?: string[]; altTexts?: string[];
        mediaType?: string; youtubeType?: string;
        perAccount?: Record<string, { text?: string; commentText?: string }>;
      };
      const merged: Record<string, unknown> = {
        ...existing,
        ...(body.content !== undefined ? { text: body.content } : {}),
        ...(images !== undefined ? { mediaUrls: images } : {}),
        ...(body.altTexts !== undefined ? { altTexts: body.altTexts } : {}),
        ...(body.mediaType !== undefined ? { mediaType: body.mediaType } : {}),
        ...(body.youtubeType !== undefined ? { youtubeType: body.youtubeType } : {}),
        ...(body.perAccount !== undefined ? { perAccount: normalizePerAccount(body.perAccount) } : {}),
      };
      // Replacing the pictures must not leave an approved-design entry (T7) that names a picture the post no longer has
      if (images !== undefined && "canvasDesigns" in merged) {
        const kept = pruneDesigns(designsOfContent(merged), images);
        if (kept.length > 0) merged.canvasDesigns = kept;
        else delete merged.canvasDesigns;
      }
      updateData.content = JSON.stringify(merged);
    }

    // A public-API edit/retarget is a publishing path too: refuse an approved Canvas design a final channel cannot take BEFORE any write.
    const finalContent = (updateData.content as string | undefined) ?? job.content;
    const metadataProblem = canvasDesignMetadataProblem(finalContent);
    if (metadataProblem) return reply.status(409).send({ error: metadataProblem, code: "DESIGN_METADATA_REQUIRED" });
    const finalPlatforms = nextPlatforms ?? job.targets.map((t) => t.account.platform);
    const finalPlatformsBefore = job.targets.map((t) => t.account.platform);
    const designProblems = mediaProblems(finalContent, finalPlatforms);
    if (designProblems.length > 0)
      return reply.status(409).send({ error: designProblems.join(" "), code: "DESIGN_IMAGE_INCOMPATIBLE", problems: designProblems });

    if (body.commentText !== undefined)
      updateData.commentText = body.commentText || null;

    // A real change of what gets published voids the review decision and the approved snapshot the post holds
    const accountsChanged = nextAccountIds !== undefined &&
      (nextAccountIds.length !== job.targets.length || nextAccountIds.some((a) => !job.targets.some((t) => t.accountId === a)));
    const publishChanged =
      (updateData.content !== undefined && !sameContent(updateData.content as string, job.content)) ||
      (updateData.commentText !== undefined && updateData.commentText !== job.commentText) ||
      accountsChanged;
    // Approval OFF: nothing can approve a changed Canvas post again, so a change is refused; a date-only edit needs the approved submission it holds
    if (!approvalRequired && isCanvasJob(job) && (publishChanged || !(await hasValidPublishBinding(job)))) {
      return reply.status(APPROVAL_DISABLED.status).send(APPROVAL_DISABLED.body);
    }
    if (publishChanged && hasStaleReview(job)) Object.assign(updateData, CLEARED_REVIEW);

    // Every content write locks its FINAL media set, even a text-only edit, so stale whole-content JSON cannot resurrect a deleted picture.
    const held = new Set(contentMediaUrls(job.content));
    const finalMedia = contentMediaUrls(finalContent);
    const canvasUrls = finalMedia.filter(isCanvasDesignUploadPath);
    const lockedMedia = images !== undefined || canvasUrls.length > 0 ? finalMedia : [];
    let updated;
    try {
      updated = await withUploads(
        lockedMedia,
        async (tx) => {
          await attachUploads(tx, lockedMedia, { userId, keep: held });
          if (canvasUrls.length > 0) {
            const rows = await lockUploads(tx, canvasUrls);
            if (canvasUrls.some((url) => !rows.has(url))) throw new MediaUnavailable();
          }
        },
        async (db) => {
          // The write carries the state this edit was checked in: someone who approved, sent or moved the post meanwhile makes it find no row
          // (an account-only edit has nothing else to write: touching updatedAt keeps this a real, row-locking write)
          const data = Object.keys(updateData).length > 0 ? updateData : { updatedAt: new Date() };
          const written = await db.postJob.updateMany({ where: { id, workspaceId, status: job.status, approvalStatus: job.approvalStatus }, data });
          if (written.count !== 1) throw new PostChanged();
          // The channels change in this same transaction as the post: a diff, never delete-all + recreate (that would reset a target that
          // already ran). A channel that is not pending (a recovery window) refuses the whole edit.
          if (accountsChanged && nextAccountIds) {
            const present = await db.postJobTarget.findMany({ where: { postJobId: id }, select: { id: true, accountId: true, status: true } });
            if (present.some((t) => t.status !== "pending")) throw new PostChanged();
            const wanted = [...new Set(nextAccountIds)];
            const drop = present.filter((t) => !wanted.includes(t.accountId));
            const add = wanted.filter((a) => !present.some((t) => t.accountId === a));
            if (drop.length > 0) await db.postJobTarget.deleteMany({ where: { id: { in: drop.map((t) => t.id) } } });
            if (add.length > 0) await db.postJobTarget.createMany({ data: add.map((accountId) => ({ postJobId: id, accountId })) });
          }
          return db.postJob.findUniqueOrThrow({ where: { id } });
        },
        prisma,
        accountsChanged,
      );
    } catch (err) {
      if (err instanceof PostChanged) return reply.status(409).send(POST_CHANGED);
      const problem = mediaProblem(err);
      if (problem) return reply.status(problem.status).send(problem.body);
      throw err;
    }

    if (images !== undefined) {
      const now = new Set(contentMediaUrls(updated.content));
      try {
        await releaseMedia(storage, [...held].filter((u) => !now.has(u)), [job.userId, userId]);
      } catch (err) {
        req.log.warn({ err }, "media of an API-edited post was not cleaned up");
      }
    }

    if (body.scheduledFor) {
      await postJobQueue.remove(id);
      await schedulePostJob(id, new Date(body.scheduledFor));
    }

    // who edited what: the content keys that changed (from and to), the date, the first comment and the channels
    const contentOf = (json: string): Record<string, unknown> => { try { return JSON.parse(json) as Record<string, unknown>; } catch { return {}; } };
    const keys = ["text", "mediaUrls", "altTexts", "mediaType", "youtubeType", "perAccount"];
    const nowContent = contentOf(updated.content);
    const wasContent = contentOf(job.content);
    await logActivity({
      workspaceId,
      postJobId: id,
      actorId: userId,
      entries: [editEntry({
        before: wasContent,
        after: Object.fromEntries(keys.filter((k) => k in nowContent || k in wasContent).map((k) => [k, nowContent[k]])),
        scheduledFor: body.scheduledFor !== undefined ? { from: job.scheduledFor, to: updated.scheduledFor } : undefined,
        commentText: body.commentText !== undefined ? { from: job.commentText, to: updated.commentText } : undefined,
        accounts: nextAccountIds !== undefined ? { from: finalPlatformsBefore, changed: true } : undefined,
      })],
    });

    const parsed = JSON.parse(updated.content);
    return reply.send({
      id: updated.id,
      scheduledFor: updated.scheduledFor,
      status: updated.status,
      content: parsed.text,
      commentText: updated.commentText,
      mediaType: parsed.mediaType ?? null,
      youtubeType: parsed.youtubeType ?? null,
      perAccount: parsed.perAccount ?? null,
    });
  });

  // DELETE /api/v1/posts/:id — cancel a pending or draft post
  app.delete("/api/v1/posts/:id", { preHandler }, async (req, reply) => {
    const { workspaceId, id: userId, role, approvalRequired } = req.apiKeyUser!;
    const { id } = req.params as { id: string };

    const job = await prisma.postJob.findFirst({ where: { id, workspaceId }, include: { designRequest: { select: { status: true, assigneeId: true } } } });
    if (!job) return reply.status(404).send({ error: "Post not found" });
    if (job.status !== "pending" && job.status !== "draft") {
      return reply.status(400).send({ error: `Cannot delete a post with status "${job.status}". Only pending or draft posts can be deleted.` });
    }

    // Tim Desain is read-only on content (docs/role-access-matrix.md); with approval on so are the approvers
    if (!isContentEditorRole(role, approvalRequired)) {
      return reply.status(403).send(CONTENT_ROLE_FORBIDDEN);
    }
    if (role !== "owner" && role !== "admin" && job.userId !== userId) {
      return reply.status(403).send({ error: "You can only delete your own posts.", code: "FORBIDDEN" });
    }

    // The hidden Revision Studio design of a sent-back draft goes first (see DELETE /jobs/:id)
    if ((await deleteRevisionStudioForPosts(prisma, [id])).size) return reply.status(409).send({ error: "This post's revision pages are part of a design review, so the post cannot be deleted.", code: "REVISION_STUDIO_PINNED" });
    await prisma.postJob.delete({ where: { id } });
    await logActivity({ workspaceId, postJobId: id, actorId: userId, entries: [{ action: "deleted" }] });
    // An approver's key deletes Marketing's post: Marketing is told, as in the app
    if (isManageRole(role)) await notify(deletionRows(workspaceId, userId, job, null));
    return reply.send({ ok: true });
  });

  // POST /api/v1/posts/:id/approve — promote a draft to scheduled
  app.post("/api/v1/posts/:id/approve", { preHandler }, async (req, reply) => {
    const { workspaceId, role, approvalRequired } = req.apiKeyUser!;
    const { id } = req.params as { id: string };
    const body = req.body as { scheduledFor: string };

    if (!body.scheduledFor) return reply.status(400).send({ error: "scheduledFor is required" });

    const scheduledFor = new Date(body.scheduledFor);
    if (isNaN(scheduledFor.getTime()) || scheduledFor <= new Date())
      return reply.status(400).send({ error: "scheduledFor must be a future ISO date string" });

    // Design-approval gate — member keys cannot self-approve
    if (approvalRequired && !isManageRole(role)) {
      return reply.status(403).send({ error: "Only workspace owners and admins can approve drafts.", code: "FORBIDDEN" });
    }

    // The same approval the app runs (visibility, design request, plan, design/channel fit, the exact pending submission bound with the
    // draft -> pending change); the key never names a submission
    const result = await approvePost(req.apiKeyUser!.id, workspaceId, role, approvalRequired, id, scheduledFor);
    if (isRefusal(result)) return reply.status(result.status).send(result.body);
    const updated = result.job as { id: string; status: string; scheduledFor: Date | null };

    return reply.send({
      id: updated.id,
      status: updated.status,
      scheduledFor: updated.scheduledFor,
      ...(result.queued ? {} : { queued: false }),
    });
  });

  // POST /api/v1/posts/:id/duplicate — clone a post as a new draft
  // Content creation is Admin + Marketing (Tim Desain is read-only)
  app.post("/api/v1/posts/:id/duplicate", { preHandler }, async (req, reply) => {
    const { id: userId, workspaceId, role, approvalRequired } = req.apiKeyUser!;
    if (!isContentEditorRole(role, approvalRequired)) {
      return reply.status(403).send(CONTENT_EDITOR_FORBIDDEN);
    }
    const { id } = req.params as { id: string };

    const job = await prisma.postJob.findFirst({
      where: { id, workspaceId },
      include: { targets: { select: { accountId: true, mirrored: true } } },
    });
    if (!job) return reply.status(404).send({ error: "Post not found" });
    if (!isDraftVisibleTo(role, userId, job, approvalRequired)) return reply.status(404).send({ error: "Post not found" });
    // A Canvas design belongs to the post it was submitted for: a copy would carry none of it
    if (isCanvasJob(job)) return reply.status(409).send({ error: CANVAS_COPY_REFUSED, code: "CANVAS_POST" });
    // the copy goes to the same accounts: a person limited to some account groups cannot copy a post onto the others
    if ((await accountsNotAllowed(userId, workspaceId, job.targets.filter((t) => !t.mirrored).map((t) => t.accountId))).length > 0) return reply.status(403).send(ACCOUNT_NOT_ALLOWED);

    // the copy shares the source's files: locked, and the source must still exist once they are (a delete of the source may have just run)
    let duplicate;
    try {
      duplicate = await withUploads(
        contentMediaUrls(job.content),
        (tx) => lockForCopy(tx, contentMediaUrls(job.content), async (t) => !!(await t.postJob.findFirst({ where: { id: job.id }, select: { id: true } }))),
        (db) =>
          db.postJob.create({
            data: {
              userId,
              workspaceId,
              scheduledFor: new Date(0),
              status: "draft",
              content: withoutCanvasKeys(job.content),
              commentText: job.commentText,
              dryRun: false,
              targets: { create: job.targets.filter((t) => !t.mirrored).map((t) => ({ accountId: t.accountId })) },
            },
            include: { targets: { select: { id: true, accountId: true, status: true } } },
          }),
      );
    } catch (err) {
      const problem = mediaProblem(err);
      if (problem) return reply.status(problem.status).send(problem.body);
      throw err;
    }

    await logActivity({ workspaceId, postJobId: duplicate.id, actorId: userId, entries: [{ action: "created" }] });
    return reply.status(201).send({
      id: duplicate.id,
      status: duplicate.status,
      draft: true,
      scheduledFor: null,
      targets: duplicate.targets,
    });
  });

  // GET /api/v1/templates — list design templates (one per content category).
  // Templates are design references: text/firstComment stay empty for older integrations.
  app.get("/api/v1/templates", { preHandler }, async (req, reply) => {
    const { workspaceId } = req.apiKeyUser!;
    const { limit: limitStr } = req.query as { limit?: unknown };
    // `limit` contract: none means 100; a whole number from 0 up is accepted, 0 is an empty list and more than 100 is 100.
    // Everything else is a 400: empty or blank, text, negative, a decimal, a value given twice (`?limit=5&limit=10` is
    // ambiguous: Fastify hands over an array) and anything that is not finite (Infinity, -Infinity, NaN, or a number so
    // large that it overflows to Infinity, like 1e309). Number.isInteger is false for every non-finite value, so they
    // need no case of their own. A finite whole number of any size is accepted and capped (99999999999999999999 is 100).
    // Before, the raw value went to the database call, where an empty or blank value meant 0: a silent empty list.
    const n = limitStr === undefined ? 100 : typeof limitStr === "string" && limitStr.trim() !== "" ? Number(limitStr) : NaN;
    if (!(Number.isInteger(n) && n >= 0)) return reply.status(400).send({ error: "limit must be a whole number from 0 to 100" });
    const take = Math.min(n, 100);
    // Published Figma references only (a Canvas-only template is not listed here); the limit counts what is returned.
    const templates = await listExternalTemplates(workspaceId, take);
    return reply.send({
      templates: templates.map((t) => ({
        id: t.id,
        name: t.name,
        pillar: t.pillar,
        category: t.category,
        ...designReference(t),
        text: "",
        firstComment: null,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      })),
    });
  });

  // POST /api/v1/templates/:id/use — create a post for the template's content type.
  // Only pillar + category are taken; the design files are returned as a reference
  // and never attached to the post.
  app.post("/api/v1/templates/:id/use", { preHandler }, async (req, reply) => {
    const { id: userId, workspaceId, role, approvalRequired } = req.apiKeyUser!;
    // Content creation is Marketing's (Tim Desain is read-only; the approvers only review when approval is on)
    if (!isContentEditorRole(role, approvalRequired)) {
      return reply.status(403).send(CONTENT_EDITOR_FORBIDDEN);
    }
    const { id } = req.params as { id: string };
    const body = req.body as {
      accountIds: string[];
      contentOverride?: string;
      firstCommentOverride?: string;
      scheduledFor?: string;
      draft?: boolean;
    };

    if (!Array.isArray(body.accountIds) || body.accountIds.length === 0)
      return reply.status(400).send({ error: "accountIds must be a non-empty array" });

    const template = await findExternalTemplate(id, workspaceId);
    if (!template) return reply.status(404).send({ error: "Template not found" });

    const text = body.contentOverride ?? "";
    const isDraft = body.draft !== false && !body.scheduledFor;
    if (!isDraft && !text.trim())
      return reply.status(400).send({ error: "contentOverride is required to schedule — a template is a design reference and has no caption." });
    // Design-approval gate — member keys stay in the review queue
    const needsReview = !isDraft && approvalRequired && !isManageRole(role);
    const staysDraft = isDraft || needsReview;
    let scheduledFor = new Date(0);
    if (!staysDraft) {
      if (!body.scheduledFor) return reply.status(400).send({ error: "scheduledFor is required when draft is false" });
      scheduledFor = new Date(body.scheduledFor);
      if (isNaN(scheduledFor.getTime()) || scheduledFor <= new Date())
        return reply.status(400).send({ error: "scheduledFor must be a future ISO date string" });
    }

    const accounts = await prisma.account.findMany({ where: { id: { in: body.accountIds }, workspaceId }, select: { id: true } });
    if (accounts.length !== body.accountIds.length)
      return reply.status(400).send({ error: "One or more accountIds are invalid" });
    if ((await accountsNotAllowed(userId, workspaceId, body.accountIds)).length > 0) return reply.status(403).send(ACCOUNT_NOT_ALLOWED);

    const commentText = body.firstCommentOverride ?? null;

    const job = await prisma.postJob.create({
      data: {
        userId,
        workspaceId,
        scheduledFor,
        status: staysDraft ? "draft" : "pending",
        approvalStatus: needsReview ? "pending" : null,
        ...(needsReview ? firstSubmission(userId) : {}),
        content: JSON.stringify({ text, mediaUrls: [], pillar: template.pillar, category: template.category }),
        commentText,
        dryRun: false,
        targets: { create: body.accountIds.map((accountId) => ({ accountId })) },
      },
      include: { targets: { select: { id: true, accountId: true, status: true } } },
    });

    if (!staysDraft) await schedulePostJob(job.id, scheduledFor);
    await logActivity({ workspaceId, postJobId: job.id, actorId: userId, entries: [{ action: "created" }] });

    return reply.status(201).send({
      id: job.id,
      status: job.status,
      draft: isDraft,
      pendingReview: needsReview,
      scheduledFor: isDraft ? null : job.scheduledFor,
      templateUsed: template.name,
      pillar: template.pillar,
      category: template.category,
      designReference: designReference(template),
      targets: job.targets,
    });
  });

  // POST /api/v1/upload — upload an image or video, returns a URL for use in posts
  app.post("/api/v1/upload", { preHandler }, async (req, reply) => {
    const userId = req.apiKeyUser!.id;
    const data = await req.file();
    if (!data) return reply.status(400).send({ error: "No file uploaded — send as multipart field 'file'" });

    const isVideo = ALLOWED_VIDEO_TYPES.includes(data.mimetype);
    const isImage = ALLOWED_IMAGE_TYPES.includes(data.mimetype);
    if (!isImage && !isVideo) {
      return reply.status(400).send({
        error: `Unsupported file type: ${data.mimetype}. Allowed images: ${ALLOWED_IMAGE_TYPES.join(", ")}. Allowed videos: ${ALLOWED_VIDEO_TYPES.join(", ")}`,
      });
    }

    const raw = await data.toBuffer();

    if (isVideo) {
      if (raw.length > MAX_VIDEO_SIZE_BYTES) {
        return reply.status(400).send({ error: `Video too large: ${(raw.length / 1_000_000).toFixed(0)} MB. Maximum is 100 MB.` });
      }
      const url = await storage.upload(raw, data.mimetype);
      await prisma.upload.create({ data: { url, userId } });
      return reply.status(201).send({ url, type: "video" });
    }

    if (raw.length > 10_000_000) {
      return reply.status(400).send({ error: `Image too large: ${(raw.length / 1_000_000).toFixed(2)} MB. Maximum is 10 MB.` });
    }
    const { buffer, mimeType } = await compressForPlatform(raw, data.mimetype, "bluesky");
    const url = await storage.upload(buffer, mimeType);
    await prisma.upload.create({ data: { url, userId } });
    return reply.status(201).send({ url, type: "image" });
  });
}
