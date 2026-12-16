// The editor's copy of the server's rule (apps/api/src/lib/platformMedia.ts): the same sentences, shown before anything is sent.
import { describe, expect, it } from "vitest";
import { platformMediaProblems } from "./platformMedia";

describe("platformMediaProblems (the editor's copy of the server rule)", () => {
  it("Instagram: a transparent PNG, a WEBP, a GIF and a WEBM are named by file; JPEG, MP4 and MOV pass", () => {
    expect(platformMediaProblems(["/uploads/a.jpg", "/uploads/v.mp4", "/uploads/w.mov"], ["instagram"])).toEqual([]);
    expect(platformMediaProblems(["/uploads/a.jpg", "/uploads/b.png"], ["instagram"])).toEqual([
      "Instagram takes JPEG pictures only. File 2 is a PNG with a transparent background: export it as JPG and upload it again.",
    ]);
    expect(platformMediaProblems(["/uploads/a.webp", "/uploads/b.gif", "/uploads/c.webm"], ["instagram"])).toHaveLength(3);
  });

  it("Instagram: an approved Canvas design is left to its own warning", () => {
    expect(platformMediaProblems(["/uploads/canvas-designs/d.png"], ["instagram"], new Set(["/uploads/canvas-designs/d.png"]))).toEqual([]);
  });

  it("LinkedIn: one video on its own and pictures (PNG included) pass; two videos, or a video with pictures, do not", () => {
    expect(platformMediaProblems(["/uploads/v.mp4"], ["linkedin"])).toEqual([]);
    expect(platformMediaProblems(["/uploads/a.png"], ["linkedin"])).toEqual([]);
    const sentence = ["LinkedIn takes one video on its own. Remove the other files, or untick LinkedIn."];
    expect(platformMediaProblems(["/uploads/v.mp4", "/uploads/w.mov"], ["linkedin"])).toEqual(sentence);
    expect(platformMediaProblems(["/uploads/v.mp4", "/uploads/a.png"], ["linkedin"])).toEqual(sentence);
  });

  it("no files, or a channel with no rule: nothing", () => {
    expect(platformMediaProblems([], ["instagram", "linkedin"])).toEqual([]);
    expect(platformMediaProblems(["/uploads/a.png"], ["bluesky"])).toEqual([]);
  });
});
