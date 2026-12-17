/**
 * Which media a publish target receives (docs/publish/02, 03, 05).
 *
 * Path A (a Canvas Studio design): the files of the exact approved ContentSubmission, one artifact per platform, never
 * the live Canvas instance and never another platform's files. Path B (normal uploads): `content.mediaUrls`.
 * Pure of adapters and of the database: the caller loads the submission by its id and hands it in. It never throws on bad
 * data and never puts a URL or a secret in an error, so the message can be stored on the target and shown to a person.
 */

import { ARTIFACT_PLATFORMS, submissionArtifactSchema, type SubmissionArtifact } from "../lib/contentSubmission.js";
import type { PublishMedia } from "../adapters/types.js";

export type { SubmissionArtifact };

/** The columns of the approved ContentSubmission the resolver reads. */
export type ApprovedSubmission = {
  id: string;
  workspaceId: string;
  postJobId: string;
  status: string;
  canvasInstanceId: string | null;
  artifacts: unknown;
  /** The post's content and first comment exactly as they were submitted: what a Path A post publishes. */
  content: unknown;
  commentText: string | null;
};

export type MediaResolution =
  | {
      ok: true;
      source: "canvas_artifact" | "content_media";
      /** Set for an approved Path A artifact on LinkedIn/Instagram only. */
      media?: PublishMedia;
      /** What a platform without `media` support reads. Never holds a PDF. */
      mediaUrls: string[];
      submissionId?: string;
      artifactFormat?: SubmissionArtifact["format"];
      fileCount?: number;
    }
  | { ok: false; error: string };

type Selected = { ok: true; artifact: SubmissionArtifact; media: PublishMedia; mediaUrls: string[] } | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const resubmit = "resubmit the design in Canvas Studio";

/**
 * The one artifact of `platform` in a submission, checked for that platform's rules. Declared shape only (no storage
 * read), so the approval route reuses it before anything is scheduled.
 */
export function selectArtifactMedia(artifacts: unknown, platform: string): Selected {
  if (!Array.isArray(artifacts)) return fail(`Approved submission has no ${platform} artifact; ${resubmit}.`);
  const mine = artifacts.filter((a) => typeof a === "object" && a !== null && (a as { platform?: unknown }).platform === platform);
  if (mine.length === 0) return fail(`Approved submission has no ${platform} artifact; ${resubmit}.`);
  if (mine.length > 1) return fail(`Approved submission has more than one ${platform} artifact; ${resubmit}.`);
  const parsed = submissionArtifactSchema.safeParse(mine[0]);
  if (!parsed.success) return fail(`The approved ${platform} artifact is not valid; ${resubmit}.`);
  const a = parsed.data;

  if (platform === "instagram") {
    if (a.format === "pdf") return fail(`The approved instagram artifact is a PDF, which Instagram cannot publish; ${resubmit}.`);
    if (a.files.length !== a.slides) return fail(`The approved instagram artifact has ${a.files.length} file(s) for ${a.slides} slide(s); ${resubmit}.`);
    return { ok: true, artifact: a, media: { kind: "image_set", urls: a.files, format: a.format, slides: a.slides }, mediaUrls: a.files };
  }
  if (platform === "linkedin") {
    if (a.format === "pdf") {
      if (a.files.length !== 1) return fail(`The approved linkedin PDF must be one file; ${resubmit}.`);
      return { ok: true, artifact: a, media: { kind: "document", format: "pdf", url: a.files[0], slides: a.slides }, mediaUrls: [] };
    }
    if (a.slides !== 1 || a.files.length !== 1) return fail(`The approved linkedin image artifact must be a single image; ${resubmit}.`);
    return { ok: true, artifact: a, media: { kind: "image_set", urls: a.files, format: a.format, slides: a.slides }, mediaUrls: a.files };
  }
  return fail(`${platform} has no approved artifact contract.`);
}

/** Path A is the Canvas link on the post or on its submission; a post that merely has images is Path B. */
export function canvasInstanceOf(content: { canvasInstanceId?: unknown }, submission?: Pick<ApprovedSubmission, "canvasInstanceId"> | null): string | null {
  if (typeof content.canvasInstanceId === "string" && content.canvasInstanceId) return content.canvasInstanceId;
  return submission?.canvasInstanceId ?? null;
}

