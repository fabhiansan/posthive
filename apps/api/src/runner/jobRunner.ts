/**
 * Job runner — processes a single PostJob end-to-end.
 *
 * State machine per PostJobTarget:
 *   pending → posting (claimed: attempts is the fencing token) → post_done → (createComment?) → comment_done
 *                         ↘ post_failed                                    ↘ comment_failed
 *                         ↘ post_unknown (the request may have been sent and its answer was lost; a person reconciles it)
 * Every post-phase write is fenced on {status: posting, attempts: fence}: a worker that lost its claim writes nothing.
 * Every real (non-dry-run) platform gets a "request about to be sent" marker (postRequestAt) written right before its adapter is called
 * (LinkedIn: by its hook, after its uploads). A target left in `posting` is settled by it: no marker = nothing was sent (post_failed), a
 * marker = it may have been (post_unknown). Only LinkedIn turns an adapter error after the marker into post_unknown; every other
 * platform's error stays an ordinary post_failed (the marker matters only when the run itself dies).
 *
 * Dry-run mode (PostJob.dryRun = true):
 *   Skips all real platform API calls. Simulates success with fake IDs.
 *   Everything else runs for real — BullMQ, DB state machine, retries.
 *   Use this to verify the full scheduling flow without posting anything.
 */

import * as Sentry from "@sentry/node";
import type { PostJob, PostJobTarget, Account, Prisma } from "@prisma/client";
import { getAdapter } from "../adapters/index.js";
import { prisma } from "../lib/prisma.js";
import { canvasInstanceIdOf } from "../lib/canvasInstanceId.js";
import { schedulePostJob } from "../lib/queue.js";
import { firstSubmission } from "../lib/submitStamp.js";
import { isSsrfBlocked } from "../lib/ssrf.js";
import { safeFetch } from "../lib/safeFetch.js";
import { MediaUnavailable, lockForCopy, withUploads } from "../lib/mediaDelete.js";
import { contentMediaUrls } from "../lib/mediaUrl.js";
import { getPlan } from "../lib/plans.js";
import { sendPostFailedEmail } from "../lib/mailer.js";
import { notify } from "../lib/notifications.js";
import { PublishError, PublishOutcomeUnknown, explainPublishError, outcomeUnknownMessage, textLimitProblem } from "../lib/publishError.js";
import { mediaProblems } from "../lib/platformMedia.js";
import { designImageProblems } from "../lib/designImage.js";
import { withoutCanvasKeys } from "../lib/jobEditRules.js";
import { withMirrorTargets } from "../lib/mirroring.js";
import { NO_COMMENT_PLATFORMS, type PostResult, type CommentResult, type PublishMedia } from "../adapters/types.js";
import type { StorageAdapter } from "../lib/storage.js";
import { approvedPublishSource, isCanvasJob, resolveTargetMedia, type ApprovedSubmission } from "./submissionMedia.js";

const NOT_SENT = "This post was interrupted before it was sent, so nothing was published. Send it again.";

// Set once at startup (index.ts) so a Canvas artifact can be read back before a platform is called.
let runnerStorage: StorageAdapter | null = null;
export function setRunnerStorage(s: StorageAdapter): void {
  runnerStorage = s;
}

type FullTarget = PostJobTarget & { account: Account };
type PerAccountOverride = { text?: string; commentText?: string };
type JobContent = {
  text: string;
  canvasInstanceId?: string;
  mediaUrls?: string[];
  altTexts?: string[];
  mediaType?: "post" | "reel" | "story";
  youtubeType?: "short" | "video";
  youtubeVideoUrl?: string;
  youtubeThumbnailUrl?: string;
  youtubeVisibility?: "public" | "unlisted" | "private";
  youtubeTags?: string[];
  youtubeMadeForKids?: boolean;
  locationId?: string;
  userTags?: string[];
  collaborators?: string[];
  pixelfedSensitive?: boolean;
  pixelfedVisibility?: "public" | "unlisted" | "private";
  linkedinVisibility?: "PUBLIC" | "CONNECTIONS";
  blueskyLanguage?: string;
  blueskyContentWarning?: string;
  perAccount?: Record<string, PerAccountOverride>;
};

