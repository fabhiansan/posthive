// LinkedIn retires each monthly API version about a year after it ships, and a retired one answers 426 to every call.
// These tests pin the version rules and what a failed post throws, with the network replaced by a fake.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ calls: [] as Array<{ url: string; headers: Record<string, string> }> }));

vi.mock("../lib/prisma.js", () => ({ prisma: { account: { update: vi.fn() } } }));

beforeAll(() => {
  process.env.ENCRYPTION_KEY = "0".repeat(64);
});

import { DEFAULT_LI_VERSION, authorOf, linkedInVersion, linkedinAdapter, versionAgeMonths } from "./linkedin.js";
import { LI_ORG_SCOPES } from "../lib/linkedinPages.js";
import { explainPublishError, PublishOutcomeUnknown } from "../lib/publishError.js";
import { encrypt } from "../lib/encryption.js";

const account = () =>
  ({
    id: "a1",
    platform: "linkedin",
    credentials: encrypt(JSON.stringify({ accessToken: "tok", refreshToken: "r", personUrn: "urn:li:person:1", expiresAt: Date.now() + 3_600_000, refreshExpiresAt: Date.now() + 3_600_000 })),
  }) as never;

const answer = (status: number, body: string, headers: Record<string, string> = {}) => new Response(body, { status, headers });

beforeEach(() => {
  h.calls = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the API version", () => {
  it("the default is not the retired 202511", () => {
    expect(DEFAULT_LI_VERSION).not.toBe("202511");
    expect(DEFAULT_LI_VERSION).toMatch(/^\d{6}$/);
  });

  it("LINKEDIN_API_VERSION changes it; a value that is not a month is ignored, so a typo cannot stop posting", () => {
    expect(linkedInVersion("202701")).toBe("202701");
    expect(linkedInVersion(" 202701 ")).toBe("202701");
    for (const bad of ["", "2027", "202713", "202700", "v202609", "latest", undefined]) expect(linkedInVersion(bad)).toBe(DEFAULT_LI_VERSION);
  });

  it("its age in months: this is how a version that is about to be retired is noticed", () => {
    const now = new Date("2026-11-18T00:00:00Z");
    expect(versionAgeMonths("202611", now)).toBe(0);
    expect(versionAgeMonths("202511", now)).toBe(12); // the one that just stopped working
    expect(versionAgeMonths("202609", now)).toBe(2);
    expect(versionAgeMonths("nope", now)).toBeNull();
  });

  it("every call sends that version in the LinkedIn-Version header", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
      h.calls.push({ url, headers: init.headers });
      return answer(201, "", { "x-restli-id": "urn:li:share:99" });
    }));
    const result = await linkedinAdapter.createPost(account(), { text: "Hello", mediaUrls: [] });
    expect(result.platformPostId).toBe("urn:li:share:99");
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].url).toBe("https://api.linkedin.com/rest/posts");
    expect(h.calls[0].headers["LinkedIn-Version"]).toBe(linkedInVersion());
  });
});

describe("a post LinkedIn refuses", () => {
  const fail = async (status: number, body: string) => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(status, body)));
    return linkedinAdapter.createPost(account(), { text: "Hello", mediaUrls: [] }).then(
      () => { throw new Error("should have failed"); },
      (err: unknown) => err,
    );
  };

  it("the error of the report: the raw answer stays in the message for the log, and the person reads a plain sentence", async () => {
    const err = await fail(426, '{"status":426,"code":"NONEXISTENT_VERSION","message":"Requested version 20251101 is not active"}');
    expect((err as Error).message).toContain("NONEXISTENT_VERSION");
    const text = explainPublishError("linkedin", err);
    expect(text).toMatch(/^LinkedIn changed how its connection works/);
    expect(text).not.toMatch(/[{}]|426|20251101|NONEXISTENT/);
  });

  it("an expired token, a rate limit and a LinkedIn outage each read as what they are", async () => {
    expect(explainPublishError("linkedin", await fail(401, '{"status":401,"code":"REVOKED_ACCESS_TOKEN"}'))).toMatch(/^Your LinkedIn connection has expired/);
    expect(explainPublishError("linkedin", await fail(429, '{"status":429,"message":"Resource level throttle"}'))).toMatch(/^LinkedIn is limiting how fast/);
  });

  it("an outage after the post was sent is an unknown outcome, not a failure: LinkedIn may have created it", async () => {
    const err = await fail(503, "<html>Service Unavailable</html>");
    expect(err).toBeInstanceOf(PublishOutcomeUnknown);
    expect((err as PublishOutcomeUnknown).status).toBe(503);
  });
});