/** What the public API and MCP answer when asked to approve a Canvas post: it is approved in the app's review only. */
export const CANVAS_APPROVAL_IN_APP = "This post uses a Canvas design. It can only be approved in Lilt, from its submitted design.";

const nonEmpty = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** Path A (a Canvas Studio design) is a durable flag on the post, or a Canvas link on its content or its submission. Never inferred from a reference alone. */
export function isCanvasPost(
  job: { requiresApprovedSubmission?: boolean | null },
  content: { canvasInstanceId?: unknown },
  submission?: Pick<ApprovedSubmission, "canvasInstanceId"> | null,
): boolean {
  return job.requiresApprovedSubmission === true || canvasInstanceOf(content, submission) !== null;
}

/** isCanvasPost for a PostJob row whose content is still the stored JSON text. Unreadable content counts as no link. */
export function isCanvasJob(job: { requiresApprovedSubmission?: boolean | null; content: string }): boolean {
  let parsed: unknown = null;
  try { parsed = JSON.parse(job.content); } catch { /* unreadable: no link */ }
  return isCanvasPost(job, typeof parsed === "object" && parsed !== null ? (parsed as { canvasInstanceId?: unknown }) : {});
}

export type PublishSource =
  | { ok: true; pathA: false }
  /** Path A: what goes out is the approved snapshot, never the live post. */
  | { ok: true; pathA: true; content: Record<string, unknown>; commentText: string | null; submissionId: string }
  | { ok: false; error: string };

/**
 * Where a post's text and media come from, after checking the approval. Path B (plain uploads) publishes the live post; a bound
 * Path B reference is still checked. Path A publishes the exact approved ContentSubmission and fails closed on anything missing,
 * foreign, not approved or for another Canvas design: it never falls back to the live post.
 */
export function approvedPublishSource(input: {
  job: { id: string; workspaceId: string | null; approvedSubmissionId?: string | null; publishingSubmissionId?: string | null; requiresApprovedSubmission?: boolean | null };
  content: { canvasInstanceId?: unknown };
  submission: ApprovedSubmission | null;
}): PublishSource {
  try {
    const { job, content } = input;
    // Two pointers, two kinds: an admin-APPROVED snapshot, or (workspace without review) a PUBLISH-READY one made when the post was
    // scheduled. The kind of the pointer, not today's Team Mode, decides what is published. Both set is never valid.
    const approvedRef = job.approvedSubmissionId ?? null;
    const publishRef = job.publishingSubmissionId ?? null;
    if (approvedRef && publishRef) return fail("This post is linked to two snapshots at once; resubmit the design for review.");
    const ref = approvedRef ?? publishRef;
    const wanted = approvedRef ? "approved" : "publish_ready";
    const submission = ref ? input.submission : null;
    const pathA = isCanvasPost(job, content, submission);

    if (!ref) {
      return pathA ? fail("This post uses a Canvas design but has no approved submission or saved design snapshot; open it in Canvas Studio and send it again.") : { ok: true, pathA: false };
    }
    if (!submission) return fail("The approved submission for this post could not be loaded; try again, or resubmit the design for review.");
    if (submission.id !== ref || submission.postJobId !== job.id || submission.workspaceId !== job.workspaceId) {
      return fail("The approved submission does not belong to this post; resubmit the design for review.");
    }
    if (submission.status !== wanted) {
      return fail(wanted === "approved" ? "The submission linked to this post is not approved; resubmit the design for review." : "The design snapshot linked to this post is not a saved publishing snapshot; open it in Canvas Studio and send it again.");
    }
    if (!pathA) return wanted === "approved" ? { ok: true, pathA: false } : fail("The design snapshot linked to this post does not belong to a Canvas design post; open it in Canvas Studio and send it again.");

    const snapshot = submission.content;
    if (typeof snapshot !== "object" || snapshot === null || Array.isArray(snapshot) || typeof (snapshot as { text?: unknown }).text !== "string") {
      return fail("The approved submission has no readable content; resubmit the design for review.");
    }
    const live = nonEmpty(content.canvasInstanceId);
    const stored = nonEmpty(submission.canvasInstanceId);
    const inSnapshot = nonEmpty((snapshot as { canvasInstanceId?: unknown }).canvasInstanceId);
    if (!live || !stored || !inSnapshot) return fail("The approved submission is not for this post's Canvas design; resubmit the design for review.");
    if (live !== stored || stored !== inSnapshot) return fail("The approved design is not the design this post uses; resubmit the design for review.");
    return { ok: true, pathA: true, content: snapshot as Record<string, unknown>, commentText: typeof submission.commentText === "string" ? submission.commentText : null, submissionId: submission.id };
  } catch {
    return fail("The approved media could not be resolved; resubmit the design for review.");
  }
}

