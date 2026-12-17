// LinkedIn Company Pages: posting as an organization (the Community Management API, on its OWN LinkedIn app, so its own
// LINKEDIN_ORG_* client). Which Pages the person may post to, the credentials an account of a Page keeps, and the short pick
// between the OAuth callback and the person's choice when they manage more than one Page.
import { randomBytes } from "node:crypto";
import { linkedInVersion } from "../adapters/linkedin.js";
import { decrypt, encrypt } from "./encryption.js";
import { prisma } from "./prisma.js";

/** Read the Pages the person administers, and post as them. */
export const LI_ORG_SCOPES = "rw_organization_admin w_organization_social w_organization_social_feed";
/** The org detail lookup needs rw_organization_admin, which LinkedIn grants only to this Page role. */
const ADMIN_ROLE = "ADMINISTRATOR";
/** How long a pick waits for the person's choice. */
export const PICK_TTL_MS = 10 * 60 * 1000;
/** No real person manages more Pages than this; it bounds the lookups and the pick. */
const MAX_PAGES = 50;
/** Most organization GETs in flight at once (the Development Tier allows 500 app calls / 24h, and no BATCH_GET). */
const ORG_FETCH_CONCURRENCY = 4;

export type LinkedInPagesErrorCode =
  | "linkedin_pages_scope_unauthorized"
  | "linkedin_pages_product_access"
  | "linkedin_pages_admin_role"
  | "linkedin_pages_tier_restricted"
  | "linkedin_pages_rate_limited"
  | "linkedin_pages_reconnect"
  | "linkedin_pages_failed";

/** A safe, actionable reason the Pages could not be listed. Never carries LinkedIn's raw answer or a token. */
export class LinkedInPagesError extends Error {
  constructor(readonly code: LinkedInPagesErrorCode, message: string, readonly status?: number) {
    super(message);
    this.name = "LinkedInPagesError";
  }
}

const SAFE_MESSAGES: Record<LinkedInPagesErrorCode, string> = {
  linkedin_pages_scope_unauthorized: "LinkedIn did not allow the required Company Page permissions. Reconnect the LinkedIn Page app and accept every permission it asks for. If it still fails, check that the LinkedIn app has the Community Management API product and the organization scopes.",
  linkedin_pages_product_access: "The LinkedIn Page app does not have access to the Community Management API product. Ask the person who runs Lilt to add the Community Management API product to that LinkedIn app, then try again.",
  linkedin_pages_admin_role: "You need the ADMINISTRATOR role on a LinkedIn Company Page to connect it. Ask a Page Super admin to give you the ADMINISTRATOR role, then try again.",
  linkedin_pages_tier_restricted: "LinkedIn's Community Management API Development Tier does not include this request. Ask the person who runs Lilt to request higher API access in the LinkedIn developer portal, then try again later.",
  linkedin_pages_rate_limited: "LinkedIn is limiting requests for this app (rate limit). Wait until the limit resets (midnight UTC for the Development Tier), then try again.",
  linkedin_pages_reconnect: "Your LinkedIn Page connection expired or is missing permissions. Reconnect the Company Page and try again.",
  linkedin_pages_failed: "LinkedIn did not give us your Pages. Please try again in a moment.",
};

function pagesError(code: LinkedInPagesErrorCode, status?: number): LinkedInPagesError {
  return new LinkedInPagesError(code, SAFE_MESSAGES[code], status);
}

const TIER_TEXT = /development[\s_-]*tier|\btier\b[^.]{0,60}(restrict|limit|not\s+available|unavailable|exceed|quota)|tier\s*restriction|batch[\s_-]*get/i;
const PRODUCT_TEXT = /community[\s_-]*management|\bproduct\b|not\s+approved|api\s+access|access\s+to\s+(the\s+)?api/i;
const ADMIN_TEXT = /administrator|\badmin\s+role\b|\badmin[_\s-]?only\b|visibilityreduction|company\s+page\s+role|role\b[^.]{0,40}(required|insufficient|not\s+allowed)/i;
const NOT_ENOUGH_TEXT = /not\s+enough\s+permissions/i;
const SCOPE_TEXT = /\bscope\b|not\s+enough\s+permissions|insufficient|unauthorized|permission|access\s+denied|forbidden/i;

/** Turns an HTTP failure into a safe, actionable code. The raw text is inspected here and never leaves this function. */
function classifyFailure(status: number, text: string, context: "acls" | "org"): LinkedInPagesError {
  if (status === 401) return pagesError("linkedin_pages_reconnect", status);
  if (status === 429) return pagesError("linkedin_pages_rate_limited", status);
  if (TIER_TEXT.test(text)) return pagesError("linkedin_pages_tier_restricted", status);
  if (PRODUCT_TEXT.test(text)) return pagesError("linkedin_pages_product_access", status);
  if (ADMIN_TEXT.test(text)) return pagesError("linkedin_pages_admin_role", status);
  // LinkedIn answers an organization lookup by a non-administrator with "Not enough permissions to access: ..." (a role problem, not a scope one)
  if (status === 403 && context === "org" && NOT_ENOUGH_TEXT.test(text) && !/\bscope\b/i.test(text)) return pagesError("linkedin_pages_admin_role", status);
  if (SCOPE_TEXT.test(text)) return pagesError("linkedin_pages_scope_unauthorized", status);
  if (status === 403) return pagesError(context === "org" ? "linkedin_pages_admin_role" : "linkedin_pages_scope_unauthorized", status);
  return pagesError("linkedin_pages_failed", status);
}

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