// Simulated results returned in dry-run mode
function dryRunPostResult(platform: string): PostResult {
  const fakeId = `dry-run:${platform}:${Date.now()}`;
  return {
    platformPostId: fakeId,
    replyContext: { uri: fakeId, cid: "dry-run-cid" },
  };
}

function dryRunCommentResult(platform: string): CommentResult {
  return { platformCommentId: `dry-run:comment:${platform}:${Date.now()}` };
}

export async function runJob(job: PostJob & { targets: FullTarget[] }): Promise<void> {
  // Defensive guard — only pending (approved & queued) jobs may run.
  // Drafts awaiting design approval must never publish, even if a stale
  // queue entry somehow fires (e.g. scheduler rehydrated before approval).
  if (job.status !== "pending") {
    console.warn(`[runner] job ${job.id} skipped — status '${job.status}' is not pending (approval gate)`);
    return;
  }

  // The atomic claim: of two deliveries of the same job, only the one that moves pending -> running goes on.
  const claim = await prisma.postJob.updateMany({ where: { id: job.id, status: "pending" }, data: { status: "running" } });
  if (claim.count !== 1) {
    console.warn(`[runner] job ${job.id} skipped — another run claimed it`);
    return;
  }

  if (job.dryRun) {
    console.log(`[runner] DRY RUN — job ${job.id} — no real API calls will be made`);
  }

  // Block execution if workspace subscription is on hold or cancelled
  if (job.workspaceId) {
    const ws = await prisma.workspace.findUnique({
      where: { id: job.workspaceId },
      select: { planStatus: true },
    });
    if (ws?.planStatus === "on_hold" || ws?.planStatus === "cancelled") {
      await prisma.postJobTarget.updateMany({
        where: { postJobId: job.id, status: "pending" },
        data: { status: "post_failed", error: `Your subscription is ${ws.planStatus === "on_hold" ? "on hold" : "cancelled"}, so this post was not sent. Update your plan on the Billing page, then send it again.` },
      });
      await prisma.postJob.updateMany({ where: { id: job.id, status: "running" }, data: { status: "failed" } });
      console.warn(`[runner] job ${job.id} skipped — workspace ${job.workspaceId} planStatus=${ws.planStatus}`);
      return;
    }
  }

  const content: JobContent & { canvasInstanceId?: unknown } = JSON.parse(job.content);

  // A post made in the Studio keeps its final pictures in the snapshot its admin approved, not in content.mediaUrls.
  // The approved snapshot is read by its exact id on every run (a retry included), never "the latest" and never a client's value.
  // A failed read leaves it null: the Canvas targets then fail with a reason below instead of the whole run throwing.
  // Which of the two pointers is set (approved by an admin, or the publish_ready snapshot of a workspace without review) decides the kind;
  // today's Team Mode is never read here. Both set is invalid: nothing is loaded and the source below fails closed.
  const snapshotRef = job.approvedSubmissionId && job.publishingSubmissionId ? null : job.approvedSubmissionId ?? job.publishingSubmissionId ?? null;
  let submission: ApprovedSubmission | null = null;
  if (snapshotRef) {
    try {
      submission = await prisma.contentSubmission.findUnique({
        where: { id: snapshotRef },
        select: { id: true, workspaceId: true, postJobId: true, status: true, canvasInstanceId: true, artifacts: true, content: true, commentText: true },
      });
    } catch (err) {
      console.error(`[runner] job ${job.id} could not load its bound submission ${snapshotRef}:`, err);
    }
  }
  // A Canvas (Path A) post publishes its approved snapshot, whatever the live post says now; a plain (Path B) post publishes the live post.
  const source = approvedPublishSource({ job, content, submission });
  const publish: JobContent = source.ok && source.pathA ? (source.content as JobContent) : content;
  // An unusable approved source publishes nothing from the live post: no live comment either, whatever state a target is in.
  const publishComment = !source.ok ? null : source.pathA ? source.commentText : job.commentText;
  const readFile = runnerStorage ? (url: string) => runnerStorage!.getBuffer(url) : undefined;

  // The accounts a group mirrors the post's source accounts to (Workspace Settings > Account groups) go out with it
  const mirrored = await withMirrorTargets(job.id, job.workspaceId, job.targets);
  job.targets = mirrored.targets;

  const claimed = new Map<string, number>(); // target id -> the attempts it was claimed at (its fence)
  const results = await Promise.allSettled(
    job.targets.map(async (target) => {
      const override = publish.perAccount?.[target.accountId];
      const resolution = await resolveTargetMedia({
        job,
        content,
        submission,
        platform: target.account.platform,
        readFile,
      });
      // ids, platform and counts only: never a URL or a token
      if (resolution.ok) {
        if (resolution.source === "canvas_artifact") {
          console.log(`[runner] job ${job.id} target ${target.id} ${target.account.platform}: approved submission ${resolution.submissionId}, ${resolution.artifactFormat} x${resolution.fileCount}`);
        }
      } else {
        console.error(`[runner] job ${job.id} target ${target.id} ${target.account.platform}: approved media unavailable (submission ${job.approvedSubmissionId ?? job.publishingSubmissionId ?? "none"}): ${resolution.error}`);
      }
      const effectiveContent = {
        text: override?.text ?? publish.text,
        mediaUrls: resolution.ok ? resolution.mediaUrls : [],
        ...(resolution.ok && resolution.media ? { media: resolution.media } : {}),
        altTexts: publish.altTexts,
        mediaType: publish.mediaType,
        youtubeType: publish.youtubeType,
        youtubeVideoUrl: publish.youtubeVideoUrl,
        youtubeThumbnailUrl: publish.youtubeThumbnailUrl,
        youtubeVisibility: publish.youtubeVisibility,
        youtubeTags: publish.youtubeTags,
        youtubeMadeForKids: publish.youtubeMadeForKids,
        locationId: publish.locationId,
        userTags: publish.userTags,
        collaborators: publish.collaborators,
        pixelfedSensitive: publish.pixelfedSensitive,
        pixelfedVisibility: publish.pixelfedVisibility,
        linkedinVisibility: publish.linkedinVisibility,
        blueskyLanguage: publish.blueskyLanguage,
        blueskyContentWarning: publish.blueskyContentWarning,
      };
      const effectiveComment = !source.ok ? null : override?.commentText !== undefined ? override.commentText : publishComment;
      // An approved Canvas design this channel cannot take (T7) is a failure with the reason, never a silent bad upload. The app's own routes
      // refuse it earlier; this is the backstop for a post that got here another way (the public API, MCP, a channel changed afterwards).
      // What the channel cannot take, on what is really published. Path A sends the approved artifact (its shape was checked by
      // selectArtifactMedia), so only the approved design's own rule applies; the post's mediaUrls are not what goes out. Path B sends the live files.
      const platforms = [target.account.platform];
      const designProblem = (resolution.ok && resolution.source === "canvas_artifact" ? designImageProblems(publish, platforms) : mediaProblems(publish, platforms)).join(" ") || null;
      return runTarget(target, effectiveContent, effectiveComment, job.dryRun, claimed, designProblem, resolution.ok ? null : resolution.error);
    })
  );
  results.forEach((r) => { if (r.status === "rejected") console.error(`[runner] job ${job.id} a target threw:`, r.reason); });

  // A target a crash or a thrown write left in `posting` is settled by what is known: marker not written = not sent, written = unknown.
  // Only the claims THIS run holds, each at its own fence: a newer claim of the same target (a recovery and a retry) is never settled here.
  if (claimed.size > 0) await settleInterrupted(prisma, { postJobId: job.id }, claimed);

  const updated = await prisma.postJobTarget.findMany({
    where: { postJobId: job.id },
    select: { status: true },
  });

  // Never finalize while a target is still waiting or posting: the job stays running and the stuck-job cron recovers it.
  const open = updated.some((t) => t.status === "pending" || t.status === "posting");
  const allDone = updated.every((t) => t.status === "comment_done" || t.status === "post_done");
  const anyFailed = updated.some((t) => t.status === "post_failed" || t.status === "comment_failed" || t.status === "post_unknown");
  const finalStatus = open ? "running" : anyFailed ? "failed" : allDone ? "done" : "running";
  if (finalStatus === "running") return;

  // Whoever moves running -> final owns the side effects: a second run (or a reconciliation) that lost this CAS sends nothing.
  const finalized = await prisma.postJob.updateMany({ where: { id: job.id, status: "running" }, data: { status: finalStatus } });
  if (finalized.count !== 1) {
    console.warn(`[runner] job ${job.id} was no longer running when it finished; no follow-up sent`);
    return;
  }

  // Spawn next repeat occurrence when this job succeeds
  if (finalStatus === "done" && !job.dryRun) {
    await spawnNextRepeat(job.id).catch((err) => {
      console.error(`[runner] job ${job.id} could not spawn its next occurrence:`, err);
      Sentry.captureException(err, { tags: { component: "runner", step: "repeat" }, extra: { postJobId: job.id } });
    });
  }

  // Send failure email for non-dryRun failed jobs
  if (finalStatus === "failed" && !job.dryRun) {
    const user = await prisma.user.findUnique({
      where: { id: job.userId },
      select: { email: true },
    });
    if (user?.email && job.scheduledFor) {
      // job.targets is as the job started; the statuses and reasons the targets just got are in the database
      const failedTargets = await prisma.postJobTarget.findMany({
        where: { postJobId: job.id, status: { in: ["post_failed", "comment_failed", "post_unknown"] } },
        select: { error: true, account: { select: { platform: true } } },
      });
      const platforms = failedTargets.map((t) => t.account.platform);
      const failures = failedTargets.flatMap((t) => (t.error ? [{ platform: t.account.platform, reason: t.error }] : []));
      sendPostFailedEmail(user.email, platforms, job.scheduledFor, job.id, failures).catch((err) => {
        console.warn(`[runner] failed to send failure email for job ${job.id}:`, err.message);
      });
    }
    // the bell as well, whether or not there is an e-mail address or a date to put in it
    if (job.workspaceId) await notify([{ workspaceId: job.workspaceId, userId: job.userId, kind: "post_failed", postJobId: job.id }]);
  }

  // Fire outbound webhook (silent fail — never affects job status)
  if (!job.dryRun) {
    const wsRow = job.workspaceId
      ? await prisma.workspace.findUnique({ where: { id: job.workspaceId }, select: { webhookUrl: true } })
      : null;
    if (wsRow?.webhookUrl && !isSsrfBlocked(wsRow.webhookUrl)) {
      const platforms = job.targets.map(t => t.account.platform);
      safeFetch(wsRow.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "post.published",
          postId: job.id,
          status: finalStatus,
          scheduledFor: job.scheduledFor,
          platforms,
          text: publish.text,
        }),
        totalTimeoutMs: 10_000, maxBytes: 5 * 1024 * 1024,
      }).then((r) => r.body?.cancel()).catch((err) => { // the answer is not read: close it so the socket is not held
        console.warn(`[runner] webhook delivery failed for job ${job.id}:`, err.message);
      });
    }
  }

  // The post's pictures stay in storage after it goes out. The content list and the dashboard show a published post's
  // design, and a repeating post's next occurrence copies the same files. Posts that failed are cleaned after 30 days
  // (cleanupCron.ts); a published post's files are not cleaned at all.
  // shortcut: storage grows with every published post, delete files of posts published long ago when it costs too much.
}

