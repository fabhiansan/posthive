// The Edit Content page (docs/design/Edit Content · Path A / Path B): what the form holds, what a save sends, what it
// refuses and what the side cards say. Pure, so it is tested without a screen; components/post-editor reads it.
//
// The page edits the fields of the design and nothing else. A post can carry much more (a YouTube video, a Bluesky
// warning, a plan's notes): a save sends ONLY the keys the person changed, so everything else stays as it was stored.
import type { Account } from "@/components/PlatformPreview";
import { filterOf, dayLabel, type ListFilter } from "./content-list";
import { shortName } from "./dashboard-format";
import { APP_TZ_LABEL, formatTime, fromWibInput, toWibInput, wibDateKey } from "./datetime";
import type { DesignRequestView, Job } from "./jobTypes";
import { platformLabel } from "./platforms";
import { isPastQuarter, pastQuarterReason } from "./quarter";
import { missingForReview, type MissingField } from "./submitReadiness";
import { designsOf, pruneDesigns, type PostDesign } from "./designImage";
import { EMPTY_COPYWRITING, readCopywritingFromContent, sameCopywriting, type PostCopywriting } from "./copywriting";

/** The channels the page is made for (docs/content-types.md). Any other channel a post has is kept and only named. */
export const EDITOR_PLATFORMS = ["linkedin", "instagram"] as const;

export type PostFormat = "single" | "carousel";

export const FORMAT_OPTIONS: { value: PostFormat; label: string }[] = [
  { value: "single", label: "Single Image/Video" },
  { value: "carousel", label: "Carousel" },
];

/** What the server accepts for an image (PNG, JPG or WEBP, 10 MB): the dropzone checks first so a wrong file never leaves the browser. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];
export const MAX_IMAGE_MB = 10;
/** The most Instagram takes for one picture (Meta); a JPEG goes out as it is, so the editor warns about a heavier one. */
export const IG_MAX_MB = 8;
/** Most files one post takes: an Instagram carousel is 20 (Meta). The same for every plan; the server's MAX_POST_FILES (apps/api/src/lib/plans.ts). */
export const MAX_FILES = 20;

export type PerAccount = Record<string, { text?: string; commentText?: string }>;

/** What a post's Supporting assets can hold: a PDF is LEGACY (uploaded before the Studio Photos decision): still read, listed and kept. */
export const SUPPORTING_ASSET_TYPES = ["image/png", "image/jpeg", "application/pdf"] as const;
export type SupportingAssetType = (typeof SUPPORTING_ASSET_TYPES)[number];
/** What a NEW upload takes (docs/ai/generate-design-studio): PNG or JPG, 10 MB each. */
export const SUPPORTING_ASSET_UPLOAD_TYPES = ["image/png", "image/jpeg"] as const;
export const MAX_SUPPORTING_ASSET_BYTES = 10_000_000;

/** One uploaded file kept with the post (content.supportingAssets, in the order it was uploaded). Never part of `mediaUrls`. */
export interface SupportingAsset {
  url: string;
  name: string;
  size: number;
  type: SupportingAssetType;
}

/** A file the Supporting assets dropzone refuses before sending it (null: fine). */
export function supportingAssetProblem(file: { name: string; type: string; size: number }): string | null {
  if (!(SUPPORTING_ASSET_UPLOAD_TYPES as readonly string[]).includes(file.type)) return `${file.name} is not a PNG or JPG file. Choose a PNG or JPG.`;
  if (file.size > MAX_SUPPORTING_ASSET_BYTES) return `${file.name} is over 10 MB. Choose a smaller file.`;
  return null;
}

/** The photos the Studio can use: PNG or JPG. A legacy PDF is never one. */
export const isSupportingPhoto = (a: Pick<SupportingAsset, "type">): boolean => (SUPPORTING_ASSET_UPLOAD_TYPES as readonly string[]).includes(a.type);
export const supportingPhotos = (assets: readonly SupportingAsset[]): SupportingAsset[] => assets.filter(isSupportingPhoto);

/** The stored assets, in order; an entry that is not exactly the shape the editor writes is skipped, never thrown on. */
export function readSupportingAssets(raw: unknown): SupportingAsset[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((e): SupportingAsset[] => {
    const a = e as Partial<SupportingAsset> | null;
    if (!a || typeof a !== "object" || typeof a.url !== "string" || !a.url || typeof a.name !== "string" || !a.name) return [];
    if (typeof a.size !== "number" || !Number.isFinite(a.size) || a.size < 0 || !(SUPPORTING_ASSET_TYPES as readonly string[]).includes(a.type as string)) return [];
    return [{ url: a.url, name: a.name, size: a.size, type: a.type as SupportingAssetType }];
  });
}

const sameAssets = (a: readonly SupportingAsset[], b: readonly SupportingAsset[]) =>
  a.length === b.length && a.every((x, i) => x.url === b[i].url && x.name === b[i].name && x.size === b[i].size && x.type === b[i].type);

/** "2.4 MB" / "800 KB": decimal units, like the 10 MB limit. */
export const assetSizeLabel = (bytes: number): string => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);

