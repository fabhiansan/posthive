// What the Content List page reads out of a post: the row of the table, the whole post of the drawer, and the
// file a plan came from. Pure, so the rules are tested without a database; routes/jobsList.ts runs the queries.
// Like the dashboard's toPost, a post leaves the server only as these fields: the content JSON never does, it can
// hold a whole design copy.
import { normalizeCategory, pillarFor } from "./contentTypes.js";
import { normalizeCopywriting } from "./copywriting.js";
import { readSupportingAssets, type SupportingAsset } from "./supportingAssets.js";
import { designHistory, type DesignEvent } from "./designHistory.js";
import { contentOf, images, text } from "./dashboardData.js";
import { artifactsOf, previewFiles } from "./publishedMedia.js";
import { videoPostersOf } from "./videoPosters.js";
import { explainPublishError } from "./publishError.js";
import { missingForReview, type MissingField } from "./submitReadiness.js";

/** Rows in a page of the table, as the design draws it. */
export const LIST_PAGE_SIZE = 10;
export const LIST_PAGE_MAX = 50;

/** A caption in a row is two lines of a table cell. */
const CAPTION_PREVIEW = 200;
/** The design copy cell of a plan can be a whole text; a row shows its start. */
const COPY_PREVIEW = 160;
/** A caption in the drawer: the longest any platform takes is a few thousand characters. */
const CAPTION_MAX = 5000;

// ── A link from a spreadsheet cell ──────────────────────────────────────────

/**
 * The cell's text as an address the browser may open: http(s) only. A plan file is typed by people, and a cell
 * can hold "javascript:…" or a sentence; neither may become an href. Anything else is null.
 */
export function safeLink(value: unknown): string | null {
  const raw = text(value);
  if (!raw || raw.length > 500 || /\s/.test(raw)) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? raw : null;
  } catch {
    return null;
  }
}

// ── One row of the table ────────────────────────────────────────────────────

export interface ListRecord {
  id: string;
  status: string;
  approvalStatus: string | null;
  scheduledFor: Date | null;
  content: string;
  targets: { account: { platform: string } | null }[];
}

export interface ListItem {
  id: string;
  status: string;
  approvalStatus: string | null;
  /** ISO instant, or null for a draft with no date. */
  scheduledFor: string | null;
  title: string;
  /** The start of the caption. */
  caption: string;
  /** Platform ids: the accounts it goes to, else the channels the plan file named. */
  channels: string[];
  /** The row of the imported file this post came from; null for a post made here. */
  sourceRow: number | null;
  /** The design copy cell as an address, when it is one. */
  link: string | null;
  /** The start of the design copy cell when it is text and not an address. */
  designCopy: string;
  /** The first slide's headline from `content.copywriting`, when it has one. */
  copywritingHeadline?: string;
  category: string | null;
}

/** Platforms a post goes to: its accounts', else the ones a plan file named. */
export function channelsOf(content: Record<string, unknown>, targets: ListRecord["targets"]): string[] {
  const fromTargets = targets.flatMap((t) => (t.account ? [t.account.platform] : []));
  const fromFile = Array.isArray(content.platforms) ? content.platforms.filter((p): p is string => typeof p === "string") : [];
  return [...new Set(fromTargets.length > 0 ? fromTargets : fromFile)];
}

export const titleOf = (content: Record<string, unknown>): string =>
  text(content.title).slice(0, 200) || text(content.text).slice(0, 80) || "Untitled";

const sourceRowOf = (content: Record<string, unknown>): number | null =>
  typeof content.sourceRow === "number" && Number.isInteger(content.sourceRow) && content.sourceRow > 0 ? content.sourceRow : null;

export function toListItem(job: ListRecord): ListItem {
  const content = contentOf(job.content);
  const link = safeLink(content.designCopy);
  const copywritingHeadline = normalizeCopywriting(content.copywriting).slides[0].headline;
  return {
    id: job.id,
    status: job.status,
    approvalStatus: job.approvalStatus,
    scheduledFor: job.scheduledFor ? job.scheduledFor.toISOString() : null,
    title: titleOf(content),
    caption: text(content.text).slice(0, CAPTION_PREVIEW),
    channels: channelsOf(content, job.targets),
    sourceRow: sourceRowOf(content),
    link,
    designCopy: link ? "" : text(content.designCopy).slice(0, COPY_PREVIEW),
    ...(copywritingHeadline ? { copywritingHeadline } : {}),
    category: text(content.category).slice(0, 60) || null,
  };
}

