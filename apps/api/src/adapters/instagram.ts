import type { Account } from "@prisma/client";
import { decrypt, encrypt } from "../lib/encryption.js";
import type { AnalyticsResult, AudienceFacet, AudienceResult, AudienceSlice, CommentResult, DailyStat, Demographics, PlatformAdapter, PostResult } from "./types.js";
import { addDays, dayStartMs, eachDay, utcDay } from "../lib/analyticsDays.js";
import { prisma } from "../lib/prisma.js";
import type { StorageAdapter } from "../lib/storage.js";
import crypto from "node:crypto";
import sharp, { type Metadata } from "sharp";

/**
 * Meta retires each Graph API version about two years after it ships (v21.0 ends 21 Jan 2027). The default is a version with a long
 * life left; INSTAGRAM_API_VERSION changes it on the server without a deploy, and a value that is not "v<number>.<number>" is ignored,
 * so a typo cannot stop posting.
 * shortcut: a fixed version moved by hand; replace it with the newest one the Graph API changelog lists before the old one expires.
 */
export const DEFAULT_IG_VERSION = "v25.0";
export function instagramApiVersion(env: string | undefined = process.env.INSTAGRAM_API_VERSION): string {
  const v = env?.trim();
  return v && /^v\d{1,3}\.\d{1,2}$/.test(v) ? v : DEFAULT_IG_VERSION;
}
const API = `https://graph.instagram.com/${instagramApiVersion()}`;
/** The versioned base other files call (the OAuth callback reads the profile with it). */
export const INSTAGRAM_API = API;

let storageAdapter: StorageAdapter | null = null;
export function setInstagramStorage(s: StorageAdapter): void {
  storageAdapter = s;
}

// ── Public media URLs ───────────────────────────────────────────────────────

/**
 * The address Instagram's servers fetch a picture or video from. An absolute http(s) URL is kept as it is; a stored path ("/uploads/x.png")
 * is joined to the full PUBLIC_API_URL, base path included ("https://host/api" + "/uploads/x.png" = "https://host/api/uploads/x.png"), with or
 * without a trailing slash; uploads are served under that prefix. Anything that cannot become an http(s) URL is refused here, before Meta is called. The URL never appears in an error.
 */
export function publicMediaUrl(url: string, base: string | undefined = process.env.PUBLIC_API_URL): string {
  const value = typeof url === "string" ? url.trim() : "";
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    let abs: URL;
    try { abs = new URL(value); } catch { throw new Error("A picture or video has an address Instagram cannot use. Upload the file again."); }
    if (abs.protocol !== "https:" && abs.protocol !== "http:") throw new Error("A picture or video has an address Instagram cannot use. Upload the file again.");
    return value;
  }
  if (!value) throw new Error("A picture or video has no address. Upload the file again.");
  let origin: URL;
  try { origin = new URL(base ?? ""); } catch { throw new Error("Instagram needs a public address for pictures and videos, but PUBLIC_API_URL is not set to a valid one. Set it to this server's public https address."); }
  if (origin.protocol !== "https:" && origin.protocol !== "http:") throw new Error("Instagram needs a public address for pictures and videos, but PUBLIC_API_URL is not an http(s) address. Set it to this server's public https address.");
  const root = `${origin.origin}${origin.pathname.replace(/\/+$/, "")}/`; // keeps a base path such as /api; drops any query or hash
  return new URL(value.replace(/^[\\/]+/, ""), root).href;
}

// ── Approved (Path A) pictures ──────────────────────────────────────────────

const MAX_IMAGE_BYTES = 8_000_000; // Meta: 8 MB per picture
const MIN_RATIO = 0.8; // 4:5
const MAX_RATIO = 1.91; // 1.91:1
const JPEG_OPTIONS = { quality: 90, chromaSubsampling: "4:4:4", progressive: false, mozjpeg: false } as const;
const DERIVED_VERSION = "ig-jpeg-v1"; // part of the key: a change of the options above makes new files instead of reusing old ones

