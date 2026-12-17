// Step 5: Submit for Review sends the admin an immutable snapshot and the media it drew from the latest saved deck.
// The preview (`canvasExport`) stays disposable; these files belong to one submission and are never drawn again.

import { apiFetch } from "./api";
import { checkExport } from "./exportCheck";
import { packExport, type ExportImage, type PackedExport } from "./exportFiles";
import type { Job } from "./jobTypes";
import { parseContent, type StoredContent } from "./post-editor";

/** The platforms whose submission format differs enough to need its own drawing rule (docs §9.3). */
export const REVIEW_PLATFORMS = ["linkedin", "instagram"] as const;
export type ReviewPlatform = (typeof REVIEW_PLATFORMS)[number];

export interface SubmissionArtifact {
  platform: string;
  format: "pdf" | "png" | "jpeg";
  slides: number;
  width: number;
  height: number;
  files: string[];
}

/** What one submission stored: the post as it was sent, and the media the admin decides on. */
export interface ContentSubmissionView {
  id: string;
  number: number;
  /** `publish_ready`: the unreviewed snapshot a post without review publishes from. It is never a review to decide. */
  status: "pending" | "approved" | "changes_requested" | "superseded" | "publish_ready";
  note: string | null;
  content: string | Record<string, unknown>;
  commentText: string | null;
  targets: Array<{ accountId: string; platform: string; displayName: string }>;
  canvasInstanceId: string | null;
  instanceVersion: number | null;
  artifacts: SubmissionArtifact[];
  mediaUrls: string[];
  submittedByUserId: string;
  submittedAt: string;
  reviewedByUserId: string | null;
  reviewedAt: string | null;
}

/** The packages this post needs, deduplicated in the platform order the doc names. */
export function reviewPlatforms(platforms: readonly string[]): ReviewPlatform[] {
  return REVIEW_PLATFORMS.filter((p) => platforms.includes(p));
}

/** Which blobs a package is drawn from: a PDF page wraps a JPEG, everything else is a PNG. */
export function submissionRender(platform: ReviewPlatform, format: "single" | "carousel"): "png" | "jpeg" {
  return format === "carousel" && platform === "linkedin" ? "jpeg" : "png";
}

/**
 * Packs one platform's package: LinkedIn carousel becomes one multi-page PDF (a Document rendition, not images),
 * Instagram carousel becomes one PNG per slide in order, and a Single Image is one PNG either way.
 */
export async function packSubmission(
  platform: ReviewPlatform,
  format: "single" | "carousel",
  images: readonly ExportImage[],
  baseName: string,
): Promise<{ artifact: Omit<SubmissionArtifact, "files">; files: PackedExport[] }> {
  if (!images.length) throw new Error("There is no slide to submit.");
  const width = images[0].width;
  const height = images[0].height;
  if (format === "single") {
    const one = await packExport({ platform, format: "png" }, images, baseName);
    return { artifact: { platform, format: "png", slides: 1, width, height }, files: [one] };
  }
  if (platform === "linkedin") {
    const pdf = await packExport({ platform, format: "pdf" }, images, baseName);
    return { artifact: { platform, format: "pdf", slides: images.length, width, height }, files: [pdf] };
  }
  // A ZIP is a download, not a platform rendition: Instagram gets the pages themselves, in slide order.
  for (const image of images) await checkExport(image.blob, { format: "png", width: image.width, height: image.height });
  return {
    artifact: { platform, format: "png", slides: images.length, width, height },
    files: images.map((image, i) => ({ name: `slide-${i + 1}.png`, blob: image.blob })),
  };
}

/** Sends the post for review with its media. The server checks the snapshots, attaches the files and locks the post. */
export function submitContent(jobId: string, body: { instanceVersion: number; artifacts: SubmissionArtifact[] }) {
  return apiFetch<Job & { submission: ContentSubmissionView }>(`/jobs/${encodeURIComponent(jobId)}/submit`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** The submission the reviewer is deciding on: the open one, else the latest (the list arrives newest first). */
export function reviewSubmission(submissions: readonly ContentSubmissionView[] | undefined): ContentSubmissionView | null {
  if (!submissions?.length) return null;
  return submissions.find((s) => s.status === "pending") ?? submissions.find((s) => s.status !== "publish_ready") ?? null;
}

/** A submission's content is stored as JSON; the review cards read it like a post's own content. */
export function submissionContent(submission: ContentSubmissionView): StoredContent {
  return parseContent(typeof submission.content === "string" ? submission.content : JSON.stringify(submission.content));
}