type TargetDb = { postJobTarget: Prisma.TransactionClient["postJobTarget"] };

/**
 * Settles targets a run left in `posting` (a crash, a killed worker, a thrown write): no "request sent" marker means the platform was
 * never asked (post_failed, safe to send again); a marker means it may have been (post_unknown, only a person resolves it).
 * `claims` (target id -> fence) limits it to the claims one run holds, matched on the attempts it claimed at; a caller with no claim
 * (the worker's catch, the stuck-job cron) settles every `posting` target of `where`.
 */
export async function settleInterrupted(db: TargetDb, where: Prisma.PostJobTargetWhereInput, claims?: ReadonlyMap<string, number>): Promise<void> {
  if (claims && claims.size === 0) return;
  const scope: Prisma.PostJobTargetWhereInput = claims ? { AND: [where, { OR: [...claims].map(([id, attempts]) => ({ id, attempts })) }] } : where;
  await db.postJobTarget.updateMany({
    where: { AND: [scope, { status: "posting", postRequestAt: null }] },
    data: { status: "post_failed", error: NOT_SENT },
  });
  const sent = await db.postJobTarget.findMany({
    where: { AND: [scope, { status: "posting", postRequestAt: { not: null } }] },
    select: { id: true, attempts: true, account: { select: { platform: true } } },
  });
  for (const t of sent) {
    await db.postJobTarget.updateMany({
      where: { id: t.id, status: "posting", attempts: t.attempts, postRequestAt: { not: null } },
      data: { status: "post_unknown", error: outcomeUnknownMessage(t.account.platform) },
    });
  }
}