/**
 * An approved picture, ready for Instagram, from the exact bytes that were approved (never the live post, never rewritten in place):
 * a JPEG is checked and used as it is; a PNG becomes a JPEG (same size, flattened on white, fixed options) stored as a NEW file whose
 * folder is the hash of the source bytes, so a retry finds and reuses it. Instagram's feed takes JPEG only. Any problem throws here,
 * before Meta is asked for anything.
 */
async function approvedImageUrl(url: string): Promise<string> {
  if (!storageAdapter) throw new Error("Instagram cannot check the approved pictures because storage is not set up on this server.");
  let source: Buffer;
  try { source = await storageAdapter.getBuffer(url); } catch { throw new Error("An approved picture could not be read from storage. Resubmit the design, then try again."); }

  let meta: Metadata;
  try { meta = await sharp(source).metadata(); } catch { throw new Error("An approved picture is not a readable image. Resubmit the design as PNG or JPEG."); }
  if (meta.format !== "jpeg" && meta.format !== "png") throw new Error("Instagram takes only JPEG or PNG pictures from a design. Resubmit the design as PNG or JPEG.");
  const { width, height } = meta;
  if (!width || !height) throw new Error("An approved picture is not a readable image. Resubmit the design as PNG or JPEG.");
  const ratio = width / height;
  if (ratio < MIN_RATIO - 0.001 || ratio > MAX_RATIO + 0.001) {
    throw new Error(`An approved picture is ${width}x${height}. Instagram needs a shape between 4:5 and 1.91:1. Resize the design and resubmit it.`);
  }

  if (meta.format === "jpeg") {
    if (source.length > MAX_IMAGE_BYTES) throw new Error("An approved JPEG is over 8 MB, which is more than Instagram takes. Resubmit a smaller picture.");
    return publicMediaUrl(url);
  }

  let jpeg: Buffer;
  try {
    jpeg = await sharp(source).flatten({ background: "#ffffff" }).jpeg(JPEG_OPTIONS).toBuffer();
  } catch { throw new Error("An approved PNG could not be converted to JPEG for Instagram. Resubmit the design."); }
  if (jpeg.length > MAX_IMAGE_BYTES) throw new Error("An approved PNG is over 8 MB once converted for Instagram. Resubmit a smaller picture.");

  // shortcut: derived JPEGs under instagram-derived/<hash> are reused by retries but never deleted, so storage only grows; add a sweep of old folders if it matters.
  const folder = `instagram-derived/${crypto.createHash("sha256").update(DERIVED_VERSION).update("\0").update(source).digest("hex")}`;
  let derived: string | undefined;
  try {
    derived = (await storageAdapter.listFolder(folder)).filter((u) => /\.jpg$/i.test(u)).sort()[0];
    if (!derived) derived = await storageAdapter.upload(jpeg, "image/jpeg", folder);
  } catch { throw new Error("The converted JPEG for Instagram could not be stored. Try again."); }
  return publicMediaUrl(derived);
}

// ── Meta errors ─────────────────────────────────────────────────────────────

/** A Meta answer that said no. `message` is plain and carries no URL or token; the Meta fields are kept for diagnostics. */
export class InstagramApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: number, readonly subcode?: number, readonly type?: string, readonly fbtraceId?: string) {
    super(message);
    this.name = "InstagramApiError";
  }
}

