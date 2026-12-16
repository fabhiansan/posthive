// LinkedIn Company Pages: posting as an organization (the Community Management API, on its OWN LinkedIn app, so its own
// LINKEDIN_ORG_* client). Which Pages the person may post to, the credentials an account of a Page keeps, and the short pick
// between the OAuth callback and the person's choice when they manage more than one Page.
import { randomBytes } from "node:crypto";
import { linkedInVersion } from "../adapters/linkedin.js";
import { decrypt, encrypt } from "./encryption.js";
import { prisma } from "./prisma.js";

/** Read the Pages the person administers, and post as them. */
export const LI_ORG_SCOPES = "r_organization_admin w_organization_social";
/** The Page roles LinkedIn lets post as the Page (an analyst or a sponsored-content poster cannot). */
const POSTING_ROLES = new Set(["ADMINISTRATOR", "CONTENT_ADMINISTRATOR"]);
/** How long a pick waits for the person's choice. */
export const PICK_TTL_MS = 10 * 60 * 1000;
/** No real person manages more Pages than this; it bounds the batch lookup and the pick. */
const MAX_PAGES = 50;

export interface LinkedInPage {
  /** The numeric organization id. */
  id: string;
  urn: string;
  name: string;
  logoUrl: string | null;
}

export interface OrgTokens {
  accessToken: string;
  refreshToken: string;
  /** Seconds. */
  expiresIn: number;
  refreshExpiresIn: number;
}

/** The Page app's client, or null while it is not configured (the connect route then says so instead of failing at LinkedIn). */
export function orgAppConfig(env: NodeJS.ProcessEnv = process.env): { clientId: string; clientSecret: string; redirectUri: string } | null {
  const clientId = env.LINKEDIN_ORG_CLIENT_ID?.trim();
  const clientSecret = env.LINKEDIN_ORG_CLIENT_SECRET?.trim();
  const redirectUri = env.LINKEDIN_ORG_REDIRECT_URI?.trim();
  return clientId && clientSecret && redirectUri ? { clientId, clientSecret, redirectUri } : null;
}

/** Whether the personal-profile app (LINKEDIN_*) is configured; /health tells the web, so "Connect LinkedIn" can say so before the trip. */
export function personalAppConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.LINKEDIN_CLIENT_ID?.trim() && env.LINKEDIN_CLIENT_SECRET?.trim() && env.LINKEDIN_REDIRECT_URI?.trim());
}

/** What the web may know before it offers a LinkedIn connect: which of the two apps this server has set up (public, no secrets). */
export function linkedinHealth(env: NodeJS.ProcessEnv = process.env): { linkedinPersonal: boolean; linkedinPages: boolean } {
  return { linkedinPersonal: personalAppConfigured(env), linkedinPages: orgAppConfig(env) !== null };
}

