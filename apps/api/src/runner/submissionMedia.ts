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
import { MAX_PDF_SLIDES, slidesToPdf } from "../lib/jpegsToPdf.js";
import { canvasInstanceIdOf } from "../lib/canvasInstanceId.js";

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
  return canvasInstanceIdOf(content.canvasInstanceId) ?? canvasInstanceIdOf(submission?.canvasInstanceId);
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
    const live = canvasInstanceIdOf(content.canvasInstanceId);
    const stored = canvasInstanceIdOf(submission.canvasInstanceId);
    const inSnapshot = canvasInstanceIdOf((snapshot as { canvasInstanceId?: unknown }).canvasInstanceId);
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

const isVideoFile = (u: string) => /\.(mp4|mov|m4v|webm|quicktime)(\?|#|$)/i.test(u);
const isPdfFile = (u: string) => /\.pdf(\?|#|$)/i.test(u);

/** What LinkedIn shows above a document: the post's title, else "Carousel" (it must have one). */
const documentTitle = (content: { title?: unknown }): string => (nonEmpty(typeof content.title === "string" ? content.title.trim() : null) ?? "Carousel").slice(0, 200);

/**
 * A carousel on LinkedIn is ONE document with a page per slide (a multi-image post is only a grid you cannot swipe). It is made here, at
 * publish time and per LinkedIn target, from the slides' own files: a post mirrored from Instagram needs no second upload, and nothing is
 * stored. Fails closed with a sentence (no address, no secret) when a slide cannot be read.
 */
async function carouselDocument(urls: string[], title: string, readFile: ((url: string) => Promise<unknown>) | undefined): Promise<{ ok: true; media: PublishMedia } | { ok: false; error: string }> {
  if (urls.length > MAX_PDF_SLIDES) return fail(`A LinkedIn document takes ${MAX_PDF_SLIDES} pages at most, and this post has ${urls.length} slides.`);
  if (!readFile) return fail("The pictures of this carousel could not be read from storage, so the LinkedIn document was not made. Try again.");
  const slides: Buffer[] = [];
  for (const [i, url] of urls.entries()) {
    let bytes: unknown;
    try { bytes = await readFile(url); } catch { return fail(`Picture ${i + 1} of the carousel could not be read from storage, so the LinkedIn document was not made. Upload it again.`); }
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) return fail(`Picture ${i + 1} of the carousel could not be read from storage, so the LinkedIn document was not made. Upload it again.`);
    slides.push(Buffer.from(bytes));
  }
  let pdf: Buffer;
  try { pdf = await slidesToPdf(slides); } catch (err) { return fail(err instanceof Error ? err.message : "The LinkedIn document could not be made."); }
  return { ok: true, media: { kind: "document", format: "pdf", url: urls[0], slides: urls.length, title, file: { bytes: pdf, filename: "carousel.pdf", mimeType: "application/pdf", pages: urls.length } } };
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
      const own = urlsOf(content);
      // LinkedIn: two or more pictures are a carousel, and a carousel is a document. A video or a PDF among them is another rule's case.
      if (platform === "linkedin" && own.length > 1 && !own.some((u) => isVideoFile(u) || isPdfFile(u))) {
        const doc = await carouselDocument(own, documentTitle(content as { title?: unknown }), readFile);
        if (!doc.ok) return doc;
        return { ok: true, source: "content_media", media: doc.media, mediaUrls: [], ...(bound ? { submissionId: bound.id } : {}) };
      }
      return { ok: true, source: "content_media", mediaUrls: own, ...(bound ? { submissionId: bound.id } : {}) };
    }
    const submission = input.submission as ApprovedSubmission;

    // Channels outside the artifact contract keep the post's own uploads: they never get a Canvas file.
    if (!(ARTIFACT_PLATFORMS as readonly string[]).includes(platform)) {
      return { ok: true, source: "content_media", mediaUrls: urlsOf(source.content), submissionId: submission.id };
    }

    // LinkedIn with no approved package of its own (an account group mirrored the post from Instagram, which is never in the list the
    // reviewer saw): the approved Instagram slides are the same design, so the document is made from them. Nothing unapproved goes out.
    const hasOwn = Array.isArray(submission.artifacts) && submission.artifacts.some((a) => typeof a === "object" && a !== null && (a as { platform?: unknown }).platform === platform);
    if (platform === "linkedin" && !hasOwn) {
      const ig = selectArtifactMedia(submission.artifacts, "instagram");
      if (ig.ok && ig.media.kind === "image_set") {
        const slides = ig.media.urls;
        if (slides.length === 1) {
          return { ok: true, source: "canvas_artifact", media: { kind: "image_set", urls: slides, format: ig.media.format, slides: 1 }, mediaUrls: slides, submissionId: submission.id, artifactFormat: ig.artifact.format, fileCount: 1 };
        }
        const doc = await carouselDocument(slides, documentTitle(source.content as { title?: unknown }), readFile);
        if (!doc.ok) return doc;
        return { ok: true, source: "canvas_artifact", media: doc.media, mediaUrls: [], submissionId: submission.id, artifactFormat: "pdf", fileCount: 1 };
      }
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
        media: { ...picked.media, title: documentTitle(source.content as { title?: unknown }), file: { bytes, filename: pdfFilename(picked.media.url), mimeType: "application/pdf", pages: picked.artifact.slides } },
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
