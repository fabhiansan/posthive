// An approved PDF goes to LinkedIn through the Documents API: init, PUT the exact bytes, wait for AVAILABLE, then one post.
// The network is replaced by a fake; every failure must stop before /rest/posts (or call it exactly once, never retried).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/prisma.js", () => ({ prisma: { account: { update: vi.fn() } } }));

beforeAll(() => {
  process.env.ENCRYPTION_KEY = "0".repeat(64);
});

import { linkedInVersion, linkedinAdapter, setLinkedInStorage } from "./linkedin.js";
import { encrypt } from "../lib/encryption.js";
import { explainPublishError, PublishError, PublishOutcomeUnknown } from "../lib/publishError.js";
import type { PublishMedia } from "./types.js";

const UPLOAD_URL = "https://www.linkedin.com/dms-uploads/abc?secret=SEKRET&x=1";
const DOC = "urn:li:document:D1";
const STATUS_PATH = `/rest/documents/${encodeURIComponent(DOC)}`;

const pdfOf = (pages: number) => Buffer.from(`%PDF-1.4\n${"<< /Type /Page >>\n".repeat(pages)}%%EOF\n`);
const accountOf = (creds: Record<string, unknown>) =>
  ({ id: "a1", platform: "linkedin", credentials: encrypt(JSON.stringify({ accessToken: "tok", refreshToken: "r", personUrn: "", expiresAt: Date.now() + 3_600_000, refreshExpiresAt: Date.now() + 3_600_000, ...creds })) }) as never;
const person = () => accountOf({ personUrn: "urn:li:person:abc_1" });
const org = () => accountOf({ organizationUrn: "urn:li:organization:42" });

type DocMedia = Extract<PublishMedia, { kind: "document" }>;
const media = (over: Partial<NonNullable<DocMedia["file"]>> = {}, slides = 3): PublishMedia => ({
  kind: "document", format: "pdf", url: "/u/deck.pdf", slides,
  file: { bytes: pdfOf(3), filename: "deck.pdf", mimeType: "application/pdf", pages: 3, ...over },
});

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown; redirect?: string };
let calls: Call[];
const path = (c: Call) => c.url.replace("https://api.linkedin.com", "");
const posts = () => calls.filter((c) => path(c) === "/rest/posts");

type Script = {
  init?: () => Response;
  put?: () => Response | Error;
  statuses?: unknown[]; // one answer per GET; the last repeats
  statusRes?: () => Response;
  post?: () => Response;
};
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const goodInit = () => json(200, { value: { uploadUrl: UPLOAD_URL, document: DOC } });

function fakeNetwork(s: Script = {}) {
  let n = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: { method: string; headers: Record<string, string>; body?: unknown; redirect?: string }) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body, redirect: init.redirect });
    if (url === UPLOAD_URL) {
      const r = s.put?.() ?? new Response("", { status: 201 });
      if (r instanceof Error) throw r;
      return r;
    }
    const p = url.replace("https://api.linkedin.com", "");
    if (p === "/rest/documents?action=initializeUpload") return s.init?.() ?? goodInit();
    if (p === STATUS_PATH) {
      if (s.statusRes) return s.statusRes();
      const list = s.statuses ?? ["AVAILABLE"];
      return json(200, { status: list[Math.min(n++, list.length - 1)] });
    }
    if (p === "/rest/posts") return s.post?.() ?? new Response("", { status: 201, headers: { "x-restli-id": "urn:li:share:77" } });
    return new Response("unexpected " + p, { status: 500 });
  }));
}

const publish = (acct: never, m: PublishMedia | undefined, extra: Record<string, unknown> = {}) =>
  linkedinAdapter.createPost(acct, { text: "Deck", mediaUrls: [], ...(m ? { media: m } : {}), ...extra });
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error("should have failed"); }, (e: unknown) => e as Error);

