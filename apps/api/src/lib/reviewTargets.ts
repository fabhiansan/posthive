/**
 * Review comments, Phase 1 data foundation (docs/comments/02 §3): the slide targets of ONE ContentSubmission.
 *
 * `buildSlideTargets` is pure and deterministic. It reads only the immutable snapshot (content, artifacts, canvasInstanceId,
 * instanceVersion) plus an EXPLICIT workflow origin; never the live post, a live Canvas design or `content.canvasExport`. The origin is
 * never guessed from missing data: a caller names it from the post's persisted signals (`reviewOriginOf`).
 *
 * `sourceKey` (a Canvas slide id) is stored on the row; the API exposes it only as `slideId` through `publicReviewTarget`, never under its own name.
 */
import type { Prisma } from "@prisma/client";
import { submissionArtifactSchema } from "./contentSubmission.js";
import { directUploadMedia } from "./contentList.js";
import { canvasInstanceIdOf } from "./canvasInstanceId.js";

/** `conflict`: contradictory persisted signals. `path_a_unlinked`: Path A markers (template, designs, Studio gate) with no Canvas link. Neither ever gets targets. */
export type ReviewOrigin = "canvas" | "direct_upload" | "path_b" | "other" | "conflict" | "path_a_unlinked";
export type ReviewTargetKind = "image" | "video" | "pdf_page";

/** What the builder yields for one slide; the row adds id, workspaceId, postJobId, submissionId, createdAt. */
export interface ReviewTargetDraft {
  position: number; // 1-based, display/order only
  kind: ReviewTargetKind;
  mediaUrl: string;
  posterUrl: string | null;
  width: number | null;
  height: number | null;
  /** Canvas slide id, only when it is proven to belong to this snapshot's exact deck version; otherwise null. Server-internal. */
  sourceKey: string | null;
}

/** The snapshot fields the builder may read (a ContentSubmission row, or what createSnapshot is about to write). */
export interface SnapshotForTargets {
  content: unknown;
  canvasInstanceId: string | null;
  instanceVersion: number | null;
  artifacts: unknown;
}

/** The slide ids of the deck the artifacts were drawn from, with the version they belong to. */
export interface CanvasSlideIds { version: number; ids: readonly string[] }

export interface ReviewTargetContext {
  origin: ReviewOrigin;
  canvasSlideIds?: CanvasSlideIds | null;
}

/** What the post persists about its design path (raw values: the helper decides what counts as present). */
export interface ReviewSignals {
  canvasInstanceId?: unknown;
  canvasTemplateId?: unknown;
  /** content.canvasDesigns: only a non-empty list counts. */
  canvasDesigns?: unknown;
  designSource?: string | null;
  hasDesignRequest: boolean;
  requiresApprovedSubmission?: boolean | null;
}

const filled = (v: unknown): boolean => typeof v === "string" && v.trim() !== "";

/** Path A-only markers: a Studio-gated post, a template link or approved Canvas designs. They never coexist with Direct Upload or Path B. */
export const hasPathAMarker = (s: ReviewSignals): boolean =>
  s.requiresApprovedSubmission === true || filled(s.canvasTemplateId) || (Array.isArray(s.canvasDesigns) && s.canvasDesigns.length > 0);

/**
 * The workflow origin from the post's PERSISTED signals only: the Canvas link (Path A Canvas), the explicit `designSource === "direct_upload"`
 * (Path A Direct Upload), the post's DesignRequest row (Path B). Media, category or a missing field never make a post Path B.
 * Exactly one of those wins; two of them, or a Path A marker next to Direct Upload / Path B, is a `conflict` (never a silent precedence).
 * Path A markers alone (no Canvas link) are `path_a_unlinked`: nothing to target, and never read as direct_upload or path_b.
 */
export function reviewOriginOf(post: ReviewSignals): ReviewOrigin {
  const exclusive: ReviewOrigin[] = [];
  if (canvasInstanceIdOf(post.canvasInstanceId)) exclusive.push("canvas");
  if (post.designSource === "direct_upload") exclusive.push("direct_upload");
  if (post.hasDesignRequest) exclusive.push("path_b");
  if (exclusive.length > 1) return "conflict";
  if (exclusive.length === 0) return hasPathAMarker(post) ? "path_a_unlinked" : "other";
  if (exclusive[0] !== "canvas" && hasPathAMarker(post)) return "conflict";
  return exclusive[0];
}
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Canvas: only the immutable artifacts, one canonical pack, never several platforms concatenated. */
function canvasDrafts(snap: SnapshotForTargets): Omit<ReviewTargetDraft, "sourceKey">[] {
  const artifacts = (Array.isArray(snap.artifacts) ? snap.artifacts : []).flatMap((a) => {
    const parsed = submissionArtifactSchema.safeParse(a);
    return parsed.success ? [parsed.data] : [];
  });
  // The first image set (artifact order) with one distinct image per slide: the Instagram slide set, or a single image
  const pack = artifacts.find((a) => a.format !== "pdf" && a.files.length === a.slides && new Set(a.files).size === a.files.length);
  if (pack) {
    return pack.files.map((mediaUrl, i) => ({ position: i + 1, kind: "image", mediaUrl, posterUrl: null, width: pack.width, height: pack.height }));
  }
  // No slide images (a LinkedIn-only carousel): one numbered target per PDF page. The app does not rasterize pages, so no size and no preview.
  const pdf = artifacts.find((a) => a.format === "pdf" && a.files.length === 1);
  return pdf ? Array.from({ length: pdf.slides }, (_, i) => ({ position: i + 1, kind: "pdf_page", mediaUrl: pdf.files[0], posterUrl: null, width: null, height: null })) : [];
}

