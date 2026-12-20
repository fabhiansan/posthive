// The Admin's full-page review (/review?job=<id>, docs/comments): the page payload, the two decisions and the pure rules the page
// needs (subtitle, meta line, caption, feedback drafts, the 2,000-code-point limit). Drafts are never sent until Reject.
import { apiFetch } from "./api";
import { shortName } from "./dashboard-format";
import { formatDate, formatTime } from "./datetime";
import { approveJob } from "./jobActions";
import type { Job } from "./jobTypes";
import { PLATFORM_META } from "./platform-connect";
import type { SubmissionArtifact } from "./submissions";

/** Most a comment (or the general note / legacy note) may hold: Unicode code points after trim, the same count as the server. */
export const COMMENT_MAX = 2000;
/** Most a suggested content title may hold: the same bound as the content field. */
export const TITLE_MAX = 200;

export type ReviewTargetKind = "image" | "video" | "pdf_page";

/** One slide target exactly as the API sends it. */
export interface ReviewTarget {
  id: string;
  position: number;
  kind: ReviewTargetKind;
  mediaUrl: string;
  posterUrl: string | null;
  width: number | null;
  height: number | null;
  /** The Canvas slide this target came from (public id), null for a file with no Studio slide; absent from an older API answer. */
  slideId?: string | null;
}

/** The shared slide descriptor the stage and the strip consume (`id` is `targetId`). */
export interface ReviewSlide {
  targetId: string;
  /** Carried from the target; null when the API sent none. */
  slideId: string | null;
  position: number;
  kind: ReviewTargetKind;
  mediaUrl: string;
  posterUrl: string | null;
  width: number | null;
  height: number | null;
}

export interface ReviewContent {
  title?: string;
  text?: string;
  mediaType?: "post" | "reel" | "story";
  youtubeType?: "short" | "video";
  perAccount?: Record<string, { text?: string; commentText?: string }>;
}

export interface ReviewChannel {
  accountId: string;
  platform: string;
  displayName: string;
}

export type ReviewCategory = "text_data" | "design";
/** The canonical order the server stores and expects. */
export const REVIEW_CATEGORIES: readonly ReviewCategory[] = ["text_data", "design"];

/** The Admin's proposed wording: only the fields that differ from what Marketing wrote. */
export interface TextSuggestions {
  title?: string;
  text?: string;
}

export interface ReviewComment {
  id: string;
  targetId: string;
  position: number;
  body: string;
  /** Only an older comment carries its own categories; today they belong to the submission. */
  categories?: ReviewCategory[];
  authorName: string;
  createdAt: string;
}

export interface ReviewPage {
  submission: {
    id: string;
    number: number;
    status: string;
    submittedAt: string;
    submitter: { name: string } | null;
    isResubmission: boolean;
    revision: number;
    note?: string | null;
    /** Submission-level feedback (absent on an older submission, which only has comments or the note). */
    revisionCategories?: ReviewCategory[];
    generalNote?: string | null;
    textSuggestions?: TextSuggestions | null;
  };
  post: { id: string; scheduledFor: string | null };
  content: ReviewContent;
  commentText: string | null;
  channels: ReviewChannel[];
  artifacts: SubmissionArtifact[];
  path: "A" | "B" | null;
  designer: string | null;
  targets: ReviewTarget[];
  previousRejection: { submissionId: string; number: number; text: string } | null;
  comments: ReviewComment[];
  canDecide: boolean;
}

// ── The calls ───────────────────────────────────────────────────────────────

/** The post's pending submission (owner/admin). 409 NOT_PENDING when nothing waits for review. */
export const fetchReviewPage = (jobId: string) => apiFetch<ReviewPage>(`/jobs/${encodeURIComponent(jobId)}/review`);

/** Any submission of the post, read-only (`canDecide` is false). */
export const fetchSubmissionReview = (jobId: string, submissionId: string) =>
  apiFetch<ReviewPage>(`/jobs/${encodeURIComponent(jobId)}/submissions/${encodeURIComponent(submissionId)}/review`);

export interface RejectComment {
  targetId: string;
  body: string;
}

export interface RejectBody {
  submissionId: string;
  revisionCategories: ReviewCategory[];
  generalNote?: string;
  textSuggestions?: TextSuggestions;
  comments?: RejectComment[];
}

/** Reject with feedback: the categories, suggestions, general note and slide comments are saved together in one transaction. Target ids, never positions. */
export const rejectJobWithComments = (jobId: string, body: RejectBody) =>
  apiFetch<Job>(`/jobs/${encodeURIComponent(jobId)}/reject`, { method: "POST", body: JSON.stringify(body) });