/** What the Studio can start from: slides with written copy (the ones the format uses) and uploaded photos (PNG or JPG; a PDF is not a photo). */
export function studioReadiness(form: Pick<PostForm, "copywriting" | "format" | "supportingAssets">): { slides: number; photos: number } {
  const used = form.format === "single" ? form.copywriting.slides.slice(0, 1) : form.copywriting.slides;
  return {
    slides: used.filter((s) => [s.headline, s.body, s.description].some((t) => t.trim() !== "")).length,
    photos: supportingPhotos(form.supportingAssets).length,
  };
}

export interface PostForm {
  title: string;
  text: string;
  /** As stored: an import may hold free text here, which stays until the person picks a real one. */
  pillar: string | null;
  category: string | null;
  format: PostFormat | "";
  /** WIB day "YYYY-MM-DD", or "" for a post with no date yet. */
  date: string;
  /** WIB "HH:MM". */
  time: string;
  accountIds: string[];
  mediaUrls: string[];
  /**
   * The approved Canvas designs among the pictures (each one's picture is also in `mediaUrls`; the server keeps it that way). What the
   * server checked and measured comes back in the post: `bytes` is its own, a request never carries one.
   */
  canvasDesigns: PostDesign[];
  /** A still image for each uploaded video, by the video's address (made in the browser at upload; notifications show it). */
  videoPosters: Record<string, string>;
  designFigmaUrl: string;
  /**
   * The old copywriting link: kept as stored and sent only if it changed, but the page has no field for it any more (the structured
   * `copywriting` below replaces it). The supporting-assets link: what the designer is given to work from. A plan import may hold plain text in both.
   */
  designCopy: string;
  assetNotes: string;
  /** The files uploaded in Supporting assets, in order. The old link above has no field any more and is kept as stored. */
  supportingAssets: SupportingAsset[];
  /** The text ON the design, one entry per slide (a single image uses the first). Absent or damaged on the post reads as one empty slide. */
  copywriting: PostCopywriting;
  perAccount: PerAccount;
}

/** The keys of a post's content JSON that this page reads. */
export interface StoredContent {
  title?: string;
  text?: string;
  pillar?: string | null;
  category?: string | null;
  format?: string | null;
  mediaUrls?: string[];
  canvasDesigns?: unknown;
  videoPosters?: unknown;
  designFigmaUrl?: string;
  designCopy?: string;
  assetNotes?: string;
  /** Uploaded Supporting assets (read with readSupportingAssets: it may be absent or damaged). */
  supportingAssets?: unknown;
  /** Structured Copywriting (read with readCopywritingFromContent: it may be absent or damaged). */
  copywriting?: unknown;
  canvasInstanceId?: string | null;
  canvasTemplateId?: string | null;
  /** The Studio's generated export (lib/designExport); the server writes it, the form never sends it. */
  canvasExport?: unknown;
  /** The saved export of each template this draft has a design from, by template id; server-written like canvasExport. */
  canvasPreviews?: unknown;
  sourceRow?: number;
  importSource?: { fileName?: string };
  perAccount?: PerAccount;
}

export function parseContent(content: string): StoredContent {
  try {
    const v = JSON.parse(content) as unknown;
    return v && typeof v === "object" ? (v as StoredContent) : {};
  } catch {
    return {};
  }
}

export const EMPTY_FORM: PostForm = {
  title: "", text: "", pillar: null, category: null, format: "", date: "", time: "09:00",
  accountIds: [], mediaUrls: [], canvasDesigns: [], videoPosters: {}, designFigmaUrl: "", designCopy: "", assetNotes: "", supportingAssets: [], copywriting: EMPTY_COPYWRITING, perAccount: {},
};

/** The posters of the videos the post still has: strings only, keyed by an address in `mediaUrls`. */
export function pruneVideoPosters(posters: unknown, mediaUrls: readonly string[]): Record<string, string> {
  if (!posters || typeof posters !== "object" || Array.isArray(posters)) return {};
  return Object.fromEntries(Object.entries(posters).filter(([video, poster]) => mediaUrls.includes(video) && typeof poster === "string" && poster !== ""));
}

export function formFromJob(job: Pick<Job, "scheduledFor" | "content" | "targets">): PostForm {
  const c = parseContent(job.content);
  // a post an API client made with no date holds the epoch: that is no date, not 1 January 1970
  const instant = job.scheduledFor ? new Date(job.scheduledFor) : null;
  const when = instant && instant.getTime() > 0 ? toWibInput(instant) : null;
  return {
    title: c.title ?? "",
    text: c.text ?? "",
    pillar: c.pillar ?? null,
    category: c.category ?? null,
    format: c.format === "single" || c.format === "carousel" ? c.format : "",
    date: when ? when.slice(0, 10) : "",
    time: when ? when.slice(11, 16) : "09:00",
    accountIds: job.targets.map((t) => t.accountId),
    mediaUrls: Array.isArray(c.mediaUrls) ? c.mediaUrls : [],
    canvasDesigns: pruneDesigns(designsOf(c.canvasDesigns), Array.isArray(c.mediaUrls) ? c.mediaUrls : []),
    videoPosters: pruneVideoPosters(c.videoPosters, Array.isArray(c.mediaUrls) ? c.mediaUrls : []),
    designFigmaUrl: c.designFigmaUrl ?? "",
    designCopy: typeof c.designCopy === "string" ? c.designCopy : "",
    assetNotes: typeof c.assetNotes === "string" ? c.assetNotes : "",
    supportingAssets: readSupportingAssets(c.supportingAssets),
    copywriting: readCopywritingFromContent(c),
    perAccount: c.perAccount ?? {},
  };
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v) => b.includes(v));

