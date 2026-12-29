// The Admin's full-page review (/review?job=<id>, docs/comments): the page payload, the two decisions and the pure rules the page
// needs (subtitle, meta line, caption, feedback drafts, the 2,000-code-point limit). Drafts are never sent until Reject.
import { apiFetch } from "./api";
import { shortName } from "./dashboard-format";
import { formatDate, formatTime } from "./datetime";
import { approveJob } from "./jobActions";
import type { Job } from "./jobTypes";
import { PLATFORM_META } from "./platform-connect";
import { hasFiniteAnchor, isValidAnchor } from "./spatialReview";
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
  /** Normalized [0,1] position on the rendered image; both null/absent for a non-spatial comment. */
  anchorX?: number | null;
  anchorY?: number | null;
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
  /** The reviewers' saved Design comments of the pending submission (only the pending page read; never the history read). */
  drafts?: ServerDraft[];
}

/** One saved Design comment (ReviewCommentDraft) as the server sends it. */
export interface ServerDraft {
  id: string;
  targetId: string;
  body: string;
  anchorX: number | null;
  anchorY: number | null;
  version: number;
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
  /** Present only on a spatial comment, normalized [0,1]; a plain comment omits both keys. */
  anchorX?: number | null;
  anchorY?: number | null;
  /** The saved draft this is the latest text of: the server turns it into the comment once. */
  draftId?: string;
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

/** The saved Design comments: a new one (the clientKey makes a retry return the stored one), a change with the version it was read at, a delete. */
export const createReviewDraft = (jobId: string, body: { submissionId: string; targetId: string; clientKey: string; body: string; anchorX: number | null; anchorY: number | null }) =>
  apiFetch<{ draft: ServerDraft }>(`/jobs/${encodeURIComponent(jobId)}/review/drafts`, { method: "POST", body: JSON.stringify(body) });
export const updateReviewDraft = (jobId: string, draftId: string, body: { submissionId: string; version: number; body: string; anchorX: number | null; anchorY: number | null }) =>
  apiFetch<{ draft: ServerDraft }>(`/jobs/${encodeURIComponent(jobId)}/review/drafts/${encodeURIComponent(draftId)}`, { method: "PATCH", body: JSON.stringify(body) });
export const deleteReviewDraft = (jobId: string, draftId: string, submissionId: string) =>
  apiFetch<{ deleted: true }>(`/jobs/${encodeURIComponent(jobId)}/review/drafts/${encodeURIComponent(draftId)}?submissionId=${encodeURIComponent(submissionId)}`, { method: "DELETE" });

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

/** One unsent Design comment (or the legacy note under NOTE_DRAFT): a pin when both anchors are set. */
export interface CommentDraft {
  /** Client-only key while the comment has no server id. */
  id: string;
  targetId: string;
  body: string;
  anchorX: number | null;
  anchorY: number | null;
  /** Sent once with the first save, so a retried save returns the stored comment, never a second one. Absent on a comment loaded from the server. */
  clientKey?: string;
  /** The server's id and version once the comment is saved. */
  serverId?: string;
  version?: number;
  /** What the server holds: the comment is "saved" only while it equals this. */
  saved?: { body: string; anchorX: number | null; anchorY: number | null };
  /** A save is running, or the last one failed (with the server's words). */
  save?: "saving" | "failed";
  error?: string;
}

export type DraftSaveState = "unsaved" | "saving" | "saved" | "failed";

/** A persisted comment or an unsent draft in the one shape the comment list and the spatial viewer share. */
export interface ReviewCommentItem {
  id: string;
  targetId: string;
  body: string;
  anchorX: number | null;
  anchorY: number | null;
  draft: boolean;
  authorName: string | null;
  createdAt: string | null;
  /** Drafts only. */
  saveState?: DraftSaveState;
  saveError?: string;
  /** Drafts only: the server already holds this comment (a save is "Save changes", a PATCH). */
  hasServerId?: boolean;
}

const newClientKey = (): string => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

/** A new comment of the Admin: a key for its first save, nothing saved yet. */
export const newDraft = (id: string, targetId: string, anchorX: number | null, anchorY: number | null): CommentDraft => ({ id, targetId, body: "", anchorX, anchorY, clientKey: newClientKey() });

/** A comment read from the server (its own id is the local id), already saved. */
export const draftFromServer = (s: ServerDraft): CommentDraft => ({
  id: s.id, targetId: s.targetId, body: s.body, anchorX: s.anchorX, anchorY: s.anchorY, serverId: s.id, version: s.version, saved: { body: s.body, anchorX: s.anchorX, anchorY: s.anchorY },
});

/** The draft after the server stored it: its identity changes, what the Admin typed meanwhile (and the pin, which never moves) does not. */
export const withSaved = (d: CommentDraft, s: ServerDraft): CommentDraft => {
  const { save: _save, error: _error, ...rest } = d;
  return { ...rest, serverId: s.id, version: s.version, saved: { body: s.body.trim(), anchorX: d.anchorX, anchorY: d.anchorY } };
};

/** Worth saving: a slide comment (not the legacy note) with text that differs from what the server holds. A blank one is not saved (the server refuses it). The pin is fixed once placed, so only the text is compared. */
export const draftNeedsSave = (d: CommentDraft): boolean =>
  d.targetId !== NOTE_DRAFT && d.body.trim() !== "" && (!d.saved || d.saved.body !== d.body.trim());

/** "saved" only while the server holds exactly this (trimmed, non-blank) text; a cleared saved comment is "unsaved". */
export const draftSaveState = (d: CommentDraft): DraftSaveState =>
  d.save === "saving" ? "saving" : d.save === "failed" ? "failed" : d.serverId && d.saved && d.body.trim() !== "" && d.saved.body === d.body.trim() ? "saved" : "unsaved";

/** Persisted comments first (API order), then the unsent drafts in creation order: numbered pins match in list and viewer. */
export function reviewCommentItems(persisted: readonly ReviewComment[], drafts: readonly CommentDraft[]): ReviewCommentItem[] {
  return [
    ...persisted.map((c) => ({
      id: c.id, targetId: c.targetId, body: c.body, anchorX: c.anchorX ?? null, anchorY: c.anchorY ?? null, draft: false, authorName: c.authorName, createdAt: c.createdAt,
    })),
    ...drafts.map((d) => ({ id: d.id, targetId: d.targetId, body: d.body, anchorX: d.anchorX, anchorY: d.anchorY, draft: true, authorName: null, createdAt: null, saveState: draftSaveState(d), saveError: d.error, hasServerId: Boolean(d.serverId) })),
  ];
}

/** Picked categories in the server's canonical order (Text / data, then Design), each once. */
export const canonicalCategories = (picked: readonly ReviewCategory[] | undefined): ReviewCategory[] =>
  REVIEW_CATEGORIES.filter((c) => picked?.includes(c));

/** Both anchors set as finite numbers: the draft has a pin (even while its body is blank). */
export const isSpatialDraft = (draft: Pick<CommentDraft, "anchorX" | "anchorY">): boolean => hasFiniteAnchor(draft.anchorX, draft.anchorY);

/** Everything the Admin has written on the page and not sent: client state only. */
export interface ReviewFeedback {
  categories: readonly ReviewCategory[];
  /** All unsent comments (and the legacy note under NOTE_DRAFT), in creation order. */
  drafts: readonly CommentDraft[];
  general: string;
  /** The Content title / Caption as the Admin edited them; a key is absent until the field is touched. */
  edits: Readonly<TextSuggestions>;
}

export const NO_FEEDBACK: ReviewFeedback = { categories: [], drafts: [], general: "", edits: {} };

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

/** Every non-empty (trimmed) draft on a slide, in slide order then draft order; whitespace-only drafts are ignored. Spatial comments carry their anchors. */
export function commentPayload(slides: readonly ReviewSlide[], drafts: readonly CommentDraft[]): RejectComment[] {
  return slides.flatMap((s) =>
    drafts.filter((d) => d.targetId === s.targetId).flatMap((d): RejectComment[] => {
      const body = d.body.trim();
      if (!body) return [];
      const { anchorX, anchorY } = d;
      const ref = d.serverId ? { draftId: d.serverId } : {};
      if (typeof anchorX === "number" && typeof anchorY === "number" && isValidAnchor(anchorX, anchorY)) {
        return [{ targetId: s.targetId, body, anchorX, anchorY, ...ref }];
      }
      return [{ targetId: s.targetId, body, ...ref }];
    }),
  );
}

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
export const legacyNote = (drafts: readonly CommentDraft[]): string => (drafts.find((d) => d.targetId === NOTE_DRAFT)?.body ?? "").trim();

export const COMMENT_REQUIRED_TEXT = "Write a Design comment for at least one slide.";
export const SPATIAL_COMMENT_REQUIRED_TEXT = "Write the comment for this pin, or remove the pin.";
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
  /** The draft at fault, when the refusal names one (a blank pin or an over-long draft). */
  draftId?: string | null;
}

