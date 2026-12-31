// Marketing's Revision page (/jobs/<id>/revision, docs/comments/reference): what the Admin sent back, loaded from the post and its newest
// changes_requested submission, plus the links and the plain texts the page and the editor's revision mode share. Nothing here writes.
import { apiFetch } from "./api";
import { shortName } from "./dashboard-format";
import { fetchJob } from "./jobActions";
import type { Job } from "./jobTypes";
import { isVideoUrl, parseContent, pruneVideoPosters } from "./post-editor";
import { REVIEW_CATEGORIES, fetchSubmissionReview, reviewMoment, type ReviewCategory, type ReviewPage, type ReviewSlide, type ReviewTarget, type TextSuggestions } from "./review";

const enc = encodeURIComponent;

export const revisionHref = (jobId: string) => `/jobs/${enc(jobId)}/revision`;
/** The editor in revision mode: caption/title/accounts/schedule only, then back to the revision page. */
export const editRevisionHref = (jobId: string) => `/jobs/${enc(jobId)}/edit?revision=1`;
/** Reopen the current Canvas design; the Studio comes back to the revision page. */
export const studioHref = (instanceId: string, jobId: string) => `/canvas/${enc(instanceId)}?post=${enc(jobId)}&returnTo=${enc(revisionHref(jobId))}`;

export const CATEGORY_LABEL: Record<ReviewCategory, string> = { text_data: "Text / data", design: "Design" };

export const SUGGESTION_LABEL = { title: "Content title", text: "Caption" } as const;

/** One Design comment of the Admin, on one slide. */
export interface RevisionComment {
  id: string;
  targetId: string;
  body: string;
  /** Only an older comment carries categories of its own; a current one is a Design comment. */
  categories: ReviewCategory[];
  /** "Slide 3" / "Page 2". */
  slide: string;
  authorName: string;
  /** The Admin's normalized [0,1] pin on the target image; both null for a non-spatial comment. */
  anchorX: number | null;
  anchorY: number | null;
}

export interface RevisionData {
  job: Job;
  /** The Admin's rejection is still waiting for Marketing (the post is a draft the Admin sent back). */
  active: boolean;
  path: "A" | "B" | null;
  /** Path A with a file the person uploaded themselves (no Canvas design, no design request): it is not a Studio design. */
  directUpload: boolean;
  /** The Admin's Design comments, in slide order. */
  comments: RevisionComment[];
  /** "Comment General / Note": the general note, else the legacy note; null when the Admin wrote none. */
  generalNote: { body: string; authorName: string } | null;
  /** The Admin's proposed wording (only fields that carry text); `{}` when none. */
  suggestions: TextSuggestions;
  /** What the Admin picked, canonical order; empty for an older rejection that did not pick (nothing is greyed then). */
  categories: ReviewCategory[];
  rejectedAt: string | null;
  review: ReviewPage | null;
  /** The Canvas design the post holds now; null for Path B and for a design uploaded directly. */
  canvasInstanceId: string | null;
  /** Path B: the designer's name (null when the request or the account is gone). */
  designer: string | null;
}

const slideLabel = (target: ReviewTarget | undefined, position: number) => `${target?.kind === "pdf_page" ? "Page" : "Slide"} ${position}`;

/** The newest submission the Admin sent back (the list arrives newest first). */
export const sentBackSubmission = (job: Pick<Job, "submissions">) => job.submissions?.find((s) => s.status === "changes_requested") ?? null;

/** Every Design comment of the rejected submission in slide order. */
export function revisionComments(review: Pick<ReviewPage, "targets" | "comments"> | null): RevisionComment[] {
  const targets = new Map((review?.targets ?? []).map((t) => [t.id, t]));
  return [...(review?.comments ?? [])]
    .sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt))
    .map((c) => ({
      id: c.id, targetId: c.targetId, body: c.body, categories: c.categories ?? [], slide: slideLabel(targets.get(c.targetId), c.position), authorName: c.authorName,
      anchorX: c.anchorX ?? null, anchorY: c.anchorY ?? null,
    }));
}

