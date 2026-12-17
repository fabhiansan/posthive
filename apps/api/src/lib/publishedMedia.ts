// Which pictures the Content List shows. One place, so the drawer and the review dialog cannot disagree about "the picture of this post".
//
// A post made in the Studio does not keep its final pictures in content.mediaUrls: Send for Approval draws them per channel into the
// snapshot (ContentSubmission.artifacts) the admin approves, and content.canvasExport is only a disposable preview.
//
// This file is PREVIEW ONLY. What a channel PUBLISHES is never chosen here: the runner publishes the exact approved submission
// (PostJob.approvedSubmissionId, runner/submissionMedia.ts) and fails closed. A "latest approved" or "saved export" fallback would
// publish files nobody approved for this post.

import { submissionArtifactSchema, type SubmissionArtifact } from "./contentSubmission.js";
import { asContent } from "./designImage.js";

const VIDEO = /\.(mp4|mov|m4v|webm)(\?.*)?$/i;
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((u): u is string => typeof u === "string") : []);

/** The artifacts of a stored submission (JSON), as far as they are well formed. */
export function artifactsOf(value: unknown): SubmissionArtifact[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((a) => {
    const parsed = submissionArtifactSchema.safeParse(a);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * The pictures the Content List draws for a post: the pictures of the package of the submission the caller picked (Instagram's first;
 * contentList.previewSubmission picks it) when it has one, else the post's own pictures. Never a PDF or a video.
 */
export function previewFiles(content: unknown, artifacts: readonly SubmissionArtifact[]): string[] {
  const packs = [...artifacts].filter((a) => a.format !== "pdf").sort((a, b) => Number(b.platform === "instagram") - Number(a.platform === "instagram"));
  if (packs.length > 0) return packs[0].files;
  return strings(asContent(content)?.mediaUrls).filter((u) => !VIDEO.test(u));
}
