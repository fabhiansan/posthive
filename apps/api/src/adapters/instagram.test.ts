// Instagram publishing against a fake Meta and a fake storage (Path A approved pictures + Path B plain posts, Reels, JPEG copies): the request shapes (image child, carousel parent, publish), the public
// address of a stored file, an approved PNG becoming a deterministic JPEG before Meta is asked anything, and Meta's errors without
// any URL or token. No network, no real storage but one local-disk test.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import staticFiles from "@fastify/static";
import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/prisma.js", () => ({ prisma: { account: { update: vi.fn() } } }));

beforeAll(() => {
  process.env.ENCRYPTION_KEY = "0".repeat(64);
});

import { InstagramApiError, instagramAdapter, publicMediaUrl, setInstagramStorage } from "./instagram.js";
import { encrypt } from "../lib/encryption.js";
import { explainPublishError } from "../lib/publishError.js";
import { LocalDiskStorage, type StorageAdapter } from "../lib/storage.js";
import { publicUploadsStatic } from "../lib/canvasAssets.js";
import type { PublishMedia } from "./types.js";

const TOKEN = "TOKEN-SECRET-123456";
const account = () => ({ id: "a1", platform: "instagram", credentials: encrypt(JSON.stringify({ accessToken: TOKEN, userId: "IG1" })) }) as never;

// â”€â”€ fake storage â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
type Files = Map<string, Buffer>;
function fakeStorage(files: Files = new Map()) {
  const log = { reads: [] as string[], uploads: [] as string[], deletes: [] as string[] };
  let n = 0;
  const s = {
    files,
    log,
    failRead: false,
    failUpload: false,
    failList: false,
    async getBuffer(url: string) {
      log.reads.push(url);
      const b = files.get(url);
      if (s.failRead || !b) throw new Error(`no such file ${url}`);
      return b;
    },
    async upload(buffer: Buffer, _mime: string, folder?: string) {
      if (s.failUpload) throw new Error("disk full");
      const url = `/uploads/${folder}/${++n}.jpg`;
      files.set(url, buffer);
      log.uploads.push(url);
      return url;
    },
    async listFolder(folder: string) {
      if (s.failList) throw new Error("list failed");
      return [...files.keys()].filter((u) => u.startsWith(`/uploads/${folder}/`));
    },
    async delete(url: string) {
      log.deletes.push(url);
    },
    ownsUrl: (u: string) => u.startsWith("/uploads/"),
  };
  return s;
}

const png = (width: number, height: number, alpha = 0.5) => sharp({ create: { width, height, channels: 4, background: { r: 200, g: 30, b: 30, alpha } } }).png().toBuffer();
const jpeg = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: { r: 30, g: 30, b: 200 } } }).jpeg().toBuffer();
const approved = (...urls: string[]): PublishMedia => ({ kind: "image_set", urls, format: "png", slides: urls.length });

// â”€â”€ fake Meta â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
type Req = { url: URL; method: string; path: string; params: Record<string, string>; init?: RequestInit };
let calls: Req[];
let respond: ((r: Req, mediaIndex: number) => Response | undefined) | null;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const mediaCalls = () => calls.filter((c) => c.path.endsWith("/IG1/media") && c.method === "POST");
const publishCalls = () => calls.filter((c) => c.path.endsWith("/media_publish"));
const paramsOf = (c: Req) => {
  const { access_token, ...rest } = c.params;
  expect(access_token).toBe(TOKEN); // the query-string token is how this adapter has always called Meta
  return rest;
};

function fakeMeta() {
  let created = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const req: Req = { url, method: init?.method ?? "GET", path: url.pathname.replace("/v21.0", ""), params: Object.fromEntries(url.searchParams), init };
    calls.push(req);
    const isMedia = req.path.endsWith("/IG1/media") && req.method === "POST";
    const index = isMedia ? mediaCalls().length - 1 : -1;
    const custom = respond?.(req, index);
    if (custom) return custom;
    if (isMedia) return json(200, { id: `container-${++created}` });
    if (req.path.endsWith("/media_publish")) return json(200, { id: "post-1" });
    return json(200, { status_code: "FINISHED" });
  }));
}

let savedBase: string | undefined;
beforeEach(() => {
  calls = [];
  respond = null;
  savedBase = process.env.PUBLIC_API_URL;
  process.env.PUBLIC_API_URL = "https://pub.example/auth"; // a base WITH a path, as the real one has
  fakeMeta();
});
afterEach(() => {
  if (savedBase === undefined) delete process.env.PUBLIC_API_URL;
  else process.env.PUBLIC_API_URL = savedBase;
  vi.unstubAllGlobals();
});

const failure = (p: Promise<unknown>) => p.then(() => { throw new Error("should have failed"); }, (e: unknown) => e as Error);
const create = (post: Record<string, unknown>) => instagramAdapter.createPost(account(), { text: "Caption", mediaUrls: [], ...post } as never);

