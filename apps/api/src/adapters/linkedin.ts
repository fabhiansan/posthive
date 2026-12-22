/**
 * LinkedIn adapter — LinkedIn REST API
 *
 * Auth: OAuth 2.0 — scopes: openid profile email w_member_social
 * Tokens: access token (~60 days) + refresh token (~1 year), stored encrypted.
 *
 * Posting uses the newer Posts API (the LinkedIn-Version header: see linkedInVersion below):
 *   POST https://api.linkedin.com/rest/posts
 *
 * Images require a 3-step flow:
 *   1. POST /rest/images?action=initializeUpload  → uploadUrl + image URN
 *   2. PUT uploadUrl with binary image data
 *   3. Include image URN in post payload
 *
 * An approved PDF (Path A carousel) uses the Documents API: initializeUpload, PUT the bytes, poll until AVAILABLE, then a post
 * whose content.media is the document URN + title.
 */

import type { Account } from "@prisma/client";
import { decrypt, encrypt } from "../lib/encryption.js";
import { prisma } from "../lib/prisma.js";
import type { StorageAdapter } from "../lib/storage.js";
import { PublishError, PublishOutcomeUnknown } from "../lib/publishError.js";
import { pdfPages } from "../lib/contentSubmission.js";
import type { AnalyticsResult, AudienceFacet, AudienceResult, AudienceSlice, CommentResult, DailyStat, Demographics, PlatformAdapter, PostResult, PublishHooks, PublishMedia } from "./types.js";
import { dayStartMs, utcDay } from "../lib/analyticsDays.js";

const API_BASE = "https://api.linkedin.com";

/**
 * LinkedIn's API version is a month (YYYYMM). LinkedIn retires each one about 12 months after it ships; from then on
 * every call answers 426 NONEXISTENT_VERSION and no post goes out (that is how 202511 ended). The default is a month
 * with plenty of life left; LINKEDIN_API_VERSION changes it on the server without a deploy.
 * shortcut: a fixed month, moved by hand. The log warns once it is 10 months old; replace it with the newest month
 * the API docs list as active before it is 12.
 */
export const DEFAULT_LI_VERSION = "202609";
const LI_VERSION_AGE_WARN_MONTHS = 10;

/** Months between a YYYYMM version and `now`; null when it is not a version. */
export function versionAgeMonths(version: string, now: Date): number | null {
  const m = /^(\d{4})(0[1-9]|1[0-2])$/.exec(version);
  if (!m) return null;
  return (now.getUTCFullYear() - Number(m[1])) * 12 + (now.getUTCMonth() + 1 - Number(m[2]));
}

/** The configured version when it is a month, else the default. A mistyped value must not take posting down. */
export function linkedInVersion(env: string | undefined = process.env.LINKEDIN_API_VERSION): string {
  const v = env?.trim();
  return v && versionAgeMonths(v, new Date()) !== null ? v : DEFAULT_LI_VERSION;
}

const LI_VERSION = linkedInVersion();
{
  const age = versionAgeMonths(LI_VERSION, new Date());
  if (age !== null && age >= LI_VERSION_AGE_WARN_MONTHS) {
    console.warn(`[linkedin] API version ${LI_VERSION} is ${age} months old. LinkedIn retires versions after about 12 months: set LINKEDIN_API_VERSION to a newer one.`);
  }
}

interface LinkedInCredentials {
  accessToken: string;
  refreshToken: string;
  personUrn: string;       // urn:li:person:{id}; "" for a Company Page account
  /** A Company Page account (lib/linkedinPages.ts) posts as this organization, through the Page app's client. */
  organizationUrn?: string;
  expiresAt: number;       // epoch ms
  refreshExpiresAt: number;
}

interface LinkedInReplyContext {
  postUrn: string;
}

/** Who a post, its media and its comment belong to: the Company Page, or the person. */
export function authorOf(creds: Pick<LinkedInCredentials, "personUrn" | "organizationUrn">): string {
  return creds.organizationUrn || creds.personUrn;
}

function getCredentials(account: Account): LinkedInCredentials {
  return JSON.parse(decrypt(account.credentials)) as LinkedInCredentials;
}

