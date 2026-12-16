// What the Platform tab of Workspace Settings needs to connect, show and reconnect a social account: the platforms, the address each
// one connects through, and when an account needs to be reconnected. Moved out of the old Accounts page (which now forwards to
// /settings?tab=platform); the OAuth callbacks of the API still land on /accounts and are forwarded with their query.

export const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
export const THREADS_AUTH_URL = `${API_BASE}/auth/threads`;
export const INSTAGRAM_AUTH_URL = `${API_BASE}/auth/instagram`;
export const LINKEDIN_AUTH_URL = `${API_BASE}/auth/linkedin`;
/** LinkedIn Company Pages (posts as the organization): what "Connect LinkedIn" opens. The personal flow above stays for old accounts. */
export const LINKEDIN_PAGES_AUTH_URL = `${API_BASE}/auth/linkedin/org`;
export const MASTODON_AUTH_URL = `${API_BASE}/auth/mastodon`;
export const PIXELFED_AUTH_URL = `${API_BASE}/auth/pixelfed`;
export const YOUTUBE_AUTH_URL = `${API_BASE}/auth/youtube`;
export const FACEBOOK_AUTH_URL = `${API_BASE}/auth/facebook`;
export const TWITTER_AUTH_URL  = `${API_BASE}/auth/twitter`;
export const PINTEREST_AUTH_URL = `${API_BASE}/auth/pinterest`;
export const DISCORD_AUTH_URL   = `${API_BASE}/auth/discord`;
export const TUMBLR_AUTH_URL    = `${API_BASE}/auth/tumblr`;
export const TIKTOK_AUTH_URL    = `${API_BASE}/auth/tiktok`;

export interface ConnectedAccount {
  id: string;
  platform: string;
  displayName: string;
  avatarUrl: string | null;
  createdAt: string;
  expiresAt: string | null;
  npub?: string; // Nostr only — public key in bech32, safe to expose
  shortLivedFallback?: boolean; // Instagram only — long-lived exchange failed (Meta bug); token expires in ~1h
  linkedinPage?: boolean; // LinkedIn only — a Company Page (absent: a personal profile, connected before Pages)
}

export interface PlanStatus {
  plan: string;
  maxAccounts: number;
  accountsUsed: number;
  planStatus: string;
  twitterPostsThisMonth: number;
  maxTwitterPostsPerMonth: number | null;
}

export const PLATFORM_META: Record<string, { label: string; brand: string }> = {
  bluesky:   { label: "Bluesky",   brand: "#0085ff" },
  threads:   { label: "Threads",   brand: "#000000" },
  linkedin:  { label: "LinkedIn",  brand: "#0077b5" },
  mastodon:  { label: "Mastodon",  brand: "#6364ff" },
  pixelfed:  { label: "Pixelfed",  brand: "#ff8c00" },
  youtube:   { label: "YouTube",   brand: "#ff0000" },
  facebook:  { label: "Facebook",  brand: "#1877f2" },
  pinterest: { label: "Pinterest", brand: "#e60023" },
  telegram:  { label: "Telegram",  brand: "#229ED9" },
  nostr:     { label: "Nostr",     brand: "#8B5CF6" },
  twitter:   { label: "X",         brand: "#000000" },
  instagram: { label: "Instagram", brand: "#e1306c" },
  discord:        { label: "Discord",               brand: "#5865F2" },
  tumblr:         { label: "Tumblr",                brand: "#35465c" },
  lemmy:          { label: "Lemmy",                 brand: "#ff6314" },
  googlebusiness: { label: "Google Business",       brand: "#4285f4" },
  tiktok:         { label: "TikTok",                brand: "#010101" },
};

export const RECONNECT_URLS: Record<string, string> = {
  threads:   `${API_BASE}/auth/threads`,
  instagram: `${API_BASE}/auth/instagram`,
  linkedin:  LINKEDIN_PAGES_AUTH_URL,
  youtube:   `${API_BASE}/auth/youtube`,
  facebook:  `${API_BASE}/auth/facebook`,
  mastodon:  `${API_BASE}/auth/mastodon`,
  pixelfed:  `${API_BASE}/auth/pixelfed`,
  pinterest: `${API_BASE}/auth/pinterest`,
  tumblr:    `${API_BASE}/auth/tumblr`,
  tiktok:    `${API_BASE}/auth/tiktok`,
};

/**
 * Where an account goes to be reconnected. A personal LinkedIn profile keeps its own flow (its token runs out after ~60 days and
 * "Connect LinkedIn" now opens Company Pages, which would not renew it).
 */
export function reconnectUrlOf(a: Pick<ConnectedAccount, "platform" | "linkedinPage">): string | undefined {
  if (a.platform === "linkedin" && !a.linkedinPage) return LINKEDIN_AUTH_URL;
  return RECONNECT_URLS[a.platform];
}

/** Whether the profile (name and photo) can be read again. A LinkedIn Page keeps what it was connected with. */
export function canRefreshProfile(a: Pick<ConnectedAccount, "platform" | "linkedinPage">): boolean {
  return a.platform === "nostr" || (PROFILE_REFRESH_PLATFORMS.has(a.platform) && !a.linkedinPage);
}

// Platforms where the token refresh cron handles silent renewal — no user action needed
export const AUTO_REFRESH_PLATFORMS = new Set(["threads", "instagram", "facebook", "youtube", "tiktok"]);

// Flip to true once TikTok app review is approved
export const TIKTOK_REVIEW_PENDING = false;


export const PROFILE_REFRESH_PLATFORMS = new Set(["bluesky", "threads", "instagram", "linkedin", "mastodon", "pixelfed", "pinterest", "facebook"]);