/** The Admin's suggested title / caption: only the fields that carry text. */
export function revisionSuggestions(review: ReviewPage | null): TextSuggestions {
  const raw = review?.submission.textSuggestions;
  const out: TextSuggestions = {};
  for (const key of ["title", "text"] as const) if (typeof raw?.[key] === "string" && raw[key].trim()) out[key] = raw[key];
  return out;
}

/**
 * A rejection written by the structured flow: it always picked a category, and may carry a general note or suggestions. Its legacy `note` /
 * the post's `reviewNote` only mirror a roll-up of the Design comments or suggestions, so they are never a general note.
 */
export function isStructuredRejection(review: ReviewPage | null): boolean {
  const sub = review?.submission;
  return Boolean(sub && ((sub.revisionCategories?.length ?? 0) > 0 || (sub.generalNote ?? "").trim() || sub.textSuggestions));
}

const API_LABEL: Record<ReviewCategory, string> = { text_data: "Text / Data", design: "Design" };

/**
 * A legacy (not structured) rejection whose `note` is exactly a roll-up the server wrote from the Design comments, in any format it ever
 * used: `[Design] body` / `Slide N [Design]: body` (now), the same without the tag (earliest), and with the comment's own categories as the
 * tag (`[Text / data, Design]`, a middle version; "Text / Data" too). Recomputed from the comments in slide order and the target count and
 * compared whole (trimmed): no fuzzy match. Limit: an explicit note a person typed that is character-for-character one of these cannot be
 * told apart from the roll-up and is hidden with it.
 */
export function isGeneratedLegacyRollup(review: ReviewPage | null): boolean {
  const sub = review?.submission;
  const note = (sub?.note ?? "").trim();
  const comments = [...(review?.comments ?? [])].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  if (!sub || !note || comments.length === 0 || isStructuredRejection(review)) return false;
  const count = review?.targets?.length || new Set(comments.map((c) => c.targetId)).size;
  const tags = (labels: Record<ReviewCategory, string>) =>
    comments.map((c) => (c.categories?.length ? REVIEW_CATEGORIES.filter((k) => c.categories!.includes(k)).map((k) => labels[k]).join(", ") : null));
  const lines = (tag: (i: number) => string | null) =>
    comments.map((c, i) => {
      const t = tag(i);
      if (t === null) return null;
      const label = t ? `[${t}]` : "";
      return count === 1 ? `${label}${label ? " " : ""}${c.body}` : `Slide ${c.position}${label ? ` ${label}` : ""}: ${c.body}`;
    });
  const own = [CATEGORY_LABEL, API_LABEL].map((labels) => tags(labels));
  const candidates = [lines(() => "Design"), lines(() => ""), ...own.map((t) => lines((i) => t[i]))];
  return candidates.some((l) => !l.includes(null) && (l as string[]).join("\n").trim() === note);
}

/**
 * The general note: only the submission's own for a structured rejection (never the roll-up, the Text / Data summary or the post's note).
 * For an older one: its note, unless that is a generated roll-up of its comments (then none, and not the post's note either); the post's
 * note only when the rejection has no submission to read or nothing else was written.
 */
export function revisionGeneralNote(job: Pick<Job, "reviewNote" | "reviewedBy">, review: ReviewPage | null, others: { comments: number; suggestions: number; categories: number }): RevisionData["generalNote"] {
  const sub = review?.submission;
  const alone = others.comments + others.suggestions + others.categories === 0;
  const body = isStructuredRejection(review)
    ? (sub?.generalNote ?? "").trim()
    : isGeneratedLegacyRollup(review)
      ? ""
      : (sub?.note ?? "").trim() || (alone ? (job.reviewNote ?? "").trim() : "");
  return body ? { body, authorName: job.reviewedBy?.name ?? "Admin" } : null;
}

