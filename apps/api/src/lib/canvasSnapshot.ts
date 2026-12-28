/**
 * The ONE implementation of "freeze what the Studio drew into an immutable ContentSubmission", shared by
 *   - POST /jobs/:id/submit (status `pending`: an admin will review it) and
 *   - POST /jobs/:id/schedule in a workspace without review (status `publish_ready`: nobody reviews it, it is only what gets published).
 * The caller owns the guarded write of the post (it must run first, so the post row is held); this checks the Studio's package and
 * writes the snapshot from the post as it is NOW, inside the same transaction.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { readInstanceOverrides } from "./canvas.js";
import { ARTIFACT_PLATFORMS, artifactBytesProblem, artifactProblem, artifactUrls, type SubmissionArtifact } from "./contentSubmission.js";
import type { StorageAdapter } from "./storage.js";
import { contentMediaUrls } from "./mediaUrl.js";
import { mediaProblems } from "./platformMedia.js";
import { missingForReview } from "./submitReadiness.js";
import { POST_CHANGED } from "./jobEditRules.js";
import { refuse, type Refusal } from "./canvasHttp.js";
import { canvasInstanceIdOf } from "./canvasInstanceId.js";
import { buildSlideTargets, reviewOriginOf, targetCreateInput, type ReviewOrigin } from "./reviewTargets.js";
import { dropPostDrafts } from "./reviewDraftsTx.js";

/** The post's content JSON as an object; empty when it is missing or broken. */
export function contentFields(content: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(content) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

type ReadinessJob = { scheduledFor: Date | null; content: string; targets: { account: { platform: string } | null }[] };

/** Input for missingForReview from a job row, plus a display title for reports. */
export function readinessInput(job: ReadinessJob) {
  let title = "Untitled";
  try {
    const c = JSON.parse(job.content) as { title?: string; text?: string };
    title = c.title?.trim() || c.text?.trim() || "Untitled";
  } catch { /* keep fallback */ }
  return {
    title,
    scheduledFor: job.scheduledFor,
    content: job.content,
    targetPlatforms: job.targets.map((t) => t.account?.platform).filter((p): p is string => !!p),
  };
}

/** A refusal found inside the snapshot's transaction: throwing it rolls the whole write back. */
export class SnapshotRefused extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown>) { super(String(body.error)); }
}

/** `slideIds` are the stored deck's stable slide ids at `version` (absent on a deck saved before they existed); only for the review targets' internal sourceKey. */
export type Deck = { format: "single" | "carousel"; slides: number; version: number; slideIds?: readonly string[] };

/**
 * The Canvas design a post opened from a template, at the version the Studio drew its files from. `instanceId` is null for a post with no
 * Canvas link (Path B). A post that was a Canvas post and lost its link is refused (nothing the worker may publish would be left).
 */
export async function resolveDeck(input: {
  workspaceId: string;
  content: Record<string, unknown>;
  requiresApprovedSubmission: boolean;
  instanceVersion: number | undefined;
}): Promise<{ instanceId: string | null; deck: Deck | null } | Refusal> {
  const instanceId = canvasInstanceIdOf(input.content.canvasInstanceId);
  if (instanceId) {
    const instance = await prisma.design.findFirst({ where: { id: instanceId, workspaceId: input.workspaceId, kind: "instance" }, select: { version: true, overrides: true } });
    const overrides = instance ? readInstanceOverrides(instance.overrides) : null;
    if (!instance || !overrides) return refuse(409, "The design this post uses is gone. Open the Studio again.", "STALE_INSTANCE");
    if (input.instanceVersion === undefined) return refuse(422, "Open the Studio and send the design's final files with the post.", "ARTIFACTS_REQUIRED");
    if (input.instanceVersion !== instance.version) return refuse(409, "The design changed. Open the Studio and send it again.", "STALE_DESIGN");
    return { instanceId, deck: { format: overrides.format, slides: overrides.slides, version: instance.version, ...(overrides.slideIds ? { slideIds: overrides.slideIds } : {}) } };
  }
  if (input.requiresApprovedSubmission) {
    // It was a Canvas post and its link is gone: sending it plain would leave nothing the worker may publish
    return refuse(409, "This post's Canvas design link was removed. Open the Studio again to send it.", "STALE_INSTANCE");
  }
  return { instanceId: null, deck: null };
}

/** The Studio's files: one per channel that takes them, the right shape for the design, and the right bytes. Null when all is well. */
export async function artifactsRefusal(
  storage: StorageAdapter,
  deck: Deck,
  platforms: ReadonlySet<string>,
  artifacts: readonly SubmissionArtifact[],
): Promise<Refusal | null> {
  const covered = new Set(artifacts.map((a) => a.platform));
  const uncovered = ARTIFACT_PLATFORMS.filter((p) => platforms.has(p) && !covered.has(p));
  if (uncovered.length > 0 || artifacts.length === 0) return refuse(422, "Open the Studio and send the design's final files with the post.", "ARTIFACTS_REQUIRED");
  for (const artifact of artifacts) {
    const problem = artifactProblem(artifact, { platforms, format: deck.format, slides: deck.slides });
    if (problem) return refuse(422, problem, "ARTIFACTS_INVALID");
  }
  return artifactBytesProblem(storage, artifacts);
}

