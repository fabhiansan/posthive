// LinkedIn Company Pages: which Pages a person may post as, what LinkedIn answers is read into, and the pick that waits for the
// person's choice. The pick holds a token, so it must be readable only by the person who connected, only once, only in time.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rows: new Map<string, { userId: string; nonce: string; expiresAt: Date; data: string | null }>() }));

vi.mock("./prisma.js", () => ({
  prisma: {
    oAuthState: {
      create: vi.fn(async ({ data }: { data: { userId: string; nonce: string; expiresAt: Date; data: string } }) => {
        h.rows.set(data.nonce, { ...data });
        return data;
      }),
      findUnique: vi.fn(async ({ where }: { where: { nonce: string } }) => h.rows.get(where.nonce) ?? null),
      deleteMany: vi.fn(async ({ where }: { where: { nonce: string; userId: string } }) => {
        const row = h.rows.get(where.nonce);
        if (!row || row.userId !== where.userId) return { count: 0 };
        h.rows.delete(where.nonce);
        return { count: 1 };
      }),
    },
  },
}));

beforeAll(() => {
  process.env.ENCRYPTION_KEY = "0".repeat(64);
});

import { decrypt } from "./encryption.js";
import { LI_ORG_SCOPES, LinkedInPagesError, linkedinHealth, listPostingPages, orgAppConfig, personalAppConfigured, pageCredentials, pagesOfPick, postingOrgIds, savePick, takePick } from "./linkedinPages.js";

const tokens = { accessToken: "secret-token", refreshToken: "secret-refresh", expiresIn: 3600, refreshExpiresIn: 86400 };
const pages = [
  { id: "1", urn: "urn:li:organization:1", name: "Braga Technology", logoUrl: null },
  { id: "2", urn: "urn:li:organization:2", name: "Side Page", logoUrl: null },
];

beforeEach(() => h.rows.clear());
afterEach(() => vi.unstubAllGlobals());

describe("which Pages a person may post as", () => {
  it("requests the organization admin role plus both organization social scopes", () => {
    expect(LI_ORG_SCOPES).toBe("rw_organization_admin w_organization_social w_organization_social_feed");
  });

  it("only approved ADMINISTRATOR rows, once each, in LinkedIn's order, supporting organizationTarget", () => {
    expect(
      postingOrgIds([
        { organization: "urn:li:organization:1", role: "ADMINISTRATOR", state: "APPROVED" },
        { organization: "urn:li:organization:2", role: "CONTENT_ADMINISTRATOR", state: "APPROVED" },
        { organizationTarget: "urn:li:organization:3", role: "ADMINISTRATOR", state: "APPROVED" },
        { organization: "urn:li:organization:1", role: "ADMINISTRATOR", state: "APPROVED" },
        { organization: "urn:li:organization:4", role: "DIRECT_SPONSORED_CONTENT_POSTER", state: "APPROVED" },
        { organization: "urn:li:organization:5", role: "ADMINISTRATOR", state: "REQUESTED" },
        { organization: "urn:li:organizationBrand:6", role: "ADMINISTRATOR", state: "APPROVED" },
        { role: "ADMINISTRATOR", state: "APPROVED" },
      ]),
    ).toEqual(["1", "3"]);
  });

  it("caps the list at 50 distinct organizations", () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ organization: `urn:li:organization:${i + 1}`, role: "ADMINISTRATOR", state: "APPROVED" }));
    const ids = postingOrgIds(rows);
    expect(ids).toHaveLength(50);
    expect(ids[0]).toBe("1");
    expect(ids[49]).toBe("50");
  });

  it("uses organizationTarget when organization is empty and ignores malformed rows", () => {
    expect(
      postingOrgIds([
        null as never,
        "bad" as never,
        { organization: "", organizationTarget: "urn:li:organization:7", role: "ADMINISTRATOR", state: "APPROVED" },
        { organization: "urn:li:organization:8", role: "ADMINISTRATOR", state: "APPROVED" },
      ]),
    ).toEqual(["7", "8"]);
  });
});

