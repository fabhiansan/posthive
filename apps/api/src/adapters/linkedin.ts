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
 */

import type { Account } from "@prisma/client";
import { decrypt, encrypt } from "../lib/encryption.js";
import { prisma } from "../lib/prisma.js";
import type { StorageAdapter } from "../lib/storage.js";
import { PublishError } from "../lib/publishError.js";
import type { CommentResult, PlatformAdapter, PostResult } from "./types.js";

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
async function uploadDocument(token: string, owner: string, buffer: Buffer): Promise<string> {
  const initRes = await liRequest("POST", "/rest/documents?action=initializeUpload", token, { initializeUploadRequest: { owner } });
  if (!initRes.ok) throw new PublishError("LinkedIn document init failed", await initRes.text(), initRes.status);
  const { value } = await initRes.json() as { value: { uploadUrl: string; document: string } };
  const uploadRes = await fetch(value.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${token}` },
    body: new Uint8Array(buffer),
  });
  if (!uploadRes.ok) throw new PublishError("LinkedIn document upload failed", await uploadRes.text(), uploadRes.status);
  return value.document;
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
    content: { text: string; mediaUrls: string[]; altTexts?: string[]; linkedinVisibility?: "PUBLIC" | "CONNECTIONS" }
  ): Promise<PostResult> {
    const creds = getCredentials(account);
    const token = creds.accessToken;
    const author = authorOf(creds);

    const isVideo = (u: string) => /\.(mp4|mov|quicktime)$/i.test(u);
    const isPdf = (u: string) => /\.pdf(\?|$)/i.test(u);
    const videoUrls = content.mediaUrls.filter(u => isVideo(u));
    const pdfUrls = content.mediaUrls.filter(u => isPdf(u));
    const imageUrls = content.mediaUrls.filter(u => !isVideo(u) && !isPdf(u));

    let mediaContent: Record<string, unknown> | undefined;

    // A failed media upload FAILS the post (the error is explained to the person, lib/publishError.ts): publishing the caption alone
    // would put a post without its video or pictures on a company's page, and the run would be marked done.
    if (storageAdapter && pdfUrls.length > 0) {
      const documentUrn = await uploadDocument(token, author, await storageAdapter.getBuffer(pdfUrls[0]));
      mediaContent = { media: { id: documentUrn, title: decodeURIComponent(pdfUrls[0].split(/[?#]/)[0].split("/").pop() ?? "document.pdf") } };
    } else if (storageAdapter && videoUrls.length > 0) {
      const buffer = await storageAdapter.getBuffer(videoUrls[0]);
      const videoUrn = await uploadVideo(token, author, buffer);
      mediaContent = { media: { id: videoUrn } };
    } else if (storageAdapter && imageUrls.length > 0) {
      const imageUrns = await Promise.all(
        imageUrls.slice(0, 9).map(async (url) => {
          const buffer = await storageAdapter!.getBuffer(url);
          const ext = url.split(".").pop()?.toLowerCase() ?? "jpg";
          const mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
          return uploadImage(token, author, buffer, mime);
        })
      );
      mediaContent = imageUrns.length === 1
        ? { media: { id: imageUrns[0] } }
        : { multiImage: { images: imageUrns.map(id => ({ id, altText: "" })) } };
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

    const res = await liRequest("POST", "/rest/posts", token, postBody);
    if (!res.ok) throw new PublishError("LinkedIn post failed", await res.text(), res.status);

    // /rest/posts returns 201 with no body; URN is in X-RestLi-Id header
    const postUrn = res.headers.get("x-restli-id") ?? res.headers.get("X-RestLi-Id") ?? "unknown";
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
};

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