describe("a Company Page account", () => {
  const pageAccount = (expiresAt = Date.now() + 3_600_000) =>
    ({
      id: "a2",
      platform: "linkedin",
      credentials: encrypt(JSON.stringify({ accessToken: "page-tok", refreshToken: "page-r", personUrn: "", organizationUrn: "urn:li:organization:42", expiresAt, refreshExpiresAt: Date.now() + 3_600_000 })),
    }) as never;

  it("posts as the Page, never as a person", async () => {
    const bodies: Array<{ author?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body?: string }) => {
      bodies.push(JSON.parse(init.body ?? "{}"));
      return answer(201, "", { "x-restli-id": "urn:li:share:7" });
    }));
    await linkedinAdapter.createPost(pageAccount(), { text: "Hello from Braga", mediaUrls: [] });
    expect(bodies[0].author).toBe("urn:li:organization:42");
  });

  it("the author is the Page when there is one, else the person", () => {
    expect(authorOf({ personUrn: "urn:li:person:1", organizationUrn: "urn:li:organization:42" })).toBe("urn:li:organization:42");
    expect(authorOf({ personUrn: "urn:li:person:1" })).toBe("urn:li:person:1");
  });

  it("its token is renewed with the Page app's client, not the personal one", async () => {
    vi.stubEnv("LINKEDIN_CLIENT_ID", "personal-id");
    vi.stubEnv("LINKEDIN_CLIENT_SECRET", "personal-secret");
    vi.stubEnv("LINKEDIN_ORG_CLIENT_ID", "pages-id");
    vi.stubEnv("LINKEDIN_ORG_CLIENT_SECRET", "pages-secret");
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: URLSearchParams }) => {
      sent.push(String(init.body));
      return answer(200, JSON.stringify({ access_token: "new", expires_in: 3600 }));
    }));
    await linkedinAdapter.refreshTokenIfNeeded(pageAccount(Date.now() - 1000));
    expect(sent[0]).toContain("client_id=pages-id");
    expect(sent[0]).not.toContain("personal-id");
    vi.unstubAllEnvs();
  });

  it("comments as the Page, and the Page scopes include the comment permission", async () => {
    const sent: Array<{ url: string; method?: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      sent.push({ url, method: init?.method, body: init?.body });
      return answer(201, JSON.stringify({ id: "urn:li:comment:1" }));
    }));
    const res = await linkedinAdapter.createComment(pageAccount(), { postUrn: "urn:li:share:7" }, "Nice post");
    expect(res).toEqual({ platformCommentId: "urn:li:comment:1" });
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("POST");
    expect(sent[0].url).toBe(`https://api.linkedin.com/rest/socialActions/${encodeURIComponent("urn:li:activity:7")}/comments`);
    expect(JSON.parse(sent[0].body!)).toEqual({ actor: "urn:li:organization:42", message: { text: "Nice post" } });
    expect(LI_ORG_SCOPES.split(" ")).toEqual(expect.arrayContaining(["rw_organization_admin", "w_organization_social", "w_organization_social_feed"]));
  });
});

describe("a video that cannot be uploaded", () => {
  it("fails the post with the reason, instead of publishing the text with no video (the team makes video content)", async () => {
    const { setLinkedInStorage } = await import("./linkedin.js");
    setLinkedInStorage({ getBuffer: async () => Buffer.from("video bytes") } as never);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      h.calls.push({ url, headers: {} });
      if (url.includes("/rest/videos?action=initializeUpload")) return answer(403, '{"message":"not allowed"}');
      return answer(201, "", { "x-restli-id": "urn:li:share:1" });
    }));
    await expect(linkedinAdapter.createPost(account(), { text: "Hi", mediaUrls: ["/uploads/v.mp4"] })).rejects.toThrow(/LinkedIn video init failed/);
    expect(h.calls.some((c) => c.url.includes("/rest/posts"))).toBe(false); // nothing was posted
  });

  it("a picture that cannot be uploaded still fails too, so a post with pictures never goes out as bare text", async () => {
    const { setLinkedInStorage } = await import("./linkedin.js");
    setLinkedInStorage({ getBuffer: async () => Buffer.from("png bytes") } as never);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      h.calls.push({ url, headers: {} });
      if (url.includes("/rest/images?action=initializeUpload")) return answer(403, '{"message":"no media tier"}');
      return answer(201, "", { "x-restli-id": "urn:li:share:1" });
    }));
    await expect(linkedinAdapter.createPost(account(), { text: "Hi", mediaUrls: ["/uploads/a.png"] })).rejects.toThrow(/LinkedIn image init failed/);
    expect(h.calls.some((c) => c.url.includes("/rest/posts"))).toBe(false);
  });
});

describe("pictures that reach the adapter one by one", () => {
  it("one picture goes out as it is; several are refused, because a carousel is sent as one document and never as a grid", async () => {
    const { setLinkedInStorage } = await import("./linkedin.js");
    setLinkedInStorage({ getBuffer: async () => Buffer.from("jpg bytes") } as never);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      h.calls.push({ url, headers: {} });
      if (url.includes("/rest/images?action=initializeUpload")) return answer(200, JSON.stringify({ value: { uploadUrl: "https://www.linkedin.com/up", image: "urn:li:image:1" } }));
      if (url.includes("linkedin.com/up")) return answer(201, "");
      return answer(201, "", { "x-restli-id": "urn:li:share:1" });
    }));
    const pictures = (n: number) => Array.from({ length: n }, (_, i) => `/uploads/s${i}.jpg`);
    await expect(linkedinAdapter.createPost(account(), { text: "Hi", mediaUrls: pictures(1) })).resolves.toBeTruthy();
    h.calls = [];
    await expect(linkedinAdapter.createPost(account(), { text: "Hi", mediaUrls: pictures(2) })).rejects.toThrow(/one document/);
    expect(h.calls).toHaveLength(0); // refused before anything was uploaded or posted
  });
});

