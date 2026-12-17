import { describe, expect, it } from "vitest";
import { normalizeVideoPosters, videoPosterFor, videoPostersOf } from "./videoPosters.js";

const MEDIA = ["/uploads/v.mp4", "/uploads/a.jpg"];

describe("normalizeVideoPosters", () => {
  it("accepts a still for a video of the post, in the stored spelling", () => {
    expect(normalizeVideoPosters({ "/uploads/v.mp4": "/uploads/p.jpg" }, MEDIA)).toEqual({ posters: { "/uploads/v.mp4": "/uploads/p.jpg" } });
    expect(normalizeVideoPosters({}, MEDIA)).toEqual({ posters: {} });
    expect(normalizeVideoPosters({ "/uploads/v.mp4": "https://cdn.example.com/p.jpg" }, MEDIA)).toHaveProperty("posters");
  });

  it("refuses a value that is unsafe or not a picture", () => {
    for (const bad of ["javascript:alert(1)", "/uploads/x/y/z.jpg", "/uploads/other.mp4", "/uploads/../p.jpg", "/canvas/assets/1/content", ""]) {
      expect(normalizeVideoPosters({ "/uploads/v.mp4": bad }, MEDIA), bad).toHaveProperty("error");
    }
  });

  it("refuses a key that is not a video of the final media list", () => {
    expect(normalizeVideoPosters({ "/uploads/gone.mp4": "/uploads/p.jpg" }, MEDIA)).toHaveProperty("error"); // not in the post
    expect(normalizeVideoPosters({ "/uploads/a.jpg": "/uploads/p.jpg" }, MEDIA)).toHaveProperty("error"); // a picture needs none
  });

  it("is bounded", () => {
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`/uploads/v${i}.mp4`, "/uploads/p.jpg"]));
    expect(normalizeVideoPosters(many, Object.keys(many))).toHaveProperty("error");
  });
});

describe("videoPostersOf / videoPosterFor", () => {
  it("reads only string entries of an object", () => {
    expect(videoPostersOf({ videoPosters: { a: "/uploads/p.jpg", b: 3 } })).toEqual({ a: "/uploads/p.jpg" });
    for (const v of [null, "x", ["/uploads/p.jpg"], undefined]) expect(videoPostersOf({ videoPosters: v })).toEqual({});
  });

  it("returns the still of the first video that has a valid one, never a video address", () => {
    const posters = { "/uploads/v1.mp4": "/uploads/v2.mp4", "/uploads/v2.mp4": "/uploads/p2.jpg" };
    expect(videoPosterFor({ mediaUrls: ["/uploads/v1.mp4", "/uploads/v2.mp4"], videoPosters: posters })).toBe("/uploads/p2.jpg");
    expect(videoPosterFor({ mediaUrls: ["/uploads/v1.mp4"], videoPosters: posters })).toBeNull();
    expect(videoPosterFor({ mediaUrls: "x", videoPosters: posters })).toBeNull();
  });
});