/** The designs as a request carries them: the id and the picture, only for pictures the form still has. */
const designsToSend = (f: Pick<PostForm, "canvasDesigns" | "mediaUrls">) => pruneDesigns(f.canvasDesigns, f.mediaUrls).map(({ submissionId, mediaUrl }) => ({ submissionId, mediaUrl }));

/** The publishing instant of the form, or null while the day is empty. */
export const scheduledOf = (f: Pick<PostForm, "date" | "time">): Date | null => (f.date ? fromWibInput(`${f.date}T${f.time || "09:00"}`) : null);

/**
 * The body of PATCH /jobs/:id: only what differs from what was loaded. Pillar and category go together (the server checks
 * they agree). Nothing changed = {}, and then nothing is sent.
 */
export function changedFields(initial: PostForm, form: PostForm): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (form.title !== initial.title) out.title = form.title;
  if (form.text !== initial.text) out.text = form.text;
  if (form.pillar !== initial.pillar || form.category !== initial.category) {
    out.pillar = form.pillar;
    out.category = form.category;
  }
  if (form.format !== initial.format) out.format = form.format === "" ? null : form.format;
  if (form.date && (form.date !== initial.date || form.time !== initial.time)) out.scheduledFor = scheduledOf(form)!.toISOString();
  if (!sameSet(form.accountIds, initial.accountIds)) out.accountIds = form.accountIds;
  const picturesChanged = !sameList(form.mediaUrls, initial.mediaUrls);
  if (picturesChanged) out.mediaUrls = form.mediaUrls;
  // The designs are sent whenever they or the pictures changed, always as the FULL list pruned to the pictures the post will have (the
  // server replaces its list with it). Only the id and the picture are sent: what the server measured is never sent back.
  const designs = designsToSend(form);
  const before = designsToSend(initial);
  // a post with no designs before and after sends none (a plain reorder or upload is not about designs)
  if ((designs.length > 0 || before.length > 0) && (picturesChanged || JSON.stringify(designs) !== JSON.stringify(before))) out.canvasDesigns = designs;
  // like the designs: the FULL map pruned to the pictures the post will have, sent only when it differs from what was loaded
  const posters = pruneVideoPosters(form.videoPosters, form.mediaUrls);
  if (JSON.stringify(posters) !== JSON.stringify(pruneVideoPosters(initial.videoPosters, initial.mediaUrls))) out.videoPosters = posters;
  if (form.designFigmaUrl !== initial.designFigmaUrl) out.designFigmaUrl = form.designFigmaUrl;
  if (form.designCopy !== initial.designCopy) out.designCopy = form.designCopy;
  if (form.assetNotes !== initial.assetNotes) out.assetNotes = form.assetNotes;
  // the WHOLE ordered list, like the designs: the server replaces its copy
  if (!sameAssets(form.supportingAssets, initial.supportingAssets)) out.supportingAssets = form.supportingAssets;
  // the WHOLE value, like the designs: the server replaces its copy (every slide is kept, also those a single image does not show)
  if (!sameCopywriting(form.copywriting, initial.copywriting)) out.copywriting = form.copywriting;
  if (JSON.stringify(form.perAccount) !== JSON.stringify(initial.perAccount)) out.perAccount = form.perAccount;
  return out;
}

/** Did the content change (not only the date)? A changed post that was sent back can be sent again. */
export function contentChanged(initial: PostForm, form: PostForm): boolean {
  return Object.keys(changedFields(initial, form)).some((key) => key !== "scheduledFor");
}

/** The body of POST /jobs for a new post, from the form as it is now. */
export function createBody(form: PostForm, draft: boolean): Record<string, unknown> {
  const when = scheduledOf(form);
  return {
    draft,
    accountIds: form.accountIds,
    ...(when ? { scheduledFor: when.toISOString() } : {}),
    content: {
      text: form.text,
      mediaUrls: form.mediaUrls,
      ...(form.title.trim() ? { title: form.title } : {}),
      ...(form.pillar || form.category ? { pillar: form.pillar, category: form.category } : {}),
      ...(form.format ? { format: form.format } : {}),
      ...(designsToSend(form).length > 0 ? { canvasDesigns: designsToSend(form) } : {}),
      ...(Object.keys(pruneVideoPosters(form.videoPosters, form.mediaUrls)).length > 0 ? { videoPosters: pruneVideoPosters(form.videoPosters, form.mediaUrls) } : {}),
      ...(form.designFigmaUrl ? { designFigmaUrl: form.designFigmaUrl } : {}),
      ...(form.designCopy ? { designCopy: form.designCopy } : {}),
      ...(form.assetNotes ? { assetNotes: form.assetNotes } : {}),
      ...(form.supportingAssets.length > 0 ? { supportingAssets: form.supportingAssets } : {}),
      // one empty slide is what a post with none reads as, so it is not sent
      ...(sameCopywriting(form.copywriting, EMPTY_COPYWRITING) ? {} : { copywriting: form.copywriting }),
      ...(Object.keys(form.perAccount).length > 0 ? { perAccount: form.perAccount } : {}),
    },
  };
}