/** The legacy reject (a submission with no slide targets): one note, no comments array. */
export const rejectJobWithNote = (jobId: string, note: string) =>
  apiFetch<Job>(`/jobs/${encodeURIComponent(jobId)}/reject`, { method: "POST", body: JSON.stringify({ note }) });

/** Approve + schedule through the unchanged route; comments are never part of it. */
export const approveReview = (page: Pick<ReviewPage, "post">) =>
  approveJob({ id: page.post.id, scheduledFor: page.post.scheduledFor } as Job);

/** `code` of an API refusal (NOT_PENDING, COMMENT_TOO_LONG, …), when it sent one. */
export const reviewErrorCode = (e: unknown): string | null => {
  const code = (e as { data?: { code?: unknown } } | null)?.data?.code;
  return typeof code === "string" ? code : null;
};

// ── Navigation ──────────────────────────────────────────────────────────────

export const reviewHref = (jobId: string) => `/review?job=${encodeURIComponent(jobId)}`;

export const REVIEW_OPENER_KEY = "ph:review-opener";
export const REVIEW_FALLBACK = "/tasks";

/** In-app opener (Content List, dashboard, My Task): where Reject / Approve return to. Kept per post, so an abandoned one never misleads another. */
export function rememberReviewOpener(jobId: string): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("open"); // the drawer of a post that is decided by then
    window.sessionStorage.setItem(REVIEW_OPENER_KEY, JSON.stringify({ jobId, path: `${url.pathname}${url.search}` }));
  } catch { /* storage may be blocked: the page falls back to /tasks */ }
}

/** The page to return to after a decision (then forgotten): the opener of this post, else /tasks. */
export function takeReviewReturn(jobId: string): string {
  try {
    const raw = window.sessionStorage.getItem(REVIEW_OPENER_KEY);
    window.sessionStorage.removeItem(REVIEW_OPENER_KEY);
    const stored = raw ? (JSON.parse(raw) as { jobId?: unknown; path?: unknown }) : null;
    const path = stored?.jobId === jobId && typeof stored.path === "string" ? stored.path : null;
    // an app path only: never another site, never the review page itself
    if (path && path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/review")) return path;
  } catch { /* fall through */ }
  return REVIEW_FALLBACK;
}

// ── What the page shows ─────────────────────────────────────────────────────

export const platformLabel = (platform: string): string => PLATFORM_META[platform]?.label ?? platform;

export const slidesOf = (targets: readonly ReviewTarget[]): ReviewSlide[] =>
  [...targets].sort((a, b) => a.position - b.position).map((t) => ({
    targetId: t.id, slideId: t.slideId ?? null, position: t.position, kind: t.kind, mediaUrl: t.mediaUrl, posterUrl: t.posterUrl, width: t.width, height: t.height,
  }));

/** "Wed, 04 Mar 2026 · 10:12" in WIB. */
export function reviewMoment(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const part = (o: Intl.DateTimeFormatOptions) => formatDate(d, o);
  return `${part({ weekday: "short" })}, ${part({ day: "2-digit" })} ${part({ month: "short" })} ${part({ year: "numeric" })} · ${formatTime(d)}`;
}

/** "Submitted by Rina A. · Wed, 04 Mar 2026 · 10:12 · Path B · Designer": path and designer only when the post has them. */
export function reviewSubtitle(page: Pick<ReviewPage, "submission" | "path" | "designer">): string {
  const { submission, path, designer } = page;
  const name = shortName(submission.submitter?.name);
  const parts = [
    `${submission.isResubmission ? "Resubmitted" : "Submitted"}${name ? ` by ${name}` : ""}`,
    reviewMoment(submission.submittedAt),
    submission.isResubmission ? `Revision #${submission.revision}` : "",
    path ? `Path ${path}` : "",
    path === "B" ? designer ?? "" : "",
  ];
  return parts.filter(Boolean).join(" · ");
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Sat, 07 Mar 2026 · 08:00 WIB", or the plain words when no time was asked for. */
export function publishingMoment(iso: string | null): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime()) || d.getTime() <= 0) return "No time requested";
  return `${reviewMoment(d.toISOString())} WIB`;
}

/** "LinkedIn · Instagram · Sat, 07 Mar 2026 · 08:00 WIB". */
export function publishingLine(page: Pick<ReviewPage, "channels" | "post">): string {
  const labels = [...new Set(page.channels.map((c) => platformLabel(c.platform)))];
  return [...labels, publishingMoment(page.post.scheduledFor)].join(" · ");
}