async function liRequest(
  method: string,
  path: string,
  token: string,
  body?: unknown,
  useV2 = false
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-Restli-Protocol-Version": "2.0.0",
  };
  if (!useV2) {
    headers["LinkedIn-Version"] = LI_VERSION;
  }
  return fetch(`${API_BASE}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function refreshAccessToken(creds: LinkedInCredentials): Promise<LinkedInCredentials> {
  if (!creds.refreshToken) throw new Error("LinkedIn refresh token missing — reconnect your LinkedIn account");
  // a Page's token was issued by the Page app (Community Management API), so only that app's client can renew it
  const page = Boolean(creds.organizationUrn);
  const clientId = page ? process.env.LINKEDIN_ORG_CLIENT_ID : process.env.LINKEDIN_CLIENT_ID;
  const clientSecret = page ? process.env.LINKEDIN_ORG_CLIENT_SECRET : process.env.LINKEDIN_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error("LinkedIn OAuth credentials not configured");

  const res = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: creds.refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  if (!res.ok) throw new PublishError("LinkedIn token refresh failed", await res.text(), res.status);
  const data = await res.json() as {
    access_token: string;
    expires_in: number;
    refresh_token?: string;
    refresh_token_expires_in?: number;
  };
  return {
    ...creds,
    accessToken: data.access_token,
    expiresAt: Date.now() + data.expires_in * 1000,
    ...(data.refresh_token ? {
      refreshToken: data.refresh_token,
      refreshExpiresAt: Date.now() + (data.refresh_token_expires_in ?? 31536000) * 1000,
    } : {}),
  };
}

async function uploadImage(
  token: string,
  personUrn: string,
  buffer: Buffer,
  mimeType: string
): Promise<string> {
  const initRes = await liRequest("POST", "/rest/images?action=initializeUpload", token, {
    initializeUploadRequest: { owner: personUrn },
  });
  if (!initRes.ok) throw new PublishError("LinkedIn image init failed", await initRes.text(), initRes.status);
  const initData = await initRes.json() as { value: { uploadUrl: string; image: string } };
  const { uploadUrl, image: imageUrn } = initData.value;

  const uploadRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": mimeType, Authorization: `Bearer ${token}` },
    body: new Uint8Array(buffer),
  });
  if (!uploadRes.ok) throw new PublishError("LinkedIn image upload failed", await uploadRes.text(), uploadRes.status);
  return imageUrn;
}

async function uploadVideo(
  token: string,
  personUrn: string,
  buffer: Buffer,
): Promise<string> {
  const initRes = await liRequest("POST", "/rest/videos?action=initializeUpload", token, {
    initializeUploadRequest: {
      owner: personUrn,
      fileSizeBytes: buffer.length,
      uploadCaptions: false,
      uploadThumbnail: false,
    },
  });
  if (!initRes.ok) throw new PublishError("LinkedIn video init failed", await initRes.text(), initRes.status);
  const initData = await initRes.json() as {
    value: {
      uploadInstructions: Array<{ uploadUrl: string; firstByte: number; lastByte: number }>;
      video: string;
      uploadToken: string;
    };
  };
  const { uploadInstructions, video: videoUrn, uploadToken } = initData.value;

  const uploadedPartIds: string[] = [];
  for (const instruction of uploadInstructions) {
    const chunk = buffer.subarray(instruction.firstByte, instruction.lastByte + 1);
    const uploadRes = await fetch(instruction.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${token}` },
      body: new Uint8Array(chunk),
    });
    if (!uploadRes.ok) throw new PublishError("LinkedIn video chunk upload failed", await uploadRes.text(), uploadRes.status);
    uploadedPartIds.push(uploadRes.headers.get("etag") ?? "");
  }

  const finalRes = await liRequest("POST", "/rest/videos?action=finalizeUpload", token, {
    finalizeUploadRequest: { video: videoUrn, uploadToken, uploadedPartIds },
  });
  if (!finalRes.ok) throw new PublishError("LinkedIn video finalize failed", await finalRes.text(), finalRes.status);

  return videoUrn;
}