describe("a PDF (the Studio's LinkedIn carousel is one PDF with a page per slide)", () => {
  // The upload host must be a LinkedIn host (the token goes there) and the document is polled until AVAILABLE before the post (Documents API).
  it("is posted as a document: initializeUpload, the file PUT to its upload URL, the wait for AVAILABLE, then content.media with the document URN", async () => {
    const { setLinkedInStorage } = await import("./linkedin.js");
    setLinkedInStorage({ getBuffer: async () => Buffer.from("%PDF-1.4 fake") } as never);
    const sent: Array<{ url: string; method?: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
      sent.push({ url, method: init?.method, body: typeof init?.body === "string" ? init.body : undefined });
      if (url.includes("/rest/documents?action=initializeUpload")) return answer(200, JSON.stringify({ value: { uploadUrl: "https://www.linkedin.com/dms-uploads/doc", document: "urn:li:document:D1" } }));
      if (url === "https://www.linkedin.com/dms-uploads/doc") return answer(201, "");
      if (url.includes("/rest/documents/")) return answer(200, JSON.stringify({ status: "AVAILABLE" }));
      return answer(201, "", { "x-restli-id": "urn:li:share:9" });
    }));
    await linkedinAdapter.createPost(account(), { text: "Deck", mediaUrls: ["/uploads/Deck-linkedin.pdf"] });
    expect(sent.map((c) => `${c.method ?? "GET"} ${c.url.split("?")[0].replace("https://api.linkedin.com", "")}`)).toEqual([
      "POST /rest/documents",
      "PUT https://www.linkedin.com/dms-uploads/doc",
      "GET /rest/documents/urn%3Ali%3Adocument%3AD1",
      "POST /rest/posts",
    ]);
    expect(JSON.parse(sent[0].body!)).toEqual({ initializeUploadRequest: { owner: "urn:li:person:1" } });
    expect(JSON.parse(sent[3].body!).content).toEqual({ media: { id: "urn:li:document:D1", title: "Deck-linkedin.pdf" } });
  });

  it("a carousel document is titled after the post, not after its file (LinkedIn shows the title above the pages)", async () => {
    const pdf = Buffer.from("%PDF-1.4\n/Type /Page\n/Type /Page\n%%EOF\n");
    const sent: Array<{ url: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: unknown }) => {
      sent.push({ url, body: typeof init?.body === "string" ? init.body : undefined });
      if (url.includes("/rest/documents?action=initializeUpload")) return answer(200, JSON.stringify({ value: { uploadUrl: "https://www.linkedin.com/dms-uploads/doc", document: "urn:li:document:D1" } }));
      if (url === "https://www.linkedin.com/dms-uploads/doc") return answer(201, "");
      if (url.includes("/rest/documents/")) return answer(200, JSON.stringify({ status: "AVAILABLE" }));
      return answer(201, "", { "x-restli-id": "urn:li:share:9" });
    }));
    await linkedinAdapter.createPost(account(), { text: "Deck", mediaUrls: [], media: { kind: "document", format: "pdf", url: "/u/1.png", slides: 2, title: "Q4 launch", file: { bytes: pdf, filename: "carousel.pdf", mimeType: "application/pdf", pages: 2 } } });
    const post = sent.find((c) => c.url.includes("/rest/posts"))!;
    expect(JSON.parse(post.body!).content).toEqual({ media: { id: "urn:li:document:D1", title: "Q4 launch" } });
  });

  it("an upload address that is not a LinkedIn host is refused: the file and the token are not sent, and no post is made", async () => {
    const { setLinkedInStorage } = await import("./linkedin.js");
    setLinkedInStorage({ getBuffer: async () => Buffer.from("%PDF-1.4 fake") } as never);
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes("/rest/documents?action=initializeUpload")) return answer(200, JSON.stringify({ value: { uploadUrl: "https://upload.example/doc", document: "urn:li:document:D1" } }));
      return answer(201, "", { "x-restli-id": "urn:li:share:9" });
    }));
    await expect(linkedinAdapter.createPost(account(), { text: "Deck", mediaUrls: ["/uploads/d.pdf"] })).rejects.toThrow(/upload address we do not trust/);
    expect(urls).toHaveLength(1);
  });

  it("a failed document upload fails the post, and no bare-text post is made", async () => {
    const { setLinkedInStorage } = await import("./linkedin.js");
    setLinkedInStorage({ getBuffer: async () => Buffer.from("%PDF-1.4") } as never);
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      return url.includes("/rest/documents") ? answer(403, '{"message":"forbidden"}') : answer(201, "", { "x-restli-id": "urn:li:share:9" });
    }));
    await expect(linkedinAdapter.createPost(account(), { text: "Deck", mediaUrls: ["/uploads/d.pdf"] })).rejects.toThrow(/LinkedIn document init failed/);
    expect(urls.some((u) => u.includes("/rest/posts"))).toBe(false);
  });
});
