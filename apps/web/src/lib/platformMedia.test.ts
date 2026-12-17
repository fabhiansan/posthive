// The editor's copy of the server's rule (apps/api/src/lib/platformMedia.ts): the same sentences, shown before anything is sent.
import { describe, expect, it } from "vitest";
import { platformMediaProblems, ratioProblems } from "./platformMedia";

describe("platformMediaProblems (the editor's copy of the server rule)", () => {
  it("Instagram: JPEG, PNG, WEBP, MP4 and MOV pass (the server makes the JPEG); a GIF and a WEBM are named by file", () => {
    expect(platformMediaProblems(["/uploads/a.jpg", "/uploads/b.png", "/uploads/c.webp", "/uploads/v.mp4", "/uploads/w.mov"], ["instagram"])).toEqual([]);
    expect(platformMediaProblems(["/uploads/a.jpg", "/uploads/b.gif"], ["instagram"])).toEqual([
      "Instagram takes still pictures only. File 2 is a GIF: export it as JPG or PNG and upload it again.",
    ]);
    expect(platformMediaProblems(["/uploads/c.webm"], ["instagram"])).toHaveLength(1);
  });

  it("Instagram: an approved Canvas design is left to its own warning", () => {
    expect(platformMediaProblems(["/uploads/canvas-designs/d.png"], ["instagram"], new Set(["/uploads/canvas-designs/d.png"]))).toEqual([]);
  });

  it("LinkedIn: one video on its own and pictures (PNG included) pass; two videos, or a video with pictures, do not", () => {
    expect(platformMediaProblems(["/uploads/v.mp4"], ["linkedin"])).toEqual([]);
    expect(platformMediaProblems(["/uploads/a.png"], ["linkedin"])).toEqual([]);
    const sentence = ["LinkedIn shows a carousel as a document, which cannot hold a video, and a video is posted on its own. Remove the other files, or untick LinkedIn or pause its account group (Instagram still goes out)."];
    expect(platformMediaProblems(["/uploads/v.mp4", "/uploads/w.mov"], ["linkedin"])).toEqual(sentence);
    expect(platformMediaProblems(["/uploads/v.mp4", "/uploads/a.png"], ["linkedin"])).toEqual(sentence);
  });

  it("no files, or a channel with no rule: nothing", () => {
    expect(platformMediaProblems([], ["instagram", "linkedin"])).toEqual([]);
    expect(platformMediaProblems(["/uploads/a.png"], ["bluesky"])).toEqual([]);
  });
});

describe("ratioProblems: designs are 4:5 for Instagram and LinkedIn (a warning, never a block)", () => {
  const size = (n: number, width: number, height: number) => ({ n, width, height });

  it("says nothing for a 4:5 picture, with a little room for rounding", () => {
    expect(ratioProblems([size(1, 1080, 1350), size(2, 1079, 1350), size(3, 800, 1000)], ["instagram", "linkedin"])).toEqual([]);
  });

  it("a square or a landscape picture that Instagram still takes: asks the person to check the preview", () => {
    expect(ratioProblems([size(2, 1080, 1080)], ["instagram"])).toEqual([
      "File 2 is 1080 × 1080, not 4:5 (1080 × 1350), the size designs are made at for Instagram and LinkedIn. Check the preview: it may be cropped.",
    ]);
    expect(ratioProblems([size(1, 1920, 1080)], ["linkedin"])[0]).toMatch(/File 1 is 1920 × 1080, not 4:5/);
  });

  it("Instagram refuses a picture outside 4:5 to 1.91:1 (9:16, a panorama): the sentence says so", () => {
    expect(ratioProblems([size(1, 1080, 1920)], ["instagram"])).toEqual([
      "File 1 is 1080 × 1920. Instagram takes pictures from 4:5 to 1.91:1, so it will refuse this one. Crop it to 4:5 (1080 × 1350).",
    ]);
    expect(ratioProblems([size(3, 3000, 1000)], ["instagram"])[0]).toMatch(/will refuse this one/);
  });

  it("the same 9:16 picture on LinkedIn alone is only 'not 4:5': LinkedIn takes it", () => {
    expect(ratioProblems([size(1, 1080, 1920)], ["linkedin"])[0]).toMatch(/not 4:5.*may be cropped/);
  });

  it("one sentence per file, a picture that has not loaded yet is skipped, and other channels have no rule", () => {
    expect(ratioProblems([size(1, 1080, 1080), null, size(3, 1080, 1080)], ["instagram"])).toHaveLength(2);
    expect(ratioProblems([size(1, 1080, 1080)], ["bluesky", "mastodon"])).toEqual([]);
    expect(ratioProblems([size(1, 1080, 1080)], [])).toEqual([]);
    expect(ratioProblems([size(1, 0, 0)], ["instagram"])).toEqual([]);
  });
});
