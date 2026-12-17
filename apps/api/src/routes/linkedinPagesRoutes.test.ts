// The LinkedIn Company Pages connect flow through the real routes: the callback decides on 0, 1 or many Pages, the pick is
// read and taken only by the person who connected, and the role and plan rules hold. The database, the auth guard and
// LinkedIn are replaced; the pick store (lib/linkedinPages.ts) is the real one, on the fake database.
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = { userId: string; nonce: string; expiresAt: Date; data?: string | null };

const h = vi.hoisted(() => {
  vi.stubEnv("ENCRYPTION_KEY", "0".repeat(64));
  vi.stubEnv("WEB_URL", "https://app.example.com");
  // auth.ts reads these when it loads
  vi.stubEnv("INSTAGRAM_APP_ID", "ig");
  vi.stubEnv("INSTAGRAM_APP_SECRET", "ig-secret");
  vi.stubEnv("LINKEDIN_CLIENT_ID", "personal-id");
  vi.stubEnv("LINKEDIN_CLIENT_SECRET", "personal-secret");
  vi.stubEnv("LINKEDIN_REDIRECT_URI", "https://app.example.com/auth/linkedin/callback");
  vi.stubEnv("LINKEDIN_ORG_CLIENT_ID", "pages-id");
  vi.stubEnv("LINKEDIN_ORG_CLIENT_SECRET", "pages-secret");
  vi.stubEnv("LINKEDIN_ORG_REDIRECT_URI", "https://app.example.com/api/auth/linkedin/org/callback");
  return {
    states: new Map<string, { userId: string; nonce: string; expiresAt: Date; data?: string | null }>(),
    accounts: [] as Array<{ id: string; platform: string; displayName: string; workspaceId?: string; credentials: string }>,
    pages: [] as Array<{ id: string; urn: string; name: string; logoUrl: string | null }>,
    pagesError: null as unknown,
    requests: [] as Array<{ url: string; method?: string; body?: string }>,
    blocked: new Set<string>(),
    planFull: false,
  };
});

vi.mock("../lib/prisma.js", () => ({
  prisma: {
    oAuthState: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        h.states.set(data.nonce, { ...data });
        return data;
      }),
      findUnique: vi.fn(async ({ where }: { where: { nonce: string } }) => h.states.get(where.nonce) ?? null),
      delete: vi.fn(async ({ where }: { where: { nonce: string } }) => h.states.delete(where.nonce)),
      deleteMany: vi.fn(async ({ where }: { where: { nonce: string; userId: string } }) => {
        const row = h.states.get(where.nonce);
        if (!row || row.userId !== where.userId) return { count: 0 };
        h.states.delete(where.nonce);
        return { count: 1 };
      }),
    },
    account: {
      findFirst: vi.fn(async ({ where }: { where: { platform: string; displayName: string } }) =>
        h.accounts.find((a) => a.platform === where.platform && a.displayName === where.displayName) ?? null),
      upsert: vi.fn(async ({ create }: { create: { platform: string; displayName: string; workspaceId?: string; credentials: string } }) => {
        const row = { id: `acc-${h.accounts.length + 1}`, ...create };
        h.accounts.push(row);
        return row;
      }),
    },
    user: { findUnique: vi.fn(async () => ({ activeWorkspaceId: "w1", workspaceMembers: [] })) },
  },
}));
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async (req: FastifyRequest & { user?: { id: string } }) => {
    req.user = { id: String(req.headers["x-user"] ?? "u1") };
  },
  getUser: (req: FastifyRequest & { user: { id: string } }) => req.user,
  getWorkspaceId: () => "w1",
  requireAccountsRole: async (userId: string) => (h.blocked.has(userId) ? { error: "Only admins and Marketing with access to all groups can connect accounts." } : null),
  setAuthCookies: () => {},
}));
vi.mock("../lib/enforcePlan.js", () => ({ enforcePlan: async () => (h.planFull ? { error: "You've reached your account limit." } : null) }));
vi.mock("../lib/avatarStore.js", () => ({ downloadAndStoreAvatar: async (url: string | null) => url }));
vi.mock("../lib/linkedinPages.js", async (original) => ({
  ...(await original<typeof import("../lib/linkedinPages.js")>()),
  listPostingPages: async () => {
    if (h.pagesError) throw h.pagesError;
    return h.pages;
  },
}));

import { authRoutes } from "./auth.js";
import { decrypt } from "../lib/encryption.js";
import { LinkedInPagesError } from "../lib/linkedinPages.js";

