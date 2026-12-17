// What the drawer shows as the design of a Path A (Canvas Studio) post: the files of ONE submission, picked by the post's own
// state, never "the latest" and never the Path B media. Pure, so the rules are tested without a screen.
import type { PostDetail, PostSubmission } from "./content-list";
import type { SubmissionArtifact } from "./submissions";

/** The Path A discriminator: a post that needs an approved submission, or one opened from a Studio design (Team Mode off has no approval). `approvedSubmissionId` is not one: it is set only once a post is approved. */
export const isPathA = (post: Pick<PostDetail, "requiresApprovedSubmission" | "studio">): boolean => post.requiresApprovedSubmission === true || post.studio === true;

type PreviewPost = Pick<PostDetail, "approvalStatus" | "submissions"> & Partial<Pick<PostDetail, "approvedSubmissionId" | "publishingSubmissionId">>;

const newestFirst = (list: readonly PostSubmission[]): PostSubmission[] => [...list].sort((a, b) => b.number - a.number);

/**
 * The submission the design belongs to. Approved: exactly the one that was approved. In review: the open one. Sent back: the one
 * that was sent back. A row that is not there is null, never a newer one in its place.
 */
export function previewSubmission(post: PreviewPost): PostSubmission | null {
  const list = Array.isArray(post.submissions) ? post.submissions : [];
  // a pointer is exact: the row must be there AND be what the pointer says (an approved one, or the unreviewed publish snapshot)
  if (post.approvedSubmissionId) return list.find((s) => s.id === post.approvedSubmissionId && s.status === "approved") ?? null;
  if (post.publishingSubmissionId) return list.find((s) => s.id === post.publishingSubmissionId && s.status === "publish_ready") ?? null;
  const wanted = post.approvalStatus === "pending" ? "pending" : post.approvalStatus === "rejected" ? "changes_requested" : null;
  return wanted ? newestFirst(list).find((s) => s.status === wanted) ?? null : null;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The artifacts that are well formed; anything else in the JSON is ignored. */
export function readArtifacts(raw: unknown): SubmissionArtifact[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a): SubmissionArtifact[] => {
    if (!a || typeof a !== "object") return [];
    const { platform, format, slides, width, height, files } = a as Record<string, unknown>;
    if (typeof platform !== "string" || (format !== "png" && format !== "jpeg" && format !== "pdf")) return [];
    if (!isNum(slides) || !isNum(width) || !isNum(height) || width <= 0 || height <= 0) return [];
    if (!Array.isArray(files) || files.length === 0 || !files.every((f) => typeof f === "string" && f !== "")) return [];
    return [{ platform, format, slides, width, height, files: files as string[] }];
  });
}

export type DesignPreview =
  | { kind: "images"; files: string[]; width: number; height: number }
  | { kind: "pdf"; file: string; slides: number }
  | { kind: "empty" }
  | { kind: "unavailable" };

/**
 * One preview, from one artifact: the image artifact with the most files (the first on a tie; the platforms' copies of the same
 * slides are not shown twice), else the first PDF. The artifacts are never combined.
 */
export function previewOf(post: PreviewPost): DesignPreview {
  const submission = previewSubmission(post);
  if (!submission) {
    // nothing sent yet reads differently from a design that should be there and is not
    return !post.approvedSubmissionId && !post.publishingSubmissionId && !post.approvalStatus && !(post.submissions?.length) ? { kind: "empty" } : { kind: "unavailable" };
  }
  const artifacts = readArtifacts(submission.artifacts);
  const images = artifacts.filter((a) => a.format !== "pdf");
  const best = images.reduce<SubmissionArtifact | null>((top, a) => (!top || a.files.length > top.files.length ? a : top), null);
  if (best) return { kind: "images", files: [...best.files], width: best.width, height: best.height };
  const pdf = artifacts.find((a) => a.format === "pdf");
  return pdf ? { kind: "pdf", file: pdf.files[0], slides: pdf.slides } : { kind: "unavailable" };
}