export const fileNameOf = (url: string): string => {
  const last = url.split(/[?#]/)[0].split("/").filter(Boolean).pop() ?? "";
  try { return decodeURIComponent(last); } catch { return last; }
};

/** The right of the card's heading: "LinkedIn · PDF · 5 pages", from the files that were sent (else what the targets are). */
export function previewMeta(page: Pick<ReviewPage, "artifacts" | "targets" | "channels">): string {
  const slides = page.targets;
  if (slides.length === 0) return "";
  const artifacts = Array.isArray(page.artifacts) ? page.artifacts : [];
  const pdf = slides[0].kind === "pdf_page";
  const art = artifacts.find((a) => (pdf ? a.format === "pdf" : a.format !== "pdf"));
  if (art) return [platformLabel(art.platform), art.format.toUpperCase(), pdf ? plural(slides.length, "page") : plural(slides.length, "image")].join(" · ");
  const videos = slides.filter((s) => s.kind === "video").length;
  const images = slides.length - videos;
  const labels = [...new Set(page.channels.map((c) => platformLabel(c.platform)))].join(", ");
  const count = [images ? plural(images, "image") : "", videos ? plural(videos, "video") : ""].filter(Boolean).join(", ");
  return [labels, count].filter(Boolean).join(" · ");
}

/** Under the stage: "Page 1 / 5 · env-enforcement-carousel.pdf", "Slide 2 / 4", nothing for one lone image. */
export function slideCaption(slide: ReviewSlide, total: number): string {
  const at = `${slide.position} / ${total}`;
  if (slide.kind === "pdf_page") return [`Page ${at}`, fileNameOf(slide.mediaUrl)].filter(Boolean).join(" · ");
  if (total <= 1) return slide.kind === "video" ? "Video" : "";
  return `Slide ${at}${slide.kind === "video" ? " · Video" : ""}`;
}

// ── Feedback drafts and Reject ──────────────────────────────────────────────

/** Unicode code points, not UTF-16 units: 2,000 emoji are 2,000. */
export const countCodePoints = (text: string): number => Array.from(text).length;

/** The key the one note of a submission with no slide targets is kept under. */
export const NOTE_DRAFT = "note";

/** Picked categories in the server's canonical order (Text / data, then Design), each once. */
export const canonicalCategories = (picked: readonly ReviewCategory[] | undefined): ReviewCategory[] =>
  REVIEW_CATEGORIES.filter((c) => picked?.includes(c));

/** Everything the Admin has written on the page and not sent: client state only. */
export interface ReviewFeedback {
  categories: readonly ReviewCategory[];
  /** targetId -> the slide's Design comment (the legacy note under NOTE_DRAFT). */
  drafts: Readonly<Record<string, string>>;
  general: string;
  /** The Content title / Caption as the Admin edited them; a key is absent until the field is touched. */
  edits: Readonly<TextSuggestions>;
}

export const NO_FEEDBACK: ReviewFeedback = { categories: [], drafts: {}, general: "", edits: {} };

/** The suggestions: a field counts only when its trimmed value differs from the actual (trimmed) content, so a restored field is left out. */
export function changedSuggestions(content: Pick<ReviewContent, "title" | "text">, edits: Readonly<TextSuggestions>): TextSuggestions {
  const out: TextSuggestions = {};
  for (const key of ["title", "text"] as const) {
    const edit = edits[key];
    if (edit === undefined) continue;
    const value = edit.trim();
    if (value !== (content[key] ?? "").trim()) out[key] = value;
  }
  return out;
}

/** Every non-empty (trimmed) draft of a target, in the targets' order; whitespace-only drafts are ignored. */
export function commentPayload(slides: readonly ReviewSlide[], drafts: Readonly<Record<string, string>>): RejectComment[] {
  return slides.flatMap((s) => {
    const body = (drafts[s.targetId] ?? "").trim();
    return body ? [{ targetId: s.targetId, body }] : [];
  });
}

/** Any unsent feedback anywhere (a category, any slide's comment even when Design is off, the general note, a changed suggestion): Approve is off then. */
export const hasReviewDraft = (feedback: ReviewFeedback, content: Pick<ReviewContent, "title" | "text">): boolean =>
  feedback.categories.length > 0 ||
  feedback.general.trim() !== "" ||
  Object.values(feedback.drafts).some((t) => t.trim() !== "") ||
  Object.keys(changedSuggestions(content, feedback.edits)).length > 0;

/** What Reject sends for a submission with slide targets: all of the feedback in one body. */
export function rejectBody(submissionId: string, slides: readonly ReviewSlide[], content: Pick<ReviewContent, "title" | "text">, feedback: ReviewFeedback): RejectBody {
  const general = feedback.general.trim();
  const suggestions = changedSuggestions(content, feedback.edits);
  const comments = commentPayload(slides, feedback.drafts);
  return {
    submissionId,
    revisionCategories: canonicalCategories(feedback.categories),
    ...(general ? { generalNote: general } : {}),
    ...(Object.keys(suggestions).length > 0 ? { textSuggestions: suggestions } : {}),
    ...(comments.length > 0 ? { comments } : {}),
  };
}

/** The legacy note: the one textarea of a submission with no slide targets. */
export const legacyNote = (drafts: Readonly<Record<string, string>>): string => (drafts[NOTE_DRAFT] ?? "").trim();

export const COMMENT_REQUIRED_TEXT = "Write a Design comment for at least one slide.";
export const NOTE_REQUIRED_TEXT = "Write feedback to reject";
export const CATEGORY_REQUIRED_TEXT = "Choose what needs revision: Text / data, Design, or both.";
export const TEXT_DATA_REQUIRED_TEXT = "Suggest a change to the title or caption, or write a general note.";
export const TEXT_OFF_TEXT = "Select Text / data to send your suggested changes, or restore the original text.";
export const DESIGN_OFF_TEXT = "Select Design to send your slide comments, or clear them.";
export const suggestionEmptyText = (label: string) => `Write the new ${label}, or restore the original.`;
export const commentTooLongText = (count: number) => `Keep the comment to ${COMMENT_MAX.toLocaleString("en-US")} characters (now ${count.toLocaleString("en-US")})`;
export const noteTooLongText = (count: number) => `Keep the note to ${COMMENT_MAX.toLocaleString("en-US")} characters (now ${count.toLocaleString("en-US")})`;
export const titleTooLongText = (count: number) => `Keep the title to ${TITLE_MAX.toLocaleString("en-US")} characters (now ${count.toLocaleString("en-US")})`;

/** Why a slide comment may not be sent (null when fine). */
export function draftProblem(text: string): string | null {
  const count = countCodePoints(text.trim());
  return count > COMMENT_MAX ? commentTooLongText(count) : null;
}

/** Why the general note may not be sent (null when fine). */
export function generalProblem(text: string): string | null {
  const count = countCodePoints(text.trim());
  return count > COMMENT_MAX ? noteTooLongText(count) : null;
}

/** Why a suggested title may not be sent (null when fine). */
export function titleProblem(text: string): string | null {
  const count = countCodePoints(text.trim());
  return count > TITLE_MAX ? titleTooLongText(count) : null;
}

/** The field a refusal belongs to: `targetId` is the slide to show for it (null: the current one). */
export type ReviewField = "categories" | "title" | "text" | "general" | "comment";
export interface ReviewProblem {
  field: ReviewField;
  message: string;
  targetId: string | null;
}

/** The legacy rule: a submission with no slides needs only its note. */
function legacyProblem(drafts: Readonly<Record<string, string>>): ReviewProblem | null {
  const note = legacyNote(drafts);
  if (!note) return { field: "comment", message: NOTE_REQUIRED_TEXT, targetId: null };
  const long = draftProblem(note);
  return long ? { field: "comment", message: long, targetId: null } : null;
}

/**
 * What stops Reject before any request, naming the first field at fault. A category is always needed; Text / data needs a changed
 * suggestion or a general note, Design needs a comment on at least one slide; suggestions with Text / data off, or comments with
 * Design off, are refused (never silently dropped). A submission with no slides needs only its note.
 */
export function rejectProblem(slides: readonly ReviewSlide[], content: Pick<ReviewContent, "title" | "text">, feedback: ReviewFeedback): ReviewProblem | null {
  if (slides.length === 0) return legacyProblem(feedback.drafts);
  const text = feedback.categories.includes("text_data");
  const design = feedback.categories.includes("design");
  const general = feedback.general.trim();
  const changed = changedSuggestions(content, feedback.edits);
  const comments = commentPayload(slides, feedback.drafts);
  const none = (field: ReviewField, message: string): ReviewProblem => ({ field, message, targetId: null });

  if (!text && !design) return none("categories", CATEGORY_REQUIRED_TEXT);
  if (!text && Object.keys(changed).length > 0) return none("categories", TEXT_OFF_TEXT);
  if (!design && comments.length > 0) return none("categories", DESIGN_OFF_TEXT);

  if (changed.title === "") return none("title", suggestionEmptyText("title"));
  if (changed.title !== undefined && titleProblem(changed.title)) return none("title", titleProblem(changed.title)!);
  if (changed.text === "") return none("text", suggestionEmptyText("caption"));
  if (generalProblem(general)) return none("general", generalProblem(general)!);
  for (const c of comments) {
    const long = draftProblem(c.body);
    if (long) return { field: "comment", message: long, targetId: c.targetId };
  }

  if (text && Object.keys(changed).length === 0 && !general) return none("title", TEXT_DATA_REQUIRED_TEXT);
  if (design && comments.length === 0) return none("comment", COMMENT_REQUIRED_TEXT);
  return null;
}
