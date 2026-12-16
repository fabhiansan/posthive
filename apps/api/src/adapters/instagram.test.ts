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