const ACL_URL_PART = "/rest/organizationAcls";

/** Stubs fetch; any BATCH_GET (organizations?ids=List / ids=List) fails the test outright. */
function mockFetch(handler: (url: string) => Response | Promise<Response>) {
  const calls: string[] = [];
  const fn = vi.fn(async (url: string) => {
    calls.push(url);
    if (url.includes("ids=List")) throw new Error(`BATCH_GET must not be requested: ${url}`);
    return handler(url);
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn };
}

describe("listPostingPages", () => {
  it("reads each Page by a single GET /rest/organizations/{id}, not a batch, with names and logos", async () => {
    const c = mockFetch((url) => {
      if (url.includes(ACL_URL_PART)) {
        return Response.json({ elements: [
          { organization: "urn:li:organization:1", role: "ADMINISTRATOR", state: "APPROVED" },
          { organization: "urn:li:organization:2", role: "ADMINISTRATOR", state: "APPROVED" },
        ] });
      }
      if (url.endsWith("/rest/organizations/1")) return Response.json({ localizedName: "Braga Technology", logoV2: { original: "urn:li:digitalmediaAsset:L1" } });
      if (url.endsWith("/rest/organizations/2")) return Response.json({ name: { localized: "Side Page" } });
      if (url.includes("/rest/images/")) return Response.json({ downloadUrl: "https://media.licdn.com/logo.png" });
      throw new Error(`unexpected ${url}`);
    });
    expect(await listPostingPages("tok")).toEqual([
      { id: "1", urn: "urn:li:organization:1", name: "Braga Technology", logoUrl: "https://media.licdn.com/logo.png" },
      { id: "2", urn: "urn:li:organization:2", name: "Side Page", logoUrl: null },
    ]);
    expect(c.calls).toEqual([
      "https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&state=APPROVED&count=100",
      "https://api.linkedin.com/rest/organizations/1",
      "https://api.linkedin.com/rest/organizations/2",
      "https://api.linkedin.com/rest/images/urn%3Ali%3Aimage%3AL1",
    ]);
    expect(c.calls.some((u) => u.includes("ids=List"))).toBe(false);
  });

  it("a person who manages no Page gets an empty list, and no second call", async () => {
    const c = mockFetch(() => Response.json({ elements: [] }));
    expect(await listPostingPages("tok")).toEqual([]);
    expect(c.calls).toHaveLength(1);
  });

  it("a refusal from LinkedIn is a structured error, not an empty list, and hides LinkedIn's raw body and the token", async () => {
    mockFetch(() => new Response("no scope: secret raw body", { status: 403 }));
    const err = await listPostingPages("secret-token").catch((e: unknown) => e as LinkedInPagesError);
    expect(err).toBeInstanceOf(LinkedInPagesError);
    expect(err).toMatchObject({ code: "linkedin_pages_scope_unauthorized", status: 403 });
    expect(err.message).not.toContain("secret raw body");
    expect(err.message).not.toContain("secret-token");
  });

  it.each([
    ["expired token", 401, "{}", "linkedin_pages_reconnect"],
    ["rate limit", 429, "{}", "linkedin_pages_rate_limited"],
    ["missing product", 403, "Community Management API product access not approved", "linkedin_pages_product_access"],
    ["development tier", 403, "This endpoint is not available in the Development Tier", "linkedin_pages_tier_restricted"],
    ["batch_get tier", 403, "batch_get is not allowed for this app", "linkedin_pages_tier_restricted"],
    ["batch get tier", 403, "batch get is not allowed for this app", "linkedin_pages_tier_restricted"],
    ["unauthorized scope", 403, "Unauthorized scope", "linkedin_pages_scope_unauthorized"],
    ["server failure", 500, "oops", "linkedin_pages_failed"],
  ])("maps a %s answer on organizationAcls to an actionable code", async (_label, status, body, code) => {
    mockFetch(() => new Response(body, { status }));
    await expect(listPostingPages("tok")).rejects.toMatchObject({ name: "LinkedInPagesError", code });
  });

  it("maps the documented ADMIN_ONLY / VisibilityReduction 403 on an organization lookup to the ADMINISTRATOR role error", async () => {
    mockFetch((url) => {
      if (url.includes(ACL_URL_PART)) {
        return Response.json({ elements: [
          { organization: "urn:li:organization:123", role: "ADMINISTRATOR", state: "APPROVED" },
        ] });
      }
      if (url.endsWith("/rest/organizations/123")) {
        return new Response("Viewer don't have permission to the ADMIN_ONLY VisibilityReduction for urn:li:organization:123", { status: 403 });
      }
      throw new Error(`unexpected ${url}`);
    });
    const err = await listPostingPages("tok").catch((e: unknown) => e as LinkedInPagesError);
    expect(err).toBeInstanceOf(LinkedInPagesError);
    expect(err.code).toBe("linkedin_pages_admin_role");
  });

  it.each([
    ["plain", "Not enough permissions to access: organization(urn:li:organization:123)"],
    ["JSON", JSON.stringify({ status: 403, message: "Not enough permissions to access: GET /organizations/123" })],
  ])("maps a %s 'Not enough permissions' 403 on an organization lookup to the ADMINISTRATOR role error, not a scope error", async (_label, body) => {
    mockFetch((url) => {
      if (url.includes(ACL_URL_PART)) {
        return Response.json({ elements: [{ organization: "urn:li:organization:123", role: "ADMINISTRATOR", state: "APPROVED" }] });
      }
      if (url.endsWith("/rest/organizations/123")) return new Response(body, { status: 403 });
      throw new Error(`unexpected ${url}`);
    });
    await expect(listPostingPages("tok")).rejects.toMatchObject({ code: "linkedin_pages_admin_role", status: 403 });
  });

  it("keeps 'Not enough permissions' on organizationAcls, and a scope error on an organization lookup, as scope errors", async () => {
    mockFetch(() => new Response("Not enough permissions to access: organizationAcls", { status: 403 }));
    await expect(listPostingPages("tok")).rejects.toMatchObject({ code: "linkedin_pages_scope_unauthorized" });
    mockFetch((url) => {
      if (url.includes(ACL_URL_PART)) {
        return Response.json({ elements: [{ organization: "urn:li:organization:123", role: "ADMINISTRATOR", state: "APPROVED" }] });
      }
      return new Response("Not enough permissions: the token is missing scope rw_organization_admin", { status: 403 });
    });
    await expect(listPostingPages("tok")).rejects.toMatchObject({ code: "linkedin_pages_scope_unauthorized" });
  });

  it("treats a non-array ACL payload as no Pages and ignores malformed rows", async () => {
    const c1 = mockFetch(() => Response.json({ elements: { bogus: true } }));
    expect(await listPostingPages("tok")).toEqual([]);
    expect(c1.calls).toHaveLength(1);

    const c2 = mockFetch((url) => {
      if (url.includes(ACL_URL_PART)) {
        return Response.json({ elements: [
          null,
          "bad",
          { organization: "", organizationTarget: "urn:li:organization:1", role: "ADMINISTRATOR", state: "APPROVED" },
        ] });
      }
      if (url.endsWith("/rest/organizations/1")) return Response.json({ localizedName: "One" });
      throw new Error(`unexpected ${url}`);
    });
    expect(await listPostingPages("tok")).toEqual([
      { id: "1", urn: "urn:li:organization:1", name: "One", logoUrl: null },
    ]);
    expect(c2.calls.filter((u) => u.includes("/rest/organizations/"))).toHaveLength(1);
  });

  it("approved rows without ADMINISTRATOR fail with an actionable ADMINISTRATOR error and no organization lookups", async () => {
    const c = mockFetch(() => Response.json({ elements: [
      { organization: "urn:li:organization:1", role: "CONTENT_ADMINISTRATOR", state: "APPROVED" },
      { organization: "urn:li:organization:2", role: "DIRECT_SPONSORED_CONTENT_POSTER", state: "APPROVED" },
    ] }));
    const err = await listPostingPages("tok").catch((e: unknown) => e as LinkedInPagesError);
    expect(err).toBeInstanceOf(LinkedInPagesError);
    expect(err.code).toBe("linkedin_pages_admin_role");
    expect(err.message).toMatch(/ADMINISTRATOR/);
    expect(c.calls).toHaveLength(1);
  });

  it("mixed roles use only ADMINISTRATOR Pages", async () => {
    const c = mockFetch((url) => {
      if (url.includes(ACL_URL_PART)) {
        return Response.json({ elements: [
          { organization: "urn:li:organization:1", role: "CONTENT_ADMINISTRATOR", state: "APPROVED" },
          { organization: "urn:li:organization:2", role: "ADMINISTRATOR", state: "APPROVED" },
        ] });
      }
      if (url.endsWith("/rest/organizations/2")) return Response.json({ localizedName: "Admin Page" });
      throw new Error(`unexpected ${url}`);
    });
    expect(await listPostingPages("tok")).toEqual([
      { id: "2", urn: "urn:li:organization:2", name: "Admin Page", logoUrl: null },
    ]);
    expect(c.calls).toEqual([
      "https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&state=APPROVED&count=100",
      "https://api.linkedin.com/rest/organizations/2",
    ]);
  });

  it("dedupes duplicate ACL rows (organization and organizationTarget) and fetches each Page once", async () => {
    const c = mockFetch((url) => {
      if (url.includes(ACL_URL_PART)) {
        return Response.json({ elements: [
          { organization: "urn:li:organization:1", role: "ADMINISTRATOR", state: "APPROVED" },
          { organizationTarget: "urn:li:organization:1", role: "ADMINISTRATOR", state: "APPROVED" },
          { organization: "urn:li:organization:2", role: "ADMINISTRATOR", state: "APPROVED" },
        ] });
      }
      if (url.endsWith("/rest/organizations/1")) return Response.json({ localizedName: "One" });
      if (url.endsWith("/rest/organizations/2")) return Response.json({ localizedName: "Two" });
      throw new Error(`unexpected ${url}`);
    });
    const pages = await listPostingPages("tok");
    expect(pages.map((p) => p.id)).toEqual(["1", "2"]);
    expect(c.calls.filter((u) => u.includes("/rest/organizations/"))).toHaveLength(2);
  });

  it("returns Pages in ACL order even when a later Page answers first", async () => {
    let release1: ((r: Response) => void) | undefined;
    let release2: ((r: Response) => void) | undefined;
    mockFetch((url) => {
      if (url.includes(ACL_URL_PART)) {
        return Response.json({ elements: [
          { organization: "urn:li:organization:1", role: "ADMINISTRATOR", state: "APPROVED" },
          { organization: "urn:li:organization:2", role: "ADMINISTRATOR", state: "APPROVED" },
        ] });
      }
      if (url.endsWith("/rest/organizations/1")) return new Promise<Response>((r) => { release1 = r; });
      if (url.endsWith("/rest/organizations/2")) return new Promise<Response>((r) => { release2 = r; });
      throw new Error(`unexpected ${url}`);
    });
    const pending = listPostingPages("tok");
    while (!release1 || !release2) await new Promise((r) => setTimeout(r, 0));
    release2(Response.json({ localizedName: "Second" }));
    await new Promise((r) => setTimeout(r, 0));
    release1(Response.json({ localizedName: "First" }));
    const pages = await pending;
    expect(pages.map((p) => [p.id, p.name])).toEqual([["1", "First"], ["2", "Second"]]);
  });

  it("skips an inaccessible Page (403 or 404) and returns the others intact; a failed logo stays null", async () => {
    mockFetch((url) => {
      if (url.includes(ACL_URL_PART)) {
        return Response.json({ elements: [
          { organization: "urn:li:organization:1", role: "ADMINISTRATOR", state: "APPROVED" },
          { organization: "urn:li:organization:2", role: "ADMINISTRATOR", state: "APPROVED" },
          { organization: "urn:li:organization:3", role: "ADMINISTRATOR", state: "APPROVED" },
        ] });
      }
      if (url.endsWith("/rest/organizations/1")) return new Response("forbidden", { status: 403 });
      if (url.endsWith("/rest/organizations/2")) return new Response("not found", { status: 404 });
      if (url.endsWith("/rest/organizations/3")) return Response.json({ localizedName: "Accessible", logoV2: { original: "urn:li:digitalmediaAsset:L3" } });
      if (url.includes("/rest/images/")) return new Response("logo failed", { status: 500 });
      throw new Error(`unexpected ${url}`);
    });
    expect(await listPostingPages("tok")).toEqual([
      { id: "3", urn: "urn:li:organization:3", name: "Accessible", logoUrl: null },
    ]);
  });

  it.each([
    ["401", 401, "", "linkedin_pages_reconnect"],
    ["429", 429, "", "linkedin_pages_rate_limited"],
    ["403", 403, "", "linkedin_pages_admin_role"],
    ["403 tier", 403, "Development Tier restriction", "linkedin_pages_tier_restricted"],
    ["404", 404, "", "linkedin_pages_failed"],
  ])("when every Page lookup answers %s, throws %s instead of an empty list", async (_label, status, body, code) => {
    mockFetch((url) => {
      if (url.includes(ACL_URL_PART)) {
        return Response.json({ elements: [
          { organization: "urn:li:organization:1", role: "ADMINISTRATOR", state: "APPROVED" },
          { organization: "urn:li:organization:2", role: "ADMINISTRATOR", state: "APPROVED" },
        ] });
      }
      if (url.includes("/rest/organizations/")) return new Response(body, { status });
      throw new Error(`unexpected ${url}`);
    });
    const err = await listPostingPages("tok").catch((e: unknown) => e as LinkedInPagesError);
    expect(err).toBeInstanceOf(LinkedInPagesError);
    expect(err.code).toBe(code);
    expect(err.message.length).toBeGreaterThan(10);
    expect(err.message).not.toMatch(/[{}]/);
  });

  it("bounds organization lookups to 4 in flight and keeps ACL order", async () => {
    const ids = Array.from({ length: 8 }, (_, i) => String(i + 1));
    let inFlight = 0;
    let maxInFlight = 0;
    mockFetch(async (url) => {
      if (url.includes(ACL_URL_PART)) {
        return Response.json({ elements: ids.map((id) => ({ organization: `urn:li:organization:${id}`, role: "ADMINISTRATOR", state: "APPROVED" })) });
      }
      if (url.includes("/rest/organizations/")) {
        const id = url.split("/").pop()!;
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return Response.json({ localizedName: `Page ${id}` });
      }
      throw new Error(`unexpected ${url}`);
    });
    const pages = await listPostingPages("tok");
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(pages.map((p) => p.id)).toEqual(ids);
  });

  it("looks up at most 50 Pages even when the ACLs contain more", async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ organization: `urn:li:organization:${i + 1}`, role: "ADMINISTRATOR", state: "APPROVED" }));
    const c = mockFetch((url) => {
      if (url.includes(ACL_URL_PART)) return Response.json({ elements: many });
      if (url.includes("/rest/organizations/")) return Response.json({});
      throw new Error(`unexpected ${url}`);
    });
    const pages = await listPostingPages("tok");
    expect(pages).toHaveLength(50);
    expect(pages[49].id).toBe("50");
    expect(c.calls.filter((u) => u.includes("/rest/organizations/"))).toHaveLength(50);
  });
});