// ── The file a plan came from ───────────────────────────────────────────────

/** The import a post came in with, as `importSource` in its content. Null for a post made here. */
export function importSourceOf(content: Record<string, unknown>): { fileName: string; importedAt: string } | null {
  const source = content.importSource;
  if (!source || typeof source !== "object") return null;
  const { fileName, importedAt } = source as Record<string, unknown>;
  const name = text(fileName);
  const at = text(importedAt);
  return name && at && !Number.isNaN(Date.parse(at)) ? { fileName: name.slice(0, 200), importedAt: new Date(at).toISOString() } : null;
}

// ── The whole post, for the drawer ──────────────────────────────────────────

export interface DetailRecord extends ListRecord {
  commentText: string | null;
  createdAt: Date;
  reviewNote: string | null;
  reviewedAt: Date | null;
  reviewedBy: { name: string } | null;
  user: { name: string } | null;
  targets: { id: string; status: string; error: string | null; account: { platform: string; displayName: string } | null }[];
  submittedAt?: Date | null;
  /** Path A: the post is sent through an approved Canvas submission (PostJob.requiresApprovedSubmission). */
  requiresApprovedSubmission?: boolean;
  approvedSubmissionId?: string | null;
  /** Path A in a workspace without review: the `publish_ready` snapshot the post was scheduled from. */
  publishingSubmissionId?: string | null;
  /** PostJob.designSource: the editor's explicit "direct_upload" marker, null otherwise. */
  designSource?: string | null;
  /** Newest first. Only what the drawer previews: no content, targets or note. */
  submissions?: { id: string; number: number; status: string; artifacts: unknown; canvasInstanceId: string | null }[];
  designRequest: { status: string; deadline: Date | null; doneAt: Date | null; assignee: { name: string } | null; brief?: string; referenceUrl?: string | null; sentAt?: Date | null; figmaUrl?: string | null; designerNote?: string | null; revisionNote?: string | null; history?: unknown } | null;
}

export interface ActivityEntry {
  kind: "imported" | "created" | "approved" | "revision" | "failed" | "needs_check";
  by: string | null;
  /** ISO instant; null when nothing recorded when it happened (a failure shows the attempt, not a time). */
  at: string | null;
  /** The reviewer's note, or why a channel failed. */
  note: string | null;
  /** The platform of a failure. */
  channel: string | null;
}

export interface PostDetail extends ListItem {
  assets: { link: string | null; text: string };
  supportingAssets?: SupportingAsset[];
  /** The first slide's body from `content.copywriting`, when it has one. */
  copywritingBody?: string;
  /** The first slide's description from `content.copywriting`, when it has one. */
  copywritingDescription?: string;
  designPath: "A" | "B" | null;
  /** The post has a Studio (Canvas) design: Send for Approval needs that design's files, which only the editor draws. */
  studio: boolean;
  designInfo: { brief: string; referenceUrl: string | null; sentAt: string | null; revisionNote: string | null; designerNote: string | null; inProgress: boolean; history: DesignEvent[] } | null;
  pillar: string | null;
  /** Who is asked about the post: the plan's PIC, else the person who made it. */
  owner: string | null;
  accounts: { platform: string; displayName: string }[];
  /** The whole caption (cut at a few thousand characters) and its length. */
  caption: string;
  captionLength: number;
  commentText: string | null;
  media: string[];
  /** Direct Upload only: the post's own files in saved order (pictures and videos, each checked); absent for every other post. A poster only for a video. */
  mediaItems?: MediaItem[];
  reviewNote: string | null;
  source: { fileName: string; importedAt: string } | null;
  activity: ActivityEntry[];
  /** Channels whose outcome is unknown: a person checks the platform and settles each (POST /jobs/:id/targets/:targetId/reconcile). */
  checks: { targetId: string; platform: string; account: string; error: string | null }[];
  /** What a post still lacks before it can be sent for review (the rule the submit route applies), in form order. */
  missing: MissingField[];
  /** `single` or `carousel`; null until Marketing picks one. */
  format: "single" | "carousel" | null;
  /** The link to the customised design (Figma or any https), as Marketing saved it. */
  designFigmaUrl: string | null;
  /** The request to a designer, when there is one; `deadline` is an ISO instant, or null (a saved brief may have none). `doneAt` only for a done one: the designer's link is then the post's `designFigmaUrl`. */
  designRequest: { status: string; assignee: string | null; deadline: string | null; doneAt: string | null } | null;
  requiresApprovedSubmission: boolean;
  approvedSubmissionId: string | null;
  publishingSubmissionId: string | null;
  designSource: string | null;
  submissions: { id: string; number: number; status: string; artifacts: unknown; canvasInstanceId: string | null }[];
  /** The designer who made the SOURCE template of the Canvas design (set by the route, which has to look it up); null when unknown or not Path A. */
  canvasDesignerName: string | null;
}

