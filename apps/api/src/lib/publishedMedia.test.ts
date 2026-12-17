// The pictures the drawer shows for a Studio post: the package of the submission the caller picked, else the post's own pictures.
// What a channel PUBLISHES is not decided here (runner/submissionMedia.ts reads the exact approved submission; see its tests), so
// there is no "latest approved" or "saved export" fallback to test: that fallback was removed on purpose.
import { describe, expect, it } from "vitest";
import { artifactsOf, previewFiles } from "./publishedMedia.js";
import * as publishedMedia from "./publishedMedia.js";
import type { SubmissionArtifact } from "./contentSubmission.js";

const ig: SubmissionArtifact = { platform: "instagram", format: "png", slides: 2, width: 1080, height: 1080, files: ["/uploads/ig1.png", "/uploads/ig2.png"] };
const li: SubmissionArtifact = { platform: "linkedin", format: "pdf", slides: 2, width: 1080, height: 1080, files: ["/uploads/deck.pdf"] };
const studio = { canvasInstanceId: "d1", mediaUrls: [] as string[] };

describe("artifactsOf", () => {
  it("keeps the well formed artifacts and ignores the rest", () => {
    expect(artifactsOf([ig, { platform: "instagram" }, "x"])).toEqual([ig]);
    expect(artifactsOf(null)).toEqual([]);
    expect(artifactsOf("not a list")).toEqual([]);
  });
});

describe("previewFiles: the pictures the drawer shows (one gallery, never a PDF)", () => {
  it("shows the approved pictures (Instagram's package first), not the old upload", () => {
    expect(previewFiles({ ...studio, mediaUrls: ["/uploads/old.jpg"] }, [li, ig])).toEqual(ig.files);
  });

  it("with only a PDF package the post's own pictures are shown", () => {
    expect(previewFiles({ ...studio, mediaUrls: ["/uploads/old.jpg"] }, [li])).toEqual(["/uploads/old.jpg"]);
  });

  it("a post with no snapshot shows its own pictures", () => {
    expect(previewFiles({ mediaUrls: ["/uploads/a.jpg", "/uploads/v.mp4"] }, [])).toEqual(["/uploads/a.jpg"]);
  });

  it("never chooses what is published: no publish helper is exported from this preview module", () => {
    expect(Object.keys(publishedMedia).sort()).toEqual(["artifactsOf", "previewFiles"]);
  });
});