/** Meta repeats the address it could not fetch, and sometimes a token: neither may be stored, shown or logged. */
function scrub(text: string, token?: string): string {
  let out = text.replace(/https?:\/\/\S+/gi, "[link]").replace(/(access_token|token)=[^\s&"']+/gi, "$1=[hidden]").replace(/\b(?:EAA|IGQ|IGA)[A-Za-z0-9_-]{20,}/g, "[hidden]");
  if (token && token.length >= 8) out = out.split(token).join("[hidden]");
  return out.slice(0, 500);
}

function explainMetaError(status: number, err: { message?: string; code?: number; error_subcode?: number }, token: string): string {
  const raw = err.message ?? "";
  if (err.code === 36001 || /image format|format error/i.test(raw)) return "Instagram does not accept this picture format. Instagram takes JPEG pictures.";
  if (err.code === 9004 || err.error_subcode === 2207052 || /only photo or video can be accepted|media (uri|url)/i.test(raw)) {
    return "Instagram could not download a picture from this server. Check that PUBLIC_API_URL is this server's public address and that /uploads is reachable from the internet, then try again.";
  }
  if (err.error_subcode === 2207004) return "A picture is larger than Instagram takes. Resubmit a smaller one.";
  if (err.error_subcode === 2207009) return "A picture has a shape Instagram does not take. It must be between 4:5 and 1.91:1.";
  return scrub(raw, token) || `Instagram API error: ${status}`;
}

async function readAnswer<T>(res: Response, token: string): Promise<T> {
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number; error_subcode?: number; type?: string; fbtrace_id?: string } };
  if (!res.ok) {
    const e = json.error ?? {};
    throw new InstagramApiError(explainMetaError(res.status, e, token), res.status, e.code, e.error_subcode, e.type, e.fbtrace_id);
  }
  return json;
}
interface InstagramCredentials {
  accessToken: string;
  userId: string;
  expiresAt?: string;
  shortLivedFallback?: boolean; // true when long-lived exchange failed; token can't be refreshed
}

function getCredentials(account: Account): InstagramCredentials {
  return JSON.parse(decrypt(account.credentials)) as InstagramCredentials;
}

async function apiGet<T>(path: string, token: string, params: Record<string, string> = {}): Promise<T> {
  const url = new URL(`${API}${path}`);
  url.searchParams.set("access_token", token);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return readAnswer<T>(await fetch(url.toString()), token);
}

async function apiPost<T>(path: string, token: string, body: Record<string, string>): Promise<T> {
  const url = new URL(`${API}${path}`);
  url.searchParams.set("access_token", token);
  for (const [k, v] of Object.entries(body)) url.searchParams.set(k, v);
  return readAnswer<T>(await fetch(url.toString(), { method: "POST" }), token);
}

async function refreshIfNeeded(account: Account): Promise<Account> {
  const creds = getCredentials(account);
  if (!creds.expiresAt) return account;

  // Short-lived fallback tokens can't be refreshed via ig_refresh_token.
  // If expired, fail fast so the job shows a clear error rather than silently using a dead token.
  if (creds.shortLivedFallback) {
    if (new Date(creds.expiresAt).getTime() < Date.now()) {
      throw new Error("Instagram token expired — please reconnect your Instagram account.");
    }
    return account;
  }

  const expiresAt = new Date(creds.expiresAt);
  const sevenDays = 7 * 24 * 60 * 60 * 1000;
  if (expiresAt.getTime() - Date.now() > sevenDays) return account;

  try {
    const res = await fetch(
      `https://graph.instagram.com/refresh_access_token?` +
      new URLSearchParams({ grant_type: "ig_refresh_token", access_token: creds.accessToken })
    );
    if (!res.ok) return account;
    const data = await res.json() as { access_token: string; expires_in: number };
    const newCreds: InstagramCredentials = {
      ...creds,
      accessToken: data.access_token,
      expiresAt: new Date(Date.now() + (data.expires_in - 86400) * 1000).toISOString(),
    };
    return await prisma.account.update({
      where: { id: account.id },
      data: { credentials: encrypt(JSON.stringify(newCreds)), expiresAt: new Date(newCreds.expiresAt!) },
    });
  } catch {
    return account;
  }
}

// Poll until container is ready — videos need up to 5 min, images ~2s
async function waitForContainer(userId: string, token: string, containerId: string, maxWait = 300_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < maxWait) {
    const res = await apiGet<{ status_code: string }>(
      `/${containerId}`, token, { fields: "status_code" }
    );
    if (res.status_code === "FINISHED") return;
    if (res.status_code === "ERROR") throw new Error("Instagram media container processing failed");
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("Instagram media container timed out");
}