export interface OrgAclRow {
  organization?: string;
  organizationTarget?: string;
  role?: string;
  state?: string;
}

function orgIdOf(row: Pick<OrgAclRow, "organization" | "organizationTarget"> | null | undefined): string | null {
  if (!row || typeof row !== "object") return null;
  const org = typeof row.organization === "string" ? row.organization : "";
  const target = typeof row.organizationTarget === "string" ? row.organizationTarget : "";
  return /^urn:li:organization:(\d+)$/.exec(org || target)?.[1] ?? null;
}

/** The ids of the organizations the person administers, from an organizationAcls answer: approved, ADMINISTRATOR, once each, in order. */
export function postingOrgIds(elements: ReadonlyArray<OrgAclRow>): string[] {
  const ids: string[] = [];
  if (!Array.isArray(elements)) return [];
  for (const e of elements) {
    if (!e || typeof e !== "object" || e.state !== "APPROVED" || e.role !== ADMIN_ROLE) continue;
    const id = orgIdOf(e);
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

interface OrgDetail {
  localizedName?: string;
  name?: string | { localized?: string };
  logoV2?: { original?: string };
}

type OrgFetchResult =
  | { ok: true; data: OrgDetail | null }
  | { ok: false; status: number; text: string };

/** Runs `fn` over `items` with at most `limit` in flight, keeping the input order in the results. */
async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function orgNameOf(org: OrgDetail | null, id: string): string {
  const localized = org?.localizedName?.trim();
  if (localized) return localized;
  const name = org?.name;
  const nested = typeof name === "string" ? name.trim() : name?.localized?.trim();
  return nested || `LinkedIn Page ${id}`;
}

function errorFromOrgFailures(failures: ReadonlyArray<{ status: number; text: string }>): LinkedInPagesError {
  for (const status of [401, 429]) {
    if (failures.some((f) => f.status === status)) return classifyFailure(status, "", "org");
  }
  const forbidden = failures.find((f) => f.status === 403);
  if (forbidden) return classifyFailure(403, forbidden.text, "org");
  const other = failures.find((f) => f.status !== 404 && f.status !== 0);
  if (other) return classifyFailure(other.status, other.text, "org");
  return pagesError("linkedin_pages_failed");
}

/** The Pages the token's person may post to, with their names (and logos when LinkedIn gives them). */
export async function listPostingPages(token: string): Promise<LinkedInPage[]> {
  let acls: Response;
  try {
    acls = await liGet("/rest/organizationAcls?q=roleAssignee&state=APPROVED&count=100", token);
  } catch {
    throw pagesError("linkedin_pages_failed");
  }
  if (!acls.ok) throw classifyFailure(acls.status, await acls.text().catch(() => ""), "acls");

  let body: unknown;
  try {
    body = await acls.json();
  } catch {
    throw pagesError("linkedin_pages_failed");
  }
  const rawElements = (body as { elements?: unknown } | null)?.elements;
  const elements: unknown[] = Array.isArray(rawElements) ? rawElements : [];
  const approved = elements.filter(
    (e): e is OrgAclRow => Boolean(e) && typeof e === "object" && (e as OrgAclRow).state === "APPROVED" && orgIdOf(e as OrgAclRow) !== null,
  );
  if (approved.length === 0) return [];
  const ids = postingOrgIds(approved);
  if (ids.length === 0) throw pagesError("linkedin_pages_admin_role");

  // Development Tier rejects BATCH_GET: one GET /rest/organizations/{id} per Page, at most 4 at a time.
  const fetched = await mapWithConcurrency(ids, ORG_FETCH_CONCURRENCY, async (id): Promise<OrgFetchResult> => {
    try {
      const res = await liGet(`/rest/organizations/${encodeURIComponent(id)}`, token);
      if (!res.ok) return { ok: false, status: res.status, text: await res.text().catch(() => "") };
      try {
        return { ok: true, data: (await res.json()) as OrgDetail };
      } catch {
        return { ok: true, data: null };
      }
    } catch {
      return { ok: false, status: 0, text: "" };
    }
  });

  const successes: Array<{ id: string; data: OrgDetail | null }> = [];
  const failures: Array<{ status: number; text: string }> = [];
  fetched.forEach((result, i) => {
    if (result.ok) successes.push({ id: ids[i], data: result.data });
    else failures.push({ status: result.status, text: result.text });
  });
  if (successes.length === 0) throw errorFromOrgFailures(failures);

  return mapWithConcurrency(successes, ORG_FETCH_CONCURRENCY, async ({ id, data }) => ({
    id,
    urn: `urn:li:organization:${id}`,
    name: orgNameOf(data, id),
    logoUrl: await logoOf(token, data?.logoV2?.original),
  }));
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