beforeEach(() => {
  calls = [];
  setLinkedInStorage(null as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("document post: success", () => {
  it.each([
    ["a person", person, "urn:li:person:abc_1"],
    ["a Company Page", org, "urn:li:organization:42"],
  ])("%s: init, PUT of the exact bytes, status check, then one post with the document id and title", async (_n, acct, owner) => {
    fakeNetwork({ statuses: ["WAITING_UPLOAD", "PROCESSING", "AVAILABLE"] });
    vi.useFakeTimers();
    const m = media();
    const p = publish(acct(), m, { linkedinVisibility: "CONNECTIONS" });
    await vi.advanceTimersByTimeAsync(20_000);
    const result = await p;

    expect(result.platformPostId).toBe("urn:li:share:77");
    expect(calls.map((c) => `${c.method} ${c.url.replace("https://api.linkedin.com", "")}`)).toEqual([
      "POST /rest/documents?action=initializeUpload",
      `PUT ${UPLOAD_URL}`,
      `GET ${STATUS_PATH}`, `GET ${STATUS_PATH}`, `GET ${STATUS_PATH}`,
      "POST /rest/posts",
    ]);
    const [init, put, , , , post] = calls;
    expect(init.headers).toEqual({ Authorization: "Bearer tok", "Content-Type": "application/json", "X-Restli-Protocol-Version": "2.0.0", "LinkedIn-Version": linkedInVersion() });
    expect(JSON.parse(init.body as string)).toEqual({ initializeUploadRequest: { owner } });

    expect(put.headers).toEqual({ Authorization: "Bearer tok", "Content-Type": "application/pdf" });
    expect(put.redirect).toBe("error");
    expect(put.body).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(put.body as Uint8Array).equals((m as DocMedia).file!.bytes as Buffer)).toBe(true);

    for (const c of calls.filter((c) => c.method === "GET")) {
      expect(c.headers).toMatchObject({ Authorization: "Bearer tok", "X-Restli-Protocol-Version": "2.0.0", "LinkedIn-Version": linkedInVersion() });
    }
    expect(post.headers["LinkedIn-Version"]).toBe(linkedInVersion());
    expect(JSON.parse(post.body as string)).toEqual({
      author: owner,
      lifecycleState: "PUBLISHED",
      visibility: "CONNECTIONS",
      commentary: "Deck",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { id: DOC, title: "deck.pdf" } },
    });
  });

  it("visibility defaults to PUBLIC and the post is created only after AVAILABLE", async () => {
    fakeNetwork();
    await publish(person(), media());
    expect(JSON.parse(posts()[0].body as string).visibility).toBe("PUBLIC");
    expect(calls.findIndex((c) => path(c) === "/rest/posts")).toBeGreaterThan(calls.findIndex((c) => path(c) === STATUS_PATH));
  });

  it("a post answered without a valid id is an unknown outcome (no 'unknown' id is ever saved) and is created once", async () => {
    fakeNetwork({ post: () => new Response("", { status: 201 }) });
    expect(await failure(publish(person(), media()))).toBeInstanceOf(PublishOutcomeUnknown);
    expect(posts()).toHaveLength(1);
  });

  it("never sends image fields and never uses mediaUrls for a document", async () => {
    fakeNetwork();
    await publish(person(), media(), { mediaUrls: ["/u/manual.png"] });
    expect(calls.some((c) => /\/rest\/images/.test(c.url))).toBe(false);
    expect(JSON.parse(posts()[0].body as string).content).toEqual({ media: { id: DOC, title: "deck.pdf" } });
  });
});

describe("document post: refused before any LinkedIn request", () => {
  const big = media({ bytes: new Uint8Array(100 * 1024 * 1024 + 1) });
  it.each<[string, PublishMedia, RegExp]>([
    ["no file payload", { kind: "document", format: "pdf", url: "/u/deck.pdf", slides: 3 }, /missing/],
    ["a wrong mime type", media({ mimeType: "image/png" as never }), /missing/],
    ["empty bytes", media({ bytes: new Uint8Array(0) }), /empty/],
    ["a string instead of bytes", media({ bytes: "%PDF-1.4" as never }), /empty/],
    ["more than 100 MB", big, /100 MB/],
    ["a name with a slash", media({ filename: "a/b.pdf" }), /file name/],
    ["a name with a backslash", media({ filename: "..\\x.pdf" }), /file name/],
    ["a name with no stem", media({ filename: ".pdf" }), /file name/],
    ["a name that is not .pdf", media({ filename: "deck.txt" }), /file name/],
    ["a control character in the name", media({ filename: "a\u0001.pdf" }), /file name/],
    ["a page count that is not an integer", media({ pages: 2.5 }), /pages/],
    ["zero pages", media({ pages: 0 }, 0), /pages/],
    ["pages different from the slides", media({}, 4), /pages/],
    ["more than 300 pages", media({ bytes: pdfOf(301), pages: 301 }, 301), /300 pages/],
    ["bytes that are not a PDF", media({ bytes: Buffer.from("hello") }), /could not be read/],
    ["a PDF with another page count", media({ bytes: pdfOf(2) }), /page count/],
    ["a PDF that was cut off", media({ bytes: Buffer.from("%PDF-1.4\n<< /Type /Page >>\n") }), /could not be read/],
  ])("%s", async (_n, m, message) => {
    fakeNetwork();
    const err = await failure(publish(person(), m));
    expect(err.message).toMatch(message);
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["no author", {}],
    ["a person that is not a urn", { personUrn: "abc" }],
    ["an organization with no id", { organizationUrn: "urn:li:organization:" }],
    ["another kind of urn", { personUrn: "urn:li:company:1" }],
    ["a urn with a path in it", { personUrn: "urn:li:person:../x" }],
  ])("%s: asks to reconnect LinkedIn", async (_n, creds) => {
    fakeNetwork();
    const err = await failure(publish(accountOf(creds), media()));
    expect(err.message).toMatch(/Reconnect LinkedIn/);
    expect(calls).toHaveLength(0);
  });
});

describe("document post: LinkedIn answers wrongly", () => {
  const stopsBeforePost = async (s: Script, acct = person()) => {
    fakeNetwork(s);
    const err = await failure(publish(acct, media()));
    expect(posts()).toHaveLength(0);
    return err;
  };

  it("an init failure is a PublishError with the status", async () => {
    const err = await stopsBeforePost({ init: () => new Response('{"status":403}', { status: 403 }) });
    expect(err).toBeInstanceOf(PublishError);
    expect((err as PublishError).status).toBe(403);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["invalid JSON", () => new Response("<html>", { status: 200 })],
    ["no value", () => json(200, {})],
    ["no uploadUrl", () => json(200, { value: { document: DOC } })],
    ["no document", () => json(200, { value: { uploadUrl: UPLOAD_URL } })],
    ["a document that is not a document urn", () => json(200, { value: { uploadUrl: UPLOAD_URL, document: "urn:li:image:1" } })],
  ])("an init answer with %s stops before the upload", async (_n, init) => {
    await stopsBeforePost({ init });
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["plain http", "http://www.linkedin.com/up"],
    ["another host", "https://evil.example/up"],
    ["a look-alike host", "https://notlinkedin.com/up"],
    ["a suffix trick", "https://www.linkedin.com.evil.example/up"],
    ["credentials in the address", "https://user:pw@www.linkedin.com/up"],
    ["another port", "https://www.linkedin.com:8443/up"],
    ["not an address", "not a url"],
  ])("an upload address with %s is never used and never shown", async (_n, uploadUrl) => {
    const err = await stopsBeforePost({ init: () => json(200, { value: { uploadUrl, document: DOC } }) });
    expect(calls).toHaveLength(1);
    expect(err.message).not.toContain(uploadUrl);
  });

  it("an upload refused by LinkedIn is a PublishError that never contains the upload address", async () => {
    const err = await stopsBeforePost({ put: () => new Response(`bad request for ${UPLOAD_URL}`, { status: 400 }) });
    expect(err).toBeInstanceOf(PublishError);
    expect((err as PublishError).status).toBe(400);
    expect(err.message).not.toContain(UPLOAD_URL);
    expect(err.message).not.toContain("SEKRET");
    expect(explainPublishError("linkedin", err)).toMatch(/could not use the PDF/);
  });

  it("an upload failure whose body echoes only a query fragment leaks nothing and keeps its status", async () => {
    const err = await stopsBeforePost({ put: () => new Response("secret=SEKRET", { status: 413 }) });
    expect(err).toBeInstanceOf(PublishError);
    expect((err as PublishError).status).toBe(413);
    const shown = explainPublishError("linkedin", err);
    for (const text of [err.message, (err as PublishError).body, shown]) {
      expect(text).not.toContain("SEKRET");
      expect(text).not.toContain("linkedin.com/dms");
    }
    expect(shown).toMatch(/could not use the PDF/);
  });

  it("a network error during the upload never leaks the upload address", async () => {
    const err = await stopsBeforePost({ put: () => new TypeError(`fetch failed ${UPLOAD_URL}`) });
    expect(err.message).not.toContain("SEKRET");
    expect(err.message).not.toContain("linkedin.com/dms");
    expect(err.message).toMatch(/upload/);
  });

  it("PROCESSING_FAILED is an actionable error", async () => {
    const err = await stopsBeforePost({ statuses: ["PROCESSING", "PROCESSING_FAILED"] }).catch((e) => e);
    expect(String(err.message)).toMatch(/could not process the PDF/);
  });

  it.each([
    ["an unknown status", { statuses: ["WEIRD"] }],
    ["no status", { statuses: [undefined] }],
  ])("%s is an error, not a post", async (_n, s) => {
    expect((await stopsBeforePost(s)).message).toMatch(/unexpected/);
  });

  it("a failed status check is a PublishError with the status", async () => {
    const err = await stopsBeforePost({ statusRes: () => new Response("nope", { status: 502 }) });
    expect(err).toBeInstanceOf(PublishError);
    expect((err as PublishError).status).toBe(502);
  });

  it("a document that never becomes AVAILABLE stops after two minutes with a retryable message and no post", async () => {
    fakeNetwork({ statuses: ["PROCESSING"] });
    vi.useFakeTimers();
    const p = failure(publish(person(), media()));
    await vi.advanceTimersByTimeAsync(130_000);
    const err = await p;
    expect(err.message).toMatch(/still processing the PDF/);
    expect(err.message).toMatch(/Try again/);
    expect(posts()).toHaveLength(0);
    const polls = calls.filter((c) => path(c) === STATUS_PATH).length;
    expect(polls).toBeGreaterThan(5);
    expect(polls).toBeLessThan(40);
  });

  it("a post LinkedIn answers with a 5xx is not retried, does not fall back to text only, and is an unknown outcome", async () => {
    fakeNetwork({ post: () => new Response('{"status":503}', { status: 503 }) });
    const err = await failure(publish(person(), media()));
    expect(err).toBeInstanceOf(PublishOutcomeUnknown);
    expect((err as PublishOutcomeUnknown).status).toBe(503);
    expect(posts()).toHaveLength(1);
    expect(JSON.parse(posts()[0].body as string).content).toBeDefined();
  });

  it("a network error on the post is not retried either", async () => {
    let n = 0;
    fakeNetwork();
    const inner = globalThis.fetch as unknown as (u: string, i: never) => Promise<Response>;
    vi.stubGlobal("fetch", vi.fn(async (u: string, i: never) => {
      if (u.endsWith("/rest/posts")) { n++; throw new TypeError("fetch failed"); }
      return inner(u, i);
    }));
    await failure(publish(person(), media()));
    expect(n).toBe(1);
  });
});

describe("the marker and the outcome classification, the same for every format", () => {
  const store = () => setLinkedInStorage({ getBuffer: async () => Buffer.from("img") } as never);
  const formats: [string, () => Promise<unknown>, (h: { beforePublish: () => Promise<void> }) => Promise<unknown>][] = [
    ["Path A PDF", () => publish(person(), media()), (h) => linkedinAdapter.createPost(person(), { text: "Deck", mediaUrls: [], media: media() }, h)],
    ["Path A image", () => publish(person(), { kind: "image_set", urls: ["/u/a.png"], format: "png", slides: 1 }), (h) => linkedinAdapter.createPost(person(), { text: "x", mediaUrls: [], media: { kind: "image_set", urls: ["/u/a.png"], format: "png", slides: 1 } }, h)],
    ["Path B image", () => publish(person(), undefined, { mediaUrls: ["/u/a.jpg"] }), (h) => linkedinAdapter.createPost(person(), { text: "x", mediaUrls: ["/u/a.jpg"] }, h)],
    ["Path B text", () => publish(person(), undefined), (h) => linkedinAdapter.createPost(person(), { text: "x", mediaUrls: [] }, h)],
    ["Path B video", () => publish(person(), undefined, { mediaUrls: ["/u/a.mp4"] }), (h) => linkedinAdapter.createPost(person(), { text: "x", mediaUrls: ["/u/a.mp4"] }, h)],
  ];
  const net = (post: () => Response) => {
    store();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { method: string; headers: Record<string, string>; body?: unknown }) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });
      if (url.endsWith("/rest/images?action=initializeUpload")) return json(200, { value: { uploadUrl: "https://up.example/i1", image: "urn:li:image:I1" } });
      if (url === UPLOAD_URL) return new Response("", { status: 201 });
      if (url.startsWith("https://up.example/")) return new Response("", { status: 201, headers: { etag: "e1" } });
      if (url.endsWith("/rest/videos?action=initializeUpload")) return json(200, { value: { uploadInstructions: [{ uploadUrl: "https://up.example/v1", firstByte: 0, lastByte: 2 }], video: "urn:li:video:V1", uploadToken: "ut" } });
      if (url.endsWith("/rest/videos?action=finalizeUpload")) return new Response("", { status: 200 });
      if (url.endsWith("/rest/documents?action=initializeUpload")) return goodInit();
      if (url.endsWith(STATUS_PATH)) return json(200, { status: "AVAILABLE" });
      return post();
    }));
  };

  it.each(formats)("%s: the marker is written before the post; a marker that cannot be written means no post", async (_n, _run, withHook) => {
    net(() => new Response("", { status: 201, headers: { "x-restli-id": "urn:li:share:9" } }));
    const order: string[] = [];
    const ok = withHook({ beforePublish: async () => { order.push(`marker after ${posts().length} posts`); } });
    expect(((await ok) as { platformPostId: string }).platformPostId).toBe("urn:li:share:9");
    expect(order).toEqual(["marker after 0 posts"]);

    calls = [];
    const err = await failure(withHook({ beforePublish: async () => { throw new Error("db down"); } }) as Promise<unknown>);
    expect(err.message).toBe("db down");
    expect(err).not.toBeInstanceOf(PublishOutcomeUnknown);
    expect(posts()).toHaveLength(0);
  });

  it.each(formats)("%s: network rejection, 408, 5xx and a 2xx with a missing or invalid id are unknown; a definitive 4xx fails", async (_n, run) => {
    for (const res of [() => new Response("", { status: 408 }), () => new Response("", { status: 502 }), () => new Response("", { status: 201 }), () => new Response("", { status: 201, headers: { "x-restli-id": "urn:li:comment:1" } })]) {
      net(res);
      expect(await failure(run())).toBeInstanceOf(PublishOutcomeUnknown);
    }
    net(() => { throw new TypeError("fetch failed"); });
    expect(await failure(run())).toBeInstanceOf(PublishOutcomeUnknown);
    for (const status of [400, 401, 403, 422, 429]) {
      net(() => new Response('{"message":"no"}', { status }));
      const err = await failure(run());
      expect(err).toBeInstanceOf(PublishError);
      expect(err).not.toBeInstanceOf(PublishOutcomeUnknown);
    }
  });

  it("Path B video: init, parts and finalize come first, the marker is written exactly once after them, and the post waits for the marker", async () => {
    net(() => new Response("", { status: 201, headers: { "x-restli-id": "urn:li:share:9" } }));
    const steps = () => calls.map((c) => `${c.method} ${path(c)}`);
    let seenAtMarker: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((go) => (release = go));
    const beforePublish = vi.fn(async () => {
      seenAtMarker = steps();
      await gate; // the marker write is slow: LinkedIn must not be asked yet
    });
    const run = linkedinAdapter.createPost(person(), { text: "x", mediaUrls: ["/u/a.mp4"] }, { beforePublish });
    for (let i = 0; i < 50 && beforePublish.mock.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 0));
    expect(beforePublish).toHaveBeenCalledTimes(1);
    expect(seenAtMarker).toEqual(["POST /rest/videos?action=initializeUpload", "PUT https://up.example/v1", "POST /rest/videos?action=finalizeUpload"]);
    await new Promise((r) => setTimeout(r, 10));
    expect(posts()).toHaveLength(0); // still waiting for the marker
    release();
    expect(((await run) as { platformPostId: string }).platformPostId).toBe("urn:li:share:9");
    expect(beforePublish).toHaveBeenCalledTimes(1);
    expect(posts()).toHaveLength(1);
  });

  it("a failure before the post (upload) never calls the marker and is never unknown", async () => {
    store();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("/rest/images?action=initializeUpload") ? new Response("no", { status: 500 }) : new Response("", { status: 201 }))));
    const marker = vi.fn(async () => {});
    const err = await failure(linkedinAdapter.createPost(person(), { text: "x", mediaUrls: ["/u/a.jpg"] }, { beforePublish: marker }));
    expect(err).not.toBeInstanceOf(PublishOutcomeUnknown);
    expect(marker).not.toHaveBeenCalled();
  });
});