/** The ids of the organizations the person may post for, from an organizationAcls answer: approved, a posting role, once each. */
export function postingOrgIds(elements: ReadonlyArray<{ organization?: string; role?: string; state?: string }>): string[] {
  const ids: string[] = [];
  for (const e of elements) {
    if (e.state !== "APPROVED" || !POSTING_ROLES.has(e.role ?? "")) continue;
    const id = /^urn:li:organization:(\d+)$/.exec(e.organization ?? "")?.[1];
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids.slice(0, MAX_PAGES);
}

function liGet(path: string, token: string): Promise<Response> {
  return fetch(`https://api.linkedin.com${path}`, {
    headers: { Authorization: `Bearer ${token}`, "LinkedIn-Version": linkedInVersion(), "X-Restli-Protocol-Version": "2.0.0" },
  });
}

/** The logo of a Page, best effort: the organization names a media asset, the Images API gives its address. */
async function logoOf(token: string, asset: string | undefined): Promise<string | null> {
  const id = /^urn:li:digitalmediaAsset:(.+)$/.exec(asset ?? "")?.[1];
  if (!id) return null;
  try {
    const res = await liGet(`/rest/images/${encodeURIComponent(`urn:li:image:${id}`)}`, token);
    if (!res.ok) return null;
    const data = (await res.json()) as { downloadUrl?: string };
    return typeof data.downloadUrl === "string" && data.downloadUrl.startsWith("https://") ? data.downloadUrl : null;
  } catch {
    return null;
  }
}

/** The Pages the token's person may post to, with their names (and logos when LinkedIn gives them). */
export async function listPostingPages(token: string): Promise<LinkedInPage[]> {
  const acls = await liGet("/rest/organizationAcls?q=roleAssignee&state=APPROVED&count=100", token);
  if (!acls.ok) throw new Error(`LinkedIn organizationAcls ${acls.status}: ${await acls.text()}`);
  const ids = postingOrgIds(((await acls.json()) as { elements?: [] }).elements ?? []);
  if (ids.length === 0) return [];

  const orgs = await liGet(`/rest/organizations?ids=List(${ids.join(",")})`, token);
  if (!orgs.ok) throw new Error(`LinkedIn organizations ${orgs.status}: ${await orgs.text()}`);
  const results = ((await orgs.json()) as { results?: Record<string, { localizedName?: string; logoV2?: { original?: string } }> }).results ?? {};

  return Promise.all(
    ids.map(async (id) => ({
      id,
      urn: `urn:li:organization:${id}`,
      name: results[id]?.localizedName?.trim() || `LinkedIn Page ${id}`,
      logoUrl: await logoOf(token, results[id]?.logoV2?.original),
    })),
  );
}

/** What an account of a Page keeps (encrypted): the token, and the organization it posts as. `personUrn` stays for the adapter's type. */
export function pageCredentials(tokens: OrgTokens, page: Pick<LinkedInPage, "urn">, now = Date.now()): string {
  return encrypt(JSON.stringify({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    personUrn: "",
    organizationUrn: page.urn,
    expiresAt: now + tokens.expiresIn * 1000,
    refreshExpiresAt: now + tokens.refreshExpiresIn * 1000,
  }));
}

// ── The pick ─────────────────────────────────────────────────────────────────
// Kept in OAuthState (its `data` encrypted): one row per pick, owned by the person who connected, for 10 minutes, taken once.

export interface PagePick {
  tokens: OrgTokens;
  pages: LinkedInPage[];
}

export async function savePick(userId: string, pick: PagePick): Promise<string> {
  const nonce = `li-pages-${randomBytes(24).toString("hex")}`;
  await prisma.oAuthState.create({
    data: { userId, nonce, expiresAt: new Date(Date.now() + PICK_TTL_MS), data: encrypt(JSON.stringify(pick)) },
  });
  return nonce;
}

function readRow(row: { userId: string; expiresAt: Date; data: string | null } | null, userId: string): PagePick | null {
  if (!row || row.userId !== userId || row.expiresAt.getTime() <= Date.now() || !row.data) return null;
  try {
    return JSON.parse(decrypt(row.data)) as PagePick;
  } catch {
    return null;
  }
}

/** The Pages of a pick, for the dialog. Never the token. */
export async function pagesOfPick(userId: string, nonce: string): Promise<LinkedInPage[] | null> {
  if (!nonce.startsWith("li-pages-")) return null;
  const row = await prisma.oAuthState.findUnique({ where: { nonce }, select: { userId: true, expiresAt: true, data: true } });
  return readRow(row, userId)?.pages ?? null;
}

/** Takes the pick out (once: a second request finds nothing), or null when it is not this person's, ran out, or was taken. */
export async function takePick(userId: string, nonce: string): Promise<PagePick | null> {
  if (!nonce.startsWith("li-pages-")) return null;
  const row = await prisma.oAuthState.findUnique({ where: { nonce }, select: { userId: true, expiresAt: true, data: true } });
  const pick = readRow(row, userId);
  if (!pick) return null;
  // the delete decides who got it: two requests may read the row, only one removes it
  const { count } = await prisma.oAuthState.deleteMany({ where: { nonce, userId } });
  return count === 1 ? pick : null;
}
