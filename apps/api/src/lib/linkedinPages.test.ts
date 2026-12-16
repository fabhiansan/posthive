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
import { linkedinHealth, listPostingPages, orgAppConfig, personalAppConfigured, pageCredentials, pagesOfPick, postingOrgIds, savePick, takePick } from "./linkedinPages.js";

const tokens = { accessToken: "secret-token", refreshToken: "secret-refresh", expiresIn: 3600, refreshExpiresIn: 86400 };
const pages = [
  { id: "1", urn: "urn:li:organization:1", name: "Braga Technology", logoUrl: null },
  { id: "2", urn: "urn:li:organization:2", name: "Side Page", logoUrl: null },
];

beforeEach(() => h.rows.clear());
afterEach(() => vi.unstubAllGlobals());

describe("which Pages a person may post as", () => {
  it("only approved admins and content admins, once each, in LinkedIn's order", () => {
    expect(
      postingOrgIds([
        { organization: "urn:li:organization:1", role: "ADMINISTRATOR", state: "APPROVED" },
        { organization: "urn:li:organization:2", role: "CONTENT_ADMINISTRATOR", state: "APPROVED" },
        { organization: "urn:li:organization:1", role: "CONTENT_ADMINISTRATOR", state: "APPROVED" },
        { organization: "urn:li:organization:3", role: "ANALYST", state: "APPROVED" },
        { organization: "urn:li:organization:4", role: "ADMINISTRATOR", state: "REQUESTED" },
        { organization: "urn:li:organizationBrand:5", role: "ADMINISTRATOR", state: "APPROVED" },
        { role: "ADMINISTRATOR", state: "APPROVED" },
      ]),
    ).toEqual(["1", "2"]);
  });
});

describe("listPostingPages", () => {
  it("reads the Pages from LinkedIn: names, and a logo only when LinkedIn gives an https address", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/rest/organizationAcls")) {
        return Response.json({ elements: [
          { organization: "urn:li:organization:1", role: "ADMINISTRATOR", state: "APPROVED" },
          { organization: "urn:li:organization:2", role: "CONTENT_ADMINISTRATOR", state: "APPROVED" },
        ] });
      }
      if (url.includes("/rest/organizations?ids=List(1,2)")) {
        return Response.json({ results: { "1": { localizedName: "Braga Technology", logoV2: { original: "urn:li:digitalmediaAsset:L1" } }, "2": {} } });
      }
      if (url.includes("/rest/images/")) return Response.json({ downloadUrl: "https://media.licdn.com/logo.png" });
      throw new Error(`unexpected ${url}`);
    }));
    expect(await listPostingPages("tok")).toEqual([
      { id: "1", urn: "urn:li:organization:1", name: "Braga Technology", logoUrl: "https://media.licdn.com/logo.png" },
      { id: "2", urn: "urn:li:organization:2", name: "LinkedIn Page 2", logoUrl: null },
    ]);
  });

  it("a person who manages no Page gets an empty list, and no second call", async () => {
    const fetchMock = vi.fn(async () => Response.json({ elements: [] }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await listPostingPages("tok")).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a refusal from LinkedIn is an error, not an empty list", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no scope", { status: 403 })));
    await expect(listPostingPages("tok")).rejects.toThrow(/403/);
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
