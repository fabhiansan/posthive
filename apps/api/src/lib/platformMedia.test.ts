// What a channel cannot take among a post's files, read from their addresses only (no file is opened). The server checks it at
// every step toward publishing (send for approval, approve, schedule, the public API, MCP, and the runner as a backstop).
import { describe, expect, it } from "vitest";
import { mediaProblems, platformMediaProblems } from "./platformMedia.js";

const post = (mediaUrls: string[], extra: Record<string, unknown> = {}) => ({ mediaUrls, ...extra });

describe("Instagram", () => {
  it("takes a JPEG picture and an MP4 or MOV video", () => {
    expect(platformMediaProblems(post(["/uploads/a.jpg", "/uploads/b.jpeg", "/uploads/v.mp4", "/uploads/w.mov"]), ["instagram"])).toEqual([]);
  });

  it("refuses a transparent PNG (Lilt keeps those as PNG), naming the file and what to do", () => {
    const [p] = platformMediaProblems(post(["/uploads/a.jpg", "/uploads/b.png"]), ["instagram"]);
    expect(p).toMatch(/Instagram takes JPEG pictures only/);
    expect(p).toMatch(/File 2 is a PNG with a transparent background/);
    expect(p).toMatch(/export it as JPG/i);
  });

  it("refuses a WEBP (a large transparent PNG becomes one) and a GIF", () => {
    expect(platformMediaProblems(post(["/uploads/a.webp?x=1"]), ["instagram"])[0]).toMatch(/File 1 is a WEBP/);
    expect(platformMediaProblems(post(["/uploads/a.gif"]), ["instagram"])[0]).toMatch(/File 1 is a GIF/);
  });

  it("refuses a WEBM video", () => {
    expect(platformMediaProblems(post(["/uploads/v.webm"]), ["instagram"])[0]).toMatch(/Instagram takes MP4 or MOV videos only.*File 1 is a WEBM/);
  });

  it("a Reel needs a video", () => {
    expect(platformMediaProblems(post(["/uploads/a.jpg"], { mediaType: "reel" }), ["instagram"])[0]).toMatch(/A Reel needs a video/);
    expect(platformMediaProblems(post(["/uploads/v.mp4"], { mediaType: "reel" }), ["instagram"])).toEqual([]);
  });

  it("an address with no known extension (another host) is not judged", () => {
    expect(platformMediaProblems(post(["https://cdn.example.com/media/123"]), ["instagram"])).toEqual([]);
  });

  it("an approved Canvas design is left to its own rule, so the PNG is not reported twice", () => {
    const design = { submissionId: "s1", mediaUrl: "/uploads/canvas-designs/d.png", bytes: 10 };
    const content = post([design.mediaUrl], { canvasDesigns: [design] });
    expect(platformMediaProblems(content, ["instagram"])).toEqual([]);
    expect(mediaProblems(content, ["instagram"])).toHaveLength(1); // the design rule's sentence
  });
});

describe("LinkedIn", () => {
  it("takes ONE video on its own (the adapter uploads the first video and nothing else)", () => {
    expect(platformMediaProblems(post(["/uploads/v.mp4"]), ["linkedin"])).toEqual([]);
    expect(platformMediaProblems(post(["/uploads/v.mov"]), ["linkedin"])).toEqual([]);
  });

  it("refuses two videos, or a video with pictures: the rest would be dropped without a word", () => {
    const sentence = ["LinkedIn takes one video on its own. Remove the other files, or untick LinkedIn."];
    expect(platformMediaProblems(post(["/uploads/v.mp4", "/uploads/w.mov"]), ["linkedin"])).toEqual(sentence);
    expect(platformMediaProblems(post(["/uploads/v.mp4", "/uploads/a.png"]), ["linkedin"])).toEqual(sentence);
  });

  it("takes pictures, PNG included", () => {
    expect(platformMediaProblems(post(["/uploads/a.png", "/uploads/b.jpg"]), ["linkedin"])).toEqual([]);
  });
});

describe("any post", () => {
  it("a channel with no rule, no files, a broken or a stored (string) content", () => {
    expect(platformMediaProblems(post(["/uploads/a.png", "/uploads/v.webm"]), ["mastodon", "bluesky"])).toEqual([]);
    expect(platformMediaProblems(post([]), ["instagram", "linkedin"])).toEqual([]);
    expect(platformMediaProblems("not json", ["instagram"])).toEqual([]);
    expect(platformMediaProblems(JSON.stringify(post(["/uploads/a.png"])), ["instagram"])).toHaveLength(1);
  });

  it("each channel once, even when it is picked twice", () => {
    expect(platformMediaProblems(post(["/uploads/a.png", "/uploads/v.mp4"]), ["instagram", "instagram", "linkedin"])).toHaveLength(2);
  });
});