/** What the post still lacks before review: the server's own rule, run on the stored content with the form laid over it. */
export function editorMissing(stored: StoredContent, form: PostForm, accounts: readonly Pick<Account, "id" | "platform">[]): MissingField[] {
  return missingForReview({
    scheduledFor: scheduledOf(form),
    content: JSON.stringify({ ...stored, title: form.title, text: form.text, category: form.category, format: form.format, mediaUrls: form.mediaUrls }),
    targetPlatforms: accounts.filter((a) => form.accountIds.includes(a.id)).map((a) => a.platform),
  });
}

/** Why a person cannot edit this post at all (null: they can). The same rule as the server's canEditJob. */
export function editBlock(post: { status: string; approvalStatus?: string | null; scheduledFor?: string | null }, who: { canEditContent: boolean; canReview: boolean }, now: Date = new Date()): string | null {
  if (!who.canEditContent) return "Your role can't edit content.";
  // a quarter that is over: the post is a record of what the plan was (the server answers 409 PAST_QUARTER)
  if (post.scheduledFor && isPastQuarter(post.scheduledFor, now)) return pastQuarterReason(post.scheduledFor);
  if (post.status !== "draft" && post.status !== "pending") return "This post has gone out or is going out, so it can't be edited any more.";
  if (post.status === "pending" && !who.canReview) return "Approved posts are locked. Ask an admin to change them.";
  // In review (Step 5): the admin decides on the snapshot that was sent, so Marketing cannot change it, design included.
  if (post.approvalStatus === "pending" && !who.canReview) return "This post is in review. It is read-only until the admin approves it or sends it back.";
  return null;
}

// ── Design request (Path B) ─────────────────────────────────────────────────

export type DeadlineProblem = "DEADLINE_REQUIRED" | "DEADLINE_PAST" | "DEADLINE_AFTER_PUBLISH";

export const DEADLINE_TEXT: Record<DeadlineProblem, string> = {
  DEADLINE_REQUIRED: "Add a design deadline before sending the request to the designer.",
  DEADLINE_PAST: "The design deadline must be later than now.",
  DEADLINE_AFTER_PUBLISH: "The design deadline must be before the publishing date and time.",
};

/**
 * The same rule as the API's deadlineProblem. A saved brief may have no deadline but a SENT request needs one (the caller
 * asks only when one is set); it must be after now and strictly before the moment the post goes out. `publishAt` is null
 * while the post has no date.
 */
export function deadlineProblem(deadline: Date, now: Date, publishAt: Date | null): DeadlineProblem | null {
  if (deadline.getTime() <= now.getTime()) return "DEADLINE_PAST";
  if (publishAt && deadline.getTime() >= publishAt.getTime()) return "DEADLINE_AFTER_PUBLISH";
  return null;
}

/** "Wed, 4 Mar 2026, 17:00 WIB": a moment as the person reads the schedule (WIB, 24 hour). */
export function wibWhen(d: Date): string {
  return `${dayLabel(wibDateKey(d))}, ${formatTime(d)} ${APP_TZ_LABEL}`;
}

/** The deadline as the two inputs of the form hold it (WIB date and "HH:MM"); both empty when there is none. */
export function deadlineParts(iso: string | null | undefined): { date: string; time: string } {
  if (!iso) return { date: "", time: "" };
  const [date, time] = toWibInput(new Date(iso)).split("T");
  return { date, time };
}

/** "Rina S. · due Wed, 4 Mar 2026, 17:00 WIB", or "· no deadline": who has the request and by when. The assignee is the person (the editor) or just the name (the drawer). */
export function requestLine(r: { assignee: { name: string } | string | null; deadline: string | null }): string {
  const name = typeof r.assignee === "string" ? r.assignee : r.assignee?.name;
  return `${name ? shortName(name) : "Designer removed"} · ${r.deadline ? `due ${wibWhen(new Date(r.deadline))}` : "no deadline"}`;
}

/** "Design requested · Rina S. · due …", or "Design done · Rina S." once the designer sent it: the one line the status strip, the preview and the drawer share. */
export function designLine(r: { status: string; assignee: { name: string } | string | null; deadline: string | null; doneAt?: string | null }): string {
  if (r.status === "done") {
    const name = typeof r.assignee === "string" ? r.assignee : r.assignee?.name;
    return `Design done · ${name ? shortName(name) : "Designer removed"}${r.doneAt ? ` · ${wibWhen(new Date(r.doneAt))}` : ""}`;
  }
  if (r.status === "revision_submitted") {
    const name = typeof r.assignee === "string" ? r.assignee : r.assignee?.name;
    return `Revised design submitted · ${name ? shortName(name) : "Designer removed"}`;
  }
  return `Design requested · ${requestLine(r)}`;
}

