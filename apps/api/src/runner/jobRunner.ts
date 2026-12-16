/**
 * Job runner — processes a single PostJob end-to-end.
 *
 * State machine per PostJobTarget:
 *   pending → (createPost) → post_done → (createComment?) → comment_done
 *                         ↘ post_failed
 *                                       ↘ comment_failed
 *
 * Dry-run mode (PostJob.dryRun = true):
 *   Skips all real platform API calls. Simulates success with fake IDs.
 *   Everything else runs for real — BullMQ, DB state machine, retries.
 *   Use this to verify the full scheduling flow without posting anything.
 */

import * as Sentry from "@sentry/node";
import type { PostJob, PostJobTarget, Account } from "@prisma/client";
import { getAdapter } from "../adapters/index.js";
import { prisma } from "../lib/prisma.js";
import { schedulePostJob } from "../lib/queue.js";
import { firstSubmission } from "../lib/submitStamp.js";
import { isSsrfBlocked } from "../lib/ssrf.js";
import { safeFetch } from "../lib/safeFetch.js";
import { MediaUnavailable, lockForCopy, withUploads } from "../lib/mediaDelete.js";
import { contentMediaUrls } from "../lib/mediaUrl.js";
import { getPlan } from "../lib/plans.js";
import { sendPostFailedEmail } from "../lib/mailer.js";
import { notify } from "../lib/notifications.js";
import { explainPublishError, textLimitProblem } from "../lib/publishError.js";
import { withoutCanvasKeys } from "../lib/jobEditRules.js";
import { withMirrorTargets } from "../lib/mirroring.js";
import type { PostResult, CommentResult } from "../adapters/types.js";
import { mediaProblems } from "../lib/platformMedia.js";
import { artifactsOf, publishedFiles } from "../lib/publishedMedia.js";

const MAX_ATTEMPTS = 3;