describe("explainPublishError for a PDF", () => {
  it("a 413 from the document upload names the PDF, not pictures", () => {
    expect(explainPublishError("linkedin", new PublishError("LinkedIn document upload failed", "too big", 413))).toMatch(/PDF/);
  });
  it("other statuses keep their own wording", () => {
    expect(explainPublishError("linkedin", new PublishError("LinkedIn document upload failed", "{}", 401))).toMatch(/connection has expired/);
    expect(explainPublishError("linkedin", new PublishError("LinkedIn document init failed", "{}", 503))).toMatch(/problem on its side/);
  });
});

describe("images and video are unchanged", () => {
  const store = (files: Record<string, string> = {}) => setLinkedInStorage({ getBuffer: async (u: string) => Buffer.from(files[u] ?? "img") } as never);
  const route = (extra: (url: string, init: { method: string }) => Response | undefined = () => undefined) => {
    let i = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { method: string; headers: Record<string, string>; body?: unknown }) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });
      const x = extra(url, init);
      if (x) return x;
      if (url.endsWith("/rest/images?action=initializeUpload")) {
        const n = ++i;
        return json(200, { value: { uploadUrl: `https://up.example/i${n}`, image: `urn:li:image:I${n}` } });
      }
      if (url.endsWith("/rest/videos?action=initializeUpload")) {
        return json(200, { value: { uploadInstructions: [{ uploadUrl: "https://up.example/v1", firstByte: 0, lastByte: 2 }], video: "urn:li:video:V1", uploadToken: "ut" } });
      }
      if (url.endsWith("/rest/videos?action=finalizeUpload")) return new Response("", { status: 200 });
      if (url.startsWith("https://up.example/")) return new Response("", { status: 201, headers: { etag: "e1" } });
      return new Response("", { status: 201, headers: { "x-restli-id": "urn:li:share:5" } });
    }));
  };
  const postContent = () => JSON.parse(posts()[0].body as string).content;

  it("Path B: one image is init, PUT, then content.media", async () => {
    store(); route();
    await publish(person(), undefined, { mediaUrls: ["/u/a.jpg"] });
    expect(calls.map((c) => `${c.method} ${c.url.replace("https://api.linkedin.com", "")}`)).toEqual([
      "POST /rest/images?action=initializeUpload", "PUT https://up.example/i1", "POST /rest/posts",
    ]);
    expect(calls[1].headers).toEqual({ "Content-Type": "image/jpeg", Authorization: "Bearer tok" });
    expect(postContent()).toEqual({ media: { id: "urn:li:image:I1" } });
  });

  it("Path B: several images are never a grid: the runner sends a carousel as one document, so the adapter refuses them", async () => {
    store(); route();
    const err = await failure(publish(person(), undefined, { mediaUrls: ["/u/a.png", "/u/b.png"] }));
    expect(String((err as Error).message)).toMatch(/one document/);
    expect(posts()).toHaveLength(0);
  });

  it("Path B: a failed image upload fails closed: no text-only post, and it is a plain failure (nothing was sent)", async () => {
    store(); route((u) => (u.startsWith("https://up.example/") ? new Response("no", { status: 403 }) : undefined));
    const err = await failure(publish(person(), undefined, { mediaUrls: ["/u/a.jpg"] }));
    expect(err).toBeInstanceOf(PublishError);
    expect(err).not.toBeInstanceOf(PublishOutcomeUnknown);
    expect(posts()).toHaveLength(0);
  });

  it("Path B: a video is uploaded in parts and finalized", async () => {
    store(); route();
    await publish(person(), undefined, { mediaUrls: ["/u/a.mp4"] });
    expect(calls.map((c) => `${c.method} ${c.url.replace("https://api.linkedin.com", "")}`)).toEqual([
      "POST /rest/videos?action=initializeUpload", "PUT https://up.example/v1", "POST /rest/videos?action=finalizeUpload", "POST /rest/posts",
    ]);
    expect(postContent()).toEqual({ media: { id: "urn:li:video:V1" } });
  });

  it("Path A: an approved single image is posted", async () => {
    store(); route();
    await publish(person(), { kind: "image_set", urls: ["/u/a.png"], format: "png", slides: 1 });
    expect(postContent()).toEqual({ media: { id: "urn:li:image:I1" } });
  });

  it("Path A: an approved image whose upload fails throws and never posts text only", async () => {
    store(); route((u) => (u.startsWith("https://up.example/") ? new Response("no", { status: 500 }) : undefined));
    const err = await failure(publish(person(), { kind: "image_set", urls: ["/u/a.png"], format: "png", slides: 1 }));
    expect(err).toBeInstanceOf(PublishError);
    expect(posts()).toHaveLength(0);
  });
});