const BRAGA = { id: "1", urn: "urn:li:organization:1", name: "Braga Technology", logoUrl: null };
const SIDE = { id: "2", urn: "urn:li:organization:2", name: "Side Page", logoUrl: null };

let app: FastifyInstance;

beforeAll(async () => {
  // LinkedIn's token endpoint: the only network call left once the Page list is replaced
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
    const body = typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : undefined;
    h.requests.push({ url, method: init?.method, body });
    return Response.json({ access_token: "page-token", expires_in: 3600, refresh_token: "page-refresh", refresh_token_expires_in: 86400 });
  }));
  app = Fastify();
  await app.register(cookie);
  await app.register(authRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

beforeEach(() => {
  h.states.clear();
  h.accounts = [];
  h.pages = [];
  h.pagesError = null;
  h.requests = [];
  h.blocked.clear();
  h.planFull = false;
});

/** Starts the connect as `user` and comes back from LinkedIn: where the callback sends the browser. */
async function connect(user = "u1"): Promise<URL> {
  const start = await app.inject({ method: "GET", url: "/auth/linkedin/org", headers: { "x-user": user } });
  const state = new URL(start.headers.location as string).searchParams.get("state");
  const back = await app.inject({ method: "GET", url: `/auth/linkedin/org/callback?code=c&state=${state}` });
  return new URL(back.headers.location as string);
}

describe("GET /auth/linkedin (the personal profile)", () => {
  it("says it is not set up instead of sending the person to LinkedIn with an empty client", async () => {
    vi.stubEnv("LINKEDIN_CLIENT_ID", "");
    try {
      const res = await app.inject({ method: "GET", url: "/auth/linkedin", headers: { "x-user": "u1" } });
      expect(res.statusCode).toBe(302);
      expect(new URL(res.headers.location as string).searchParams.get("error")).toBe("linkedin_not_configured");
    } finally {
      vi.stubEnv("LINKEDIN_CLIENT_ID", "personal-id");
    }
  });

  it("from onboarding the answer lands back in onboarding", async () => {
    const res = await app.inject({ method: "GET", url: "/auth/linkedin?from=onboarding", headers: { "x-user": "u1" } });
    const to = new URL(res.headers.location as string);
    const state = JSON.parse(Buffer.from(to.searchParams.get("state") ?? "", "base64url").toString()) as { from?: string };
    expect(state.from).toBe("onboarding");
  });

  it("asks LinkedIn for the personal scopes only, with the personal app's client", async () => {
    const res = await app.inject({ method: "GET", url: "/auth/linkedin", headers: { "x-user": "u1" } });
    const to = new URL(res.headers.location as string);
    expect(to.origin + to.pathname).toBe("https://www.linkedin.com/oauth/v2/authorization");
    expect(to.searchParams.get("client_id")).toBe("personal-id");
    expect(to.searchParams.get("redirect_uri")).toBe("https://app.example.com/auth/linkedin/callback");
    expect(to.searchParams.get("scope")).toBe("openid profile email w_member_social");
  });
});

describe("GET /auth/linkedin/org", () => {
  it("sends the person to LinkedIn with the Page app and the organization scopes", async () => {
    const res = await app.inject({ method: "GET", url: "/auth/linkedin/org", headers: { "x-user": "u1" } });
    const to = new URL(res.headers.location as string);
    expect(to.origin + to.pathname).toBe("https://www.linkedin.com/oauth/v2/authorization");
    expect(to.searchParams.get("client_id")).toBe("pages-id");
    expect(to.searchParams.get("redirect_uri")).toBe("https://app.example.com/api/auth/linkedin/org/callback");
    expect(to.searchParams.get("scope")).toBe("rw_organization_admin w_organization_social w_organization_social_feed");
    expect((to.searchParams.get("scope") ?? "").split(" ")).toEqual(
      expect.arrayContaining(["rw_organization_admin", "w_organization_social", "w_organization_social_feed"]),
    );
  });
});

describe("missing Page app configuration", () => {
  async function withOrgUnset<T>(fn: () => Promise<T>): Promise<T> {
    vi.stubEnv("LINKEDIN_ORG_CLIENT_ID", "");
    vi.stubEnv("LINKEDIN_ORG_CLIENT_SECRET", "");
    vi.stubEnv("LINKEDIN_ORG_REDIRECT_URI", "");
    try {
      return await fn();
    } finally {
      vi.stubEnv("LINKEDIN_ORG_CLIENT_ID", "pages-id");
      vi.stubEnv("LINKEDIN_ORG_CLIENT_SECRET", "pages-secret");
      vi.stubEnv("LINKEDIN_ORG_REDIRECT_URI", "https://app.example.com/api/auth/linkedin/org/callback");
    }
  }

  it("connect fails with linkedin_pages_not_configured without calling LinkedIn or using the personal app", async () => {
    await withOrgUnset(async () => {
      const res = await app.inject({ method: "GET", url: "/auth/linkedin/org", headers: { "x-user": "u1" } });
      expect(res.statusCode).toBe(302);
      expect(new URL(res.headers.location as string).searchParams.get("error")).toBe("linkedin_pages_not_configured");
      expect(h.requests).toHaveLength(0);
    });
  });

  it("callback fails with linkedin_pages_not_configured without calling LinkedIn or falling back to the personal app", async () => {
    await withOrgUnset(async () => {
      const res = await app.inject({ method: "GET", url: "/auth/linkedin/org/callback?code=c&state=x", headers: { "x-user": "u1" } });
      expect(res.statusCode).toBe(302);
      expect(new URL(res.headers.location as string).searchParams.get("error")).toBe("linkedin_pages_not_configured");
      expect(h.requests).toHaveLength(0);
    });
  });
});

describe("the callback", () => {
  it("no Page: says the person is not an admin of one, and saves nothing", async () => {
    const back = await connect();
    expect(back.searchParams.get("error")).toBe("no_linkedin_pages");
    expect(h.accounts).toHaveLength(0);
  });

  it("one Page: connected at once, as a LinkedIn account that posts as the Page", async () => {
    h.pages = [BRAGA];
    const back = await connect();
    expect(back.searchParams.get("connected")).toBe("linkedin");
    expect(h.accounts).toHaveLength(1);
    expect(h.accounts[0]).toMatchObject({ platform: "linkedin", displayName: "Braga Technology", workspaceId: "w1" });
    expect(JSON.parse(decrypt(h.accounts[0].credentials))).toMatchObject({ organizationUrn: "urn:li:organization:1", accessToken: "page-token" });
  });

  it("several Pages: nothing saved yet, the person is sent to choose", async () => {
    h.pages = [BRAGA, SIDE];
    const back = await connect();
    expect(back.searchParams.get("linkedin_pick")).toMatch(/^li-pages-/);
    expect(h.accounts).toHaveLength(0);
  });

  it("a role that cannot connect is refused before anything is saved, even with one Page", async () => {
    h.pages = [BRAGA];
    h.blocked.add("u1");
    const back = await connect();
    expect(back.searchParams.get("error")).toMatch(/Only admins/);
    expect(h.accounts).toHaveLength(0);
  });

  it("a state that was not issued to this person is refused", async () => {
    const forged = Buffer.from(JSON.stringify({ userId: "u1", nonce: "made-up" })).toString("base64url");
    const back = await app.inject({ method: "GET", url: `/auth/linkedin/org/callback?code=c&state=${forged}` });
    expect(new URL(back.headers.location as string).searchParams.get("error")).toBe("invalid_or_expired_state");
  });

  it("exchanges the code using the Page app's client, secret and redirect", async () => {
    h.pages = [BRAGA];
    await connect();
    const tokenReq = h.requests.find((r) => r.url === "https://www.linkedin.com/oauth/v2/accessToken");
    expect(tokenReq).toBeTruthy();
    const body = new URLSearchParams(tokenReq!.body ?? "");
    expect(body.get("code")).toBe("c");
    expect(body.get("client_id")).toBe("pages-id");
    expect(body.get("client_secret")).toBe("pages-secret");
    expect(body.get("redirect_uri")).toBe("https://app.example.com/api/auth/linkedin/org/callback");
  });

  it("maps a structured Pages error to its own code, not a generic failure or raw message", async () => {
    const codes = [
      "linkedin_pages_scope_unauthorized",
      "linkedin_pages_product_access",
      "linkedin_pages_admin_role",
      "linkedin_pages_tier_restricted",
      "linkedin_pages_rate_limited",
      "linkedin_pages_reconnect",
    ] as const;
    for (const code of codes) {
      h.pagesError = new LinkedInPagesError(code, "raw internal detail that must not leak");
      const back = await connect();
      const error = back.searchParams.get("error");
      expect(error).toBe(code);
      expect(error).not.toContain("raw internal detail");
    }
    expect(h.accounts).toHaveLength(0);
  });

  it("maps LinkedIn's scope authorization errors to the friendly scope code, not raw OAuth text", async () => {
    for (const query of [
      "error=unauthorized_scope_error&error_description=Secret+LinkedIn+scope+text",
      "error=invalid_scope",
      "error=access_denied&error_description=The+requested+scope+is+not+authorized",
    ]) {
      const res = await app.inject({ method: "GET", url: `/auth/linkedin/org/callback?${query}` });
      const url = new URL(res.headers.location as string);
      expect(url.searchParams.get("error")).toBe("linkedin_pages_scope_unauthorized");
      expect(url.searchParams.get("error")).not.toContain("Secret");
    }
  });

  it("keeps existing handling for other OAuth errors, descriptions and missing code/state", async () => {
    const denied = await app.inject({ method: "GET", url: "/auth/linkedin/org/callback?error=access_denied" });
    expect(new URL(denied.headers.location as string).searchParams.get("error")).toBe("access_denied");
    const described = await app.inject({ method: "GET", url: "/auth/linkedin/org/callback?error=access_denied&error_description=The+user+denied+your+request" });
    expect(new URL(described.headers.location as string).searchParams.get("error")).toBe("The user denied your request");
    const missing = await app.inject({ method: "GET", url: "/auth/linkedin/org/callback" });
    expect(new URL(missing.headers.location as string).searchParams.get("error")).toBe("missing_code_or_state");
  });
});

describe("choosing among several Pages", () => {
  async function pickFor(user = "u1"): Promise<string> {
    h.pages = [BRAGA, SIDE];
    return (await connect(user)).searchParams.get("linkedin_pick") as string;
  }

  it("the dialog gets the names, never the token", async () => {
    const pick = await pickFor();
    const res = await app.inject({ method: "GET", url: `/auth/linkedin/org/pages?pick=${pick}`, headers: { "x-user": "u1" } });
    expect(res.json()).toEqual({ pages: [{ id: "1", name: "Braga Technology", logoUrl: null }, { id: "2", name: "Side Page", logoUrl: null }] });
    expect(res.body).not.toContain("page-token");
  });

  it("connects only the chosen Page, and the pick is gone afterwards", async () => {
    const pick = await pickFor();
    const res = await app.inject({ method: "POST", url: "/auth/linkedin/org/pages", headers: { "x-user": "u1" }, payload: { pick, pageIds: ["2"] } });
    expect(res.json()).toEqual({ connected: 1 });
    expect(h.accounts.map((a) => a.displayName)).toEqual(["Side Page"]);
    const again = await app.inject({ method: "POST", url: "/auth/linkedin/org/pages", headers: { "x-user": "u1" }, payload: { pick, pageIds: ["1"] } });
    expect(again.statusCode).toBe(404);
  });

  it("another person can neither see nor use the pick", async () => {
    const pick = await pickFor("u1");
    expect((await app.inject({ method: "GET", url: `/auth/linkedin/org/pages?pick=${pick}`, headers: { "x-user": "u2" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/auth/linkedin/org/pages", headers: { "x-user": "u2" }, payload: { pick, pageIds: ["1"] } })).statusCode).toBe(404);
    expect(h.accounts).toHaveLength(0);
  });

  it("a role that cannot connect gets 403, and the pick is not used up", async () => {
    const pick = await pickFor();
    h.blocked.add("u1");
    const res = await app.inject({ method: "POST", url: "/auth/linkedin/org/pages", headers: { "x-user": "u1" }, payload: { pick, pageIds: ["1"] } });
    expect(res.statusCode).toBe(403);
    expect(h.states.has(pick)).toBe(true);
  });

  it("a Page that was not offered cannot be slipped in", async () => {
    const pick = await pickFor();
    const res = await app.inject({ method: "POST", url: "/auth/linkedin/org/pages", headers: { "x-user": "u1" }, payload: { pick, pageIds: ["999"] } });
    expect(res.statusCode).toBe(400);
    expect(h.accounts).toHaveLength(0);
  });

  it("a full plan stops the connect with its reason", async () => {
    const pick = await pickFor();
    h.planFull = true;
    const res = await app.inject({ method: "POST", url: "/auth/linkedin/org/pages", headers: { "x-user": "u1" }, payload: { pick, pageIds: ["1"] } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatch(/account limit/);
    expect(h.accounts).toHaveLength(0);
  });
});