/** What is recorded about a post, oldest first: when it came in, who answered its review, what failed. */
export function activityOf(job: DetailRecord, content: Record<string, unknown>): ActivityEntry[] {
  const out: ActivityEntry[] = [];
  const source = importSourceOf(content);
  const by = job.user?.name ?? null;
  out.push(
    source
      ? { kind: "imported", by, at: source.importedAt, note: null, channel: null }
      : { kind: "created", by, at: job.createdAt.toISOString(), note: null, channel: null },
  );

  if (job.reviewedAt) {
    const reviewer = job.reviewedBy?.name ?? null;
    if (job.approvalStatus === "rejected") out.push({ kind: "revision", by: reviewer, at: job.reviewedAt.toISOString(), note: job.reviewNote, channel: null });
    else if (job.approvalStatus === "approved") out.push({ kind: "approved", by: reviewer, at: job.reviewedAt.toISOString(), note: null, channel: null });
  }

  for (const t of job.targets) {
    // A sentence the runner wrote stays as it is. Rows saved before that hold the platform's JSON ("LinkedIn post failed: {...}"):
    // explaining them here makes an old post's drawer read the same as a new one, with no backfill.
    // A channel whose outcome is unknown is not a failure: the sentence the runner stored is already plain, and says to check the platform
    if (t.status === "post_unknown" && t.account) out.push({ kind: "needs_check", by: null, at: null, note: (t.error ?? "").slice(0, 500) || null, channel: t.account.platform });
    else if (t.error && t.account) out.push({ kind: "failed", by: null, at: null, note: explainPublishError(t.account.platform, t.error).slice(0, 300), channel: t.account.platform });
  }
  return out;
}

/**
 * The one submission whose files the drawer previews: the exact approved one (never "the latest"), else the one waiting for review,
 * else the one sent back. Anything else (superseded, rejected, an older round) is never shown as the post's picture.
 */
export function previewSubmission(job: Pick<DetailRecord, "approvedSubmissionId" | "publishingSubmissionId" | "approvalStatus" | "submissions">): { artifacts: unknown } | null {
  const subs = job.submissions ?? [];
  if (job.approvedSubmissionId) return subs.find((s) => s.id === job.approvedSubmissionId && s.status === "approved") ?? null;
  // A post scheduled without review: its own publish_ready snapshot, exactly (no other row stands in for it)
  if (job.publishingSubmissionId) return subs.find((s) => s.id === job.publishingSubmissionId && s.status === "publish_ready") ?? null;
  const want = job.approvalStatus === "pending" ? "pending" : job.approvalStatus === "rejected" ? "changes_requested" : null;
  return want ? subs.find((s) => s.status === want) ?? null : null;
}

export interface MediaItem { url: string; kind: "image" | "video"; poster?: string }