// â”€â”€ 1. request shapes â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
describe("a carousel of approved pictures", () => {
  it("child: image_url + is_carousel_item only (no media_type); parent: CAROUSEL with the children in order and the caption; then media_publish", async () => {
    const storage = fakeStorage(new Map([["/uploads/a.png", await png(1200, 675)], ["/uploads/b.png", await png(1000, 800)]]));
    setInstagramStorage(storage as never);
    const result = await create({ media: approved("/uploads/a.png", "/uploads/b.png") });

    const media = mediaCalls();
    expect(media).toHaveLength(3);
    const [c1, c2, parent] = media.map(paramsOf);
    expect(c1).toEqual({ image_url: expect.stringMatching(/^https:\/\/pub\.example\/auth\/uploads\/instagram-derived\/[0-9a-f]{64}\/\d+\.jpg$/), is_carousel_item: "true" });
    expect(c2).toEqual({ image_url: expect.stringMatching(/\.jpg$/), is_carousel_item: "true" });
    expect(c1).not.toHaveProperty("media_type");
    expect(c2).not.toHaveProperty("media_type");
    expect(parent).toEqual({ media_type: "CAROUSEL", children: "container-1,container-2", caption: "Caption" });
    expect(publishCalls().map(paramsOf)).toEqual([{ creation_id: "container-3" }]);
    expect(result).toEqual({ platformPostId: "post-1", replyContext: { postId: "post-1", userId: "IG1" } });
    // every request is a POST with no body (the parameters are in the query), to the configured API version
    for (const c of [...media, ...publishCalls()]) {
      expect(c.method).toBe("POST");
      expect(c.init?.body).toBeUndefined();
      expect(c.url.origin + c.url.pathname.split("/").slice(0, 2).join("/")).toBe("https://graph.instagram.com/v21.0");
    }
    // children are created before the parent, the parent before publish
    const order = calls.filter((c) => c.method === "POST").map((c) => (c.path.endsWith("media_publish") ? "publish" : "media"));
    expect(order).toEqual(["media", "media", "media", "publish"]);
  });

  it("the order of the approved pictures is the order of the children (PNG, JPEG, PNG)", async () => {
    const files: Files = new Map([["/uploads/1.png", await png(1200, 650)], ["/uploads/2.jpg", await jpeg(1100, 1000)], ["/uploads/3.png", await png(1000, 1000)]]);
    const storage = fakeStorage(files);
    setInstagramStorage(storage as never);
    respond = (r, i) => (i >= 0 && i < 3 ? json(200, { id: `child-${i + 1}` }) : undefined);
    await create({ media: approved("/uploads/1.png", "/uploads/2.jpg", "/uploads/3.png") });

    const kids = mediaCalls().slice(0, 3).map((c) => c.params.image_url!);
    expect(kids[1]).toBe("https://pub.example/auth/uploads/2.jpg"); // the JPEG is used as it is
    const dims = async (publicUrl: string) => {
      const m = await sharp(storage.files.get(new URL(publicUrl).pathname.replace(/^\/auth/, ""))!).metadata();
      return `${m.width}x${m.height}`;
    };
    expect(await dims(kids[0]!)).toBe("1200x650");
    expect(await dims(kids[2]!)).toBe("1000x1000");
    expect(paramsOf(mediaCalls()[3]!).children).toBe("child-1,child-2,child-3");
    expect(storage.log.uploads).toHaveLength(2); // the JPEG was not converted or stored again
  });

  it("an approved single image is one image post with no carousel flag", async () => {
    setInstagramStorage(fakeStorage(new Map([["/uploads/a.jpg", await jpeg(1080, 1080)]])) as never);
    await create({ media: approved("/uploads/a.jpg"), altTexts: ["Alt"] });
    expect(mediaCalls().map(paramsOf)).toEqual([{ image_url: "https://pub.example/auth/uploads/a.jpg", caption: "Caption", accessibility_caption: "Alt" }]);
  });
});