type FullTarget = PostJobTarget & { account: Account };
type PerAccountOverride = { text?: string; commentText?: string };
type JobContent = {
  text: string;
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

  await prisma.postJob.update({
    where: { id: job.id },
    data: { status: "running" },
  });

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
        where: { postJobId: job.id },
        data: { status: "post_failed", error: `Your subscription is ${ws.planStatus === "on_hold" ? "on hold" : "cancelled"}, so this post was not sent. Update your plan on the Billing page, then send it again.` },
      });
      await prisma.postJob.update({ where: { id: job.id }, data: { status: "failed" } });
      console.warn(`[runner] job ${job.id} skipped — workspace ${job.workspaceId} planStatus=${ws.planStatus}`);
      return;
    }
  }

  const content: JobContent & { canvasInstanceId?: unknown } = JSON.parse(job.content);

  // A post made in the Studio keeps its final pictures in the snapshot its admin approved, not in content.mediaUrls (lib/publishedMedia.ts)
  const approved = typeof content.canvasInstanceId === "string"
    ? artifactsOf((await prisma.contentSubmission.findFirst({ where: { postJobId: job.id, status: "approved" }, orderBy: { number: "desc" }, select: { artifacts: true } }))?.artifacts)
    : null;

  // The accounts a group mirrors the post's source accounts to (Workspace Settings > Account groups) go out with it
  const mirrored = await withMirrorTargets(job.id, job.workspaceId, job.targets);
  job.targets = mirrored.targets;

  await Promise.allSettled(
    job.targets.map((target) => {
      const override = content.perAccount?.[target.accountId];
      const effectiveContent = {
        text: override?.text ?? content.text,
        mediaUrls: publishedFiles(content, target.account.platform, approved),
        altTexts: content.altTexts,
        mediaType: content.mediaType,
        youtubeType: content.youtubeType,
        youtubeVideoUrl: content.youtubeVideoUrl,
        youtubeThumbnailUrl: content.youtubeThumbnailUrl,
        youtubeVisibility: content.youtubeVisibility,
        youtubeTags: content.youtubeTags,
        youtubeMadeForKids: content.youtubeMadeForKids,
        locationId: content.locationId,
        userTags: content.userTags,
        collaborators: content.collaborators,
        pixelfedSensitive: content.pixelfedSensitive,
        pixelfedVisibility: content.pixelfedVisibility,
        linkedinVisibility: content.linkedinVisibility,
        blueskyLanguage: content.blueskyLanguage,
        blueskyContentWarning: content.blueskyContentWarning,
      };
      const effectiveComment = override?.commentText !== undefined ? override.commentText : job.commentText;
      // An approved Canvas design this channel cannot take (T7) is a failure with the reason, never a silent bad upload. The app's own routes
      // refuse it earlier; this is the backstop for a post that got here another way (the public API, MCP, a channel changed afterwards).
      const designProblem = mediaProblems(content, [target.account.platform]).join(" ") || null;
      return runTarget(target, effectiveContent, effectiveComment, job.dryRun, designProblem);
    })
  );

  const updated = await prisma.postJobTarget.findMany({
    where: { postJobId: job.id },
    select: { status: true },
  });

  const allDone = updated.every((t) =>
    t.status === "comment_done" || t.status === "post_done"
  );
  const anyPostFailed = updated.some((t) => t.status === "post_failed");
  const anyCommentFailed = updated.some((t) => t.status === "comment_failed");
  const anyFailed = anyPostFailed || anyCommentFailed;

  const finalStatus = allDone && !anyFailed ? "done" : anyFailed ? "failed" : "running";
  await prisma.postJob.update({ where: { id: job.id }, data: { status: finalStatus } });

  // Spawn next repeat occurrence when this job succeeds
  if (finalStatus === "done" && !job.dryRun) {
    const fullJob = await prisma.postJob.findUnique({
      where: { id: job.id },
      select: { repeatInterval: true, repeatEndsAt: true, repeatParentId: true, scheduledFor: true,
                content: true, commentText: true, userId: true, workspaceId: true, approvalStatus: true,
                targets: { select: { id: true, accountId: true, mirrored: true } } },
    });
    // Check workspace plan is still active before spawning next repeat
    const ws = fullJob?.workspaceId
      ? await prisma.workspace.findUnique({ where: { id: fullJob.workspaceId }, select: { plan: true, planStatus: true } })
      : null;
    const planActive = !ws || (!["cancelled", "on_hold"].includes(ws.planStatus) && getPlan(ws.plan).maxPostsPerMonth !== 0);
    // Jobs that went through design approval spawn their next occurrence as a
    // draft awaiting review again — never straight into the queue.
    const needsApproval = fullJob?.approvalStatus != null;
    if (fullJob?.repeatInterval && fullJob.scheduledFor && planActive) {
      const next = new Date(fullJob.scheduledFor);
      if (fullJob.repeatInterval === "daily")   next.setDate(next.getDate() + 1);
      if (fullJob.repeatInterval === "weekly")  next.setDate(next.getDate() + 7);
      if (fullJob.repeatInterval === "monthly") next.setMonth(next.getMonth() + 1);

      const endsAt = fullJob.repeatEndsAt;
      if (!endsAt || next <= endsAt) {
        const parentId = fullJob.repeatParentId ?? job.id; // flat chain — always point to root
        // The next occurrence shares this post's files. They are locked under the same locks a deleter takes, and this post must still exist
        // once they are (a delete of it may have just run and removed its files): a post that is gone is not repeated.
        const nextJob = await withUploads(
          contentMediaUrls(fullJob.content),
          (tx) => lockForCopy(tx, contentMediaUrls(fullJob.content), async (t) => !!(await t.postJob.findFirst({ where: { id: job.id }, select: { id: true } }))),
          (db) =>
            db.postJob.create({
              data: {
                scheduledFor: next,
                status: needsApproval ? "draft" : "pending",
                approvalStatus: needsApproval ? "pending" : null,
                ...(needsApproval ? firstSubmission(fullJob.userId) : {}),
                content: withoutCanvasKeys(fullJob.content),
                commentText: fullJob.commentText,
                userId: fullJob.userId,
                workspaceId: fullJob.workspaceId,
                repeatInterval: fullJob.repeatInterval,
                repeatEndsAt: endsAt,
                repeatParentId: parentId,
                // the mirror accounts are not copied: the group decides again when the next occurrence goes out
                targets: { create: fullJob.targets.filter(t => !t.mirrored).map(t => ({ accountId: t.accountId })) },
              },
            }),
        ).catch((err) => {
          if (err instanceof MediaUnavailable) return null; // the post was deleted while it ran: nothing to repeat
          throw err;
        });
        if (!nextJob) return;
        if (!needsApproval) {
          await schedulePostJob(nextJob.id, next);
        }
        console.log(`[runner] spawned repeat job ${nextJob.id} (${fullJob.repeatInterval}) for ${next.toISOString()}` + (needsApproval ? " — awaiting design approval" : ""));
      }
    }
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
        where: { postJobId: job.id, status: { in: ["post_failed", "comment_failed"] } },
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
          text: content.text,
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

type EffectiveContent = {
  text: string;
  mediaUrls: string[];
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
  designProblem: string | null = null
): Promise<void> {
  const adapter = getAdapter(target.account.platform);

  if (target.status === "pending") {
    if (target.attempts >= MAX_ATTEMPTS) {
      await setTargetStatus(target.id, "post_failed", { error: "We tried to post this three times and it did not go through. Check your connection on the Accounts page, then send it again." });
      return;
    }

    await prisma.postJobTarget.update({
      where: { id: target.id },
      data: { attempts: { increment: 1 } },
    });

    // A post the platform would refuse for its length is stopped here, with the number, instead of by the platform's JSON.
    const tooLong = textLimitProblem(target.account.platform, content.text);
    if (tooLong) {
      await setTargetStatus(target.id, "post_failed", { error: tooLong });
      return;
    }
    if (designProblem) {
      await setTargetStatus(target.id, "post_failed", { error: designProblem });
      return;
    }

    let refreshedAccount: Account;
    try {
      refreshedAccount = dryRun
        ? target.account
        : await adapter.refreshTokenIfNeeded(target.account);
    } catch (err) {
      console.error(`[runner] token refresh failed for ${target.account.platform} (account ${target.accountId}):`, err);
      await setTargetStatus(target.id, "post_failed", { error: explainPublishError(target.account.platform, err) });
      return;
    }

    let postResult: PostResult;
    try {
      postResult = dryRun
        ? dryRunPostResult(target.account.platform)
        : await adapter.createPost(refreshedAccount, content);
    } catch (err) {
      console.error(`[runner] createPost failed for ${target.account.platform} (account ${target.accountId}):`, err);
      Sentry.captureException(err, {
        tags: { component: "runner", platform: target.account.platform },
        extra: { postJobId: target.postJobId, accountId: target.accountId },
      });
      // The raw answer is in the log and in Sentry above; the person is shown a sentence they can act on.
      await setTargetStatus(target.id, "post_failed", { error: explainPublishError(target.account.platform, err) });
      return;
    }

    await prisma.postJobTarget.update({
      where: { id: target.id },
      data: {
        status: "post_done",
        platformPostId: postResult.platformPostId,
        replyContext: JSON.stringify(postResult.replyContext),
        error: null,
      },
    });

    target = { ...target, status: "post_done", replyContext: JSON.stringify(postResult.replyContext) };
  }

  // Platforms that don't support first comments
  const NO_COMMENT_PLATFORMS = new Set(["pinterest", "telegram", "tumblr", "linkedin", "tiktok"]);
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