/** What the Admin picked: the submission's categories, else an older comment's own (nothing picked: empty). */
export function revisionCategories(review: ReviewPage | null): ReviewCategory[] {
  const own = review?.submission.revisionCategories;
  const picked = own && own.length > 0 ? own : (review?.comments ?? []).flatMap((c) => c.categories ?? []);
  return REVIEW_CATEGORIES.filter((c) => picked.includes(c));
}

/** Path A holds a Canvas design, a template or a direct upload; Path B is a designer's request. */
function pathOfJob(job: Job, canvasInstanceId: string | null): "A" | "B" | null {
  if (job.designRequest) return "B";
  return canvasInstanceId || job.requiresApprovedSubmission || job.designSource === "direct_upload" ? "A" : null;
}

export async function loadRevision(jobId: string): Promise<RevisionData> {
  const job = await fetchJob(jobId);
  const sent = sentBackSubmission(job);
  const review = sent ? await fetchSubmissionReview(jobId, sent.id) : null;
  const canvasInstanceId = parseContent(job.content).canvasInstanceId ?? null;
  const comments = revisionComments(review);
  const suggestions = revisionSuggestions(review);
  const categories = revisionCategories(review);
  const path = review?.path ?? pathOfJob(job, canvasInstanceId);
  return {
    job,
    active: job.approvalStatus === "rejected",
    path,
    directUpload: path === "A" && job.designSource === "direct_upload" && !job.designRequest && !canvasInstanceId,
    comments,
    generalNote: revisionGeneralNote(job, review, { comments: comments.length, suggestions: Object.keys(suggestions).length, categories: categories.length }),
    suggestions,
    categories,
    rejectedAt: sent?.reviewedAt ?? job.reviewedAt ?? null,
    review,
    canvasInstanceId,
    designer: review?.designer ?? job.designRequest?.assignee?.name ?? null,
  };
}

// ── Texts ───────────────────────────────────────────────────────────────────

export const pathName = (path: "A" | "B" | null, directUpload = false) =>
  path === "A" ? (directUpload ? "Path A (Direct Upload)" : "Path A (Studio)") : path === "B" ? "Path B (Designer)" : "";

/** The badge on "Latest design". */
export const pathBadge = (path: "A" | "B", directUpload = false) => (path === "B" ? "Path B · Designer" : directUpload ? "Path A · Direct Upload" : "Path A · Studio");

/** "Thu, 05 Mar 2026, 09:14" */
export const rejectedMoment = (iso: string | null): string => (iso ? reviewMoment(iso).replace(" · ", ", ") : "");

export function bannerLine(rejectedAt: string | null): string {
  const when = rejectedMoment(rejectedAt);
  return `Admin rejected this post${when ? ` on ${when}` : ""}. Revisions go back to Marketing first.`;
}

/** The right of "Latest design": where the design came from. Nothing when the API does not say (never invented). */
export function latestDesignMeta(data: Pick<RevisionData, "path" | "review" | "job" | "canvasInstanceId" | "designer">): string {
  const day = (iso: string | null | undefined) => (iso ? reviewMoment(iso).replace(/^\w+, /, "").replace(/ \d{4}/, "").replace(" · ", ", ") : "");
  if (data.path === "B") {
    // the rejected design stays shown as a reference while the designer's newer answer waits: no "Figma by …" over it
    if (data.job.designRequest?.status === "revision_submitted") return "";
    const done = data.job.designRequest?.doneAt ?? data.review?.submission.submittedAt;
    return [data.designer ? `Figma by ${shortName(data.designer)}` : "", day(done)].filter(Boolean).join(" · ");
  }
  if (data.path === "A" && data.canvasInstanceId) return ["Edited in Studio", day(data.review?.submission.submittedAt)].filter(Boolean).join(" · ");
  return "";
}

/** What Assign again says when it cannot go: null when it can. */
export function assignBlock(job: Pick<Job, "designRequest" | "status" | "approvalStatus">): string | null {
  const request = job.designRequest;
  if (!request) return "This post has no design request.";
  if (request.status === "sent") return "The design is with the designer. Submit becomes available when it comes back.";
  if (request.status !== "done" && request.status !== "revision_submitted") return "The designer has not sent a design yet.";
  return null;
}