/**
 * Which path the post opens on, worked out and never stored: a request the designer has (sent) or finished (done) means B; a
 * design made in the Studio means A, even when an old brief was saved or cancelled; else any request means B, and a saved
 * Direct Upload means A. A category or a template never decides: with none of these the person picks the path (null).
 */
export function pathOf(request: DesignRequestView | null | undefined, hasStudio = false, hasDirectUpload = false): "A" | "B" | null {
  if (request && (request.status === "sent" || request.status === "done" || request.status === "revision_submitted")) return "B";
  if (hasStudio) return "A";
  if (request) return "B";
  return hasDirectUpload ? "A" : null;
}

/** How Path A is made: a template customised in the Studio, or a design uploaded as it is. */
export type PathAWorkflow = "template" | "direct";

/** The Path A workflow a post already holds: a Studio design wins, then a saved Direct Upload or any uploaded file; null when it holds neither. */
export function workflowOf(post: { hasStudio: boolean; hasDirectUpload: boolean; hasMedia: boolean }): PathAWorkflow | null {
  if (post.hasStudio) return "template";
  return post.hasDirectUpload || post.hasMedia ? "direct" : null;
}

/** The Content Format a template fixes: a carousel or a single image. Any other template format (reel cover, story, video) or none fixes nothing (null). */
export function templatePostFormat(format: string | null | undefined): PostFormat | null {
  return format === "carousel" || format === "single" ? format : null;
}

export const FORMAT_LABEL: Record<PostFormat, string> = { single: "Single Image/Video", carousel: "Carousel" };

/** Why this template and this Content Format cannot be saved together (null: they fit, or the template fixes no format). */
export function templateFormatProblem(template: { format?: string | null } | null | undefined, format: PostFormat | ""): string | null {
  const wanted = templatePostFormat(template?.format);
  if (!wanted || !format || format === wanted) return null;
  return `This template is for ${FORMAT_LABEL[wanted]}, but the content format is ${FORMAT_LABEL[format]}. Set the content format to ${FORMAT_LABEL[wanted]} or choose another template.`;
}

/**
 * Template/format problems split by what they stop. `save` stops Save as Draft; `send` stops Send for Approval, scheduling and the Studio.
 * A post whose STORED template and format did not fit when it was loaded (`baselineFormat`: older data) keeps saving unrelated edits, as long as
 * its format and its stored template are left as they are; it is never sent while they do not fit, and a change into another unfitting pair
 * is stopped everywhere. `template` is the one the page shows (picked, else stored); `storedTemplate` the one the post is saved with.
 * Anything not legacy: save and send are the same rule.
 */
export function templateFormatProblems(a: {
  template: { id?: string; format?: string | null } | null | undefined;
  storedTemplate: { id?: string; format?: string | null } | null | undefined;
  format: PostFormat | "";
  baselineFormat: PostFormat | "";
}): { save: string | null; send: string | null } {
  const now = templateFormatProblem(a.template, a.format);
  if (!a.storedTemplate || !templateFormatProblem(a.storedTemplate, a.baselineFormat)) return { save: now, send: now };
  const stored = templateFormatProblem(a.storedTemplate, a.format);
  const staged = Boolean(a.template) && a.template!.id !== a.storedTemplate.id; // another template than the one stored: it must fit too
  return { save: staged ? now : a.format === a.baselineFormat ? null : stored, send: (staged ? now : null) ?? stored };
}

const waiting = (r: DesignRequestView) => `Waiting for the design from ${r.assignee ? shortName(r.assignee.name) : "the designer"}. Cancel the request to send this post on.`;

/** What the button that sends a post to the admin says, everywhere (editor, drawer, the selection bar). */
export const SUBMIT_LABEL = "Send for Approval";
/** The message once a post is sent to the admin. */
export const SENT_FOR_APPROVAL = "Sent to the admin for approval.";

/** Why Send for Approval is off right now (null: nothing stops it). The server checks all of this again. */
export function submitBlock(args: {
  approvalStatus: string | null | undefined;
  contentChanged: boolean;
  /** A post with a Canvas design: the correction can live in the design, so no field of this form has to change. */
  hasCanvas?: boolean;
  request: DesignRequestView | null | undefined;
}): string | null {
  const { approvalStatus, request } = args;
  if (request?.status === "sent") return waiting(request);
  if (approvalStatus === "pending") return "This post is in review.";
  // A Canvas edit is saved to the design, not to these fields, so waiting for a field change would block the resubmission.
  if (approvalStatus === "rejected" && !args.contentChanged && !args.hasCanvas) return "Sent back for changes. Edit the post to send it again.";
  return null;
}

