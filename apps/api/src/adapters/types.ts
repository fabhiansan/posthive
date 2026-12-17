import type { Account } from "@prisma/client";

export type { Account };

/**
 * What createPost returns. platformPostId is stored on PostJobTarget so we
 * never re-post after a crash. replyContext is whatever the platform needs
 * to target a reply — passed straight back into createComment.
 */
export interface PostResult {
  platformPostId: string;
  replyContext: unknown; // stored as JSON in PostJobTarget.replyContext
}

export interface CommentResult {
  platformCommentId: string | null;
}

export interface AnalyticsResult {
  likes?: number;
  reposts?: number;
  replies?: number;
  views?: number;       // impressions / views (platform-specific)
  fetchedAt: string;   // ISO timestamp
}

/**
 * Approved Canvas media for one target (runner/submissionMedia.ts). Only set for a Path A post, and only on LinkedIn and
 * Instagram; every other post and adapter keeps using `mediaUrls`. A PDF is a `document`, never an image.
 */
export type PublishMedia =
  | { kind: "image_set"; urls: string[]; format: "png" | "jpeg"; slides: number }
  | { kind: "document"; format: "pdf"; url: string; slides: number; file?: PublishDocumentFile; /** What LinkedIn shows above the document: the post's title. Left out, the file name is used. */ title?: string };

/** The approved PDF's bytes, read from storage by the worker (runner/submissionMedia.ts), never from a URL in the adapter. */
export type PublishDocumentFile = { bytes: Uint8Array; filename: string; mimeType: "application/pdf"; pages: number };

/** Platforms with no comment API: a post's first comment is never added there (the runner skips it, a reconciliation does not owe it). */
export const NO_COMMENT_PLATFORMS: ReadonlySet<string> = new Set(["pinterest", "telegram", "tumblr", "linkedin", "tiktok"]);

/** Callbacks the runner gives createPost. */
export interface PublishHooks {
  beforePublish?: () => Promise<void>;
}

/**
 * Every platform adapter must implement this interface.
 * The runner talks to adapters only through these four members.
 */
export interface PlatformAdapter {
  /** Lowercase platform identifier, matches Account.platform */
  name: string;

  /**
   * Called before every API call. Should check token expiry and refresh if
   * needed. Returns the (possibly updated) account record so the caller can
   * persist new tokens.
   */
  refreshTokenIfNeeded(account: Account): Promise<Account>;

  /**
   * Publish the post. The runner persists platformPostId right after this resolves. There is NO idempotency promise: a crash
   * between the platform's answer and that write can lose the id, which is why the runner claims a target before calling this.
   * `hooks.beforePublish` is awaited by an adapter whose post request cannot be repeated safely (LinkedIn), immediately before
   * the request that creates the post; if it throws, nothing was sent. Other adapters ignore it.
   */
  createPost(
    account: Account,
    content: {
      text: string;
      mediaUrls: string[];
      media?: PublishMedia;            // Path A (Canvas Studio) approved artifact for this platform; mediaUrls then mirrors its images (empty for a PDF)
      altTexts?: string[];
      mediaType?: "post" | "reel" | "story";
      youtubeType?: "short" | "video"; // YouTube: upload as a Short (default) or a regular video
      youtubeVideoUrl?: string;        // YouTube: external video URL (no extension needed — bypasses isVideoUrl check)
      youtubeThumbnailUrl?: string;    // YouTube: custom thumbnail image URL (requires phone-verified channel)
      youtubeVisibility?: "public" | "unlisted" | "private"; // YouTube: privacy status
      youtubeTags?: string[];          // YouTube: search tags (max 500 chars total)
      youtubeMadeForKids?: boolean;    // YouTube: self-declared made for kids
      locationId?: string;           // Instagram: Facebook Place ID for location tagging
      userTags?: string[];           // Instagram: usernames to tag in the post
      collaborators?: string[];      // Instagram: usernames to add as collaborators
      pixelfedSensitive?: boolean;   // Pixelfed: blur media behind content warning
      pixelfedVisibility?: "public" | "unlisted" | "private"; // Pixelfed: audience
      linkedinVisibility?: "PUBLIC" | "CONNECTIONS"; // LinkedIn: post audience
      blueskyLanguage?: string;          // Bluesky: BCP-47 language tag e.g. "en"
      blueskyContentWarning?: string;    // Bluesky: self-label e.g. "sexual", "nudity", "porn", "gore"
    },
    hooks?: PublishHooks
  ): Promise<PostResult>;

  /**
   * Publish a reply to the post created by createPost.
   * replyContext is the exact value returned from createPost — cast it to
   * whatever shape your platform needs.
   */
  createComment(
    account: Account,
    replyContext: unknown,
    comment: string
  ): Promise<CommentResult>;

  getAnalytics?(
    account: Account,
    platformPostId: string
  ): Promise<AnalyticsResult>;
}