async function publishContainer(userId: string, token: string, containerId: string): Promise<string> {
  const res = await apiPost<{ id: string }>(
    `/${userId}/media_publish`, token, { creation_id: containerId }
  );
  return res.id;
}

function isVideoUrl(url: string): boolean {
  return /\.(mp4|mov|quicktime)(\?|$)/i.test(url);
}

// Instagram publishes JPEG pictures only (Meta, IG User Media), and the Studio draws PNG. A plain (Path B) PNG or WEBP (what a person
// uploads) is published as a JPEG COPY made here: the file the person uploaded is never touched. Nothing owns a copy (no Upload row), so no cleanup would ever find it:
// createPost deletes the copies it made when it is done, whether the post went out or not. An approved (Path A) PNG is different: its
// derived JPEG is content-addressed (approvedImageUrl) and kept so a retry reuses it; it is never in `copies`.
const needsJpeg = (url: string): boolean => /\.(png|webp)(\?|$)/i.test(url);

const isJpegUrl = (url: string): boolean => /\.jpe?g(\?|$)/i.test(url);

async function asJpeg(url: string, publicUrl: string, copies: string[], n: number): Promise<string> {
  if (!storageAdapter) return publicUrl;
  const overLimit = () => new Error(`File ${n} is over 8 MB once it is a JPEG, which is more than Instagram takes. Export it smaller and upload it again.`);
  if (!needsJpeg(url)) {
    // A kept JPEG (?keep=1 allows up to 10 MB) goes out as it is, but is size-checked first. Unreadable here (e.g. an external URL): Meta decides.
    if (isJpegUrl(url)) {
      const kept = await storageAdapter.getBuffer(url).catch(() => null);
      if (kept && kept.length > MAX_IMAGE_BYTES) throw overLimit();
    }
    return publicUrl;
  }
  // flatten: a JPEG has no transparency, so what was transparent becomes white (instead of black)
  const jpeg = await sharp(await storageAdapter.getBuffer(url)).flatten({ background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer();
  // uploads are kept as they were sent (up to 10 MB), so the JPEG can be over what Instagram takes: say which file, before Meta is asked
  if (jpeg.length > MAX_IMAGE_BYTES) throw overLimit();
  const copy = await storageAdapter.upload(jpeg, "image/jpeg");
  copies.push(copy);
  return publicMediaUrl(copy);
}

type PostInput = Parameters<PlatformAdapter["createPost"]>[1];

/** Publishes the post. `copies` collects the Path B JPEG copies made on the way, for createPost to delete. */
async function publish(account: Account, { text, mediaUrls, media, altTexts, mediaType, locationId }: PostInput, copies: string[]): Promise<PostResult> {
    if (media?.kind === "document") {
      throw new Error("Instagram cannot publish a PDF document. Send the design to Instagram as images from Canvas Studio.");
    }
    const { accessToken, userId } = getCredentials(account);

    // An approved (Path A) design publishes exactly its approved pictures, checked and, for PNG, converted to JPEG before Meta is asked
    // anything (never falling back to the post's own files); a plain post publishes its own files. One after the other: slide order is
    // the order of the list, and ten full-size PNGs are not decoded in memory at once.
    const absoluteUrls: string[] = [];
    if (media?.kind === "image_set") {
      for (const url of media.urls) absoluteUrls.push(await approvedImageUrl(url));
    } else {
      for (const [i, url] of (mediaUrls ?? []).entries()) absoluteUrls.push(await asJpeg(url, publicMediaUrl(url), copies, i + 1));
    }

    // One video on its own is a Reel, whatever was asked: Meta's IG User Media reference lists only CAROUSEL, REELS and STORIES, and
    // VIDEO only as a carousel child. share_to_feed shows the Reel in the feed too, which is what a "feed video" used to be.
    const singleVideo = absoluteUrls.length === 1 && isVideoUrl(absoluteUrls[0]);
    const type = mediaType === "story" ? "story" : singleVideo || mediaType === "reel" ? "reel" : "post";

    // ── Story ──────────────────────────────────────────────────────────────
    if (type === "story") {
      if (absoluteUrls.length === 0) throw new Error("Instagram Stories require at least one image.");
      const isStoryVideo = isVideoUrl(absoluteUrls[0]);
      const body: Record<string, string> = isStoryVideo
        ? { media_type: "STORIES", video_url: absoluteUrls[0] }
        : { media_type: "STORIES", image_url: absoluteUrls[0] };
      const { id: containerId } = await apiPost<{ id: string }>(`/${userId}/media`, accessToken, body);
      await waitForContainer(userId, accessToken, containerId);
      const postId = await publishContainer(userId, accessToken, containerId);
      return { platformPostId: postId, replyContext: { postId, userId } };
    }

    // ── Reel ───────────────────────────────────────────────────────────────
    if (type === "reel") {
      if (absoluteUrls.length === 0) throw new Error("Instagram Reels require a video file.");
      const videoUrl = absoluteUrls.find(isVideoUrl) ?? absoluteUrls[0];
      const body: Record<string, string> = {
        media_type: "REELS",
        video_url: videoUrl,
        share_to_feed: "true",
      };
      if (text) body.caption = text;
      const { id: containerId } = await apiPost<{ id: string }>(`/${userId}/media`, accessToken, body);
      await waitForContainer(userId, accessToken, containerId, 300_000); // 5 min for video processing
      const postId = await publishContainer(userId, accessToken, containerId);
      return { platformPostId: postId, replyContext: { postId, userId } };
    }

    // ── Regular post (image / carousel / mixed video+image carousel) ──────
    if (absoluteUrls.length === 0) {
      throw new Error("Instagram requires at least one image. Text-only posts are not supported.");
    }

    let containerId: string;

    if (absoluteUrls.length === 1) {
      // one picture (one video went out as a Reel above)
      const body: Record<string, string> = { image_url: absoluteUrls[0] };
      if (text) body.caption = text;
      if (altTexts?.[0]) body.accessibility_caption = altTexts[0];
      if (locationId) body.location_id = locationId;
      const res = await apiPost<{ id: string }>(`/${userId}/media`, accessToken, body);
      containerId = res.id;
    } else {
      // Carousel — supports mixed image + video items
      const items = await Promise.all(
        absoluteUrls.map(async (url, i) => {
          const isVid = isVideoUrl(url);
          const body: Record<string, string> = isVid
            ? { media_type: "VIDEO", video_url: url, is_carousel_item: "true" }
            : { image_url: url, is_carousel_item: "true" };
          if (!isVid && altTexts?.[i]) body.accessibility_caption = altTexts[i];
          const res = await apiPost<{ id: string }>(`/${userId}/media`, accessToken, body);
          // Video items in carousels also need processing time
          if (isVid) await waitForContainer(userId, accessToken, res.id, 300_000);
          return res.id;
        })
      );
      const carouselBody: Record<string, string> = {
        media_type: "CAROUSEL",
        children: items.join(","),
      };
      if (text) carouselBody.caption = text;
      if (locationId) carouselBody.location_id = locationId;
      const res = await apiPost<{ id: string }>(`/${userId}/media`, accessToken, carouselBody);
      containerId = res.id;
    }

    await waitForContainer(userId, accessToken, containerId);
    const postId = await publishContainer(userId, accessToken, containerId);
    return { platformPostId: postId, replyContext: { postId, userId } };
}

export const instagramAdapter: PlatformAdapter = {
  name: "instagram",

  async refreshTokenIfNeeded(account) {
    return refreshIfNeeded(account);
  },

  async createPost(account, input) {
    const copies: string[] = [];
    try {
      return await publish(account, input, copies);
    } finally {
      // Instagram has fetched the pictures by the time its container is FINISHED. A failed delete never hides the post's own result.
      for (const copy of copies) {
        try {
          await storageAdapter?.delete(copy);
        } catch { /* a copy that stays costs disk; the post's own result matters more */ }
      }
    }
  },

  async createComment(account, replyContext, comment) {
    const { accessToken } = getCredentials(account);
    const { postId } = replyContext as { postId: string; userId: string };
    const res = await apiPost<{ id: string }>(`/${postId}/comments`, accessToken, { message: comment });
    return { platformCommentId: res.id };
  },

  async getAnalytics(account: Account, platformPostId: string): Promise<AnalyticsResult> {
    const { accessToken } = getCredentials(account);
    const { values, notes } = await readMediaMetrics(accessToken, platformPostId);
    if (values.size === 0) throw new Error(notes[0] ?? "Instagram gave no numbers for this post.");
    return {
      likes: values.get("likes"),
      replies: values.get("comments"),
      reposts: values.get("shares"),
      saves: values.get("saved"),
      reach: values.get("reach"),
      views: values.get("views"),
      profileVisits: values.get("profile_visits"),
      follows: values.get("follows"),
      fetchedAt: new Date().toISOString(),
      notes,
    };
  },

  async getAccountDaily(account: Account, from: string, to: string): Promise<{ days: DailyStat[]; notes: string[] }> {
    const { accessToken, userId } = getCredentials(account);
    return readAccountDaily(accessToken, userId, from, to, utcDay(Date.now()));
  },

  async getAudience(account: Account, withDemographics: boolean): Promise<AudienceResult> {
    const { accessToken, userId } = getCredentials(account);
    return readAudience(accessToken, userId, withDemographics);
  },
};

// ── Analytics ───────────────────────────────────────────────────────────────

type MetricRow = { name: string; values?: Array<{ value?: number; end_time?: string }>; total_value?: { value?: number } };

const POST_METRICS = ["views", "reach", "likes", "comments", "shares", "saved"] as const;
// Asked in a request of their own: a post type that lacks them (a Reel) fails the request, and it must not take the six above with it.
const PROFILE_METRICS = ["profile_visits", "follows"] as const;

function metricValue(rows: MetricRow[], name: string): number | undefined {
  const row = rows.find((r) => r.name === name);
  const v = row?.total_value?.value ?? row?.values?.[0]?.value;
  return typeof v === "number" ? v : undefined;
}

/**
 * One post's numbers. A metric the post's type does not have fails the WHOLE request, so all six are asked at once and, only if that
 * fails, one by one (a metric is tried as it is, then with period=lifetime, which older versions wanted). What Meta will not give is
 * left out and named in `notes`; it is never turned into 0. Profile visits and follows follow in a request of their own, and only
 * when the six gave something (a post Meta no longer knows would fail them too).
 */
export async function readMediaMetrics(token: string, mediaId: string): Promise<{ values: Map<string, number>; notes: string[] }> {
  const { values, notes } = await readSix(token, mediaId);
  if (values.size > 0) await readProfileMetrics(token, mediaId, values, notes);
  return { values, notes };
}

async function readSix(token: string, mediaId: string): Promise<{ values: Map<string, number>; notes: string[] }> {
  const values = new Map<string, number>();
  const notes: string[] = [];
  try {
    const all = await apiGet<{ data: MetricRow[] }>(`/${mediaId}/insights`, token, { metric: POST_METRICS.join(",") });
    for (const m of POST_METRICS) {
      const v = metricValue(all.data ?? [], m);
      if (v !== undefined) values.set(m, v);
    }
    return { values, notes };
  } catch {
    // fall through: ask for each metric alone
  }
  for (const m of POST_METRICS) {
    let lastError: unknown;
    for (const extra of [{}, { period: "lifetime" }] as Array<Record<string, string>>) {
      try {
        const one = await apiGet<{ data: MetricRow[] }>(`/${mediaId}/insights`, token, { metric: m, ...extra });
        const v = metricValue(one.data ?? [], m);
        if (v !== undefined) values.set(m, v);
        lastError = undefined;
        break;
      } catch (err) {
        lastError = err;
      }
    }
    if (lastError) notes.push(`${m}: ${lastError instanceof Error ? lastError.message : "failed"}`);
  }
  return { values, notes };
}

/**
 * Profile visits and follows, in ONE request. If Meta refuses it (a Reel has neither) both stay empty and the refusal goes to `notes`:
 * asking again one by one would only cost every Reel two more failed requests at every sync for 30 days.
 */
async function readProfileMetrics(token: string, mediaId: string, values: Map<string, number>, notes: string[]): Promise<void> {
  try {
    const both = await apiGet<{ data: MetricRow[] }>(`/${mediaId}/insights`, token, { metric: PROFILE_METRICS.join(",") });
    for (const m of PROFILE_METRICS) {
      const v = metricValue(both.data ?? [], m);
      if (v !== undefined) values.set(m, v);
    }
  } catch (err) {
    notes.push(`${PROFILE_METRICS.join(",")}: ${err instanceof Error ? err.message : "failed"}`);
  }
}

/** For the probe script: every metric asked ALONE, so each one shows whether Meta gives it for this post and with what. Reads only. */
export async function probeMediaInsights(account: Account, mediaId: string): Promise<Record<string, { ok: true; value?: number } | { ok: false; error: string }>> {
  const { accessToken } = getCredentials(account);
  const out: Record<string, { ok: true; value?: number } | { ok: false; error: string }> = {};
  for (const m of [...POST_METRICS, ...PROFILE_METRICS]) {
    try {
      const res = await apiGet<{ data: MetricRow[] }>(`/${mediaId}/insights`, accessToken, { metric: m });
      out[m] = { ok: true, value: metricValue(res.data ?? [], m) };
    } catch (err) {
      out[m] = { ok: false, error: err instanceof Error ? err.message : "failed" };
    }
  }
  return out;
}

/** The day a daily value belongs to: Meta stamps it with the END of the day it covers. */
export function dayOfEndTime(endTime: string): string | null {
  const t = Date.parse(endTime);
  return Number.isFinite(t) ? utcDay(t - 86_400_000) : null;
}

/**
 * An account's own numbers per day, `from` to `to`. Today is never asked (it is not over). views and reach come one request per day
 * (Meta gives them as a single total for the range asked); new followers come as one series, which Meta keeps only 30 days back and only
 * for an account with 100 followers or more. A part that fails leaves its days out and says why in `notes`.
 */
export async function readAccountDaily(token: string, userId: string, from: string, to: string, today: string): Promise<{ days: DailyStat[]; notes: string[] }> {
  const byDay = new Map<string, DailyStat>();
  const notes: string[] = [];
  const touch = (day: string): DailyStat => {
    let d = byDay.get(day);
    if (!d) byDay.set(day, (d = { day }));
    return d;
  };
  const last = addDays(today, -1);
  const end = to < last ? to : last;
  if (from > end) return { days: [], notes };

  for (const metric of ["views", "reach"] as const) {
    let misses = 0;
    for (const day of eachDay(from, end)) {
      const since = Math.floor(dayStartMs(day) / 1000);
      try {
        const res = await apiGet<{ data: MetricRow[] }>(`/${userId}/insights`, token, { metric, metric_type: "total_value", period: "day", since: String(since), until: String(since + 86_400) });
        const v = metricValue(res.data ?? [], metric);
        if (v !== undefined) touch(day)[metric] = v;
        misses = 0;
      } catch (err) {
        notes.push(`${metric} ${day}: ${err instanceof Error ? err.message : "failed"}`);
        if (++misses >= 2) break; // the same refusal every day is not worth a request per day
      }
    }
  }

  // follower_count: 30 days back at most, and not today
  const followFrom = from < addDays(today, -29) ? addDays(today, -29) : from;
  if (followFrom <= end) {
    try {
      const since = Math.floor(dayStartMs(followFrom) / 1000);
      const res = await apiGet<{ data: MetricRow[] }>(`/${userId}/insights`, token, { metric: "follower_count", period: "day", since: String(since), until: String(Math.floor(dayStartMs(addDays(end, 1)) / 1000)) });
      for (const v of res.data?.find((r) => r.name === "follower_count")?.values ?? []) {
        const day = v.end_time ? dayOfEndTime(v.end_time) : null;
        if (day && day >= followFrom && day <= end && typeof v.value === "number") touch(day).followersGained = v.value;
      }
    } catch (err) {
      notes.push(`follower_count: ${err instanceof Error ? err.message : "failed"}`);
    }
  }

  return { days: [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1)), notes };
}

// ── Audience ────────────────────────────────────────────────────────────────

const BREAKDOWNS = ["city", "age", "gender", "country"] as const satisfies readonly AudienceFacet[];
const GENDER: Record<string, string> = { M: "Men", F: "Women", U: "Not specified" };
const countryNames = new Intl.DisplayNames(["en"], { type: "region" });

/** What one value of a breakdown is called on the page: a city without its region, a country by name, "55+" for the two oldest groups. */
function igSlice(facet: (typeof BREAKDOWNS)[number], value: string): { key: string; label: string } {
  if (facet === "city") return { key: value, label: value.split(",")[0]!.trim() };
  if (facet === "gender") return { key: value, label: GENDER[value] ?? value };
  if (facet === "age") return value === "55-64" || value === "65+" ? { key: "55+", label: "55+" } : { key: value, label: value.replace("-", "–") };
  let label = value;
  try { label = countryNames.of(value) ?? value; } catch { /* not a country code: shown as it came */ }
  return { key: value, label: label === value || label === "Unknown Region" ? value : label };
}

type BreakdownAnswer = { data?: Array<{ total_value?: { breakdowns?: Array<{ results?: Array<{ dimension_values?: string[]; value?: unknown }> }> } }> };

/**
 * The account's followers now (`followers_count`) and, when asked, who they are (`follower_demographics`, one lifetime request per
 * breakdown). Meta gives the breakdowns only from 100 followers, only the top 45 values of each and only for the followers it knows
 * about, so a breakdown adds up to less than the total. A part that fails is left out and named in `notes`.
 */
export async function readAudience(token: string, userId: string, withDemographics: boolean): Promise<AudienceResult> {
  const notes: string[] = [];
  let followers: number | undefined;
  try {
    const me = await apiGet<{ followers_count?: unknown }>(`/${userId}`, token, { fields: "followers_count" });
    if (typeof me.followers_count === "number") followers = me.followers_count;
  } catch (err) {
    notes.push(`followers_count: ${err instanceof Error ? err.message : "failed"}`);
  }
  if (!withDemographics) return { ...(followers !== undefined ? { followers } : {}), notes };

  const demographics: Demographics = {};
  let refused = false;
  for (const facet of BREAKDOWNS) {
    try {
      const res = await apiGet<BreakdownAnswer>(`/${userId}/insights`, token, { metric: "follower_demographics", period: "lifetime", metric_type: "total_value", breakdown: facet });
      const bySlice = new Map<string, AudienceSlice>();
      for (const r of res.data?.[0]?.total_value?.breakdowns?.[0]?.results ?? []) {
        const value = r.dimension_values?.at(-1);
        if (typeof value !== "string" || typeof r.value !== "number") continue;
        const { key, label } = igSlice(facet, value);
        const held = bySlice.get(key);
        if (held) held.count += r.value;
        else bySlice.set(key, { key, label, count: r.value });
      }
      if (bySlice.size) demographics[facet] = [...bySlice.values()];
    } catch (err) {
      refused = true;
      notes.push(`follower_demographics ${facet}: ${err instanceof Error ? err.message : "failed"}`);
    }
  }
  if (!refused && Object.keys(demographics).length === 0) notes.push("Instagram gives follower demographics from 100 followers");
  return { ...(followers !== undefined ? { followers } : {}), demographics, notes };
}