/** Why a save is off right now (null: nothing stops it): a field the server would refuse, so the person is told before, not after. */
export function saveBlock(form: PostForm, initial: PostForm = EMPTY_FORM): string | null {
  const link = designLinkProblem(form.designFigmaUrl);
  if (link) return `Fix the design link first. ${link}`;
  // a plan import may leave plain text in the assets field ("ask Rina"): it is only refused when the person changed it into something that is not a link
  // (the old copywriting link has no field any more: it is kept as stored and never edited or sent)
  const problem = form.assetNotes !== initial.assetNotes ? designLinkProblem(form.assetNotes) : null;
  if (problem) return `Fix the supporting assets link first. ${problem}`;
  return null;
}

/**
 * Why Schedule Post is off right now (null: nothing stops it). `review` is passed only where no review step exists: a plain
 * (Path B) draft that was sent back is refused by the server until its content is edited (a Canvas post is not).
 */
export function scheduleBlock(form: PostForm, request: DesignRequestView | null | undefined, now: Date = new Date(), review?: { approvalStatus: string | null | undefined; contentChanged: boolean; hasCanvas?: boolean }): string | null {
  if (request?.status === "sent") return waiting(request);
  if (review?.approvalStatus === "rejected" && !review.contentChanged && !review.hasCanvas) return "Sent back for changes. Edit the post to schedule it.";
  if (!form.date) return "Pick a publishing date to schedule.";
  if (form.accountIds.length === 0) return "Pick a channel to schedule.";
  if (!form.text.trim()) return "Write the caption to schedule.";
  const when = scheduledOf(form);
  if (when && when <= now) return "The publishing time has already passed.";
  return null;
}

// ── What stops a button, field by field ─────────────────────────────────────────────────────────────────────────────────────
// A button is never silently off: pressing it lists every reason, and a reason that belongs to a field marks that field and scrolls to it.

/** The fields of the form a problem can belong to; the order is the order of the page, top to bottom. */
export const FIELD_ORDER = ["title", "caption", "category", "format", "date", "accounts", "designPath", "media", "designFigmaUrl", "assetNotes"] as const;
export type EditorField = (typeof FIELD_ORDER)[number];

export interface ActionProblem {
  /** The field to mark and scroll to; null for a reason that is about the post as a whole (in review, with a designer). */
  field: EditorField | null;
  text: string;
}

const FIELD_TEXT: Record<MissingField, { field: EditorField; text: string }> = {
  title: { field: "title", text: "Add a content title." },
  caption: { field: "caption", text: "Write the caption." },
  category: { field: "category", text: "Pick a content type." },
  format: { field: "format", text: "Choose a format." },
  date: { field: "date", text: "Pick a publishing date." },
  accounts: { field: "accounts", text: "Pick at least one channel." },
  media: { field: "media", text: "Upload the design (a picture or a video)." },
};

/** The field a block sentence is about, when it is one of the sentences scheduleBlock / saveBlock say. */
function fieldOfBlock(text: string): EditorField | null {
  if (/design path/i.test(text)) return "designPath";
  if (/design link/i.test(text)) return "designFigmaUrl";
  if (/supporting assets link/i.test(text)) return "assetNotes";
  if (/publishing (date|time)/i.test(text)) return "date";
  if (/\bchannel\b/i.test(text)) return "accounts";
  if (/\bcaption\b/i.test(text)) return "caption";
  if (/content format/i.test(text)) return "format";
  return null;
}

/** What Send for Approval says when no Design Path is chosen, or Path A and Path B data are both on the post (both name the "Design Path" card). */
export const PATH_PROBLEM = {
  missing: "Select Path A or Path B in the Design Path section before sending for approval.",
  conflict: "This post has both Path A and Path B design data, so it can't be sent. Keep only one Design Path before sending for approval.",
  workflow: "Choose Use a template or Direct Upload in the Design Path section before sending for approval.",
} as const;

/** Where each field sits on the page: the element the page scrolls to and focuses (a field with no input of its own is a focusable wrapper). */
export const FIELD_DOM_ID: Record<EditorField, string> = {
  title: "field-title",
  caption: "field-caption",
  category: "editor-category",
  format: "field-format",
  date: "field-date",
  accounts: "field-accounts",
  designPath: "field-designPath",
  media: "field-media",
  designFigmaUrl: "field-designFigmaUrl",
  assetNotes: "field-assetNotes",
};

/**
 * Every reason the button cannot go on, so pressing it can say all of them at once. `missing` is the form's empty required fields,
 * `blocks` the other sentences the editor already works out (in review, with a designer, a link that is not a link). Save as Draft stops
 * only on what the server would refuse (a bad link), never on an empty field. No sentence is listed twice.
 */
export function actionProblems(a: { form: PostForm; initial?: PostForm; missing: readonly MissingField[]; kind: "submit" | "schedule" | "save" | "draft"; blocks: readonly (string | null)[] }): ActionProblem[] {
  const out: ActionProblem[] = [];
  const seen = new Set<string>();
  const add = (p: ActionProblem) => {
    // one line per sentence and one per field: a field said once ("Pick a publishing date.") is not said again by a block that means the same
    const key = p.field ?? p.text;
    if (seen.has(p.text) || seen.has(key)) return;
    seen.add(p.text);
    seen.add(key);
    out.push(p);
  };
  // what saveBlock refuses (the same rule the server applies): the design link, and an assets link that was changed into a non-link
  const save = saveBlock(a.form, a.initial);
  if (a.kind !== "draft") for (const m of a.missing) add(FIELD_TEXT[m]);
  for (const b of [...a.blocks, save]) if (b) add({ field: fieldOfBlock(b), text: b });
  return out;
}