// â”€â”€ 2. PNG -> JPEG â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
describe("an approved PNG becomes a derived JPEG, never a change to the approved file", () => {
  it("same size, no alpha, a real JPEG; the approved file and its storage entry are untouched; only a new .jpg is written", async () => {
    const source = await png(1200, 675, 0.5);
    const files: Files = new Map([["/uploads/a.png", source], ["/uploads/b.png", await png(1000, 800)]]);
    const storage = fakeStorage(files);
    setInstagramStorage(storage as never);
    await create({ media: approved("/uploads/a.png", "/uploads/b.png") });

    expect(files.get("/uploads/a.png")!.equals(source)).toBe(true);
    expect(storage.log.deletes).toEqual([]);
    expect(storage.log.uploads).toHaveLength(2);
    expect(storage.log.uploads.every((u) => /^\/uploads\/instagram-derived\/[0-9a-f]{64}\/\d+\.jpg$/.test(u))).toBe(true);
    const derived = files.get(storage.log.uploads[0]!)!;
    const meta = await sharp(derived).metadata();
    expect(meta).toMatchObject({ format: "jpeg", width: 1200, height: 675, hasAlpha: false });
    expect(derived.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))).toBe(true);
    // transparent red over white is lighter than the red itself: it was flattened on white, not on black
    const { data } = await sharp(derived).raw().toBuffer({ resolveWithObject: true });
    expect(data[1]!).toBeGreaterThan(100);
  });

  it("is deterministic and idempotent: the same bytes give the same folder and the same JPEG, and a retry reuses the stored file", async () => {
    const source = await png(1200, 675);
    const run = async () => {
      const storage = fakeStorage(new Map([["/uploads/a.png", source]]));
      setInstagramStorage(storage as never);
      calls = [];
      await create({ media: approved("/uploads/a.png") });
      return { storage, url: mediaCalls()[0]!.params.image_url! };
    };
    const first = await run();
    const second = await run(); // a different, empty storage: the key and the bytes are still the same
    expect(second.url).toBe(first.url);
    expect(second.storage.files.get(second.storage.log.uploads[0]!)!.equals(first.storage.files.get(first.storage.log.uploads[0]!)!)).toBe(true);

    // a retry on the same storage finds the file and writes nothing
    calls = [];
    setInstagramStorage(first.storage as never);
    await create({ media: approved("/uploads/a.png") });
    expect(first.storage.log.uploads).toHaveLength(1);
    expect(mediaCalls()[0]!.params.image_url).toBe(first.url);
  });

  it("a different picture gets a different folder", async () => {
    const storage = fakeStorage(new Map([["/uploads/a.png", await png(1200, 675)], ["/uploads/b.png", await png(1200, 676)]]));
    setInstagramStorage(storage as never);
    await create({ media: approved("/uploads/a.png", "/uploads/b.png") });
    const [x, y] = storage.log.uploads;
    expect(x!.split("/")[3]).not.toBe(y!.split("/")[3]);
  });

  it("a derived .jpg on local disk is served publicly as image/jpeg", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ig-derived-"));
    const app = Fastify();
    try {
      const local = new LocalDiskStorage(dir);
      setInstagramStorage(local);
      const original = await local.upload(await png(1200, 675), "image/png");
      await create({ media: approved(original) });
      const served = new URL(mediaCalls()[0]!.params.image_url!).pathname.replace(/^\/auth/, ""); // the test base path; the proxy strips it before the API
      expect(served).toMatch(/^\/uploads\/instagram-derived\/[0-9a-f]{64}\/[0-9a-f-]{36}\.jpg$/);
      await app.register(staticFiles, publicUploadsStatic(dir));
      const res = await app.inject({ method: "GET", url: served });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toMatch(/^image\/jpeg/);
      expect((await sharp(res.rawPayload).metadata()).format).toBe("jpeg");
    } finally {
      await app.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

// â”€â”€ 3. nothing goes to Meta when an approved picture is unusable â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
describe("an unusable approved picture fails before any Meta request", () => {
  const cases: [string, () => Promise<{ storage: ReturnType<typeof fakeStorage> | null }>, RegExp][] = [
    ["corrupt bytes", async () => ({ storage: fakeStorage(new Map([["/uploads/a.png", Buffer.from("not an image at all")]])) }), /not a readable image/],
    ["a WebP", async () => ({ storage: fakeStorage(new Map([["/uploads/a.png", await sharp({ create: { width: 800, height: 600, channels: 3, background: "#fff" } }).webp().toBuffer()]])) }), /only JPEG or PNG/],
    ["a GIF", async () => ({ storage: fakeStorage(new Map([["/uploads/a.png", await sharp({ create: { width: 800, height: 600, channels: 3, background: "#fff" } }).gif().toBuffer()]])) }), /only JPEG or PNG/],
    ["a file missing from storage", async () => ({ storage: fakeStorage() }), /could not be read from storage/],
    ["storage that cannot read", async () => { const s = fakeStorage(new Map([["/uploads/a.png", await png(1200, 675)]])); s.failRead = true; return { storage: s }; }, /could not be read from storage/],
    ["no storage on the server", async () => ({ storage: null }), /storage is not set up/],
    ["a picture too wide for Instagram", async () => ({ storage: fakeStorage(new Map([["/uploads/a.png", await png(3000, 500)]])) }), /between 4:5 and 1.91:1/],
    ["a picture too tall for Instagram", async () => ({ storage: fakeStorage(new Map([["/uploads/a.png", await png(500, 1000)]])) }), /between 4:5 and 1.91:1/],
    ["a converted file that cannot be stored", async () => { const s = fakeStorage(new Map([["/uploads/a.png", await png(1200, 675)]])); s.failUpload = true; return { storage: s }; }, /could not be stored/],
    ["storage that cannot list the folder", async () => { const s = fakeStorage(new Map([["/uploads/a.png", await png(1200, 675)]])); s.failList = true; return { storage: s }; }, /could not be stored/],
  ];

  it.each(cases)("%s", async (_n, arrange, message) => {
    const { storage } = await arrange();
    setInstagramStorage(storage as never);
    const err = await failure(create({ media: approved("/uploads/a.png", "/uploads/a.png"), mediaUrls: ["/uploads/manual.jpg"] }));
    expect(err.message).toMatch(message);
    expect(err.message).not.toMatch(/uploads|pub\.example|TOKEN/);
    expect(calls).toEqual([]); // no child, no parent, no publish: no request at all
    expect(explainPublishError("instagram", err)).toBe(err.message); // a person reads it as it is
  });

  it("a bad second picture stops the whole post: the first is not sent either", async () => {
    setInstagramStorage(fakeStorage(new Map([["/uploads/a.png", await png(1200, 675)], ["/uploads/b.png", Buffer.from("junk")]])) as never);
    await failure(create({ media: approved("/uploads/a.png", "/uploads/b.png") }));
    expect(calls).toEqual([]);
  });

  it("the picture's own bytes decide, not the name: a JPEG named .png is used as a JPEG, a PNG named .jpg is converted", async () => {
    const storage = fakeStorage(new Map([["/uploads/is-jpeg.png", await jpeg(1200, 675)], ["/uploads/is-png.jpg", await png(1200, 675)]]));
    setInstagramStorage(storage as never);
    await create({ media: approved("/uploads/is-jpeg.png", "/uploads/is-png.jpg") });
    const [a, b] = mediaCalls().map((c) => c.params.image_url);
    expect(a).toBe("https://pub.example/auth/uploads/is-jpeg.png");
    expect(b).toMatch(/instagram-derived/);
  });

  it("never falls back to the post's own files (Path B) when the approved ones are unusable or present", async () => {
    setInstagramStorage(fakeStorage(new Map([["/uploads/a.png", await png(1200, 675)]])) as never);
    await create({ media: approved("/uploads/a.png"), mediaUrls: ["/uploads/manual-1.jpg", "/uploads/manual-2.jpg"] });
    expect(mediaCalls().map((c) => c.params.image_url).join(" ")).not.toMatch(/manual/);
    expect(mediaCalls()).toHaveLength(1);
  });
});

// â”€â”€ 4. the public address of a stored file â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
describe("publicMediaUrl", () => {
  it.each([
    ["https://pub.example/auth", "/uploads/a.png", "https://pub.example/auth/uploads/a.png"],
    ["https://pub.example/auth/", "/uploads/a.png", "https://pub.example/auth/uploads/a.png"],
    ["https://marketing.playmates.dev/api", "/uploads/x.png", "https://marketing.playmates.dev/api/uploads/x.png"],
    ["https://marketing.playmates.dev/api/", "/uploads/x.png", "https://marketing.playmates.dev/api/uploads/x.png"],
    ["https://marketing.playmates.dev/api", "uploads/x.png", "https://marketing.playmates.dev/api/uploads/x.png"],
    ["https://pub.example", "/uploads/a.png", "https://pub.example/uploads/a.png"],
    ["https://pub.example/", "/uploads/a.png", "https://pub.example/uploads/a.png"],
    ["https://pub.example/a/b/c/", "uploads/a.png", "https://pub.example/a/b/c/uploads/a.png"],
    ["http://localhost:3001/x", "///uploads/a.png", "http://localhost:3001/x/uploads/a.png"],
    ["https://pub.example/auth", "//evil.example/a.png", "https://pub.example/auth/evil.example/a.png"], // never another host
    ["https://marketing.playmates.dev/api", "\\\\evil.example/a.png", "https://marketing.playmates.dev/api/evil.example/a.png"],
    ["https://pub.example/api?x=1#h", "/uploads/a.png", "https://pub.example/api/uploads/a.png"],
  ])("base %s + %s", (base, rel, expected) => expect(publicMediaUrl(rel, base)).toBe(expected));

  it("an absolute http(s) address is kept exactly, whatever the base", () => {
    expect(publicMediaUrl("https://cdn.example/x/a.jpg?sig=1", "https://pub.example/auth")).toBe("https://cdn.example/x/a.jpg?sig=1");
    expect(publicMediaUrl("http://cdn.example/a.jpg", undefined)).toBe("http://cdn.example/a.jpg");
  });

  it.each(["", "   ", "not a url", "/just/a/path", "ftp://pub.example", "javascript:alert(1)"])("a relative path with the base %j is refused, and the message names no file", (base) => {
    let message = "";
    try { publicMediaUrl("/uploads/secret-name.png", base); } catch (e) { message = (e as Error).message; }
    expect(message).toMatch(/PUBLIC_API_URL/);
    expect(message).not.toMatch(/secret-name/);
  });

  it.each(["ftp://x.example/a.png", "javascript:alert(1)", "file:///etc/passwd", "data:image/png;base64,AAAA", ""])("%j is not an address Instagram can fetch", (bad) => {
    expect(() => publicMediaUrl(bad, "https://pub.example")).toThrow(/address|no address/);
  });

  it("the adapter refuses before Meta when PUBLIC_API_URL is unusable, for approved and plain posts alike", async () => {
    delete process.env.PUBLIC_API_URL;
    setInstagramStorage(fakeStorage(new Map([["/uploads/a.jpg", await jpeg(1080, 1080)]])) as never);
    expect((await failure(create({ media: approved("/uploads/a.jpg") }))).message).toMatch(/PUBLIC_API_URL/);
    expect((await failure(create({ mediaUrls: ["/uploads/a.jpg"] }))).message).toMatch(/PUBLIC_API_URL/);
    expect(calls).toEqual([]);
  });

  it("an approved JPEG is used at its absolute address with no re-encode and no write", async () => {
    const source = await jpeg(1080, 1350);
    const files: Files = new Map([["https://cdn.example/x/a.jpg", source]]);
    const storage = fakeStorage(files);
    setInstagramStorage(storage as never);
    await create({ media: approved("https://cdn.example/x/a.jpg") });
    expect(mediaCalls()[0]!.params.image_url).toBe("https://cdn.example/x/a.jpg");
    expect(storage.log.uploads).toEqual([]);
    expect(files.get("https://cdn.example/x/a.jpg")!.equals(source)).toBe(true);
  });
});

// â”€â”€ 5. Meta's errors â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
describe("Meta errors keep their facts and lose every URL and token", () => {
  const FETCH_MESSAGE = `Media upload has failed with error code 2207052 for uri https://pub.example/auth/uploads/abc.png?sig=1&access_token=${TOKEN}`;
  const child9004 = () => json(400, { error: { message: FETCH_MESSAGE, type: "OAuthException", code: 9004, error_subcode: 2207052, fbtrace_id: "ATrace123" } });

  it("a child that Meta could not fetch: status, code, subcode, type and trace are kept; the message is plain, actionable and clean; nothing else is sent", async () => {
    setInstagramStorage(fakeStorage(new Map([["/uploads/a.jpg", await jpeg(1080, 1080)], ["/uploads/b.jpg", await jpeg(1080, 1080)]])) as never);
    respond = (_r, i) => (i === 0 ? child9004() : undefined);
    const err = (await failure(create({ media: approved("/uploads/a.jpg", "/uploads/b.jpg") }))) as InstagramApiError;
    expect(err).toBeInstanceOf(InstagramApiError);
    expect(err).toMatchObject({ status: 400, code: 9004, subcode: 2207052, type: "OAuthException", fbtraceId: "ATrace123" });
    expect(err.message).toMatch(/could not download a picture from this server.*PUBLIC_API_URL/);
    const everything = JSON.stringify({ ...err, message: err.message, stack: undefined });
    expect(everything).not.toMatch(/pub\.example|abc\.png|sig=|TOKEN/);
    expect(explainPublishError("instagram", err)).toBe(err.message);
    // the parent and publish were never reached
    expect(mediaCalls().every((c) => c.params.is_carousel_item === "true")).toBe(true);
    expect(publishCalls()).toEqual([]);
  });

  it("the old wording Meta uses for the same failure maps to the same advice", async () => {
    setInstagramStorage(fakeStorage(new Map([["/uploads/a.jpg", await jpeg(1080, 1080)]])) as never);
    respond = () => json(400, { error: { message: "Only photo or video can be accepted as media type.", type: "OAuthException", code: 9004, error_subcode: 2207026, fbtrace_id: "T" } });
    const err = await failure(create({ media: approved("/uploads/a.jpg") }));
    expect(err.message).toMatch(/could not download a picture/);
  });

  it("an image format error (36001) says JPEG", async () => {
    setInstagramStorage(fakeStorage(new Map([["/uploads/a.jpg", await jpeg(1080, 1080)]])) as never);
    respond = () => json(400, { error: { message: "Image format error https://x.example/a.png", type: "OAuthException", code: 36001, fbtrace_id: "T" } });
    const err = (await failure(create({ media: approved("/uploads/a.jpg") }))) as InstagramApiError;
    expect(err.message).toMatch(/JPEG/);
    expect(err.code).toBe(36001);
    expect(err.message).not.toMatch(/x\.example/);
  });

  it("any other Meta message is kept (as before) with every URL and the token removed", async () => {
    setInstagramStorage(fakeStorage(new Map([["/uploads/a.jpg", await jpeg(1080, 1080)]])) as never);
    respond = () => json(400, { error: { message: `(#100) Param is bad: https://x.example/a.png?access_token=${TOKEN} and ${TOKEN} again`, type: "OAuthException", code: 100, fbtrace_id: "T2" } });
    const err = (await failure(create({ media: approved("/uploads/a.jpg") }))) as InstagramApiError;
    expect(err.message).toBe("(#100) Param is bad: [link] and [hidden] again");
    expect(err).toMatchObject({ status: 400, code: 100, type: "OAuthException", fbtraceId: "T2" });
  });

  it("an answer that is not JSON still gives the status, and no token", async () => {
    setInstagramStorage(fakeStorage(new Map([["/uploads/a.jpg", await jpeg(1080, 1080)]])) as never);
    respond = () => new Response("<html>Bad gateway</html>", { status: 502 });
    const err = (await failure(create({ media: approved("/uploads/a.jpg") }))) as InstagramApiError;
    expect(err).toMatchObject({ message: "Instagram API error: 502", status: 502 });
  });
});

// â”€â”€ 6. failures between the steps â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
describe("a failed step stops the next ones", () => {
  const storage = async () => setInstagramStorage(fakeStorage(new Map([["/uploads/a.jpg", await jpeg(1080, 1080)], ["/uploads/b.jpg", await jpeg(1080, 1080)]])) as never);
  const fail = (message = "boom") => json(500, { error: { message, code: 2, type: "OAuthException", fbtrace_id: "F" } });

  it("a child that is refused: no parent and no publish", async () => {
    await storage();
    respond = (_r, i) => (i === 1 ? fail("child refused") : undefined);
    const err = await failure(create({ media: approved("/uploads/a.jpg", "/uploads/b.jpg") }));
    expect(err.message).toBe("child refused");
    expect(mediaCalls()).toHaveLength(2);
    expect(mediaCalls().every((c) => c.params.media_type === undefined)).toBe(true); // no parent was made
    expect(publishCalls()).toEqual([]);
  });

  it("a parent that is refused: no publish", async () => {
    await storage();
    respond = (_r, i) => (i === 2 ? fail("parent refused") : undefined);
    const err = await failure(create({ media: approved("/uploads/a.jpg", "/uploads/b.jpg") }));
    expect(err.message).toBe("parent refused");
    expect(publishCalls()).toEqual([]);
  });

  it("a refused media_publish is surfaced with its facts", async () => {
    await storage();
    respond = (r) => (r.path.endsWith("/media_publish") ? fail("publish refused") : undefined);
    const err = (await failure(create({ media: approved("/uploads/a.jpg", "/uploads/b.jpg") }))) as InstagramApiError;
    expect(err).toMatchObject({ message: "publish refused", status: 500, code: 2, fbtraceId: "F" });
    expect(publishCalls()).toHaveLength(1);
  });

  it("a container that ends in ERROR is not published", async () => {
    await storage();
    respond = (r) => (r.method === "GET" ? json(200, { status_code: "ERROR" }) : undefined);
    expect((await failure(create({ media: approved("/uploads/a.jpg") }))).message).toMatch(/processing failed/);
    expect(publishCalls()).toEqual([]);
  });

  it("no error from any step carries the token", async () => {
    await storage();
    for (const at of [0, 1, 2]) {
      calls = [];
      respond = (_r, i) => (i === at ? json(400, { error: { message: `bad ${TOKEN}`, code: 1 } }) : undefined);
      const err = await failure(create({ media: approved("/uploads/a.jpg", "/uploads/b.jpg") }));
      expect(err.message).not.toContain(TOKEN);
    }
  });
});

// â”€â”€ 7. everything that is not an approved picture is unchanged â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
describe("a plain (Path B) post is as before", () => {
  it("one JPEG: its own address, no conversion (read only for the 8 MB size check), caption and alt text", async () => {
    const storage = fakeStorage(new Map([["/uploads/a.jpg", await jpeg(1080, 1080)]]));
    setInstagramStorage(storage as never);
    await create({ mediaUrls: ["/uploads/a.jpg"], altTexts: ["Alt"], locationId: "L1" });
    expect(mediaCalls().map(paramsOf)).toEqual([{ image_url: "https://pub.example/auth/uploads/a.jpg", caption: "Caption", accessibility_caption: "Alt", location_id: "L1" }]);
    expect(storage.log.reads).toEqual(["/uploads/a.jpg"]);
    expect(storage.log.uploads).toEqual([]);
    expect(publishCalls().map(paramsOf)).toEqual([{ creation_id: "container-1" }]);
  });

  it("a JPEG and an absolute address in a carousel are sent as they are, in order", async () => {
    const storage = fakeStorage();
    setInstagramStorage(storage as never);
    await create({ mediaUrls: ["/uploads/a.jpg", "https://cdn.example/b.jpg"], altTexts: ["A", "B"] });
    const [c1, c2, parent] = mediaCalls().map(paramsOf);
    expect(c1).toEqual({ image_url: "https://pub.example/auth/uploads/a.jpg", is_carousel_item: "true", accessibility_caption: "A" });
    expect(c2).toEqual({ image_url: "https://cdn.example/b.jpg", is_carousel_item: "true", accessibility_caption: "B" });
    expect(parent).toEqual({ media_type: "CAROUSEL", children: "container-1,container-2", caption: "Caption" });
    expect(storage.log.reads).toEqual(["/uploads/a.jpg", "https://cdn.example/b.jpg"]); // read only for the 8 MB size check; unreadable here is fine
    expect(storage.log.uploads).toEqual([]);
  });

  it("a video child still carries media_type VIDEO and is waited for; a reel and a missing image are as before", async () => {
    setInstagramStorage(fakeStorage() as never);
    await create({ mediaUrls: ["/uploads/a.jpg", "/uploads/v.mp4"] });
    const [img, vid] = mediaCalls().map(paramsOf);
    expect(img).toEqual({ image_url: "https://pub.example/auth/uploads/a.jpg", is_carousel_item: "true" });
    expect(vid).toEqual({ media_type: "VIDEO", video_url: "https://pub.example/auth/uploads/v.mp4", is_carousel_item: "true" });

    calls = [];
    await create({ mediaUrls: ["/uploads/v.mp4"] });
    expect(mediaCalls().map(paramsOf)).toEqual([{ media_type: "REELS", video_url: "https://pub.example/auth/uploads/v.mp4", share_to_feed: "true", caption: "Caption" }]);

    expect((await failure(create({ mediaUrls: [] }))).message).toMatch(/at least one image/);
  });

  it("a PDF is still refused, with no request", async () => {
    const err = await failure(create({ media: { kind: "document", format: "pdf", url: "/u/x.pdf", slides: 2 } }));
    expect(err.message).toMatch(/cannot publish a PDF/);
    expect(calls).toEqual([]);
  });
});

// â”€â”€ 8. plain (Path B) posts: a single video is a Reel, a PNG is published as a JPEG copy that is deleted afterwards â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Instagram publishes a single video only as a Reel: Meta's IG User Media reference lists CAROUSEL, REELS and STORIES, and VIDEO only as a
// carousel child. A Path B PNG becomes a temporary JPEG copy (nothing owns it, so createPost deletes it); an approved Path A PNG is
// different: its content-addressed derived JPEG is kept for retries (section 2) and never deleted.
describe("a single video", () => {
  it.each([["post"], [undefined]] as const)("mediaType %s: goes out as a Reel that is also shown in the feed, never as VIDEO", async (mediaType) => {
    await create({ text: "Hi", mediaUrls: ["/uploads/v.mp4"], ...(mediaType ? { mediaType } : {}) });
    expect(mediaCalls().map(paramsOf)).toEqual([{ media_type: "REELS", video_url: "https://pub.example/auth/uploads/v.mp4", share_to_feed: "true", caption: "Hi" }]);
  });

  it("a Reel asked for by name is shown in the feed too", async () => {
    await create({ text: "", mediaUrls: ["/uploads/v.mov"], mediaType: "reel" });
    expect(paramsOf(mediaCalls()[0]!)).toMatchObject({ media_type: "REELS", share_to_feed: "true" });
  });
});

describe("a carousel that mixes a picture and a video", () => {
  it("keeps VIDEO for the carousel child (the only place Instagram still takes it)", async () => {
    await create({ text: "Mix", mediaUrls: ["/uploads/a.jpg", "/uploads/v.mp4"], mediaType: "post" });
    const [picture, video, carousel] = mediaCalls().map(paramsOf);
    expect(picture).toMatchObject({ image_url: "https://pub.example/auth/uploads/a.jpg", is_carousel_item: "true" });
    expect(video).toMatchObject({ media_type: "VIDEO", video_url: "https://pub.example/auth/uploads/v.mp4", is_carousel_item: "true" });
    expect(carousel).toMatchObject({ media_type: "CAROUSEL", children: "container-1,container-2", caption: "Mix" });
  });
});

describe("a plain post with a PNG (the Studio draws PNG)", () => {
  const solid = () => sharp({ create: { width: 40, height: 40, channels: 3, background: "#33cc66" } }).png().toBuffer();
  /** Storage as the copy code sees it: any upload returns the next /uploads/copyN.jpg. */
  const copyStorage = (deleted: string[] = [], read: (url: string) => Promise<Buffer> = solid) => {
    let n = 0;
    const uploaded: Array<{ mime: string; bytes: Buffer }> = [];
    const s = {
      uploaded,
      getBuffer: read,
      upload: async (bytes: Buffer, mime: string) => { uploaded.push({ mime, bytes }); return `/uploads/copy${++n}.jpg`; },
      delete: async (u: string) => void deleted.push(u),
    };
    return s;
  };

  it("is published as a JPEG copy; the uploaded file itself is never touched", async () => {
    const s = copyStorage();
    setInstagramStorage(s as never);
    await create({ mediaUrls: ["/uploads/studio.png"], mediaType: "post" });
    expect(s.uploaded).toHaveLength(1);
    expect(s.uploaded[0]!.mime).toBe("image/jpeg");
    expect((await sharp(s.uploaded[0]!.bytes).metadata()).format).toBe("jpeg");
    expect(paramsOf(mediaCalls()[0]!)).toMatchObject({ image_url: "https://pub.example/auth/uploads/copy1.jpg" });
  });

  it("a WEBP is published as a JPEG copy too, and its copy is deleted afterwards (the upload keeps the file as it was sent)", async () => {
    const deleted: string[] = [];
    const webp = await sharp({ create: { width: 40, height: 50, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).webp().toBuffer();
    const s = copyStorage(deleted, async () => webp);
    setInstagramStorage(s as never);
    await create({ text: "", mediaUrls: ["/uploads/clear.webp?v=1"], mediaType: "post" });
    expect(s.uploaded).toHaveLength(1);
    expect((await sharp(s.uploaded[0]!.bytes).metadata()).format).toBe("jpeg");
    const { data } = await sharp(s.uploaded[0]!.bytes).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)].every((v) => v > 240)).toBe(true); // the transparent background is white
    expect(paramsOf(mediaCalls()[0]!)).toMatchObject({ image_url: "https://pub.example/auth/uploads/copy1.jpg" });
    expect(deleted).toEqual(["/uploads/copy1.jpg"]);
  });

  it("a mixed carousel (PNG, JPEG, WEBP) keeps its order and converts only what is not a JPEG", async () => {
    const webp = await sharp({ create: { width: 40, height: 50, channels: 3, background: "#3366cc" } }).webp().toBuffer();
    const s = copyStorage([], async () => webp);
    setInstagramStorage(s as never);
    await create({ text: "", mediaUrls: ["/uploads/1.png", "/uploads/2.jpg", "/uploads/3.webp"], mediaType: "post" });
    const [one, two, three, carousel] = mediaCalls().map(paramsOf);
    expect([one!.image_url, two!.image_url, three!.image_url]).toEqual(["https://pub.example/auth/uploads/copy1.jpg", "https://pub.example/auth/uploads/2.jpg", "https://pub.example/auth/uploads/copy2.jpg"]);
    expect(carousel!.children).toBe("container-1,container-2,container-3");
  });

  it("a picture that is over 8 MB once it is a JPEG is refused before Meta is asked anything, saying which file (the upload no longer shrinks it)", async () => {
    // noise does not compress: a big random picture stays over 8 MB as a JPEG
    const noise = await sharp({ create: { width: 4000, height: 4000, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 120 } } }).png({ compressionLevel: 0 }).toBuffer();
    const s = copyStorage([], async () => noise);
    s.getBuffer = async (u: string) => (u.endsWith(".png") ? noise : Buffer.alloc(10)); // the small .jpg is not the noise
    setInstagramStorage(s as never);
    await expect(create({ text: "", mediaUrls: ["/uploads/a.jpg", "/uploads/huge.png"], mediaType: "post" })).rejects.toThrow(/File 2 .*8 MB/);
    expect(mediaCalls()).toHaveLength(0);
    expect(s.uploaded).toHaveLength(0); // nothing was stored: it was refused before the copy
  }, 60_000);

  it("a JPEG goes out as it is, with nothing uploaded", async () => {
    const upload = vi.fn();
    setInstagramStorage({ getBuffer: async () => Buffer.alloc(0), upload } as never);
    await create({ text: "", mediaUrls: ["/uploads/a.jpg"], mediaType: "post" });
    expect(upload).not.toHaveBeenCalled();
    expect(paramsOf(mediaCalls()[0]!)).toMatchObject({ image_url: "https://pub.example/auth/uploads/a.jpg" });
  });

  it("a kept JPEG over 8 MB (?keep=1 allows 10) is refused before Meta is asked, saying which file", async () => {
    const s = copyStorage([], async () => Buffer.alloc(8_000_001));
    setInstagramStorage(s as never);
    await expect(create({ text: "", mediaUrls: ["/uploads/big.jpg"], mediaType: "post" })).rejects.toThrow(/File 1 .*8 MB/);
    expect(mediaCalls()).toHaveLength(0);
    expect(s.uploaded).toHaveLength(0);
  });

  it("a kept JPEG of exactly 8 MB still goes out as it is, with nothing uploaded", async () => {
    const s = copyStorage([], async () => Buffer.alloc(8_000_000));
    setInstagramStorage(s as never);
    await create({ text: "", mediaUrls: ["/uploads/ok.jpeg?v=1"], mediaType: "post" });
    expect(s.uploaded).toHaveLength(0);
    expect(paramsOf(mediaCalls()[0]!)).toMatchObject({ image_url: "https://pub.example/auth/uploads/ok.jpeg?v=1" });
  });

  it("every PNG of a carousel is converted, in order", async () => {
    setInstagramStorage(copyStorage() as never);
    await create({ text: "", mediaUrls: ["/uploads/1.png", "/uploads/2.png"], mediaType: "post" });
    const [one, two, carousel] = mediaCalls().map(paramsOf);
    expect([one!.image_url, two!.image_url]).toEqual(["https://pub.example/auth/uploads/copy1.jpg", "https://pub.example/auth/uploads/copy2.jpg"]);
    expect(carousel!.children).toBe("container-1,container-2");
  });

  it("a transparent background becomes white in the JPEG copy, not black (a JPEG has no transparency)", async () => {
    const clear = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const s = copyStorage([], async () => clear);
    setInstagramStorage(s as never);
    await create({ text: "", mediaUrls: ["/uploads/clear.png"], mediaType: "post" });
    const { data } = await sharp(s.uploaded[0]!.bytes).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)].every((v) => v > 240)).toBe(true);
  });

  it("the copies are deleted once the post is published: nothing owns them, so no cleanup would ever remove them", async () => {
    const deleted: string[] = [];
    setInstagramStorage(copyStorage(deleted) as never);
    await create({ text: "", mediaUrls: ["/uploads/1.png", "/uploads/2.png"], mediaType: "post" });
    expect(deleted.sort()).toEqual(["/uploads/copy1.jpg", "/uploads/copy2.jpg"]);
  });

  it("the copies are deleted when the post fails too, and a failed delete never hides the real error", async () => {
    const deleted: string[] = [];
    const s = copyStorage(deleted);
    const real = s.delete;
    s.delete = async (u) => { await real(u); throw new Error("disk busy"); };
    setInstagramStorage(s as never);
    respond = () => json(400, { error: { message: "Media upload has failed" } });
    await expect(create({ text: "", mediaUrls: ["/uploads/1.png"], mediaType: "post" })).rejects.toThrow("Media upload has failed");
    expect(deleted).toEqual(["/uploads/copy1.jpg"]);
  });

  it("a post with only JPEGs makes no copy, so deletes nothing", async () => {
    const deleted: string[] = [];
    setInstagramStorage(copyStorage(deleted) as never);
    await create({ text: "", mediaUrls: ["/uploads/a.jpg"], mediaType: "post" });
    expect(deleted).toEqual([]);
  });

  it("an approved (Path A) PNG's derived JPEG is not a temporary copy: it is kept for a retry", async () => {
    const storage = fakeStorage(new Map([["/uploads/a.png", await png(1200, 675)]]));
    setInstagramStorage(storage as never);
    await create({ media: approved("/uploads/a.png") });
    expect(storage.log.uploads).toHaveLength(1);
    expect(storage.log.deletes).toEqual([]);
  });
});