describe("the account of a Page", () => {
  it("keeps the token and the organization it posts as, encrypted", () => {
    const stored = pageCredentials(tokens, pages[0], 1_000);
    expect(stored).not.toContain("secret-token");
    expect(JSON.parse(decrypt(stored))).toEqual({
      accessToken: "secret-token", refreshToken: "secret-refresh", personUrn: "", organizationUrn: "urn:li:organization:1",
      expiresAt: 1_000 + 3_600_000, refreshExpiresAt: 1_000 + 86_400_000,
    });
  });

  it("the Page app is set up only with all three settings", () => {
    expect(orgAppConfig({ LINKEDIN_ORG_CLIENT_ID: "id", LINKEDIN_ORG_CLIENT_SECRET: "s", LINKEDIN_ORG_REDIRECT_URI: "https://x/cb" })).toEqual({ clientId: "id", clientSecret: "s", redirectUri: "https://x/cb" });
    expect(orgAppConfig({ LINKEDIN_ORG_CLIENT_ID: "id", LINKEDIN_ORG_CLIENT_SECRET: " " })).toBeNull();
  });

  it("/health tells the web which of the two apps is set up, each on its own settings", () => {
    const personal = { LINKEDIN_CLIENT_ID: "id", LINKEDIN_CLIENT_SECRET: "s", LINKEDIN_REDIRECT_URI: "https://x/cb" };
    const pages = { LINKEDIN_ORG_CLIENT_ID: "id", LINKEDIN_ORG_CLIENT_SECRET: "s", LINKEDIN_ORG_REDIRECT_URI: "https://x/org" };
    expect(linkedinHealth({})).toEqual({ linkedinPersonal: false, linkedinPages: false });
    expect(linkedinHealth(personal)).toEqual({ linkedinPersonal: true, linkedinPages: false });
    expect(linkedinHealth(pages)).toEqual({ linkedinPersonal: false, linkedinPages: true });
    expect(linkedinHealth({ ...personal, ...pages })).toEqual({ linkedinPersonal: true, linkedinPages: true });
  });

  it("the personal app is set up only with all three settings", () => {
    expect(personalAppConfigured({ LINKEDIN_CLIENT_ID: "id", LINKEDIN_CLIENT_SECRET: "s", LINKEDIN_REDIRECT_URI: "https://x/cb" })).toBe(true);
    expect(personalAppConfigured({ LINKEDIN_CLIENT_ID: "id", LINKEDIN_CLIENT_SECRET: "s" })).toBe(false);
    expect(personalAppConfigured({})).toBe(false);
  });
});