/** The field that comes first on the page among the problems (the page scrolls to it), or null when none belongs to a field. */
export function firstField(problems: readonly ActionProblem[]): EditorField | null {
  const fields = new Set(problems.flatMap((p) => (p.field ? [p.field] : [])));
  return FIELD_ORDER.find((f) => fields.has(f)) ?? null;
}

export interface EditorActions {
  /** The button that only saves; null when saving is the primary action. */
  secondary: string | null;
  primary: { kind: "submit" | "schedule" | "save"; label: string } | null;
}

/**
 * The buttons of the bar, by who is looking and where the post stands. Marketing under the review flow sends to the admin
 * (never Schedule Post: approving schedules it); without the flow Marketing and the admins schedule a draft; a scheduled
 * post only saves.
 */
export function actionsFor(a: { isNew: boolean; status: string; approvalStatus: string | null; canReview: boolean; canSubmitOwn: boolean }): EditorActions {
  if (!a.isNew && a.status !== "draft") return { secondary: null, primary: { kind: "save", label: "Save changes" } };
  // an admin reads a post in review in the review dialog; here they only edit it, and the review stays as it is
  if (!a.isNew && a.approvalStatus === "pending" && a.canReview) return { secondary: null, primary: { kind: "save", label: "Save changes" } };
  const primary = a.canSubmitOwn ? ({ kind: "submit", label: SUBMIT_LABEL } as const) : ({ kind: "schedule", label: "Schedule Post" } as const);
  return { secondary: "Save as Draft", primary };
}

// ── What the cards say ──────────────────────────────────────────────────────

/** "Carousel · 5 slides", "Single Image/Video" (or "Single video" when the one file is a video), or null while no format is picked. */
export function formatLine(format: PostFormat | "", files: number, video = false): string | null {
  if (!format) return null;
  if (format === "single") return video ? "Single video" : "Single Image/Video";
  return files > 0 ? `Carousel · ${files} ${files === 1 ? "slide" : "slides"}` : "Carousel";
}

/** The breadcrumb's last part: "Row 1" for a post from a plan file, else its title. */
export function crumbLabel(stored: StoredContent): string {
  if (typeof stored.sourceRow === "number") return `Row ${stored.sourceRow}`;
  return stored.title?.trim() || "Untitled";
}

export interface WorkflowStep {
  filter: Exclude<ListFilter, "all">;
  label: string;
  note: string;
  state: "done" | "current" | "todo";
}

const STEPS: Record<Exclude<ListFilter, "all">, { label: string; note: string }> = {
  draft: { label: "Draft", note: "Editable" },
  review: { label: "In Review", note: "The approver reads it" },
  rejected: { label: "Revision Required", note: "Sent back with a note" },
  pending: { label: "Ready to Publish", note: "Approved, waits for its time" },
  done: { label: "Published", note: "Live on the selected channels" },
  failed: { label: "Failed", note: "A channel could not publish it" },
};

/** The steps of the Review workflow card, in the app's own statuses. Without the review flow there is no review step. */
export function workflowSteps(post: { status: string; approvalStatus: string | null }, approvalFlow: boolean): WorkflowStep[] {
  // Without the review flow a sent-back plain draft (the server keeps refusing it until it is edited) is still a draft
  const now = !approvalFlow && post.approvalStatus === "rejected" && post.status === "draft" ? "draft" : filterOf(post);
  const order: Exclude<ListFilter, "all">[] = approvalFlow ? ["draft", "review", "rejected", "pending", "done"] : ["draft", "pending", "done"];
  if (now === "failed") order.push("failed");
  // a post sent back is "rejected"; without the review flow the position is still found by its own status
  const at = order.indexOf(now);
  return order.map((filter, i) => ({
    filter,
    ...STEPS[filter],
    // nobody approves a post without the review flow: it is scheduled
    ...(!approvalFlow && filter === "pending" ? { note: "Scheduled, waits for its time" } : {}),
    state: i < at ? "done" : i === at ? "current" : "todo",
  }));
}

// ── Old settings the page does not show ─────────────────────────────────────

export interface LegacyNotes {
  /** Channels other than LinkedIn and Instagram that the post goes to: kept as they are. */
  otherChannels: string[];
  /** A selected channel has its own caption text, and that text is what is published instead of the main caption. */
  customText: boolean;
  /** The post has a first comment, which is kept. */
  firstComment: boolean;
}

