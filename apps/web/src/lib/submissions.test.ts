// Step 5: what Marketing sends for review — one package per platform, and which submission the admin is looking at.
import { describe, expect, it } from "vitest";
import { packSubmission, reviewPlatforms, reviewSubmission, submissionRender, type ContentSubmissionView } from "./submissions";

/** A PNG whose own header carries the size `checkExport` reads. */
const png = (width: number, height: number) => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  view.setUint32(16, width);
  view.setUint32(20, height);
  return { blob: new Blob([bytes], { type: "image/png" }), width, height };
};
const slides = (n: number) => Array.from({ length: n }, () => png(1080, 1350));

const submission = (patch: Partial<ContentSubmissionView> = {}): ContentSubmissionView => ({
  id: "sub-1",
  number: 1,
  status: "pending",
  note: null,
  content: { text: "Caption" },
  commentText: null,
  targets: [],
  canvasInstanceId: "ckaaaaaaaaaaaaaaaaaaaaaaa",
  instanceVersion: 1,
  artifacts: [],
  mediaUrls: [],
  submittedByUserId: "u-me",
  submittedAt: "2026-03-01T00:00:00.000Z",
  reviewedByUserId: null,
  reviewedAt: null,
  ...patch,
});

describe("reviewPlatforms: the channels with a defined review rendition (docs §9.3)", () => {
  it("keeps LinkedIn and Instagram once each, and leaves the other channels to their uploads", () => {
    expect(reviewPlatforms(["instagram", "linkedin", "youtube", "linkedin"])).toEqual(["linkedin", "instagram"]);
    expect(reviewPlatforms(["mastodon"])).toEqual([]);
  });
});

describe("submissionRender: what the Studio draws for each package", () => {
  it("draws JPEGs for a LinkedIn carousel (a page per slide) and PNGs everywhere else", () => {
    expect(submissionRender("linkedin", "carousel")).toBe("jpeg");
    expect(submissionRender("instagram", "carousel")).toBe("png");
    expect(submissionRender("linkedin", "single")).toBe("png");
  });
});

describe("packSubmission: the files the admin will review", () => {
  it("a Single Image is one PNG for either platform", async () => {
    for (const platform of ["linkedin", "instagram"] as const) {
      const packed = await packSubmission(platform, "single", [png(1080, 1350)], "when-data-leads");
      expect(packed.artifact).toEqual({ platform, format: "png", slides: 1, width: 1080, height: 1350 });
      expect(packed.files.map((f) => f.name)).toEqual([`when-data-leads-${platform}.png`]);
    }
  });

  it("an Instagram carousel is one image per slide, in order, and never a ZIP", async () => {
    const packed = await packSubmission("instagram", "carousel", slides(3), "when-data-leads");
    expect(packed.artifact).toEqual({ platform: "instagram", format: "png", slides: 3, width: 1080, height: 1350 });
    expect(packed.files.map((f) => f.name)).toEqual(["slide-1.png", "slide-2.png", "slide-3.png"]);
  });

  it("refuses a slide set whose images are not the size they claim, before anything is uploaded", async () => {
    const small = png(1080, 1080);
    await expect(packSubmission("instagram", "carousel", [{ ...small, width: 1080, height: 1350 }], "x")).rejects.toThrow(/not valid/);
    await expect(packSubmission("instagram", "single", [], "x")).rejects.toThrow(/no slide/);
  });
});

describe("reviewSubmission: the snapshot the admin decides on", () => {
  it("is the one still waiting, whatever order the list came in", () => {
    const older = submission({ id: "older", number: 2, status: "changes_requested" });
    const waiting = submission({ id: "waiting", number: 1, status: "pending" });
    expect(reviewSubmission([older, waiting])!.id).toBe("waiting");
  });

  it("is the newest snapshot when nothing is waiting, and nothing at all for a post never sent", () => {
    const bids = [submission({ id: "newest", number: 3, status: "changes_requested" }), submission({ id: "older", number: 2, status: "approved" })];
    expect(reviewSubmission(bids)!.id).toBe("newest");
    expect(reviewSubmission([])).toBeNull();
    expect(reviewSubmission(undefined)).toBeNull();
  });
});
