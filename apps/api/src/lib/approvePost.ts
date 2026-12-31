/**
 * Approving a draft and scheduling it: the ONE implementation behind POST /jobs/:id/schedule, POST /jobs/review-bulk, the public API's
 * approve and MCP's approve_draft, so a rule added here reaches all four. The caller checks who may ask (role, own post, forced draft,
 * the date); this checks the post: visibility, design request, plan, design/channel fit, and for a post in review the EXACT pending
 * submission, bound to the post in the same transaction as the draft -> pending change. A client never names the submission.
 */
import { prisma } from "./prisma.js";
import { schedulePostJob } from "./queue.js";
import { isDraftVisibleTo } from "./auth/withAuth.js";
import { enforcePlan } from "./enforcePlan.js";
import { promoteRefusal } from "./promoteGate.js";
import { mediaProblems } from "./platformMedia.js";
import { logActivity, promotionAction } from "./postActivity.js";
import { ARTIFACT_PLATFORMS, artifactUrls, type SubmissionArtifact } from "./contentSubmission.js";
import { CANVAS_SNAPSHOT_REQUIRED } from "./canvasApproval.js";
import { isRefusal, type Refusal } from "./canvasHttp.js";
import { notify } from "./notifications.js";
import { attachUploads, mediaProblem } from "./mediaDelete.js";
import type { StorageAdapter } from "./storage.js";
import { CLEARED_REVIEW, hasStaleReview } from "./jobEditRules.js";
import { SnapshotRefused, artifactsRefusal, contentFields, createSnapshot, resolveDeck, type Deck } from "./canvasSnapshot.js";
import { canvasInstanceOf, isCanvasPost, selectArtifactMedia } from "../runner/submissionMedia.js";
import { dropPostDrafts } from "./reviewDraftsTx.js";
import { templateFormatRefusal } from "./postTemplateFormat.js";

export { contentFields };

export const TARGET_SELECT = {
  id: true, accountId: true, status: true,
  platformPostId: true, error: true, attempts: true,
  account: { select: { platform: true, displayName: true, avatarUrl: true } },
};

/** A post that is about to move toward publishing cannot carry an approved design a channel cannot take: say which and why (409), never publish it silently. */
export const incompatible = (content: unknown, platforms: Iterable<string>) => {
  const problems = mediaProblems(content, platforms);
  return problems.length === 0 ? null : { status: 409, body: { error: problems.join(" "), code: "DESIGN_IMAGE_INCOMPATIBLE", problems } };
};

/** Another answer got to the post first (two approvers at the same moment): the write's WHERE no longer matched. */
export const ALREADY_ANSWERED: Refusal = { status: 409, body: { error: "Someone else already answered this post.", code: "ALREADY_ANSWERED" } };
export const isNoRow = (err: unknown) => (err as { code?: string } | null)?.code === "P2025";
export const SUBMISSION_MISSING: Refusal = { status: 409, body: { error: "This post uses a Canvas design but has no submitted design to publish. Send it for review again from Canvas Studio.", code: "SUBMISSION_MISSING" } };
const SUBMISSION_AMBIGUOUS: Refusal = { status: 409, body: { error: "This post has more than one submission waiting. Send it back and have it submitted again.", code: "SUBMISSION_AMBIGUOUS" } };
const SUBMISSION_MISMATCH: Refusal = { status: 409, body: { error: "The submitted design is not the Canvas design this post uses. Send the post back and have the design submitted again.", code: "SUBMISSION_MISMATCH" } };
/** The snapshot's channel list names exactly these accounts. A snapshot that holds no readable list passes (older rows). */
function sameAccounts(snapshot: unknown, current: string[]): boolean {
  if (!Array.isArray(snapshot)) return true;
  const ids = snapshot.map((t) => (t as { accountId?: unknown } | null)?.accountId);
  if (!ids.every((id): id is string => typeof id === "string")) return true;
  const a = new Set(ids);
  return a.size === new Set(current).size && current.every((id) => a.has(id));
}
/** A refusal thrown inside the approval transaction so everything it wrote rolls back; approvePost hands it back as the answer. */
class Refused extends Error {
  constructor(readonly refusal: Refusal) { super(refusal.body.error); }
}