/**
 * Creates the next occurrence of a repeating post that just finished. The caller owns the "this job became done" transition, so it
 * runs once per post; a second child for the same date is also refused here under a lock (a reconciliation racing the runner).
 * A Canvas (Path A) post repeats only while its design, its author and the approval setting still allow it, and the child is a plain
 * draft that must be submitted and approved again: it never carries an approval or a submission of the old one.
 */
export async function spawnNextRepeat(jobId: string): Promise<void> {
  const fullJob = await prisma.postJob.findUnique({
    where: { id: jobId },
    select: { repeatInterval: true, repeatEndsAt: true, repeatParentId: true, scheduledFor: true,
              content: true, commentText: true, userId: true, workspaceId: true, approvalStatus: true, requiresApprovedSubmission: true,
              targets: { select: { id: true, accountId: true, mirrored: true } } },
  });
  // Check workspace plan is still active before spawning next repeat
  const ws = fullJob?.workspaceId
    ? await prisma.workspace.findUnique({ where: { id: fullJob.workspaceId }, select: { plan: true, planStatus: true } })
    : null;
  const planActive = !ws || (!["cancelled", "on_hold"].includes(ws.planStatus) && getPlan(ws.plan).maxPostsPerMonth !== 0);
  if (!fullJob?.repeatInterval || !fullJob.scheduledFor || !planActive) return;

  const next = new Date(fullJob.scheduledFor);
  if (fullJob.repeatInterval === "daily")   next.setDate(next.getDate() + 1);
  if (fullJob.repeatInterval === "weekly")  next.setDate(next.getDate() + 7);
  if (fullJob.repeatInterval === "monthly") next.setMonth(next.getMonth() + 1);
  const endsAt = fullJob.repeatEndsAt;
  if (endsAt && next > endsAt) return;
  const parentId = fullJob.repeatParentId ?? jobId; // flat chain — always point to root

  const pathA = isCanvasJob(fullJob);
  if (pathA) {
    const why = await canvasRepeatProblem(fullJob.content, fullJob.workspaceId);
    if (why) {
      console.warn(`[runner] job ${jobId} repeat stopped: ${why.log}`);
      Sentry.captureMessage("canvas repeat stopped", { level: "warning", tags: { component: "runner", step: "repeat" }, extra: { postJobId: jobId, reason: why.log } });
      if (fullJob.workspaceId) {
        await notify([{ workspaceId: fullJob.workspaceId, userId: fullJob.userId, kind: "repeat_stopped", postJobId: jobId, note: why.note }]);
      }
      return;
    }
  }
  // Path B: jobs that went through design approval spawn their next occurrence as a draft awaiting review again — never straight into the queue.
  const needsApproval = !pathA && fullJob.approvalStatus != null;

  // The next occurrence shares this post's files. They are locked under the same locks a deleter takes, and this post must still exist
  // once they are (a delete of it may have just run and removed its files): a post that is gone is not repeated.
  const nextJob = await withUploads(
    contentMediaUrls(fullJob.content),
    (tx) => lockForCopy(tx, contentMediaUrls(fullJob.content), async (t) => !!(await t.postJob.findFirst({ where: { id: jobId }, select: { id: true } }))),
    async (db) => {
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"repeat:" + parentId}))`;
      if (await db.postJob.findFirst({ where: { repeatParentId: parentId, scheduledFor: next }, select: { id: true } })) return null;
      return db.postJob.create({
        data: {
          scheduledFor: next,
          status: needsApproval || pathA ? "draft" : "pending",
          approvalStatus: needsApproval ? "pending" : null,
          ...(needsApproval ? firstSubmission(fullJob.userId) : {}),
          ...(pathA ? { requiresApprovedSubmission: true } : {}),
          content: pathA ? fullJob.content : withoutCanvasKeys(fullJob.content),
          commentText: fullJob.commentText,
          userId: fullJob.userId,
          workspaceId: fullJob.workspaceId,
          repeatInterval: fullJob.repeatInterval,
          repeatEndsAt: endsAt,
          repeatParentId: parentId,
          // the mirror accounts are not copied: the group decides again when the next occurrence goes out
          targets: { create: fullJob.targets.filter(t => !t.mirrored).map(t => ({ accountId: t.accountId })) },
        },
      });
    },
    prisma,
    true,
  ).catch((err) => {
    if (err instanceof MediaUnavailable) return null; // the post was deleted while it ran: nothing to repeat
    throw err;
  });
  if (!nextJob) return;
  if (!needsApproval && !pathA) {
    await schedulePostJob(nextJob.id, next);
  }
  console.log(`[runner] spawned repeat job ${nextJob.id} (${fullJob.repeatInterval}) for ${next.toISOString()}` + (needsApproval || pathA ? " — awaiting design approval" : ""));
}

/** Why a Canvas post may not repeat (a log line, and a sentence for the author), or null when it may. Fails closed on anything unreadable. */
async function canvasRepeatProblem(content: string, workspaceId: string | null): Promise<{ log: string; note: string } | null> {
  const stop = (log: string, note: string) => ({ log, note: `The next occurrence was not created. ${note}` });
  if (!workspaceId) return stop("no workspace", "Create a new post from the template instead.");
  let instanceId: unknown = null;
  try { instanceId = (JSON.parse(content) as { canvasInstanceId?: unknown }).canvasInstanceId; } catch { /* unreadable: no design */ }
  const linkedId = canvasInstanceIdOf(instanceId);
  if (!linkedId) return stop("no canvas design link", "Its Canvas design is no longer linked. Create a new post from the template.");
  const design = await prisma.design.findFirst({
    where: { id: linkedId, workspaceId, kind: "instance", archivedAt: null },
    select: { createdByUserId: true },
  });
  if (!design) return stop("design missing or archived", "Its Canvas design was removed or archived. Create a new post from the template.");
  const member = design.createdByUserId
    ? await prisma.workspaceMember.findFirst({ where: { workspaceId, userId: design.createdByUserId }, select: { userId: true } })
    : null;
  if (!member) return stop("design creator is no longer a member", "The person who made its design is no longer in this workspace. Create a new post from the template.");
  return null;
}

type EffectiveContent = {
  text: string;
  mediaUrls: string[];
  media?: PublishMedia;
  altTexts?: string[];
  mediaType?: "post" | "reel" | "story";
  youtubeType?: "short" | "video";
  youtubeVideoUrl?: string;
  youtubeThumbnailUrl?: string;
  youtubeVisibility?: "public" | "unlisted" | "private";
  youtubeTags?: string[];
  youtubeMadeForKids?: boolean;
  linkedinVisibility?: "PUBLIC" | "CONNECTIONS";
  blueskyLanguage?: string;
  blueskyContentWarning?: string;
};

async function runTarget(
  target: FullTarget,
  content: EffectiveContent,
  commentText: string | null,
  dryRun: boolean,
  claimed: Map<string, number>,
  designProblem: string | null = null,
  mediaError: string | null = null
): Promise<void> {
  const adapter = getAdapter(target.account.platform);
  const platform = target.account.platform;

  if (target.status === "pending") {
    // The atomic target claim: only the run that moves pending -> posting at the attempts it read goes on. `attempts` is the fence.
    const won = await prisma.postJobTarget.updateMany({
      where: { id: target.id, status: "pending", attempts: target.attempts },
      data: { status: "posting", attempts: { increment: 1 }, postRequestAt: null }, // a marker from an earlier attempt must not outlive its claim
    });
    if (won.count !== 1) {
      console.warn(`[runner] target ${target.id} skipped — another run claimed it`);
      return;
    }
    const fence = target.attempts + 1;
    claimed.set(target.id, fence);
    // Every write of this phase matches the claim; 0 rows means the claim was lost (a recovery moved it on) and this run writes nothing.
    const settle = async (data: Prisma.PostJobTargetUpdateManyMutationInput): Promise<boolean> => {
      const r = await prisma.postJobTarget.updateMany({ where: { id: target.id, status: "posting", attempts: fence }, data });
      if (r.count !== 1) console.warn(`[runner] target ${target.id} lost its claim; its result was not written`);
      return r.count === 1;
    };
    const fail = (error: string) => settle({ status: "post_failed", error });

    // The approved design's files for this channel are missing or unusable: said as it is, first, before any platform is called
    if (mediaError) {
      await fail(mediaError);
      return;
    }
    // A post the platform would refuse for its length is stopped here, with the number, instead of by the platform's JSON.
    const tooLong = textLimitProblem(platform, content.text);
    if (tooLong) {
      await fail(tooLong);
      return;
    }
    if (designProblem) {
      await fail(designProblem);
      return;
    }

    let refreshedAccount: Account;
    try {
      refreshedAccount = dryRun
        ? target.account
        : await adapter.refreshTokenIfNeeded(target.account);
    } catch (err) {
      console.error(`[runner] token refresh failed for ${platform} (account ${target.accountId}):`, err);
      await fail(explainPublishError(platform, err));
      return;
    }

    // true once the "request about to be sent" marker is stored: from then on a failure may have happened after the platform got it
    let sent = false as boolean; // assigned by the marker below, which the compiler cannot see
    const markRequest = async () => {
      const r = await prisma.postJobTarget.updateMany({ where: { id: target.id, status: "posting", attempts: fence }, data: { postRequestAt: new Date() } });
      if (r.count !== 1) throw new Error("The post's claim was lost before it was sent.");
      sent = true;
    };
    // Every platform but LinkedIn (which marks from its hook, after its uploads) is marked right before its adapter: a marker that cannot be
    // written means nothing was sent, so the adapter is not called.
    if (!dryRun && platform !== "linkedin") {
      try {
        await markRequest();
      } catch (err) {
        console.error(`[runner] target ${target.id} could not store its request marker; ${platform} was not called:`, err);
        await fail(NOT_SENT);
        return;
      }
    }
    let postResult: PostResult;
    try {
      postResult = dryRun
        ? dryRunPostResult(platform)
        : await adapter.createPost(refreshedAccount, content, { beforePublish: markRequest });
    } catch (err) {
      console.error(`[runner] createPost failed for ${platform} (account ${target.accountId}):`, err);
      Sentry.captureException(err, {
        tags: { component: "runner", platform },
        extra: { postJobId: target.postJobId, accountId: target.accountId },
      });
      // After the marker, an outcome-unknown error or any error that is not the platform's plain refusal (PublishError) may follow a sent post.
      const unknown = platform === "linkedin" && sent && (err instanceof PublishOutcomeUnknown || !(err instanceof PublishError));
      // The raw answer is in the log and in Sentry above; the person is shown a sentence they can act on.
      if (unknown) await settle({ status: "post_unknown", error: outcomeUnknownMessage(platform) });
      else await fail(explainPublishError(platform, err));
      return;
    }

    const stored = JSON.stringify(postResult.replyContext);
    let recorded: boolean;
    try {
      recorded = await settle({ status: "post_done", platformPostId: postResult.platformPostId, replyContext: stored, error: null, publishedAt: new Date() });
    } catch (err) {
      // The platform has the post but we could not say so: the id is the only way to find it. The rethrow leaves the target `posting`,
      // and the marker makes the recovery settle it as post_unknown (never as "not sent").
      console.error(`[runner] ${platform} published target ${target.id} as ${postResult.platformPostId} but the result could not be stored:`, err);
      Sentry.captureException(err, {
        tags: { component: "runner", platform, step: "post_done" },
        extra: { postJobId: target.postJobId, accountId: target.accountId, targetId: target.id, platformPostId: postResult.platformPostId },
      });
      throw err;
    }
    if (!recorded) {
      console.warn(`[runner] ${platform} published target ${target.id} as ${postResult.platformPostId} but its claim was lost, so the id was not stored`);
      // The platform has the post and nothing records it: the id in Sentry is how a person finds it
      Sentry.captureMessage(`${platform} published a target whose claim was lost; its id was not stored`, {
        level: "error",
        tags: { component: "runner", platform, step: "post_done_claim_lost" },
        extra: { postJobId: target.postJobId, accountId: target.accountId, targetId: target.id, platformPostId: postResult.platformPostId },
      });
      return;
    }

    target = { ...target, status: "post_done", replyContext: stored };
  }

  // The post is already out (never sent again) but its approved source is gone, so there is no approved comment to add: say so, never comment.
  if (target.status === "post_done" && mediaError && !NO_COMMENT_PLATFORMS.has(target.account.platform)) {
    await setTargetStatus(target.id, "comment_failed", { error: `The post went out, but its first comment was not added: ${mediaError}` });
    return;
  }
  if (!commentText || target.status !== "post_done" || NO_COMMENT_PLATFORMS.has(target.account.platform)) return;

  // YouTube private videos don't accept API comments
  if (target.account.platform === "youtube" && content.youtubeVisibility === "private") return;

  const replyContext = target.replyContext ? JSON.parse(target.replyContext) : null;
  if (!replyContext) {
    await setTargetStatus(target.id, "comment_failed", {
      error: "The post went out, but we lost track of it, so the first comment could not be added. Add the comment on the platform itself.",
    });
    return;
  }

  let refreshedAccount: Account;
  try {
    refreshedAccount = dryRun
      ? target.account
      : await adapter.refreshTokenIfNeeded(target.account);
  } catch (err) {
    console.error(`[runner] token refresh failed for ${target.account.platform} (account ${target.accountId}):`, err);
    await setTargetStatus(target.id, "comment_failed", { error: explainPublishError(target.account.platform, err) });
    return;
  }

  try {
    if (!dryRun) {
      await adapter.createComment(refreshedAccount, replyContext, commentText);
    } else {
      dryRunCommentResult(target.account.platform); // simulated — no API call
    }
    await setTargetStatus(target.id, "comment_done", {});
  } catch (err) {
    Sentry.captureException(err, {
      tags: { component: "runner", platform: target.account.platform, step: "createComment" },
      extra: { postJobId: target.postJobId, accountId: target.accountId },
    });
    console.error(`[runner] createComment failed for ${target.account.platform} (account ${target.accountId}):`, err);
    await setTargetStatus(target.id, "comment_failed", { error: explainPublishError(target.account.platform, err) });
  }
}

async function setTargetStatus(
  id: string,
  status: string,
  extra: { error?: string }
): Promise<void> {
  await prisma.postJobTarget.update({
    where: { id },
    data: { status, error: extra.error ?? null },
  });
}