/** POST /jobs/:id/design-request/revision: the Admin comment travels with it; the improvement notes and the designer (PIC) are sent. */
export const assignAgain = (jobId: string, note: string, assigneeId: string) =>
  apiFetch<{ request: NonNullable<Job["designRequest"]> }>(`/jobs/${enc(jobId)}/design-request/revision`, { method: "POST", body: JSON.stringify({ note: note.trim(), assigneeId }) });

/**
 * Change Design (Path B, after the designer resubmitted): uploads the new picture and makes it the post's only design. `preserveRejection`
 * keeps the post Revision Required, and nothing is submitted or scheduled. The Figma link of the old design is cleared with it (an empty
 * string is what the PATCH accepts for "none").
 */
export async function changeDesign(jobId: string, file: File): Promise<void> {
  const body = new FormData();
  body.append("file", file);
  const { url } = await apiFetch<{ url: string }>("/upload?keep=1", { method: "POST", body });
  await apiFetch(`/jobs/${enc(jobId)}`, { method: "PATCH", body: JSON.stringify({ mediaUrls: [url], format: "single", designFigmaUrl: "", preserveRejection: true }) });
}

/**
 * Path A Direct Upload: the new design replaces the rejected one. The files are already uploaded (`POST /upload?keep=1`, by UploadDesignCard);
 * this saves them on the post in one PATCH, like the editor does: `videoPosters` is the full map (the server prunes and validates it),
 * `designFigmaUrl` may be "" to clear the link, and `preserveRejection` keeps the post Revision Required. Nothing is submitted.
 */
export const replaceDirectUpload = (jobId: string, design: { mediaUrls: string[]; videoPosters: Record<string, string>; designFigmaUrl: string }) =>
  apiFetch(`/jobs/${enc(jobId)}`, { method: "PATCH", body: JSON.stringify({ ...design, preserveRejection: true }) });

/** Path A Direct Upload: opens the uploaded images in the Studio. The server makes or reuses a hidden design; the post is not changed. */
export async function openRevisionStudio(jobId: string): Promise<string> {
  const { instanceId } = await apiFetch<{ instanceId?: unknown }>(`/jobs/${enc(jobId)}/revision-studio`, { method: "POST" });
  if (typeof instanceId !== "string" || !instanceId) throw new Error("The Studio could not be opened. Try again.");
  return instanceId;
}

/**
 * The design Marketing swapped in (Path B Change Design, Path A Direct Upload), as slides. The rejected submission's targets hold the post's
 * own media addresses as they were when it was sent, so a post whose media now differs from them carries a newer design. null when it has
 * not changed (the rejected design and its pins are shown as before), when there is no rejected submission to compare with, or for a Studio design.
 */
export function replacementSlides(data: Pick<RevisionData, "job" | "review" | "path"> & { directUpload?: boolean }): ReviewSlide[] | null {
  if (!(data.path === "B" || (data.path === "A" && data.directUpload)) || !data.review) return null;
  const content = parseContent(data.job.content);
  const now = content.mediaUrls?.filter((u): u is string => typeof u === "string") ?? [];
  const was = [...data.review.targets].sort((a, b) => a.position - b.position).map((t) => t.mediaUrl);
  if (now.length === 0 || (now.length === was.length && now.every((u, i) => u === was[i]))) return null;
  // only a Direct Upload carries stills; Path B's output stays as it was (posterUrl null)
  const posters = data.path === "A" ? pruneVideoPosters(content.videoPosters, now) : {};
  return now.map((mediaUrl, i) => ({ targetId: `replacement-${i}`, slideId: null, position: i + 1, kind: isVideoUrl(mediaUrl) ? "video" : "image", mediaUrl, posterUrl: posters[mediaUrl] ?? null, width: null, height: null }));
}