/**
 * What the Studio sends with a schedule request. Only used by a Canvas draft in a workspace WITHOUT review: its files become the post's
 * `publish_ready` snapshot. Every other caller (the public API, MCP, review-bulk) sends none, and a Canvas draft then answers
 * CANVAS_SNAPSHOT_REQUIRED. A client never names a submission: no id is read from the request.
 */
export type SnapshotInput = { storage?: StorageAdapter; instanceVersion?: number; artifacts?: SubmissionArtifact[] };

/**
 * Approve a post waiting in review (or promote a plain draft) and schedule it. A refusal comes back as a status and a body; the caller
 * sends it (or reports it per post). `queued` is false when the post was approved and committed but the queue could not take it:
 * nothing is rolled back, the stuck-job cron queues it again.
 */
export async function approvePost(userId: string, workspaceId: string, role: string | null, approvalRequired: boolean, id: string, scheduledFor: Date, snapshotInput: SnapshotInput = {}): Promise<Refusal | { job: unknown; queued: boolean }> {
  const job = await prisma.postJob.findFirst({ where: { id, workspaceId }, select: { status: true, approvalStatus: true, approvedSubmissionId: true, publishingSubmissionId: true, requiresApprovedSubmission: true, userId: true, submittedById: true, content: true, designRequest: { select: { status: true } }, targets: { select: { id: true, accountId: true, account: { select: { platform: true } } } } } });
  // Other people's plain drafts are hidden from approvers — only in-review ones can be promoted
  if (!job || !isDraftVisibleTo(role, userId, job, approvalRequired)) return { status: 404, body: { error: "Job not found" } };
  if (job.status !== "draft") return { status: 409, body: { error: "Only draft jobs can be scheduled" } };
  const canvasPost = isCanvasPost(job, contentFields(job.content));
  const postCanvas = canvasInstanceOf(contentFields(job.content));
  // Approval OFF, a Canvas draft: nobody can answer a review here, so a review state left by an earlier team mode (waiting, or sent back) is not
  // a reason to refuse; it is cleared below with the fresh snapshot. The design-request check still applies, as for any plain draft.
  const staleReview = !approvalRequired && canvasPost;
  // Approval OFF, a plain (Path B) draft: same idea. Nobody can answer a review, so a pending/rejected/approved left by an earlier team mode is
  // normalized at this write (cleared, never forged as an approval) and the post schedules as the author's own. Approval ON is untouched.
  const plainNoReview = !approvalRequired && !canvasPost;
  // The design is with the designer, or there is no account to post to (approving a post already in review is unaffected)
  // A sent-back Path B draft stays refused (CHANGES_REQUESTED) until a real content edit clears the rejection (PATCH, CLEARED_REVIEW)
  const refused = promoteRefusal(staleReview || (plainNoReview && job.approvalStatus !== "rejected") ? { ...job, approvalStatus: null } : job, approvalRequired);
  if (refused) return refused;
  // Approving also publishes: an approved Canvas design a channel cannot take is refused here, with the reason
  const designBlocked = incompatible(job.content, job.targets.flatMap((t) => (t.account ? [t.account.platform] : [])));
  if (designBlocked) return designBlocked;
  // ...and so is a Content Format that contradicts the template the post is linked to
  // (early answer; repeated on the fresh content in the approval transaction below, and never exempt for a legacy mismatch)
  const formatRefused = await templateFormatRefusal(prisma, workspaceId, contentFields(job.content));
  if (formatRefused) return formatRefused;

  const blocked = await enforcePlan(userId, workspaceId, "scheduling");
  if (blocked) return { status: 402, body: blocked };

  // Approval OFF: nothing can approve a Canvas post. A Canvas draft is always scheduled from a FRESH publish_ready snapshot of what the Studio
  // drew (made below, in the scheduling transaction), whatever pointer or review state an earlier team mode left on it.
  let snap: { instanceId: string; deck: Deck; artifacts: SubmissionArtifact[] } | null = null;
  if (staleReview) {
    const { storage, instanceVersion, artifacts } = snapshotInput;
    if (!storage || instanceVersion === undefined || !artifacts?.length) return CANVAS_SNAPSHOT_REQUIRED;
    const resolved = await resolveDeck({ workspaceId, content: contentFields(job.content), requiresApprovedSubmission: job.requiresApprovedSubmission, instanceVersion });
    if (isRefusal(resolved)) return resolved;
    if (!resolved.instanceId || !resolved.deck) return CANVAS_SNAPSHOT_REQUIRED;
    const bad = await artifactsRefusal(storage, resolved.deck, new Set(job.targets.flatMap((t) => (t.account ? [t.account.platform] : []))), artifacts);
    if (bad) return bad;
    snap = { instanceId: resolved.instanceId, deck: resolved.deck, artifacts };
  } else if (job.approvalStatus !== "pending" && canvasPost) {
    if (!job.approvedSubmissionId) return SUBMISSION_MISSING;
    // Already approved before: the bound snapshot must still be this post's approved one, for the design the post uses now
    const bound = await prisma.contentSubmission.findUnique({ where: { id: job.approvedSubmissionId }, select: { postJobId: true, workspaceId: true, status: true, canvasInstanceId: true } });
    if (!bound || bound.postJobId !== id || bound.workspaceId !== workspaceId || bound.status !== "approved") return SUBMISSION_MISSING;
    if (!postCanvas || bound.canvasInstanceId !== postCanvas) return SUBMISSION_MISMATCH;
  }
  const platforms = [...new Set(job.targets.flatMap((t) => (t.account ? [t.account.platform] : [])))];

  const now = new Date();
  // The write carries the state it was checked in: of two approvers (or an approve and a reject) at the same moment, one wins and
  // the other finds no row, so a post is never both scheduled and sent back.
  const updated = await prisma.$transaction(async (tx) => {
    // The exact snapshot being approved is bound to the post here, in the same transaction: the worker reads media from it, never "the latest".
    let bound: string | null = null;
    if (!snap && !plainNoReview && job.approvalStatus === "pending") {
      const pending = await tx.contentSubmission.findMany({
        where: { postJobId: id, workspaceId, status: "pending" },
        select: { id: true, workspaceId: true, postJobId: true, status: true, canvasInstanceId: true, artifacts: true, targets: true },
      });
      if (pending.length > 1) throw new Refused(SUBMISSION_AMBIGUOUS);
      const sub = pending[0] ?? null;
      if (isCanvasPost(job, contentFields(job.content), sub)) {
        if (!sub) throw new Refused(SUBMISSION_MISSING);
        // The waiting snapshot must be of the design this post uses, both named (a null on either side counts as another design)
        if (!postCanvas || sub.canvasInstanceId !== postCanvas) throw new Refused(SUBMISSION_MISMATCH);
        // ...and for the channels it was sent for: a post whose accounts changed since is not the post the reviewer saw (a snapshot with no list, an old one, is not checked)
        if (!sameAccounts(sub.targets, job.targets.map((t) => t.accountId))) throw new Refused(SUBMISSION_MISMATCH);
        // Declared shape only (no storage read): a design whose files cannot be published is refused now, not when the queue fires
        for (const platform of platforms.filter((p) => (ARTIFACT_PLATFORMS as readonly string[]).includes(p))) {
          const picked = selectArtifactMedia(sub.artifacts, platform);
          if (!picked.ok) throw new Refused({ status: 409, body: { error: picked.error, code: "SUBMISSION_ARTIFACT_INVALID" } });
        }
      }
      bound = sub?.id ?? null; // a post sent before snapshots existed has none: it is approved as before, with no reference
    }
    // The files were uploaded moments ago and belong to nobody yet; claiming them here means a refused schedule leaves nothing behind
    if (snap) await attachUploads(tx, artifactUrls(snap.artifacts), { userId });
    let updated = await tx.postJob.update({
      // requiresApprovedSubmission is part of the guard: a concurrent edit that linked or unlinked a Canvas design leaves no row, so an unbound post is never scheduled
      where: { id, status: "draft", approvalStatus: job.approvalStatus, requiresApprovedSubmission: job.requiresApprovedSubmission },
      data: {
        status: "pending",
        scheduledFor,
        ...(snap
          // Nobody reviewed this: whatever review an earlier team mode left is cleared (never forged as an approval), and no pointer survives but the new snapshot's
          ? { approvalStatus: null, reviewedByUserId: null, reviewedAt: null, approvedSubmissionId: null, publishingSubmissionId: null, requiresApprovedSubmission: true }
          : plainNoReview
            // a stale review state is cleared (requiresApprovedSubmission stays false); a clean plain draft gets no approval field at all
            ? (hasStaleReview(job) ? CLEARED_REVIEW : {})
            : job.approvalStatus === "pending"
              ? { approvalStatus: "approved", reviewedByUserId: userId, reviewedAt: now }
              : {}),
        // one pointer only: an approved snapshot clears the publish_ready one (the CHECK allows just one)
        ...(bound ? { approvedSubmissionId: bound, publishingSubmissionId: null } : {}),
        reviewNote: null,
      },
      include: { targets: { select: TARGET_SELECT } },
    });
    // The row is held, so `updated.content` is the post as it is now (the read above may be old): a format that contradicts its template's
    // current format refuses and rolls everything above back, before any snapshot, approval mark or queueing.
    const formatNow = await templateFormatRefusal(tx, workspaceId, contentFields(updated.content));
    if (formatNow) throw new Refused(formatNow);
    if (snap) {
      // The update above holds the row (an edit that arrives now waits and finds a scheduled post): the snapshot is written from the post as
      // it is now, in this same transaction, and bound by its own pointer. Any refusal rolls back the promotion, the claim and the snapshot.
      const snapshot = await createSnapshot(tx, { workspaceId, postJobId: id, userId, status: "publish_ready", instanceId: snap.instanceId, platforms: new Set(platforms), deck: snap.deck, artifacts: snap.artifacts, reviewOrigin: "canvas" });
      updated = await tx.postJob.update({ where: { id }, data: { publishingSubmissionId: snapshot.id }, include: { targets: { select: TARGET_SELECT } } });
    }
    // A waiting submission nobody can answer any more is superseded (history kept); answered rows are never touched. Same transaction as the guarded update.
    if (plainNoReview) await tx.contentSubmission.updateMany({ where: { postJobId: id, workspaceId, status: "pending" }, data: { status: "superseded" } });
    // The snapshot the admin approved is the one that carries the decision; the media it shows stays as it was sent.
    if (bound) {
      const marked = await tx.contentSubmission.updateMany({
        where: { id: bound, postJobId: id, workspaceId, status: "pending" },
        data: { status: "approved", reviewedByUserId: userId, reviewedAt: now },
      });
      if (marked.count !== 1) throw new Refused(ALREADY_ANSWERED);
    }
    // The Admin's saved Design comment drafts end with the submission that was waiting: only after the guarded writes above succeeded
    if (bound || plainNoReview) await dropPostDrafts(tx, workspaceId, id);
    return updated;
  }, { timeout: 30_000 }).catch((err) => {
    if (isNoRow(err)) return null;
    if (err instanceof Refused) return err.refusal;
    if (err instanceof SnapshotRefused) return { status: err.status, body: err.body as Refusal["body"] };
    const media = mediaProblem(err);
    if (media) return media;
    throw err;
  });
  if (!updated) return ALREADY_ANSWERED;
  if (isRefusal(updated)) return updated;

  // History: "approved" only when somebody had sent it for review, else the author scheduled it themselves. Written after the commit, never fails it.
  await logActivity({ workspaceId, postJobId: id, actorId: userId, entries: [{ action: promotionAction(snap || plainNoReview ? null : job.approvalStatus) }] });

  // The approval is committed; a queue that cannot take the post now is not a reason to undo it (the stuck-job cron queues it again)
  let queued = true;
  try {
    await schedulePostJob(id, scheduledFor);
  } catch (err) {
    queued = false;
    console.error(`[approve] post ${id} approved but not queued:`, err);
  }
  // approving a post that was in review answers the person who sent it (a Canvas draft scheduled without review was answered by nobody)
  if (job.approvalStatus === "pending" && !snap && !plainNoReview) {
    await notify([{ workspaceId, userId: job.submittedById ?? job.userId, kind: "post_approved", postJobId: id, actorId: userId }]);
  }
  return { job: updated, queued };
}