/**
 * Inside the caller's transaction, AFTER its guarded write of the post (that write holds the row, so an edit that arrives now waits and then
 * finds the post moved): reads the post as it is now, re-checks it, and writes the immutable snapshot from it. Never from the read made
 * before the transaction. `pending` replaces a snapshot still waiting; `publish_ready` is born with no reviewer, no time and no note.
 */
export async function createSnapshot(
  tx: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    postJobId: string;
    userId: string;
    status: "pending" | "publish_ready";
    instanceId: string | null;
    platforms: ReadonlySet<string>;
    deck: Deck | null;
    artifacts: readonly SubmissionArtifact[];
    /** Explicit workflow origin of the post (`reviewOriginOf`, from its persisted signals): decides which review slide targets a `pending` snapshot gets (re-checked against the fresh post). Ignored for `publish_ready`. */
    reviewOrigin: ReviewOrigin;
  },
) {
  const { workspaceId, postJobId, instanceId, platforms, deck, artifacts } = input;
  const fresh = await tx.postJob.findUniqueOrThrow({
    where: { id: postJobId },
    select: { scheduledFor: true, content: true, commentText: true, requiresApprovedSubmission: true, designSource: true, designRequest: { select: { id: true } }, targets: { select: { accountId: true, account: { select: { platform: true, displayName: true } } } } },
  });
  const freshStored = contentFields(fresh.content);
  const freshPlatforms = [...new Set(readinessInput(fresh).targetPlatforms)];
  const freshMissing = missingForReview(readinessInput(fresh));
  if (freshMissing.length > 0) {
    throw new SnapshotRefused(422, { error: `Complete the required fields first: ${freshMissing.join(", ")}.`, code: "INCOMPLETE", missing: freshMissing });
  }
  const freshProblems = mediaProblems(fresh.content, freshPlatforms);
  if (freshProblems.length > 0) throw new SnapshotRefused(409, { error: freshProblems.join(" "), code: "DESIGN_IMAGE_INCOMPATIBLE", problems: freshProblems });
  // The Studio's files were checked for the design and the channels read earlier: they must still be the post's
  const freshInstance = canvasInstanceIdOf(freshStored.canvasInstanceId);
  if (freshInstance !== instanceId || freshPlatforms.length !== platforms.size || freshPlatforms.some((p) => !platforms.has(p))) throw new SnapshotRefused(409, POST_CHANGED);
  // The origin the review targets are built for must still be the post's (a DesignRequest or a marker that appeared since means the post moved)
  if (input.status === "pending") {
    const freshOrigin = reviewOriginOf({
      canvasInstanceId: freshStored.canvasInstanceId, canvasTemplateId: freshStored.canvasTemplateId, canvasDesigns: freshStored.canvasDesigns,
      designSource: fresh.designSource, hasDesignRequest: !!fresh.designRequest, requiresApprovedSubmission: fresh.requiresApprovedSubmission,
    });
    if (freshOrigin !== input.reviewOrigin) throw new SnapshotRefused(409, POST_CHANGED);
  }
  // A snapshot still waiting is replaced by either kind (a post scheduled without review leaves no stale one waiting). One sent back keeps its "changes_requested" and its note.
  await tx.contentSubmission.updateMany({ where: { postJobId, status: "pending" }, data: { status: "superseded" } });
  // ...and so are the Admin's saved Design comment drafts on it: they never pass into the next round
  await dropPostDrafts(tx, workspaceId, postJobId);
  const last = await tx.contentSubmission.findFirst({ where: { postJobId }, orderBy: { number: "desc" }, select: { number: true } });
  // Only a snapshot waiting for review gets slide targets (a publish_ready one is never commented on). They come from the snapshot being written (the same content, artifacts and deck), never from the live design. A nested
  // create: the rows are written by the same statement chain as the submission, so a failure rolls both back with the caller's transaction.
  const reviewTargets = input.status !== "pending" ? [] : buildSlideTargets(
    { content: freshStored, canvasInstanceId: instanceId, instanceVersion: deck?.version ?? null, artifacts },
    { origin: input.reviewOrigin, canvasSlideIds: deck?.slideIds ? { version: deck.version, ids: deck.slideIds } : null },
  );
  return tx.contentSubmission.create({
    data: {
      workspaceId,
      postJobId,
      number: (last?.number ?? 0) + 1,
      status: input.status,
      content: freshStored as Prisma.InputJsonValue,
      commentText: fresh.commentText,
      targets: fresh.targets.map((t) => ({ accountId: t.accountId, platform: t.account?.platform ?? "unknown", displayName: t.account?.displayName ?? "" })) as Prisma.InputJsonValue,
      canvasInstanceId: instanceId,
      instanceVersion: deck?.version ?? null,
      artifacts: artifacts as unknown as Prisma.InputJsonValue,
      // Painting a preview over one of these files must not let the detach or the cleanup delete it.
      mediaUrls: [...new Set([...artifactUrls(artifacts), ...contentMediaUrls(fresh.content)])],
      submittedByUserId: input.userId,
      ...(reviewTargets.length > 0 ? { reviewTargets: { create: targetCreateInput(reviewTargets, { workspaceId, postJobId }) } } : {}),
    },
  });
}
