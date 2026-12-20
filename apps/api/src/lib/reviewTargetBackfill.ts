/**
 * Review comments: the one-off backfill of slide targets for PENDING submissions that were sent before targets existed
 * (docs/comments/02). `planReviewTargets` is pure: it decides, for one submission, whether to create its targets and which, or why not.
 * `runBackfill` walks the pending submissions through an injectable store (dry-run by default; `--apply` writes).
 *
 * What it never does: repair or overwrite (ANY existing target row skips the submission), read a live Canvas design or `canvasExport`,
 * recover a `sourceKey` (always null: the deck version a legacy snapshot was drawn from cannot be proven), or touch a submission, a post,
 * a comment or a media file. It only inserts ReviewSlideTarget rows, and only when the post's persisted signals still agree with the
 * immutable snapshot (a pending post is locked, so they are the signals it was sent with; anything else is skipped, never guessed).
 */
import { canvasInstanceIdOf } from "./canvasInstanceId.js";
import { buildSlideTargets, reviewOriginOf, type ReviewOrigin, type ReviewTargetDraft } from "./reviewTargets.js";

export const SKIP_REASONS = [
  "NOT_PENDING", // the submission is not (any longer) pending
  "TARGETS_EXIST", // it already has at least one target row: never completed, repaired or overwritten
  "POST_MISSING", // no post in the same workspace
  "POST_NOT_IN_REVIEW", // the post is not a draft waiting for review (status draft AND approvalStatus pending)
  "CONTENT_UNREADABLE", // the post's or the snapshot's content is not a JSON object
  "ORIGIN_CONFLICT", // the post's persisted signals contradict each other
  "ORIGIN_PATH_A_UNLINKED", // Path A markers (template, designs, Studio gate) but no Canvas link
  "CANVAS_SNAPSHOT_MISSING_LINK", // the post is linked to a Canvas design, the snapshot has no link
  "CANVAS_LINK_MISMATCH", // the snapshot links another Canvas design than the post
  "SNAPSHOT_CANVAS_MISMATCH", // a non-Canvas post whose snapshot links a design, or a snapshot whose own content disagrees with its column
  "POST_SIGNALS_CHANGED", // template / designs markers differ between the snapshot's content and the post's
  "NO_TARGETABLE_SLIDES", // the snapshot has nothing to target
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export interface BackfillSubmission {
  id: string;
  workspaceId: string;
  postJobId: string;
  status: string;
  content: unknown;
  canvasInstanceId: string | null;
  instanceVersion: number | null;
  artifacts: unknown;
  /** How many ReviewSlideTarget rows it has now. */
  targetCount: number;
}

/** The post's persisted fields the origin is read from (content is the stored JSON string). */
export interface BackfillPost {
  workspaceId: string | null;
  status: string;
  approvalStatus: string | null;
  content: string;
  designSource: string | null;
  requiresApprovedSubmission: boolean | null;
  hasDesignRequest: boolean;
}

export interface BackfillRow { submission: BackfillSubmission; post: BackfillPost | null }

export type TargetPlan =
  | { action: "create"; origin: ReviewOrigin; drafts: ReviewTargetDraft[] }
  | { action: "skip"; reason: SkipReason; detail: string };

const skip = (reason: SkipReason, detail: string): TargetPlan => ({ action: "skip", reason, detail });
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const templateIdOf = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const hasDesigns = (v: unknown): boolean => Array.isArray(v) && v.length > 0;

function parseObject(json: string): Record<string, unknown> | null {
  try { const v: unknown = JSON.parse(json); return isRecord(v) ? v : null; } catch { return null; }
}

export function planReviewTargets({ submission: sub, post }: BackfillRow): TargetPlan {
  if (sub.status !== "pending") return skip("NOT_PENDING", `status is ${sub.status}`);
  if (sub.targetCount > 0) return skip("TARGETS_EXIST", `${sub.targetCount} target row(s) exist`);
  if (!post || post.workspaceId !== sub.workspaceId) return skip("POST_MISSING", "no post in the submission's workspace");
  if (post.status !== "draft" || post.approvalStatus !== "pending") return skip("POST_NOT_IN_REVIEW", `post is ${post.status}/${post.approvalStatus ?? "none"}`);
  const postContent = parseObject(post.content);
  if (!postContent || !isRecord(sub.content)) return skip("CONTENT_UNREADABLE", "post or snapshot content is not an object");

  const origin = reviewOriginOf({
    canvasInstanceId: postContent.canvasInstanceId,
    canvasTemplateId: postContent.canvasTemplateId,
    canvasDesigns: postContent.canvasDesigns,
    designSource: post.designSource,
    hasDesignRequest: post.hasDesignRequest,
    requiresApprovedSubmission: post.requiresApprovedSubmission,
  });
  if (origin === "conflict") return skip("ORIGIN_CONFLICT", "the post's design signals contradict each other");
  if (origin === "path_a_unlinked") return skip("ORIGIN_PATH_A_UNLINKED", "Path A markers without a Canvas link");

  const postCanvas = canvasInstanceIdOf(postContent.canvasInstanceId);
  const snapCanvas = canvasInstanceIdOf(sub.canvasInstanceId);
  const snapContentCanvas = canvasInstanceIdOf(sub.content.canvasInstanceId);
  if (origin === "canvas") {
    if (!snapCanvas) return skip("CANVAS_SNAPSHOT_MISSING_LINK", "the post has a Canvas link, the snapshot has none");
    if (snapCanvas !== postCanvas) return skip("CANVAS_LINK_MISMATCH", "the snapshot links another Canvas design than the post");
    if (snapContentCanvas !== null && snapContentCanvas !== snapCanvas) return skip("SNAPSHOT_CANVAS_MISMATCH", "the snapshot's content and column link different designs");
  } else if (snapCanvas !== null || snapContentCanvas !== null) {
    return skip("SNAPSHOT_CANVAS_MISMATCH", "a post with no Canvas link has a Canvas snapshot");
  }
  if (templateIdOf(sub.content.canvasTemplateId) !== templateIdOf(postContent.canvasTemplateId) || hasDesigns(sub.content.canvasDesigns) !== hasDesigns(postContent.canvasDesigns)) {
    return skip("POST_SIGNALS_CHANGED", "the post's template or designs differ from the snapshot's");
  }

  // sourceKey stays null: no deck version is passed, so no Canvas slide id is ever attached
  const drafts = buildSlideTargets(sub, { origin, canvasSlideIds: null });
  return drafts.length === 0 ? skip("NO_TARGETABLE_SLIDES", `nothing targetable for origin ${origin}`) : { action: "create", origin, drafts };
}

export interface BackfillStore {
  /** Pending submissions with id > `after`, ordered by id, at most `take`, each with its post and current target count. */
  listPending(after: string | null, take: number): Promise<BackfillRow[]>;
  /** ONE transaction: re-read the submission, its post and its target count, `decide` on them, insert the drafts of a `create`. */
  apply(id: string, decide: (row: BackfillRow) => TargetPlan): Promise<{ plan: TargetPlan; rows: number }>;
}

export interface BackfillSummary {
  scanned: number;
  /** TARGETS_EXIST: nothing to do. */
  already: number;
  /** Submissions that get (dry-run) or got (apply) targets. */
  planned: number;
  created: number;
  rows: number;
  skipped: Partial<Record<SkipReason, number>>;
  failed: number;
}

export async function runBackfill(store: BackfillStore, opts: { apply: boolean; pageSize?: number; log?: (line: string) => void }): Promise<BackfillSummary> {
  const log = opts.log ?? (() => {});
  const take = opts.pageSize ?? 100;
  const sum: BackfillSummary = { scanned: 0, already: 0, planned: 0, created: 0, rows: 0, skipped: {}, failed: 0 };
  let after: string | null = null;
  for (;;) {
    const page = await store.listPending(after, take);
    for (const row of page) {
      const id = row.submission.id;
      sum.scanned++;
      try {
        const { plan, rows } = opts.apply ? await store.apply(id, planReviewTargets) : { plan: planReviewTargets(row), rows: 0 };
        if (plan.action === "create") {
          sum.planned++;
          if (opts.apply) { sum.created++; sum.rows += rows; }
          log(`${opts.apply ? "CREATED" : "CREATE"} submission=${id} post=${row.submission.postJobId} origin=${plan.origin} targets=${opts.apply ? rows : plan.drafts.length}`);
        } else if (plan.reason === "TARGETS_EXIST") {
          sum.already++;
        } else {
          sum.skipped[plan.reason] = (sum.skipped[plan.reason] ?? 0) + 1;
          log(`SKIP submission=${id} post=${row.submission.postJobId} reason=${plan.reason} (${plan.detail})`);
        }
      } catch (e) {
        sum.failed++;
        // name and code only: a driver message can carry query values
        const code = (e as { code?: unknown } | null)?.code;
        log(`FAILED submission=${id} error=${e instanceof Error ? e.name : "unknown"}${typeof code === "string" ? ` code=${code}` : ""}`);
      }
    }
    if (page.length < take) break;
    after = page[page.length - 1].submission.id;
  }
  return sum;
}