/** A safe `<name>.pdf` from the approved file's address: no query, hash, path separator or control character. */
function pdfFilename(url: string): string {
  const last = url.split(/[?#]/)[0].split("/").pop() ?? "";
  let name = last;
  try { name = decodeURIComponent(last); } catch { /* keep the raw segment */ }
  name = name.replace(/[\\/]/g, "_").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!name || /^\.pdf$/i.test(name)) name = "document";
  return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
}

export async function resolveTargetMedia(input: {
  job: { id: string; workspaceId: string | null; approvedSubmissionId?: string | null; publishingSubmissionId?: string | null; requiresApprovedSubmission?: boolean | null };
  content: { mediaUrls?: unknown; canvasInstanceId?: unknown };
  submission: ApprovedSubmission | null;
  platform: string;
  /** Reads one stored file back (storage.getBuffer); a rejection means the file is gone. Left out: no read. */
  readFile?: (url: string) => Promise<unknown>;
}): Promise<MediaResolution> {
  try {
    const { content, platform, readFile } = input;
    const source = approvedPublishSource(input);
    if (!source.ok) return source;

    // Path B publishes the live uploads; Path A only the snapshot's own list (for a channel outside the artifact contract)
    const urlsOf = (c: { mediaUrls?: unknown }): string[] => (Array.isArray(c.mediaUrls) ? (c.mediaUrls as string[]) : []);
    if (!source.pathA) {
      const bound = input.job.approvedSubmissionId ? input.submission : null;
      return { ok: true, source: "content_media", mediaUrls: urlsOf(content), ...(bound ? { submissionId: bound.id } : {}) };
    }
    const submission = input.submission as ApprovedSubmission;

    // Channels outside the artifact contract keep the post's own uploads: they never get a Canvas file.
    if (!(ARTIFACT_PLATFORMS as readonly string[]).includes(platform)) {
      return { ok: true, source: "content_media", mediaUrls: urlsOf(source.content), submissionId: submission.id };
    }

    const picked = selectArtifactMedia(submission.artifacts, platform);
    if (!picked.ok) return picked;
    if (picked.media.kind === "document") {
      // Fail closed: a PDF is published from the exact approved artifact's bytes, so a missing reader or bad bytes is a failure.
      const unreadable = fail(`The approved ${platform} artifact could not be read from storage; ${resubmit}.`);
      if (!readFile) return unreadable;
      let bytes: unknown;
      try {
        bytes = await readFile(picked.media.url);
      } catch {
        return unreadable;
      }
      if (!(bytes instanceof Uint8Array) || bytes.length === 0) return unreadable;
      return {
        ok: true,
        source: "canvas_artifact",
        media: { ...picked.media, file: { bytes, filename: pdfFilename(picked.media.url), mimeType: "application/pdf", pages: picked.artifact.slides } },
        mediaUrls: picked.mediaUrls,
        submissionId: submission.id,
        artifactFormat: picked.artifact.format,
        fileCount: picked.artifact.files.length,
      };
    }
    if (readFile) {
      for (const url of picked.artifact.files) {
        try {
          await readFile(url);
        } catch {
          return fail(`An approved ${platform} artifact file could not be read from storage; ${resubmit}.`);
        }
      }
    }
    return {
      ok: true,
      source: "canvas_artifact",
      media: picked.media,
      mediaUrls: picked.mediaUrls,
      submissionId: submission.id,
      artifactFormat: picked.artifact.format,
      fileCount: picked.artifact.files.length,
    };
  } catch {
    return fail("The approved media could not be resolved; resubmit the design for review.");
  }
}