// A PDF is posted as a document (the Studio's LinkedIn carousel is one PDF, a page per slide): register the upload, PUT the file to the
// address LinkedIn answers with, and the post carries the document's URN (Documents API: 100 MB, 300 pages).
const DOC_MAX_BYTES = 100 * 1024 * 1024; // LinkedIn Documents API limits
const DOC_MAX_PAGES = 300;
const DOC_POLL_FIRST_MS = 1_000;
const DOC_POLL_MAX_MS = 5_000;
const DOC_POLL_TOTAL_MS = 120_000;
const AUTHOR_URN = /^urn:li:(person|organization):[A-Za-z0-9_-]+$/;
const DOCUMENT_URN = /^urn:li:document:[A-Za-z0-9_.:-]+$/;
const POST_URN = /^urn:li:(share|ugcPost):\d+$/;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Everything about the approved PDF that can be checked without LinkedIn; throws a plain sentence before any request. */
function checkDocument(media: Extract<PublishMedia, { kind: "document" }>, author: string): Uint8Array {
  const file = media.file;
  if (media.format !== "pdf" || !file || file.mimeType !== "application/pdf") {
    throw new Error("The approved PDF for LinkedIn is missing. Resubmit the design in Canvas Studio.");
  }
  const { bytes, filename, pages } = file;
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new Error("The approved PDF for LinkedIn is empty. Resubmit the design in Canvas Studio.");
  if (bytes.length > DOC_MAX_BYTES) throw new Error("The approved PDF is larger than LinkedIn's 100 MB limit. Make the design smaller and resubmit it.");
  if (typeof filename !== "string" || !/\.pdf$/i.test(filename) || filename.length <= 4 || filename.length > 255 || /[\\/\u0000-\u001f\u007f]/.test(filename)) {
    throw new Error("The approved PDF has an unsafe file name. Resubmit the design in Canvas Studio.");
  }
  if (!Number.isInteger(pages) || pages < 1 || pages > DOC_MAX_PAGES || pages !== media.slides) {
    throw new Error(`The approved PDF must have 1 to ${DOC_MAX_PAGES} pages, matching the submitted slides. Resubmit the design in Canvas Studio.`);
  }
  if (pdfPages(Buffer.from(bytes)) !== pages) throw new Error("The approved PDF could not be read or its page count is wrong. Resubmit the design in Canvas Studio.");
  if (!AUTHOR_URN.test(author)) throw new Error("This LinkedIn account has no valid author id. Reconnect LinkedIn on the Accounts page, then send the post again.");
  return bytes;
}

/** LinkedIn's upload address must be a plain https LinkedIn host: the token goes there, so anything else is refused. */
function trustedUploadUrl(value: unknown): string {
  const bad = new Error("LinkedIn gave an upload address we do not trust, so the PDF was not sent. Try again later.");
  if (typeof value !== "string" || !value) throw bad;
  let u: URL;
  try { u = new URL(value); } catch { throw bad; }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || !(host === "linkedin.com" || host.endsWith(".linkedin.com")) || u.username || u.password || (u.port && u.port !== "443")) throw bad;
  return value;
}

/** Documents API: init, upload the exact approved bytes, wait for AVAILABLE. Returns the document URN for the post. */
async function uploadDocument(token: string, author: string, bytes: Uint8Array): Promise<string> {
  const initRes = await liRequest("POST", "/rest/documents?action=initializeUpload", token, { initializeUploadRequest: { owner: author } });
  if (!initRes.ok) throw new PublishError("LinkedIn document init failed", await initRes.text(), initRes.status);
  let value: { uploadUrl?: unknown; document?: unknown } | undefined;
  try { value = ((await initRes.json()) as { value?: typeof value }).value; } catch { value = undefined; }
  const documentUrn = value?.document;
  if (typeof documentUrn !== "string" || !DOCUMENT_URN.test(documentUrn)) throw new Error("LinkedIn did not accept the PDF upload request. Try again later.");
  const uploadUrl = trustedUploadUrl(value?.uploadUrl);

  let uploadRes: Response;
  try {
    uploadRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/pdf" },
      body: new Uint8Array(bytes),
      redirect: "error", // never forward the token to another host
    });
  } catch {
    throw new Error("LinkedIn document upload could not reach LinkedIn. Try again in a few minutes.");
  }
  // The answer's body is ignored: it may echo the upload address or its query, which must never reach a log or an error.
  if (!uploadRes.ok) throw new PublishError("LinkedIn document upload failed", "LinkedIn rejected the PDF upload.", uploadRes.status);

  const deadline = Date.now() + DOC_POLL_TOTAL_MS;
  let delay = DOC_POLL_FIRST_MS;
  for (;;) {
    const res = await liRequest("GET", `/rest/documents/${encodeURIComponent(documentUrn)}`, token);
    if (!res.ok) throw new PublishError("LinkedIn document status failed", await res.text(), res.status);
    const data = await res.json().catch(() => null) as { status?: unknown; value?: { status?: unknown } } | null;
    const status = data?.status ?? data?.value?.status;
    if (status === "AVAILABLE") return documentUrn;
    if (status === "PROCESSING_FAILED") throw new Error("LinkedIn could not process the PDF. Check that it opens correctly, then resubmit the design.");
    if (status !== "WAITING_UPLOAD" && status !== "PROCESSING") throw new Error("LinkedIn gave an unexpected answer about the PDF. Try again later.");
    if (Date.now() + delay >= deadline) throw new Error("LinkedIn is still processing the PDF after 2 minutes. Try again in a few minutes.");
    await sleep(delay);
    delay = Math.min(delay * 2, DOC_POLL_MAX_MS);
  }
}

