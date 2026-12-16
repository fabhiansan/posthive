// Instagram publishes a single video only as a Reel: Meta's IG User Media reference lists CAROUSEL, REELS and STORIES, and VIDEO only
// as a carousel child. These tests pin what is sent to the Graph API, with the network replaced by a fake.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ posts: [] as Array<Record<string, string>> }));

vi.mock("../lib/prisma.js", () => ({ prisma: { account: { update: vi.fn() } } }));

beforeAll(() => {
  process.env.ENCRYPTION_KEY = "0".repeat(64);
  process.env.PUBLIC_API_URL = "https://api.example.com";
});

import { instagramAdapter } from "./instagram.js";
import { encrypt } from "../lib/encryption.js";

const account = () => ({ id: "a1", platform: "instagram", credentials: encrypt(JSON.stringify({ accessToken: "tok", userId: "ig1" })) }) as never;

beforeEach(() => {
  h.posts = [];
  let n = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: { method?: string }) => {
    const url = new URL(input);
    if (init?.method === "POST") {
      const params = Object.fromEntries(url.searchParams);
      delete params.access_token;
      h.posts.push({ path: url.pathname.replace("/v21.0", ""), ...params });
      return new Response(JSON.stringify({ id: `c${++n}` }), { status: 200 });
    }
    return new Response(JSON.stringify({ status_code: "FINISHED" }), { status: 200 }); // the container is ready
  }));
});
afterEach(() => vi.unstubAllGlobals());

const containers = () => h.posts.filter((p) => p.path === "/ig1/media");

describe("a single video", () => {
  it.each([["post"], [undefined]] as const)("mediaType %s: goes out as a Reel that is also shown in the feed, never as VIDEO", async (mediaType) => {
    await instagramAdapter.createPost(account(), { text: "Hi", mediaUrls: ["/uploads/v.mp4"], ...(mediaType ? { mediaType } : {}) } as never);
    expect(containers()).toEqual([{ path: "/ig1/media", media_type: "REELS", video_url: "https://api.example.com/uploads/v.mp4", share_to_feed: "true", caption: "Hi" }]);
  });

  it("a Reel asked for by name is shown in the feed too", async () => {
    await instagramAdapter.createPost(account(), { text: "", mediaUrls: ["/uploads/v.mov"], mediaType: "reel" } as never);
    expect(containers()[0]).toMatchObject({ media_type: "REELS", share_to_feed: "true" });
  });
});

describe("a carousel that mixes a picture and a video", () => {
  it("keeps VIDEO for the carousel child (the only place Instagram still takes it)", async () => {
    await instagramAdapter.createPost(account(), { text: "Mix", mediaUrls: ["/uploads/a.jpg", "/uploads/v.mp4"], mediaType: "post" } as never);
    const [picture, video, carousel] = containers();
    expect(picture).toMatchObject({ image_url: "https://api.example.com/uploads/a.jpg", is_carousel_item: "true" });
    expect(video).toMatchObject({ media_type: "VIDEO", video_url: "https://api.example.com/uploads/v.mp4", is_carousel_item: "true" });
    expect(carousel).toMatchObject({ media_type: "CAROUSEL", children: "c1,c2", caption: "Mix" });
  });
});

