// Which files a channel actually gets. A post made in the Studio keeps its final files in the snapshot the admin approved (and a
// disposable preview in content.canvasExport), not in content.mediaUrls, so the runner used to publish with NO picture at all
// ("Instagram requires at least one image"). The drawer, the review dialog and the publisher now ask this one function.
import { describe, expect, it } from "vitest";
import { publishedFiles, previewFiles } from "./publishedMedia.js";
import type { SubmissionArtifact } from "./contentSubmission.js";

const ig: SubmissionArtifact = { platform: "instagram", format: "png", slides: 2, width: 1080, height: 1080, files: ["/uploads/ig1.png", "/uploads/ig2.png"] };
const li: SubmissionArtifact = { platform: "linkedin", format: "pdf", slides: 2, width: 1080, height: 1080, files: ["/uploads/deck.pdf"] };
const studio = { canvasInstanceId: "d1", mediaUrls: [] as string[] };

describe("publishedFiles: a Studio post publishes the files the admin approved, per channel", () => {
  it("Instagram gets its own package and LinkedIn gets its PDF, whatever the post's own mediaUrls hold", () => {
    const content = { ...studio, mediaUrls: ["/uploads/old-character.jpg"] };
    expect(publishedFiles(content, "instagram", [ig, li])).toEqual(ig.files);
    expect(publishedFiles(content, "linkedin", [ig, li])).toEqual(li.files);
  });

  it("a channel the snapshot has no package for keeps the post's own files", () => {
    expect(publishedFiles({ ...studio, mediaUrls: ["/uploads/a.jpg"] }, "bluesky", [ig, li])).toEqual(["/uploads/a.jpg"]);
  });

  it("a post that is not from the Studio never reads a snapshot", () => {
    expect(publishedFiles({ mediaUrls: ["/uploads/a.jpg"] }, "instagram", [ig])).toEqual(["/uploads/a.jpg"]);
  });

  it("a video post stays a video post: the snapshot (pictures) does not replace it", () => {
    expect(publishedFiles({ ...studio, mediaUrls: ["/uploads/v.mp4"] }, "instagram", [ig])).toEqual(["/uploads/v.mp4"]);
  });

  it("no snapshot (not sent for review): the Studio's saved files fill an empty post, LinkedIn taking the PDF when there is one", () => {
    const exported = { instanceId: "d1", version: 1, format: "carousel", slides: 2, exportVersion: 1, files: [
      { format: "png", mediaUrl: "/uploads/s2.png", slide: 2 },
      { format: "png", mediaUrl: "/uploads/s1.png", slide: 1 },
      { format: "pdf", mediaUrl: "/uploads/all.pdf" },
    ] };
    const content = { ...studio, canvasExport: exported };
    expect(publishedFiles(content, "instagram", null)).toEqual(["/uploads/s1.png", "/uploads/s2.png"]);
    expect(publishedFiles(content, "linkedin", null)).toEqual(["/uploads/all.pdf"]);
  });

  it("nothing to add: an empty post stays empty, and a broken snapshot is ignored", () => {
    expect(publishedFiles(studio, "instagram", null)).toEqual([]);
    expect(publishedFiles(studio, "instagram", [])).toEqual([]);
    expect(publishedFiles({ mediaUrls: "not a list" }, "instagram", null)).toEqual([]);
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
});