const VIDEO_FILE = /\.(mp4|mov|m4v|webm)(\?.*)?$/i;
// The same rules as images() (length, /uploads shape, http(s)), never a private Canvas file.
const isPrivate = (url: string): boolean => url.includes(".canvas-private") || /^\/canvas\//i.test(url.startsWith("/") ? url : (() => { try { return new URL(url).pathname; } catch { return "/canvas/"; } })());
const safeImage = (url: unknown): url is string => typeof url === "string" && images([url])[0] === url && !VIDEO_FILE.test(url) && !isPrivate(url);
const safeVideo = (url: unknown): url is string =>
  typeof url === "string" && url.length <= 500 && VIDEO_FILE.test(url) && (/^\/uploads\/(?:[\w-]+\/)?[\w-]+\.\w+$/.test(url) || /^https?:\/\//i.test(url)) && !isPrivate(url);

/** Direct Upload's own files in saved order: a picture, or a video with its stored still when that is a safe picture. Anything else is left out. */
export function directUploadMedia(content: Record<string, unknown>): MediaItem[] {
  const posters = videoPostersOf(content);
  const list = Array.isArray(content.mediaUrls) ? content.mediaUrls : [];
  return list.flatMap((url): MediaItem[] => {
    if (typeof url === "string" && VIDEO_FILE.test(url)) {
      if (!safeVideo(url)) return [];
      const poster = posters[url];
      return [safeImage(poster) ? { url, kind: "video", poster } : { url, kind: "video" }];
    }
    return safeImage(url) ? [{ url, kind: "image" }] : [];
  }).slice(0, 20);
}

export function toDetail(job: DetailRecord): PostDetail {
  const content = contentOf(job.content);
  const item = toListItem(job);
  const category = normalizeCategory(content.category);
  const caption = text(content.text);
  const copywritingSlide = normalizeCopywriting(content.copywriting).slides[0];
  const supportingAssets = readSupportingAssets(content.supportingAssets);
  return {
    ...item,
    ...(copywritingSlide.body ? { copywritingBody: copywritingSlide.body } : {}),
    ...(copywritingSlide.description ? { copywritingDescription: copywritingSlide.description } : {}),
    assets: { link: safeLink(content.assetNotes), text: safeLink(content.assetNotes) ? "" : text(content.assetNotes).slice(0, 500) },
    ...(supportingAssets.length > 0 ? { supportingAssets } : {}),
    studio: Boolean(content.canvasInstanceId),
    designPath: job.designRequest ? "B" : content.canvasInstanceId || (Array.isArray(content.canvasDesigns) && content.canvasDesigns.length) ? "A" : null,
    designInfo: job.designRequest ? {
      brief: job.designRequest.brief ?? "",
      referenceUrl: safeLink(job.designRequest.referenceUrl),
      sentAt: job.designRequest.sentAt?.toISOString() ?? null,
      revisionNote: job.designRequest.revisionNote ?? null,
      designerNote: job.designRequest.status === "done" || job.designRequest.status === "revision_submitted" ? job.designRequest.designerNote ?? null : designHistory(job.designRequest.history).filter((e) => e.kind === "submitted").at(-1)?.note ?? null,
      inProgress: job.designRequest.status === "sent" && Boolean(job.designRequest.figmaUrl || job.designRequest.designerNote),
      history: designHistory(job.designRequest.history),
    } : null,
    pillar: text(content.pillar) || (category ? pillarFor(category) : null),
    owner: text(content.picContent) || job.user?.name || null,
    accounts: job.targets.flatMap((t) => (t.account ? [t.account] : [])),
    caption: caption.slice(0, CAPTION_MAX),
    captionLength: caption.length,
    commentText: job.commentText,
    media: images(previewFiles(content, artifactsOf(previewSubmission(job)?.artifacts))).slice(0, 20),
    ...(job.designSource === "direct_upload" && !job.designRequest && !content.canvasInstanceId && !content.canvasTemplateId && !(Array.isArray(content.canvasDesigns) && content.canvasDesigns.length) && job.requiresApprovedSubmission !== true
      ? { mediaItems: directUploadMedia(content) }
      : {}),
    reviewNote: job.reviewNote,
    source: importSourceOf(content),
    activity: activityOf(job, content),
    checks: job.targets.flatMap((t) => (t.status === "post_unknown" && t.account ? [{ targetId: t.id, platform: t.account.platform, account: t.account.displayName, error: t.error }] : [])),
    format: content.format === "single" || content.format === "carousel" ? content.format : null,
    designFigmaUrl: safeLink(content.designFigmaUrl),
    designRequest: job.designRequest
      ? {
          status: job.designRequest.status,
          assignee: job.designRequest.assignee?.name ?? null,
          deadline: job.designRequest.deadline ? job.designRequest.deadline.toISOString() : null,
          doneAt: job.designRequest.status === "done" && job.designRequest.doneAt ? job.designRequest.doneAt.toISOString() : null,
        }
      : null,
    requiresApprovedSubmission: job.requiresApprovedSubmission === true,
    approvedSubmissionId: job.approvedSubmissionId ?? null,
    publishingSubmissionId: job.publishingSubmissionId ?? null,
    designSource: job.designSource ?? null,
    submissions: job.submissions ?? [],
    canvasDesignerName: null,
    missing: missingForReview({
      scheduledFor: job.scheduledFor,
      content: job.content,
      targetPlatforms: job.targets.flatMap((t) => (t.account ? [t.account.platform] : [])),
    }),
  };
}