describe("the pick", () => {
  it("stores the token encrypted, and shows the Pages without it", async () => {
    const nonce = await savePick("u1", { tokens, pages });
    expect(h.rows.get(nonce)?.data).not.toContain("secret-token");
    const shown = await pagesOfPick("u1", nonce);
    expect(shown?.map((p) => p.name)).toEqual(["Braga Technology", "Side Page"]);
  });

  it("another person cannot read or take it", async () => {
    const nonce = await savePick("u1", { tokens, pages });
    expect(await pagesOfPick("intruder", nonce)).toBeNull();
    expect(await takePick("intruder", nonce)).toBeNull();
    expect(h.rows.has(nonce)).toBe(true);
  });

  it("is taken once: a second request gets nothing", async () => {
    const nonce = await savePick("u1", { tokens, pages });
    expect((await takePick("u1", nonce))?.tokens.accessToken).toBe("secret-token");
    expect(await takePick("u1", nonce)).toBeNull();
  });

  it("runs out after its time", async () => {
    const nonce = await savePick("u1", { tokens, pages });
    h.rows.get(nonce)!.expiresAt = new Date(Date.now() - 1);
    expect(await pagesOfPick("u1", nonce)).toBeNull();
    expect(await takePick("u1", nonce)).toBeNull();
  });

  it("an OAuth nonce of another flow is never read as a pick", async () => {
    h.rows.set("plain-nonce", { userId: "u1", nonce: "plain-nonce", expiresAt: new Date(Date.now() + 60_000), data: null });
    expect(await pagesOfPick("u1", "plain-nonce")).toBeNull();
    expect(await takePick("u1", "plain-nonce")).toBeNull();
  });
});