describe("a picture that is a PNG (the Studio draws PNG)", () => {
  const png = async () => (await import("sharp")).default({ create: { width: 40, height: 40, channels: 3, background: "#33cc66" } }).png().toBuffer();

  it("is published as a JPEG copy; the approved file itself is never touched", async () => {
    const { setInstagramStorage } = await import("./instagram.js");
    const uploaded: Array<{ mime: string; bytes: Buffer }> = [];
    setInstagramStorage({
      getBuffer: async () => await png(),
      upload: async (bytes: Buffer, mime: string) => { uploaded.push({ mime, bytes }); return "/uploads/ig-copy.jpg"; },
    } as never);
    await instagramAdapter.createPost(account(), { text: "Hi", mediaUrls: ["/uploads/studio.png"], mediaType: "post" } as never);
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].mime).toBe("image/jpeg");
    expect((await (await import("sharp")).default(uploaded[0].bytes).metadata()).format).toBe("jpeg");
    expect(containers()[0]).toMatchObject({ image_url: "https://api.example.com/uploads/ig-copy.jpg" });
  });

  it("a JPEG goes out as it is, with nothing uploaded", async () => {
    const { setInstagramStorage } = await import("./instagram.js");
    const upload = vi.fn();
    setInstagramStorage({ getBuffer: async () => Buffer.alloc(0), upload } as never);
    await instagramAdapter.createPost(account(), { text: "", mediaUrls: ["/uploads/a.jpg"], mediaType: "post" } as never);
    expect(upload).not.toHaveBeenCalled();
    expect(containers()[0]).toMatchObject({ image_url: "https://api.example.com/uploads/a.jpg" });
  });

  it("every PNG of a carousel is converted, in order", async () => {
    const { setInstagramStorage } = await import("./instagram.js");
    let n = 0;
    setInstagramStorage({ getBuffer: async () => await png(), upload: async () => `/uploads/copy${++n}.jpg` } as never);
    await instagramAdapter.createPost(account(), { text: "", mediaUrls: ["/uploads/1.png", "/uploads/2.png"], mediaType: "post" } as never);
    const [one, two, carousel] = containers();
    expect([one.image_url, two.image_url]).toEqual(["https://api.example.com/uploads/copy1.jpg", "https://api.example.com/uploads/copy2.jpg"]);
    expect(carousel.children).toBe("c1,c2");
  });
});

describe("a PNG with a transparent background", () => {
  it("becomes white in the JPEG copy, not black (a JPEG has no transparency)", async () => {
    const sharp = (await import("sharp")).default;
    const clear = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const { setInstagramStorage } = await import("./instagram.js");
    let copy: Buffer | null = null;
    setInstagramStorage({ getBuffer: async () => clear, upload: async (b: Buffer) => { copy = b; return "/uploads/c.jpg"; } } as never);
    await instagramAdapter.createPost(account(), { text: "", mediaUrls: ["/uploads/clear.png"], mediaType: "post" } as never);
    const { data } = await sharp(copy!).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)].every((v) => v > 240)).toBe(true); // white, not 0,0,0
  });
});

describe("the JPEG copies made for one post", () => {
  const png = async () => (await import("sharp")).default({ create: { width: 8, height: 8, channels: 3, background: "#123456" } }).png().toBuffer();
  const storage = (deleted: string[]) => {
    let n = 0;
    return { getBuffer: async () => await png(), upload: async () => `/uploads/copy${++n}.jpg`, delete: async (u: string) => void deleted.push(u) } as never;
  };

  it("are deleted once the post is published: nothing owns them, so no cleanup would ever remove them", async () => {
    const { setInstagramStorage } = await import("./instagram.js");
    const deleted: string[] = [];
    setInstagramStorage(storage(deleted));
    await instagramAdapter.createPost(account(), { text: "", mediaUrls: ["/uploads/1.png", "/uploads/2.png"], mediaType: "post" } as never);
    expect(deleted.sort()).toEqual(["/uploads/copy1.jpg", "/uploads/copy2.jpg"]);
  });

  it("are deleted when the post fails too, and a failed delete never hides the real error", async () => {
    const { setInstagramStorage } = await import("./instagram.js");
    const deleted: string[] = [];
    const s = storage(deleted) as unknown as { delete: (u: string) => Promise<void> };
    const real = s.delete;
    s.delete = async (u) => { await real(u); throw new Error("disk busy"); };
    setInstagramStorage(s as never);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "Media upload has failed" } }), { status: 400 })));
    await expect(instagramAdapter.createPost(account(), { text: "", mediaUrls: ["/uploads/1.png"], mediaType: "post" } as never)).rejects.toThrow("Media upload has failed");
    expect(deleted).toEqual(["/uploads/copy1.jpg"]);
  });

  it("a post with only JPEGs makes no copy, so deletes nothing", async () => {
    const { setInstagramStorage } = await import("./instagram.js");
    const deleted: string[] = [];
    setInstagramStorage(storage(deleted));
    await instagramAdapter.createPost(account(), { text: "", mediaUrls: ["/uploads/a.jpg"], mediaType: "post" } as never);
    expect(deleted).toEqual([]);
  });
});