let storageAdapter: StorageAdapter | null = null;
export function setLinkedInStorage(s: StorageAdapter): void {
  storageAdapter = s;
}

export const linkedinAdapter: PlatformAdapter = {
  name: "linkedin",

  async refreshTokenIfNeeded(account: Account): Promise<Account> {
    const creds = getCredentials(account);
    if (Date.now() < creds.expiresAt - 5 * 60 * 1000) return account;

    console.log(`[linkedin] refreshing token for account ${account.id}`);
    const newCreds = await refreshAccessToken(creds);
    const updated = await prisma.account.update({
      where: { id: account.id },
      data: {
        credentials: encrypt(JSON.stringify(newCreds)),
        expiresAt: new Date(newCreds.expiresAt),
      },
    });
    return updated;
  },

  async createPost(
    account: Account,
    content: { text: string; mediaUrls: string[]; media?: PublishMedia; altTexts?: string[]; linkedinVisibility?: "PUBLIC" | "CONNECTIONS" },
    hooks?: PublishHooks
  ): Promise<PostResult> {
    const creds = getCredentials(account);
    const token = creds.accessToken;
    const author = authorOf(creds);

    // An approved PDF is a document post: fail closed (never text-only, never the image branch) and before any request.
    let mediaContent: Record<string, unknown> | undefined;
    if (content.media?.kind === "document") {
      const bytes = checkDocument(content.media, author);
      const documentUrn = await uploadDocument(token, author, bytes);
      mediaContent = { media: { id: documentUrn, title: content.media.title ?? content.media.file!.filename } };
    }

    // An approved Canvas image must not silently go out as a text-only post: its upload failure fails the target.
    const approvedImages = content.media?.kind === "image_set";
    if (approvedImages && !storageAdapter) throw new Error("LinkedIn image upload is unavailable: storage is not configured.");
    const mediaUrls = content.media?.kind === "image_set" ? content.media.urls : content.media ? [] : content.mediaUrls;
    const isVideo = (u: string) => /\.(mp4|mov|quicktime)$/i.test(u);
    const isPdf = (u: string) => /\.pdf(\?|$)/i.test(u); // a plain (Path B) post may attach a PDF by URL; it is a document, never an image
    const videoUrls = mediaUrls.filter(u => isVideo(u));
    const pdfUrls = mediaUrls.filter(u => isPdf(u));
    const imageUrls = mediaUrls.filter(u => !isVideo(u) && !isPdf(u));

    // A failed media upload FAILS the post (the error is explained to the person, lib/publishError.ts): publishing the caption alone
    // would put a post without its video or pictures on a company's page, and the run would be marked done. Nothing was posted, so a retry is safe.
    if (mediaUrls.length > 0 && !storageAdapter) throw new Error("LinkedIn media upload is unavailable: storage is not configured.");
    if (storageAdapter && pdfUrls.length > 0) {
      const buffer = await storageAdapter.getBuffer(pdfUrls[0]);
      if (buffer.length > DOC_MAX_BYTES) throw new Error("The PDF is larger than LinkedIn's 100 MB limit. Make it smaller and try again.");
      const documentUrn = await uploadDocument(token, author, buffer);
      mediaContent = { media: { id: documentUrn, title: decodeURIComponent(pdfUrls[0].split(/[?#]/)[0].split("/").pop() ?? "document.pdf") } };
    } else if (storageAdapter && videoUrls.length > 0) {
      const buffer = await storageAdapter.getBuffer(videoUrls[0]);
      const videoUrn = await uploadVideo(token, author, buffer);
      mediaContent = { media: { id: videoUrn } };
    } else if (storageAdapter && imageUrls.length > 0) {
      // Several pictures are a carousel, and the runner turns a carousel into ONE document (runner/submissionMedia.ts), which is the only way
      // LinkedIn shows slides you can swipe (a multi-image post is only a grid). So one picture is all that reaches here; more is a bug, never a grid.
      if (imageUrls.length > 1) throw new Error("A LinkedIn carousel is sent as one document, not as separate pictures. Send the post again.");
      const buffer = await storageAdapter.getBuffer(imageUrls[0]);
      const ext = imageUrls[0].split(".").pop()?.toLowerCase() ?? "jpg";
      const mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
      mediaContent = { media: { id: await uploadImage(token, author, buffer, mime) } };
    }

    // Posts API (/rest/posts) — available on Default Tier "Share on LinkedIn"
    const postBody: Record<string, unknown> = {
      author,
      lifecycleState: "PUBLISHED",
      visibility: content.linkedinVisibility ?? "PUBLIC",
      commentary: content.text,
      distribution: {
        feedDistribution: "MAIN_FEED",
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      ...(mediaContent ? { content: mediaContent } : {}),
    };

    // The runner writes its "request about to be sent" marker here. A throw means nothing was sent (a definitive failure).
    await hooks?.beforePublish?.();

    // Never retried here: a network error or 5xx after LinkedIn may have created the post, and a second POST would duplicate it.
    let res: Response;
    try {
      res = await liRequest("POST", "/rest/posts", token, postBody);
    } catch (err) {
      throw new PublishOutcomeUnknown("LinkedIn post request did not complete", undefined, err);
    }
    if (res.status === 408 || res.status >= 500) throw new PublishOutcomeUnknown(`LinkedIn answered ${res.status}`, res.status);
    if (!res.ok) throw new PublishError("LinkedIn post failed", await res.text().catch(() => ""), res.status);

    // /rest/posts returns 201 with no body; URN is in X-RestLi-Id header. Without a valid one the post may exist but we cannot name it.
    const postUrn = res.headers.get("x-restli-id") ?? "";
    if (!POST_URN.test(postUrn)) throw new PublishOutcomeUnknown("LinkedIn accepted the post but returned no valid id", res.status);
    return { platformPostId: postUrn, replyContext: { postUrn } as LinkedInReplyContext };
  },

  async createComment(
    account: Account,
    replyContext: unknown,
    comment: string
  ): Promise<CommentResult> {
    const creds = getCredentials(account);
    const ctx = replyContext as LinkedInReplyContext;
    const activityUrn = ctx.postUrn.replace("urn:li:share:", "urn:li:activity:");
    const res = await liRequest(
      "POST",
      `/rest/socialActions/${encodeURIComponent(activityUrn)}/comments`,
      creds.accessToken,
      { actor: authorOf(creds), message: { text: comment } },
    );
    if (!res.ok) throw new PublishError("LinkedIn comment failed", await res.text(), res.status);
    const data = await res.json() as { id?: string };
    return { platformCommentId: data.id ?? "unknown" };
  },

  /** Only a Company Page has statistics to read: a personal profile's token cannot (and the Page app is the one with the reporting scope). */
  canReadAnalytics(account: Account): boolean {
    return Boolean(getCredentials(account).organizationUrn);
  },

  reconnectBy(account: Account): Date | null {
    const creds = getCredentials(account);
    return creds.organizationUrn && Number.isFinite(creds.refreshExpiresAt) ? new Date(creds.refreshExpiresAt) : null;
  },

  async getAnalytics(account: Account, platformPostId: string): Promise<AnalyticsResult> {
    const creds = getCredentials(account);
    if (!creds.organizationUrn) throw new Error("LinkedIn gives statistics for a Company Page only.");
    return readPostStatistics(creds.accessToken, creds.organizationUrn, platformPostId);
  },

  async getAccountDaily(account: Account, from: string, to: string): Promise<{ days: DailyStat[]; notes: string[] }> {
    const creds = getCredentials(account);
    if (!creds.organizationUrn) return { days: [], notes: ["LinkedIn gives statistics for a Company Page only."] };
    return readPageDaily(creds.accessToken, creds.organizationUrn, from, to, Date.now());
  },

  async getAudience(account: Account, withDemographics: boolean): Promise<AudienceResult> {
    const creds = getCredentials(account);
    if (!creds.organizationUrn) return { notes: ["LinkedIn gives follower statistics for a Company Page only."] };
    return readAudience(creds.accessToken, creds.organizationUrn, withDemographics);
  },
};

// ── Analytics ───────────────────────────────────────────────────────────────

interface ShareStatistics {
  impressionCount?: number;
  uniqueImpressionsCount?: number;
  uniqueImpressionsCounts?: number; // the docs spell it both ways
  clickCount?: number;
  likeCount?: number;
  commentCount?: number;
  shareCount?: number;
}

/** What LinkedIn said about a request that did not work: the status and a short, link-free piece of its answer (never the token). */
async function statisticsError(what: string, res: Response): Promise<Error> {
  const body = (await res.text().catch(() => "")).replace(/https?:\/\/\S+/gi, "[link]").replace(/\s+/g, " ").slice(0, 300);
  return new Error(`LinkedIn ${what} failed (${res.status}): ${body}`);
}

/**
 * A post's lifetime numbers from the Page's share statistics (organic only; the document of a carousel counts like any post). The post is
 * asked for by the kind its id says it is (`share` or `ugcPost`). A post with no action yet is not listed by LinkedIn at all: that is
 * zeros, not a failure. LinkedIn has no per-post saves, so `saves` stays undefined.
 */
export async function readPostStatistics(token: string, organizationUrn: string, postUrn: string): Promise<AnalyticsResult> {
  const kind = /^urn:li:(share|ugcPost):\d+$/.exec(postUrn)?.[1];
  if (!kind) throw new Error("This LinkedIn post has an id that statistics cannot be asked for.");
  const param = kind === "share" ? "shares" : "ugcPosts";
  const path =
    `/rest/organizationalEntityShareStatistics?q=organizationalEntity` +
    `&organizationalEntity=${encodeURIComponent(organizationUrn)}&${param}=List(${encodeURIComponent(postUrn)})`;
  const res = await liRequest("GET", path, token);
  if (!res.ok) throw await statisticsError("statistics", res);
  const data = (await res.json()) as { elements?: Array<{ totalShareStatistics?: ShareStatistics }> };
  const s = data.elements?.[0]?.totalShareStatistics ?? {};
  const n = (v: number | undefined): number => (typeof v === "number" ? Math.max(0, v) : 0); // a like on sponsored content that was undone can read negative
  return {
    views: n(s.impressionCount),
    reach: n(s.uniqueImpressionsCount ?? s.uniqueImpressionsCounts),
    likes: n(s.likeCount),
    replies: n(s.commentCount),
    reposts: n(s.shareCount),
    clicks: n(s.clickCount),
    fetchedAt: new Date().toISOString(),
  };
}

const MS_DAY = 86_400_000;

/**
 * The Page's own numbers per day (UTC days): impressions from the share statistics, new followers from the follower statistics. LinkedIn
 * keeps 12 months, and gives followers only up to two days ago. start is included and end is not, for both. A part that fails leaves
 * its days out and says why in `notes`; an empty day is a 0 only for the days LinkedIn answered for.
 */
export async function readPageDaily(token: string, organizationUrn: string, from: string, to: string, nowMs: number): Promise<{ days: DailyStat[]; notes: string[] }> {
  const byDay = new Map<string, DailyStat>();
  const notes: string[] = [];
  const touch = (day: string): DailyStat => {
    let d = byDay.get(day);
    if (!d) byDay.set(day, (d = { day }));
    return d;
  };
  const org = encodeURIComponent(organizationUrn);
  const earliest = nowMs - 360 * MS_DAY;
  const startMs = Math.max(dayStartMs(from), Math.floor(earliest / MS_DAY) * MS_DAY);
  const todayMs = Math.floor(nowMs / MS_DAY) * MS_DAY;
  const range = (endMs: number) => `timeIntervals=(timeRange:(start:${startMs},end:${endMs}),timeGranularityType:DAY)`;

  const sharesEnd = Math.min(dayStartMs(to) + MS_DAY, todayMs); // today is not over
  if (startMs < sharesEnd) {
    try {
      const res = await liRequest("GET", `/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${org}&${range(sharesEnd)}`, token);
      if (!res.ok) throw await statisticsError("daily statistics", res);
      const data = (await res.json()) as { elements?: Array<{ timeRange?: { start?: number }; totalShareStatistics?: ShareStatistics }> };
      for (const e of data.elements ?? []) {
        if (typeof e.timeRange?.start !== "number") continue;
        const s = e.totalShareStatistics ?? {};
        const d = touch(utcDay(e.timeRange.start));
        d.views = Math.max(0, s.impressionCount ?? 0);
        d.reach = Math.max(0, s.uniqueImpressionsCount ?? s.uniqueImpressionsCounts ?? 0);
      }
    } catch (err) {
      notes.push(err instanceof Error ? err.message : "daily statistics failed");
    }
  }

  const followersEnd = Math.min(dayStartMs(to) + MS_DAY, todayMs - 2 * MS_DAY); // the newest day LinkedIn has is two days back
  if (startMs < followersEnd) {
    try {
      const res = await liRequest("GET", `/rest/organizationalEntityFollowerStatistics?q=organizationalEntity&organizationalEntity=${org}&${range(followersEnd)}`, token);
      if (!res.ok) throw await statisticsError("follower statistics", res);
      const data = (await res.json()) as { elements?: Array<{ timeRange?: { start?: number }; followerGains?: { organicFollowerGain?: number } }> };
      for (const e of data.elements ?? []) {
        if (typeof e.timeRange?.start !== "number") continue;
        touch(utcDay(e.timeRange.start)).followersGained = Math.max(0, e.followerGains?.organicFollowerGain ?? 0);
      }
    } catch (err) {
      notes.push(err instanceof Error ? err.message : "follower statistics failed");
    }
  }

  return { days: [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1)), notes };
}


// ── Audience ────────────────────────────────────────────────────────────────

// LinkedIn's own tables (docs: reference-tables/seniority-codes; organization-lookup-api for the staff count ranges). Fixed, so no request.
const SENIORITY: Record<string, string> = {
  "1": "Unpaid", "2": "Training", "3": "Entry-level", "4": "Senior", "5": "Manager",
  "6": "Director", "7": "Vice President", "8": "CXO", "9": "Partner", "10": "Owner",
};
const STAFF_COUNT: Record<string, string> = {
  SIZE_1: "1", SIZE_2_TO_10: "2–10", SIZE_11_TO_50: "11–50", SIZE_51_TO_200: "51–200", SIZE_201_TO_500: "201–500",
  SIZE_501_TO_1000: "501–1,000", SIZE_1001_TO_5000: "1,001–5,000", SIZE_5001_TO_10000: "5,001–10,000", SIZE_10001_OR_MORE: "10,001+",
};
/** The breakdowns of the lifetime follower statistics: our name, LinkedIn's list, the field holding the code. */
const FOLLOWER_FACETS = [
  ["industry", "followerCountsByIndustry", "industry"],
  ["seniority", "followerCountsBySeniority", "seniority"],
  ["function", "followerCountsByFunction", "function"],
  ["companySize", "followerCountsByStaffCountRange", "staffCountRange"],
  ["country", "followerCountsByGeoCountry", "geo"],
] as const satisfies ReadonlyArray<readonly [AudienceFacet, string, string]>;
const NAME_LISTS = { function: "/v2/functions", industry: "/v2/industryTaxonomyVersions/DEFAULT/industries" } as const;
const LIST_PAGE = 100;
const GEO_BATCH = 50;

// The names, kept for the life of the process: they hardly ever change, and every Page of every workspace shares them. A list that
// failed is not kept, so the next run asks again.
const listNames = new Map<string, Map<string, string>>();
const geoNames = new Map<string, string>();
/** For tests: forget the names, as a fresh process would. */
export function forgetLinkedInNames(): void {
  listNames.clear();
  geoNames.clear();
}

const idOf = (urn: string): string => urn.slice(urn.lastIndexOf(":") + 1);
type Localized = { name?: { localized?: Record<string, string> } };

/** A whole standardized list (functions, industries), page by page. */
async function readNameList(path: string, token: string): Promise<Map<string, string>> {
  const held = listNames.get(path);
  if (held) return held;
  const names = new Map<string, string>();
  for (let start = 0; start < 20 * LIST_PAGE; start += LIST_PAGE) {
    const res = await liRequest("GET", `${path}?start=${start}&count=${LIST_PAGE}`, token, undefined, true);
    if (!res.ok) throw await statisticsError(path, res);
    const elements = ((await res.json()) as { elements?: Array<Localized & { id?: number | string }> }).elements ?? [];
    for (const e of elements) {
      const name = e.name?.localized?.en_US;
      if (e.id !== undefined && name) names.set(String(e.id), name);
    }
    if (elements.length < LIST_PAGE) break;
  }
  listNames.set(path, names);
  return names;
}

/** The countries' names, only the ones not known yet, a batch at a time. */
async function readGeoNames(ids: string[], token: string): Promise<void> {
  const missing = [...new Set(ids)].filter((id) => !geoNames.has(id));
  for (let i = 0; i < missing.length; i += GEO_BATCH) {
    const res = await liRequest("GET", `/v2/geo?ids=List(${missing.slice(i, i + GEO_BATCH).join(",")})`, token, undefined, true);
    if (!res.ok) throw await statisticsError("country names", res);
    const results = ((await res.json()) as { results?: Record<string, { defaultLocalizedName?: { value?: string } }> }).results ?? {};
    for (const [id, r] of Object.entries(results)) if (r.defaultLocalizedName?.value) geoNames.set(id, r.defaultLocalizedName.value);
  }
}

type FollowerRow = Record<string, unknown> & { followerCounts?: { organicFollowerCount?: unknown } };

/**
 * The Page's followers now (`networkSizes`) and, when asked, who they are: the lifetime follower statistics (no time range), whose
 * counts are `organicFollowerCount` alone (LinkedIn rolls the paid followers into it for these). Each code gets its English name;
 * one LinkedIn cannot name is "Other". A part that fails is left out (or unnamed) and said in `notes`.
 */
export async function readAudience(token: string, organizationUrn: string, withDemographics: boolean): Promise<AudienceResult> {
  const notes: string[] = [];
  let followers: number | undefined;
  try {
    const res = await liRequest("GET", `/rest/networkSizes/${encodeURIComponent(organizationUrn)}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`, token);
    if (!res.ok) throw await statisticsError("follower count", res);
    const size = ((await res.json()) as { firstDegreeSize?: unknown }).firstDegreeSize;
    if (typeof size === "number") followers = size;
  } catch (err) {
    notes.push(err instanceof Error ? err.message : "follower count failed");
  }
  const total = followers !== undefined ? { followers } : {};
  if (!withDemographics) return { ...total, notes };

  let element: Record<string, FollowerRow[] | undefined> = {};
  try {
    const res = await liRequest("GET", `/rest/organizationalEntityFollowerStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(organizationUrn)}`, token);
    if (!res.ok) throw await statisticsError("follower statistics", res);
    element = ((await res.json()) as { elements?: Array<typeof element> }).elements?.[0] ?? {};
  } catch (err) {
    notes.push(err instanceof Error ? err.message : "follower statistics failed");
    return { ...total, demographics: {}, notes };
  }

  const counted = FOLLOWER_FACETS.map(([facet, list, field]) => ({
    facet,
    rows: (element[list] ?? []).flatMap((r) => {
      const key = r[field];
      const count = r.followerCounts?.organicFollowerCount;
      return typeof key === "string" && typeof count === "number" ? [{ key, count }] : [];
    }),
  }));

  // the names: fixed tables, the two lists, and geo for the countries; a lookup that fails leaves its codes unnamed
  const lists: Partial<Record<AudienceFacet, Map<string, string>>> = {};
  for (const [facet, path] of Object.entries(NAME_LISTS) as Array<[keyof typeof NAME_LISTS, string]>) {
    try { lists[facet] = await readNameList(path, token); } catch (err) { notes.push(`${facet} names: ${err instanceof Error ? err.message : "failed"}`); }
  }
  const countries = counted.find((c) => c.facet === "country")!.rows.map((r) => idOf(r.key));
  try { await readGeoNames(countries, token); } catch (err) { notes.push(err instanceof Error ? err.message : "country names failed"); }

  const nameOf = (facet: AudienceFacet, key: string): string | undefined => {
    if (facet === "seniority") return SENIORITY[idOf(key)];
    if (facet === "companySize") return STAFF_COUNT[key];
    if (facet === "country") return geoNames.get(idOf(key));
    return lists[facet]?.get(idOf(key));
  };
  const demographics: Demographics = {};
  for (const { facet, rows } of counted) {
    if (rows.length) demographics[facet] = rows.map((r): AudienceSlice => ({ key: r.key, label: nameOf(facet, r.key) ?? "Other", count: r.count }));
  }
  return { ...total, demographics, notes };
}

export async function encryptLinkedInCredentials(
  accessToken: string,
  refreshToken: string,
  expiresIn: number,
  refreshExpiresIn: number,
  personUrn: string
): Promise<string> {
  const creds: LinkedInCredentials = {
    accessToken,
    refreshToken,
    personUrn,
    expiresAt: Date.now() + expiresIn * 1000,
    refreshExpiresAt: Date.now() + refreshExpiresIn * 1000,
  };
  return encrypt(JSON.stringify(creds));
}
