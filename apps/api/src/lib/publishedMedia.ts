// Which files a channel gets, and which pictures the Content List shows. One place, so the drawer, the review dialog and the
// publisher cannot disagree about "the picture of this post".
//
// A post made in the Studio does not keep its final pictures in content.mediaUrls: Send for Approval draws them per channel into the
// snapshot (ContentSubmission.artifacts) the admin approves, and content.canvasExport is only a disposable preview. The publisher read
// mediaUrls alone, so such a post went out with NO picture ("Instagram requires at least one image") and the drawer showed an older
// upload instead of what the admin approved.

import { submissionArtifactSchema, type SubmissionArtifact } from "./contentSubmission.js";
import { designExportOf } from "./designExport.js";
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
 * The files `platform` publishes. A Studio post publishes the package the admin approved for that channel (Instagram its pictures,
 * LinkedIn its PDF); with no package it keeps the post's own files, and a post with none at all takes the Studio's saved files.
 * A video post, and a post that is not from the Studio, always keep their own files.
 */
export function publishedFiles(content: unknown, platform: string, artifacts: readonly SubmissionArtifact[] | null): string[] {
  const parsed = asContent(content);
  if (!parsed) return [];
  const own = strings(parsed.mediaUrls);
  if (typeof parsed.canvasInstanceId !== "string" || own.some((u) => VIDEO.test(u))) return own;
  const pack = artifacts?.find((a) => a.platform === platform);
  if (pack) return pack.files;
  if (own.length > 0) return own;
  const saved = designExportOf(parsed.canvasExport);
  if (!saved) return own;
  const pdf = saved.files.find((f) => f.format === "pdf");
  if (platform === "linkedin" && pdf) return [pdf.mediaUrl];
  return saved.files.filter((f) => f.format !== "pdf").sort((a, b) => (a.slide ?? 0) - (b.slide ?? 0)).map((f) => f.mediaUrl);
}

/**
 * The pictures the Content List draws for a post: the approved package's pictures (Instagram's first) when it has one, else the
 * post's own pictures. Never a PDF or a video: the drawer shows them as pictures.
 */
export function previewFiles(content: unknown, artifacts: readonly SubmissionArtifact[]): string[] {
  const packs = [...artifacts].filter((a) => a.format !== "pdf").sort((a, b) => Number(b.platform === "instagram") - Number(a.platform === "instagram"));
  if (packs.length > 0) return packs[0].files;
  return strings(asContent(content)?.mediaUrls).filter((u) => !VIDEO.test(u));
}
