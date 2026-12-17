import type { Account } from "@prisma/client";
import { decrypt, encrypt } from "../lib/encryption.js";
import type { AnalyticsResult, CommentResult, PlatformAdapter, PostResult } from "./types.js";
import { prisma } from "../lib/prisma.js";
import type { StorageAdapter } from "../lib/storage.js";
import crypto from "node:crypto";
import sharp, { type Metadata } from "sharp";

const API = "https://graph.instagram.com/v21.0";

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

    // Meta's reach/impressions metrics are broken for Reels since Sep 2024.
    // Fetch basic metrics first; attempt reach separately and swallow the error.
    const res = await apiGet<{
      data: Array<{ name: string; values?: Array<{ value: number }> }>;
    }>(
      `/${platformPostId}/insights`,
      accessToken,
      { metric: "likes,comments,saved,shares", period: "lifetime" },
    );
    const get = (name: string): number =>
      res.data.find((m) => m.name === name)?.values?.[0]?.value ?? 0;

    let views: number | undefined;
    try {
      const reachRes = await apiGet<{
        data: Array<{ name: string; values?: Array<{ value: number }> }>;
      }>(
        `/${platformPostId}/insights`,
        accessToken,
        { metric: "reach", period: "lifetime" },
      );
      const v = reachRes.data.find((m) => m.name === "reach")?.values?.[0]?.value;
      if (v !== undefined) views = v;
    } catch {
      // Meta API does not support reach for Reels — silently omit
    }

    return {
      likes:     get("likes"),
      replies:   get("comments"),
      reposts:   get("shares"),
      views,
      fetchedAt: new Date().toISOString(),
    };
  },
};