export function legacyNotes(form: PostForm, accounts: readonly Account[], commentText: string | null | undefined): LegacyNotes {
  const picked = accounts.filter((a) => form.accountIds.includes(a.id));
  return {
    otherChannels: [...new Set(picked.filter((a) => !(EDITOR_PLATFORMS as readonly string[]).includes(a.platform)).map((a) => platformLabel(a.platform)))],
    customText: picked.some((a) => (form.perAccount[a.id]?.text ?? "").trim() !== ""),
    firstComment: Boolean(commentText?.trim()),
  };
}

/** The per-channel captions dropped, their first comments kept: the main caption is what goes out. */
export function withMainCaption(perAccount: PerAccount): PerAccount {
  const out: PerAccount = {};
  for (const [id, o] of Object.entries(perAccount)) {
    if (o.commentText?.trim()) out[id] = { commentText: o.commentText };
  }
  return out;
}

/** An old post can hold a video. The page cannot show or add one: it is listed and can only be removed. */
export const isVideoUrl = (url: string): boolean => /\.(mp4|mov|m4v|webm)(\?.*)?$/i.test(url);

/** Why a design link cannot be saved (null: fine or empty). The same rule as the server's: an https address, 500 characters at most, no spaces. */
export function designLinkProblem(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (!url.startsWith("https://")) return "Use a link that starts with https://";
  if (url.length > 500 || /\s/.test(url)) return "That link is too long or has spaces in it.";
  try {
    new URL(url);
    return null;
  } catch {
    return "That is not a valid link.";
  }
}

/** A file the dropzone refuses before sending it (null: fine). */
export function imageProblem(file: { name: string; type: string; size: number }): string | null {
  if (!IMAGE_TYPES.includes(file.type)) return `${file.name} is not a PNG, JPG or WEBP file.`;
  if (file.size > MAX_IMAGE_MB * 1_000_000) return `${file.name} is over ${MAX_IMAGE_MB} MB.`;
  return null;
}

// A video for Instagram (a Reel, or a carousel slide). Instagram takes MOV or MP4 of 3 seconds to 15 minutes (Meta, IG User Media);
// the upload route keeps its own 100 MB ceiling. The length is read from the file in the browser (the server has no video tool).
export const VIDEO_TYPES = ["video/mp4", "video/quicktime"];
export const MAX_VIDEO_MB = 100;
const MIN_VIDEO_SECONDS = 3;
const MAX_VIDEO_SECONDS = 15 * 60;

/** Why a picture or a video cannot be uploaded to the post (null: fine). */
export function mediaFileProblem(file: { name: string; type: string; size: number }): string | null {
  if (!VIDEO_TYPES.includes(file.type)) return IMAGE_TYPES.includes(file.type) ? imageProblem(file) : `${file.name} is not a PNG, JPG, WEBP, MP4 or MOV file.`;
  return file.size > MAX_VIDEO_MB * 1_000_000 ? `${file.name} is over ${MAX_VIDEO_MB} MB.` : null;
}

const lengthText = (s: number) => (s < 60 ? `${Math.round(s * 10) / 10} seconds` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);

/** Why a video is too short or too long for Instagram; null when it fits or when the browser could not read its length. */
export function videoLengthProblem(name: string, seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds)) return null;
  if (seconds >= MIN_VIDEO_SECONDS && seconds <= MAX_VIDEO_SECONDS) return null;
  return `${name} is ${lengthText(seconds)} long. Instagram takes videos of 3 seconds to 15 minutes.`;
}

/** The length of a video file in seconds, read by the browser; null when it cannot tell (the server then decides alone). */
export function readVideoSeconds(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    const done = (seconds: number | null) => {
      URL.revokeObjectURL(url);
      resolve(seconds);
    };
    video.preload = "metadata";
    video.onloadedmetadata = () => done(video.duration);
    video.onerror = () => done(null);
    video.src = url;
  });
}

const POSTER_EDGE = 640;
const POSTER_TIMEOUT_MS = 10_000;

/** A still JPEG of a video's first moments, made in the browser; null when it cannot (no canvas, a codec the browser lacks, too slow). Never throws. */
export async function captureVideoPoster(file: File): Promise<Blob | null> {
  if (typeof document === "undefined" || typeof HTMLVideoElement === "undefined") return null;
  let url: string | null = null;
  try {
    url = URL.createObjectURL(file);
    const src = url;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    // resolves on `ok`, rejects on `error` or a timeout; the timer and both listeners are gone once it settles
    const once = (ok: string) => new Promise<void>((resolve, reject) => {
      const end = () => { clearTimeout(timer); video.removeEventListener(ok, onOk); video.removeEventListener("error", onError); };
      const onOk = () => { end(); resolve(); };
      const onError = () => { end(); reject(new Error("video error")); };
      const timer = setTimeout(() => { end(); reject(new Error("timeout")); }, POSTER_TIMEOUT_MS);
      video.addEventListener(ok, onOk);
      video.addEventListener("error", onError);
    });
    const loaded = once("loadedmetadata");
    video.src = src;
    await loaded;
    const seeked = once("seeked");
    video.currentTime = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(1, video.duration / 2) : 0.1;
    await seeked;
    if (!video.videoWidth || !video.videoHeight) return null;
    const scale = Math.min(1, POSTER_EDGE / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
  } catch {
    return null;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}