/** Where the token of an account stands: fine, running out within a week, or gone (posts to it fail). */
export function tokenStatus(platform: string, expiresAt: string | null, shortLived = false): "ok" | "soon" | "expired" {
  // Instagram's short-lived fallback token (the long-lived exchange failed) lasts about an hour and is not renewed by the cron
  if (shortLived) return expiresAt != null && new Date(expiresAt).getTime() < Date.now() ? "expired" : "soon";
  if (!expiresAt || AUTO_REFRESH_PLATFORMS.has(platform)) return "ok";
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return "expired";
  if (ms < 7 * 24 * 60 * 60 * 1000) return "soon";
  return "ok";
}

/** The platforms the page offers, in the order the old Accounts page showed them. */
export const PLATFORM_ORDER = [
  "bluesky", "threads", "instagram", "linkedin", "youtube", "facebook", "mastodon", "pixelfed", "pinterest", "telegram", "nostr",
  "twitter", "discord", "tumblr", "lemmy", "googlebusiness", "tiktok",
] as const;
export type PlatformId = (typeof PLATFORM_ORDER)[number];

/**
 * The platforms a person is offered to connect (Workspace Settings and onboarding). The others stay supported by the API and
 * an account already connected to one of them still shows, so it can be disconnected; add a platform here to offer it again.
 */
export const VISIBLE_PLATFORMS: readonly PlatformId[] = ["instagram", "linkedin"];

/** Platforms that take several accounts of the same kind (a profile and each Company Page), so Connect stays open once one is connected. */
const MULTI_ACCOUNT: ReadonlySet<string> = new Set(["linkedin"]);

/**
 * What the Connect account button opens: the first platform with no account yet that can be connected, else one that takes more
 * accounts of the same platform (LinkedIn: a profile and any number of Pages), else nothing.
 */
export function connectTarget(visible: readonly PlatformId[], connected: ReadonlySet<string>): PlatformId | null {
  const free = visible.find((p) => !connected.has(p) && CONNECT[p].kind !== "unavailable");
  return free ?? visible.find((p) => MULTI_ACCOUNT.has(p) && CONNECT[p].kind !== "unavailable") ?? null;
}

export type ConnectDialog = "linkedin" | "bluesky" | "telegram" | "lemmy" | "nostr" | "mastodon" | "pixelfed";

/** How a platform connects: a full-page trip through its OAuth, a dialog (a password, a token, an instance), or not yet. */
export type ConnectMethod = { kind: "oauth"; url: string } | { kind: "dialog"; dialog: ConnectDialog } | { kind: "unavailable"; reason: string };

export const CONNECT: Record<PlatformId, ConnectMethod> = {
  bluesky: { kind: "dialog", dialog: "bluesky" },
  threads: { kind: "oauth", url: THREADS_AUTH_URL },
  instagram: { kind: "oauth", url: INSTAGRAM_AUTH_URL },
  linkedin: { kind: "dialog", dialog: "linkedin" },
  youtube: { kind: "oauth", url: YOUTUBE_AUTH_URL },
  facebook: { kind: "oauth", url: FACEBOOK_AUTH_URL },
  mastodon: { kind: "dialog", dialog: "mastodon" },
  pixelfed: { kind: "dialog", dialog: "pixelfed" },
  pinterest: { kind: "oauth", url: PINTEREST_AUTH_URL },
  telegram: { kind: "dialog", dialog: "telegram" },
  nostr: { kind: "dialog", dialog: "nostr" },
  twitter: { kind: "oauth", url: TWITTER_AUTH_URL },
  discord: { kind: "oauth", url: DISCORD_AUTH_URL },
  tumblr: { kind: "oauth", url: TUMBLR_AUTH_URL },
  lemmy: { kind: "dialog", dialog: "lemmy" },
  googlebusiness: { kind: "unavailable", reason: "Cannot connect awaiting Google Business Profile API approval." },
  tiktok: { kind: "oauth", url: TIKTOK_AUTH_URL },
};

/** X/Twitter is Pro and Team only, when billing is on. */
export function allowTwitter(plan: Pick<PlanStatus, "plan"> | null): boolean {
  const billingEnabled = process.env.NEXT_PUBLIC_ENABLE_BILLING === "true";
  return !billingEnabled || !plan || plan.plan === "pro" || plan.plan === "team";
}

/** Why the connect button of a platform is off, in the words the old page used, or null when it can be used. */
export function connectBlockedReason(input: { canManage: boolean; planStatus: PlanStatus | null; accountCount: number; platform: string }): string | null {
  const method = CONNECT[input.platform as PlatformId];
  if (method?.kind === "unavailable") return method.reason;
  if (input.platform === "twitter" && !allowTwitter(input.planStatus)) return "X/Twitter posting is available on the Pro and Team plans.";
  if (!input.canManage) return "Only admins and Marketing with access to all groups can connect accounts.";
  const plan = input.planStatus;
  if (plan?.planStatus === "cancelled") return "Your subscription is cancelled. Resubscribe to connect new accounts.";
  if (plan && input.accountCount >= plan.maxAccounts) return `You've reached your ${plan.maxAccounts}-account limit. Disconnect an account or upgrade your plan.`;
  return null;
}

/** An account whose token has run out: it cannot be mirrored to, and posts to it fail until it is reconnected. */
export const needsReconnectNow = (a: Pick<ConnectedAccount, "platform" | "expiresAt" | "shortLivedFallback">): boolean => tokenStatus(a.platform, a.expiresAt, a.shortLivedFallback === true) === "expired";