/** The legacy rule: a submission with no slides needs only its note. */
function legacyProblem(drafts: readonly CommentDraft[]): ReviewProblem | null {
  const note = legacyNote(drafts);
  if (!note) return { field: "comment", message: NOTE_REQUIRED_TEXT, targetId: null };
  const long = draftProblem(note);
  return long ? { field: "comment", message: long, targetId: null } : null;
}

/**
 * What stops Reject before any request, naming the first field at fault. A category is always needed; Text / data needs a changed
 * suggestion or a general note, Design needs a comment on at least one slide; suggestions with Text / data off, or comments with
 * Design off, are refused (never silently dropped). A spatial draft with a blank body is refused rather than dropped. A submission
 * with no slides needs only its note.
 */
export function rejectProblem(slides: readonly ReviewSlide[], content: Pick<ReviewContent, "title" | "text">, feedback: ReviewFeedback): ReviewProblem | null {
  if (slides.length === 0) return legacyProblem(feedback.drafts);
  const text = feedback.categories.includes("text_data");
  const design = feedback.categories.includes("design");
  const general = feedback.general.trim();
  const changed = changedSuggestions(content, feedback.edits);
  const comments = commentPayload(slides, feedback.drafts);
  const ordered = slides.flatMap((s) => feedback.drafts.filter((d) => d.targetId === s.targetId));
  const spatial = ordered.some(isSpatialDraft);
  const none = (field: ReviewField, message: string): ReviewProblem => ({ field, message, targetId: null });

  if (!text && !design) return none("categories", CATEGORY_REQUIRED_TEXT);
  if (!text && Object.keys(changed).length > 0) return none("categories", TEXT_OFF_TEXT);
  if (!design && (comments.length > 0 || spatial)) return none("categories", DESIGN_OFF_TEXT);

  if (changed.title === "") return none("title", suggestionEmptyText("title"));
  if (changed.title !== undefined && titleProblem(changed.title)) return none("title", titleProblem(changed.title)!);
  if (changed.text === "") return none("text", suggestionEmptyText("caption"));
  if (generalProblem(general)) return none("general", generalProblem(general)!);
  for (const d of ordered) {
    const body = d.body.trim();
    if (!body) continue;
    const long = draftProblem(body);
    if (long) return { field: "comment", message: long, targetId: d.targetId, draftId: d.id };
  }

  if (text && Object.keys(changed).length === 0 && !general) return none("title", TEXT_DATA_REQUIRED_TEXT);
  for (const d of ordered) {
    if (isSpatialDraft(d) && !d.body.trim()) return { field: "comment", message: SPATIAL_COMMENT_REQUIRED_TEXT, targetId: d.targetId, draftId: d.id };
  }
  if (design && comments.length === 0) return none("comment", COMMENT_REQUIRED_TEXT);
  return null;
}