/** The ids are used only when they belong to the snapshot's own deck version and name every target exactly once. */
function slideKeys(snap: SnapshotForTargets, ids: CanvasSlideIds | null | undefined, count: number): (string | null)[] {
  const ok = !!ids && snap.instanceVersion !== null && ids.version === snap.instanceVersion && ids.ids.length === count
    && ids.ids.every((id) => typeof id === "string" && id !== "") && new Set(ids.ids).size === count;
  return Array.from({ length: count }, (_, i) => (ok ? ids!.ids[i] : null));
}

/**
 * The ordered slide targets of a snapshot, or [] when nothing in it is targetable.
 *  - canvas: the artifacts (see canvasDrafts); content.mediaUrls is ignored (it is the disposable Studio preview).
 *  - direct_upload / other: the snapshot's own content.mediaUrls in their ORIGINAL order (not the flattened, de-duplicated
 *    ContentSubmission.mediaUrls), images and videos, a video with its stored still. Duplicated addresses keep their own positions.
 *  - path_b: the same list, images only (a video or PDF is never a Path B target; Path B is never converted to Canvas).
 * A snapshot whose Canvas link disagrees with the origin (a Canvas snapshot read as non-Canvas, or the reverse) yields nothing.
 */
export function buildSlideTargets(snap: SnapshotForTargets, ctx: ReviewTargetContext): ReviewTargetDraft[] {
  if (ctx.origin === "conflict" || ctx.origin === "path_a_unlinked" || (ctx.origin === "canvas") !== (canvasInstanceIdOf(snap.canvasInstanceId) !== null)) return [];
  if (ctx.origin === "canvas") {
    const drafts = canvasDrafts(snap);
    const keys = slideKeys(snap, ctx.canvasSlideIds, drafts.length);
    return drafts.map((d, i) => ({ ...d, sourceKey: keys[i] }));
  }
  const items = isRecord(snap.content) ? directUploadMedia(snap.content) : [];
  return items
    .filter((m) => ctx.origin !== "path_b" || m.kind === "image")
    .map((m, i) => ({ position: i + 1, kind: m.kind, mediaUrl: m.url, posterUrl: m.poster ?? null, width: null, height: null, sourceKey: null }));
}

/** The nested-create input of a submission's targets (workspaceId/postJobId are the submission's own). */
export function targetCreateInput(drafts: readonly ReviewTargetDraft[], owner: { workspaceId: string; postJobId: string }): Prisma.ReviewSlideTargetCreateWithoutSubmissionInput[] {
  return drafts.map((d) => ({ workspaceId: owner.workspaceId, postJobId: owner.postJobId, ...d }));
}

/**
 * What a client may see of a target: the web `ReviewSlide` descriptor (`id` is the target id) plus `slideId`, the verified Canvas slide id
 * (the stored `sourceKey`, set only when the submitted deck version was proven; null for legacy, backfilled and non-Canvas targets).
 * The raw `sourceKey` name, workspace, post and submission ids never appear.
 */
export function publicReviewTarget(row: { id: string; position: number; kind: string; mediaUrl: string; posterUrl: string | null; width: number | null; height: number | null; sourceKey?: string | null }) {
  return { id: row.id, position: row.position, kind: row.kind, mediaUrl: row.mediaUrl, posterUrl: row.posterUrl, width: row.width, height: row.height, slideId: row.sourceKey ?? null };
}

type TargetStore = Pick<Prisma.TransactionClient, "reviewSlideTarget">;

/**
 * Targets for a submission that was made before this feature (or whose rows are missing): idempotent and never a rebuild.
 * Only a `pending` submission that has NO target row yet gets them, built from its own snapshot and the caller's explicit origin
 * (`reviewOriginOf` over the post's persisted signals; a pending post is locked, so those signals are the ones it was sent with).
 * A Canvas snapshot gets no `sourceKey` here: its deck version cannot be proven any more, and the live draft is never read.
 * Concurrent calls are safe: the rows are deterministic and unique on (submissionId, position), so duplicates are skipped.
 * Returns how many rows this call wrote.
 */
export async function ensureReviewTargets(
  tx: TargetStore,
  submission: SnapshotForTargets & { id: string; workspaceId: string; postJobId: string; status: string },
  origin: ReviewOrigin,
): Promise<number> {
  if (submission.status !== "pending" || origin === "conflict" || origin === "path_a_unlinked") return 0;
  if ((await tx.reviewSlideTarget.count({ where: { submissionId: submission.id } })) > 0) return 0;
  const drafts = buildSlideTargets(submission, { origin });
  if (drafts.length === 0) return 0;
  const { count } = await tx.reviewSlideTarget.createMany({
    data: drafts.map((d) => ({ workspaceId: submission.workspaceId, postJobId: submission.postJobId, submissionId: submission.id, ...d })),
    skipDuplicates: true,
  });
  return count;
}
