// Which media each publish target gets: the approved Canvas artifact of ITS platform (Path A) or content.mediaUrls (Path B).
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { pdfPages } from "../lib/contentSubmission.js";
import { approvedPublishSource, canvasInstanceOf, isCanvasJob, isCanvasPost, resolveTargetMedia, selectArtifactMedia, type ApprovedSubmission } from "./submissionMedia.js";

const art = (platform: string, format: string, files: string[], slides = files.length) => ({ platform, format, slides, width: 1080, height: 1350, files });
const IG = art("instagram", "png", ["/u/1.png", "/u/2.png", "/u/3.png"]);
const LI_PDF = art("linkedin", "pdf", ["/u/deck.pdf"], 3);

const sub = (patch: Partial<ApprovedSubmission> = {}): ApprovedSubmission => ({
  id: "sub-1",
  workspaceId: "ws-1",
  postJobId: "job-1",
  status: "approved",
  canvasInstanceId: "ci1",
  artifacts: [IG, LI_PDF],
  content: { text: "Snapshot text", mediaUrls: ["/u/snap.png"], canvasInstanceId: "ci1" },
  commentText: "snapshot comment",
  ...patch,
});
const job = { id: "job-1", workspaceId: "ws-1", approvedSubmissionId: "sub-1" };
const canvas = { mediaUrls: ["/u/manual.png"], canvasInstanceId: "ci1" };
const resolve = (over: Partial<Parameters<typeof resolveTargetMedia>[0]> & { platform: string }) =>
  resolveTargetMedia({ job, content: canvas, submission: sub(), ...over });
const failure = async (over: Parameters<typeof resolve>[0]) => {
  const r = await resolve(over);
  expect(r.ok).toBe(false);
  return (r as { error: string }).error;
};

describe("Path A: Instagram", () => {
  it("a carousel gets the approved image files in order, never the post's manual uploads", async () => {
    expect(await resolve({ platform: "instagram" })).toEqual({
      ok: true,
      source: "canvas_artifact",
      media: { kind: "image_set", urls: ["/u/1.png", "/u/2.png", "/u/3.png"], format: "png", slides: 3 },
      mediaUrls: ["/u/1.png", "/u/2.png", "/u/3.png"],
      submissionId: "sub-1",
      artifactFormat: "png",
      fileCount: 3,
    });
  });

  it("a single image is one file; jpeg is accepted", async () => {
    const r = await resolve({ platform: "instagram", submission: sub({ artifacts: [art("instagram", "jpeg", ["/u/a.jpg"])] }) });
    expect(r).toMatchObject({ ok: true, media: { kind: "image_set", urls: ["/u/a.jpg"], format: "jpeg", slides: 1 }, mediaUrls: ["/u/a.jpg"] });
  });

  it("never takes LinkedIn's PDF: a PDF artifact for Instagram is refused", async () => {
    const error = await failure({ platform: "instagram", submission: sub({ artifacts: [art("instagram", "pdf", ["/u/deck.pdf"], 3), LI_PDF] }) });
    expect(error).toMatch(/PDF/);
  });

  it.each([
    ["no instagram artifact", [LI_PDF]],
    ["two instagram artifacts", [IG, IG]],
    ["a file count that is not the slide count", [art("instagram", "png", ["/u/1.png"], 3)]],
    ["no files", [{ ...IG, files: [] }]],
    ["an unknown format", [{ ...IG, format: "gif" }]],
    ["artifacts that are not a list", { instagram: IG }],
    ["garbage", [null, "x", 3]],
  ])("%s fails with an actionable error", async (_n, artifacts) => {
    const error = await failure({ platform: "instagram", submission: sub({ artifacts }) });
    expect(error).toMatch(/instagram/i);
    expect(error).toMatch(/Canvas Studio/);
  });
});

describe("Path A: LinkedIn", () => {
  it("a carousel is a PDF document with the approved file's bytes, and mediaUrls stays empty", async () => {
    const bytes = Buffer.from("%PDF-1.4 approved");
    const readFile = vi.fn(async (_url: string) => bytes);
    const r = await resolve({ platform: "linkedin", readFile });
    expect(r).toMatchObject({
      ok: true,
      media: { kind: "document", format: "pdf", url: "/u/deck.pdf", slides: 3, file: { filename: "deck.pdf", mimeType: "application/pdf", pages: 3 } },
      mediaUrls: [],
      artifactFormat: "pdf",
      fileCount: 1,
    });
    expect((r as { media: { file: { bytes: Uint8Array } } }).media.file.bytes).toBe(bytes);
    expect(readFile.mock.calls.map((c) => c[0])).toEqual(["/u/deck.pdf"]);
  });

  it.each([
    ["no reader", undefined],
    ["a read that fails", async () => { throw new Error("ENOENT https://secret.example/d.pdf?token=abc"); }],
    ["empty bytes", async () => Buffer.alloc(0)],
    ["a string instead of bytes", async () => "%PDF-1.4"],
    ["null", async () => null],
  ])("a PDF with %s fails closed, never falling back to a URL or mediaUrls", async (_n, readFile) => {
    const error = await failure({ platform: "linkedin", readFile: readFile as never });
    expect(error).toMatch(/approved linkedin artifact could not be read/);
    expect(error).toMatch(/resubmit/);
    expect(error).not.toMatch(/secret|token|\/u\//);
  });

  it.each([
    ["/u/My%20Deck.pdf?sig=abc#x", "My Deck.pdf"],
    ["/u/a%2Fb%5Cc.pdf", "a_b_c.pdf"],
    ["/u/report", "report.pdf"],
    ["/u/%E0%A4%A.pdf", "%E0%A4%A.pdf"],
    ["/u/.pdf", "document.pdf"],
  ])("the file name of %s is a safe basename: %s", async (url, expected) => {
    const r = await resolve({ platform: "linkedin", submission: sub({ artifacts: [art("linkedin", "pdf", [url], 3)] }), readFile: async () => Buffer.from("x") });
    expect((r as { media: { file: { filename: string } } }).media.file.filename).toBe(expected);
  });

  it("a single image is one image file", async () => {
    const r = await resolve({ platform: "linkedin", submission: sub({ artifacts: [art("linkedin", "png", ["/u/a.png"])] }) });
    expect(r).toMatchObject({ ok: true, media: { kind: "image_set", urls: ["/u/a.png"], format: "png", slides: 1 }, mediaUrls: ["/u/a.png"] });
  });

  it.each([
    ["a multi-slide image set", art("linkedin", "png", ["/u/1.png", "/u/2.png"])],
    ["a PDF in two files", art("linkedin", "pdf", ["/u/1.pdf", "/u/2.pdf"], 2)],
  ])("%s is refused", async (_n, artifact) => {
    expect(await failure({ platform: "linkedin", submission: sub({ artifacts: [artifact] }) })).toMatch(/linkedin/);
  });
});

// A carousel goes to LinkedIn as ONE document (a page per slide), made here from the slides' own files, for whichever way the post got to
// LinkedIn: ticked on the post, or added by an account group that mirrors Instagram to it.
describe("a carousel for LinkedIn is a document made from its pictures", () => {
  const slide = (color: string) => sharp({ create: { width: 108, height: 135, channels: 3, background: color } }).png().toBuffer();
  const files = async () => new Map<string, Buffer>([["/u/1.png", await slide("#cc3333")], ["/u/2.png", await slide("#33cc33")], ["/u/3.jpg", await sharp(await slide("#3333cc")).jpeg().toBuffer()]]);
  const reader = (map: Map<string, Buffer>) => vi.fn(async (url: string) => { const b = map.get(url); if (!b) throw new Error("ENOENT https://secret.example/x?token=abc"); return b; });
  const pathB = (over: Partial<Parameters<typeof resolveTargetMedia>[0]> & { platform: string }) =>
    resolveTargetMedia({ job: { id: "job-1", workspaceId: "ws-1", approvedSubmissionId: null }, content: { mediaUrls: ["/u/1.png", "/u/2.png", "/u/3.jpg"], title: "Q4 launch" } as never, submission: null, ...over });

  it("Path B: three pictures on LinkedIn become one PDF of three pages, named after the post, and mediaUrls stays empty", async () => {
    const read = reader(await files());
    const r = await pathB({ platform: "linkedin", readFile: read });
    expect(r).toMatchObject({ ok: true, source: "content_media", media: { kind: "document", format: "pdf", slides: 3, title: "Q4 launch", file: { mimeType: "application/pdf", pages: 3, filename: "carousel.pdf" } }, mediaUrls: [] });
    const bytes = (r as { media: { file: { bytes: Buffer } } }).media.file.bytes;
    expect(pdfPages(Buffer.from(bytes))).toBe(3);
    expect(read.mock.calls.map((c) => c[0])).toEqual(["/u/1.png", "/u/2.png", "/u/3.jpg"]); // the order of the slides
  });

  it("a post with no title is called \"Carousel\"", async () => {
    const r = await pathB({ platform: "linkedin", readFile: reader(await files()), content: { mediaUrls: ["/u/1.png", "/u/2.png"], title: "  " } as never });
    expect(r).toMatchObject({ ok: true, media: { title: "Carousel", slides: 2 } });
  });

  it("the same post on Instagram keeps its pictures as they are: nothing is read, nothing is made", async () => {
    const read = reader(await files());
    expect(await pathB({ platform: "instagram", readFile: read })).toEqual({ ok: true, source: "content_media", mediaUrls: ["/u/1.png", "/u/2.png", "/u/3.jpg"] });
    expect(read).not.toHaveBeenCalled();
  });

  it("one picture, or one video, is not a carousel: LinkedIn gets it as before", async () => {
    expect(await pathB({ platform: "linkedin", content: { mediaUrls: ["/u/1.png"] } as never })).toEqual({ ok: true, source: "content_media", mediaUrls: ["/u/1.png"] });
    expect(await pathB({ platform: "linkedin", content: { mediaUrls: ["/u/v.mp4"] } as never })).toEqual({ ok: true, source: "content_media", mediaUrls: ["/u/v.mp4"] });
  });

  it("a carousel with a video is left alone here: the video rule fails that target with its own reason, and Instagram still goes", async () => {
    const r = await pathB({ platform: "linkedin", content: { mediaUrls: ["/u/1.png", "/u/v.mp4"] } as never });
    expect(r).toEqual({ ok: true, source: "content_media", mediaUrls: ["/u/1.png", "/u/v.mp4"] });
  });

  it.each([
    ["no reader", undefined, /could not be read/],
    ["a picture that is missing from storage", reader(new Map()), /Picture 1 .*could not be read/],
  ])("%s fails closed with a sentence that holds no address or secret, never posting the pictures one by one", async (_n, readFile, message) => {
    const r = await pathB({ platform: "linkedin", readFile: readFile as never });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(message) });
    expect((r as { error: string }).error).not.toMatch(/secret|token|\/u\//);
  });

  it("a picture that is not an image fails the target with its number", async () => {
    const map = await files();
    map.set("/u/2.png", Buffer.from("not an image"));
    const r = await pathB({ platform: "linkedin", readFile: reader(map) });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/Picture 2 of the carousel could not be read/) });
  });

  it("Path A, mirrored to LinkedIn: no LinkedIn package was approved, so the document is made from the approved Instagram slides, in order", async () => {
    const map = await files();
    const read = reader(map);
    const submission = sub({ artifacts: [art("instagram", "png", ["/u/1.png", "/u/2.png", "/u/3.jpg"])], content: { text: "Snapshot text", title: "Approved title", canvasInstanceId: "ci1" } });
    const r = await resolve({ platform: "linkedin", submission, readFile: read });
    expect(r).toMatchObject({ ok: true, source: "canvas_artifact", media: { kind: "document", slides: 3, title: "Approved title", file: { pages: 3 } }, mediaUrls: [], submissionId: "sub-1" });
    expect(read.mock.calls.map((c) => c[0])).toEqual(["/u/1.png", "/u/2.png", "/u/3.jpg"]);
  });

  it("Path A, mirrored: a single approved Instagram picture goes to LinkedIn as a single picture", async () => {
    const submission = sub({ artifacts: [art("instagram", "png", ["/u/1.png"])] });
    const r = await resolve({ platform: "linkedin", submission, readFile: reader(await files()) });
    expect(r).toMatchObject({ ok: true, media: { kind: "image_set", urls: ["/u/1.png"], slides: 1 }, mediaUrls: ["/u/1.png"] });
  });

  it("Path A: an approved LinkedIn package is still used as it is, and the Instagram slides are not touched", async () => {
    const read = reader(await files());
    const r = await resolve({ platform: "linkedin", readFile: async (u: string) => (u === "/u/deck.pdf" ? Buffer.from("%PDF-1.4 approved") : read(u)) });
    expect(r).toMatchObject({ ok: true, media: { kind: "document", url: "/u/deck.pdf" } });
    expect(read).not.toHaveBeenCalled();
  });

  it("Path A: with neither a LinkedIn nor an Instagram package there is nothing approved to build from, and it says so", async () => {
    const r = await resolve({ platform: "linkedin", submission: sub({ artifacts: [] }), readFile: reader(await files()) });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/no linkedin artifact/) });
  });
});

describe("Path A: other platforms and Path B", () => {
  it("a channel outside the artifact contract keeps the approved snapshot's uploads (not the live post's) and never gets a Canvas file", async () => {
    expect(await resolve({ platform: "bluesky" })).toEqual({ ok: true, source: "content_media", mediaUrls: ["/u/snap.png"], submissionId: "sub-1" });
  });

  it("Path B (no Canvas link) uses content.mediaUrls and needs no submission", async () => {
    const r = await resolveTargetMedia({
      job: { id: "job-1", workspaceId: "ws-1", approvedSubmissionId: null },
      content: { mediaUrls: ["/u/a.jpg", "/u/b.jpg"] },
      submission: null,
      platform: "instagram",
    });
    expect(r).toEqual({ ok: true, source: "content_media", mediaUrls: ["/u/a.jpg", "/u/b.jpg"] });
  });

  it("Path B with no mediaUrls (text only) is an empty list", async () => {
    expect(await resolveTargetMedia({ job: { id: "j", workspaceId: null }, content: {}, submission: null, platform: "linkedin" })).toEqual({ ok: true, source: "content_media", mediaUrls: [] });
  });

  it("an approved Path B submission is bound but its media is still content.mediaUrls", async () => {
    const r = await resolveTargetMedia({ job, content: { mediaUrls: ["/u/a.jpg"] }, submission: sub({ canvasInstanceId: null, artifacts: [] }), platform: "instagram" });
    expect(r).toMatchObject({ ok: true, source: "content_media", mediaUrls: ["/u/a.jpg"], submissionId: "sub-1" });
  });
});

describe("the submission must be the post's approved one", () => {
  it("a Canvas post with no reference has nothing to publish from", async () => {
    expect(await failure({ platform: "instagram", job: { ...job, approvedSubmissionId: null }, submission: null })).toMatch(/no approved submission/);
  });

  it("a reference whose row could not be loaded fails", async () => {
    expect(await failure({ platform: "instagram", submission: null })).toMatch(/could not be loaded/);
  });

  it.each([
    ["another id (a newer submission cannot stand in)", { id: "sub-2" }],
    ["another post", { postJobId: "job-2" }],
    ["another workspace", { workspaceId: "ws-2" }],
  ])("%s is refused", async (_n, patch) => {
    expect(await failure({ platform: "instagram", submission: sub(patch) })).toMatch(/does not belong/);
  });

  it.each(["pending", "superseded", "changes_requested"])("a %s submission is refused", async (status) => {
    expect(await failure({ platform: "instagram", submission: sub({ status }) })).toMatch(/not approved/);
  });

  it("the post's Canvas link and the submission's must agree, and the submission must have one", async () => {
    expect(await failure({ platform: "instagram", submission: sub({ canvasInstanceId: "other" }) })).toMatch(/not the design/);
    expect(await failure({ platform: "instagram", submission: sub({ canvasInstanceId: null }) })).toMatch(/not for this post's Canvas design/);
  });

  it("the snapshot's own Canvas link must agree too, and name one", async () => {
    expect(await failure({ platform: "instagram", submission: sub({ content: { text: "T", canvasInstanceId: "other" } }) })).toMatch(/not the design/);
    expect(await failure({ platform: "instagram", submission: sub({ content: { text: "T" } }) })).toMatch(/not for this post's Canvas design/);
  });

  it("a one-sided Canvas link is refused: the submission names a design the post no longer links", async () => {
    expect(await failure({ platform: "instagram", content: { mediaUrls: ["/u/manual.png"] } })).toMatch(/not for this post's Canvas design/);
    expect(await failure({ platform: "instagram", content: { canvasInstanceId: "" } })).toMatch(/not for this post's Canvas design/);
  });

  it("a Canvas post whose link was removed (flag set, no reference) fails closed and never falls back to its uploads", async () => {
    const flagged = { ...job, approvedSubmissionId: null, requiresApprovedSubmission: true };
    const r = await resolveTargetMedia({ job: flagged, content: { mediaUrls: ["/u/manual.png"] }, submission: null, platform: "bluesky" });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/no approved submission/) });
  });

  it("a flagged post with a reference to a submission without content is refused", async () => {
    const flagged = { ...job, requiresApprovedSubmission: true };
    const r = await resolveTargetMedia({ job: flagged, content: {}, submission: sub({ content: null }), platform: "instagram" });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/no readable content/) });
  });
});

describe("approvedPublishSource", () => {
  const live = { text: "Live text", mediaUrls: ["/u/manual.png"], canvasInstanceId: "ci1" };

  it("Path A publishes the snapshot's content and comment, not the live post's", () => {
    expect(approvedPublishSource({ job, content: live, submission: sub() })).toEqual({
      ok: true, pathA: true, content: { text: "Snapshot text", mediaUrls: ["/u/snap.png"], canvasInstanceId: "ci1" }, commentText: "snapshot comment", submissionId: "sub-1",
    });
  });

  it("a comment that is not text is no comment", () => {
    expect(approvedPublishSource({ job, content: live, submission: sub({ commentText: null }) })).toMatchObject({ ok: true, pathA: true, commentText: null });
  });

  it("Path B publishes the live post even with a bound reference, and the reference is still checked", () => {
    const b = { text: "Live", mediaUrls: ["/u/a.jpg"] };
    const plain = sub({ canvasInstanceId: null });
    expect(approvedPublishSource({ job, content: b, submission: plain })).toEqual({ ok: true, pathA: false });
    expect(approvedPublishSource({ job, content: b, submission: { ...plain, status: "pending" } })).toMatchObject({ ok: false });
    expect(approvedPublishSource({ job, content: b, submission: { ...plain, postJobId: "job-2" } })).toMatchObject({ ok: false });
    expect(approvedPublishSource({ job, content: b, submission: null })).toMatchObject({ ok: false });
  });

  it("Path B with no reference is the live post", () => {
    expect(approvedPublishSource({ job: { id: "job-1", workspaceId: "ws-1" }, content: { text: "x" }, submission: null })).toEqual({ ok: true, pathA: false });
  });

  it("a snapshot that is not a plain object is refused", () => {
    for (const content of [null, "x", [1], 3]) expect(approvedPublishSource({ job, content: live, submission: sub({ content }) })).toMatchObject({ ok: false });
  });
});

// A workspace without review: the post is bound to the publish_ready snapshot made when it was scheduled (publishingSubmissionId).
// The pointer's KIND decides what is published; nothing here reads Team Mode.
describe("publishingSubmissionId: the publish_ready snapshot", () => {
  const pubJob = { id: "job-1", workspaceId: "ws-1", approvedSubmissionId: null, publishingSubmissionId: "sub-1", requiresApprovedSubmission: true };
  const ready = (patch: Partial<ApprovedSubmission> = {}) => sub({ status: "publish_ready", ...patch });
  const go = (over: Partial<Parameters<typeof resolveTargetMedia>[0]> & { platform: string }) =>
    resolveTargetMedia({ job: pubJob, content: canvas, submission: ready(), ...over });

  it("publishes the snapshot's content and comment, not the live post's", () => {
    expect(approvedPublishSource({ job: pubJob, content: { canvasInstanceId: "ci1" }, submission: ready() })).toEqual({
      ok: true, pathA: true, content: { text: "Snapshot text", mediaUrls: ["/u/snap.png"], canvasInstanceId: "ci1" }, commentText: "snapshot comment", submissionId: "sub-1",
    });
  });

  it("Instagram gets the snapshot's image files in order, never the post's manual uploads", async () => {
    expect(await go({ platform: "instagram" })).toMatchObject({ ok: true, source: "canvas_artifact", media: { kind: "image_set", urls: ["/u/1.png", "/u/2.png", "/u/3.png"], slides: 3 }, submissionId: "sub-1" });
  });

  it("LinkedIn gets the PDF with the snapshot file's exact bytes", async () => {
    const bytes = Buffer.from("%PDF-1.4 frozen");
    const r = await go({ platform: "linkedin", readFile: async () => bytes });
    expect(r).toMatchObject({ ok: true, media: { kind: "document", url: "/u/deck.pdf", file: { filename: "deck.pdf", pages: 3 } } });
    expect((r as { media: { file: { bytes: Uint8Array } } }).media.file.bytes).toBe(bytes);
  });

  it("a channel outside the artifact contract keeps the snapshot's own uploads", async () => {
    expect(await go({ platform: "bluesky" })).toMatchObject({ ok: true, source: "content_media", mediaUrls: ["/u/snap.png"], submissionId: "sub-1" });
  });

  it.each([
    ["an approved row (the wrong kind for this pointer)", { status: "approved" }, /not a saved publishing snapshot/],
    ["a pending row", { status: "pending" }, /not a saved publishing snapshot/],
    ["a superseded row", { status: "superseded" }, /not a saved publishing snapshot/],
    ["another post's row", { postJobId: "job-2" }, /does not belong/],
    ["another workspace's row", { workspaceId: "ws-2" }, /does not belong/],
    ["another id", { id: "sub-2" }, /does not belong/],
    ["another design", { canvasInstanceId: "other" }, /not the design/],
    ["no content", { content: null }, /no readable content/],
  ])("fails closed on %s", async (_n, patch, message) => {
    expect(await failure({ platform: "instagram", job: pubJob, submission: ready(patch as never) })).toMatch(message);
  });

  it("fails closed when the row could not be loaded, and never falls back to the live post", async () => {
    expect(await failure({ platform: "instagram", job: pubJob, submission: null })).toMatch(/could not be loaded/);
  });

  it("holding BOTH pointers is never valid, whatever the loaded row is", async () => {
    for (const status of ["approved", "publish_ready"]) {
      expect(await failure({ platform: "instagram", job: { ...pubJob, approvedSubmissionId: "sub-1" }, submission: sub({ status }) })).toMatch(/two snapshots/);
    }
  });

  it("a publish_ready row on a Path B post (no Canvas flag, no link) is refused, not published as plain uploads", async () => {
    const plain = { id: "job-1", workspaceId: "ws-1", publishingSubmissionId: "sub-1" };
    const r = await resolveTargetMedia({ job: plain, content: { mediaUrls: ["/u/a.jpg"] }, submission: ready({ canvasInstanceId: null, content: { text: "x" } }), platform: "bluesky" });
    expect(r).toMatchObject({ ok: false });
  });
});

describe("isCanvasPost", () => {
  it("is the flag, the post's link or the submission's link, never a bare reference", () => {
    expect(isCanvasPost({ requiresApprovedSubmission: true }, {})).toBe(true);
    expect(isCanvasPost({}, { canvasInstanceId: "ci1" })).toBe(true);
    expect(isCanvasPost({}, {}, { canvasInstanceId: "ci1" })).toBe(true);
    expect(isCanvasPost({ requiresApprovedSubmission: false }, { canvasInstanceId: "" }, { canvasInstanceId: null })).toBe(false);
  });

  it("a whitespace-only link (post or submission) is no link; a padded one is kept as is, so it can only fail closed", () => {
    for (const blank of ["  ", "\t\n", " "]) {
      expect(canvasInstanceOf({ canvasInstanceId: blank })).toBeNull();
      expect(canvasInstanceOf({ canvasInstanceId: blank }, { canvasInstanceId: blank })).toBeNull();
      expect(isCanvasPost({ requiresApprovedSubmission: false }, { canvasInstanceId: blank }, { canvasInstanceId: blank })).toBe(false);
      expect(isCanvasJob({ content: JSON.stringify({ canvasInstanceId: blank }) })).toBe(false);
    }
    expect(canvasInstanceOf({ canvasInstanceId: " ci1 " })).toBe(" ci1 ");
    expect(canvasInstanceOf({ canvasInstanceId: "  " }, { canvasInstanceId: "ci1" })).toBe("ci1");
  });

  it("a Studio-gated post with a whitespace-only link publishes nothing (fail closed), and so does a snapshot with a whitespace link", () => {
    const gated = { ...job, requiresApprovedSubmission: true };
    expect(approvedPublishSource({ job: gated, content: { canvasInstanceId: "  " }, submission: null })).toMatchObject({ ok: false });
    expect(approvedPublishSource({ job: gated, content: { canvasInstanceId: "  " }, submission: sub({ canvasInstanceId: "  ", content: { text: "t", canvasInstanceId: "  " } }) })).toMatchObject({ ok: false });
    expect(approvedPublishSource({ job: gated, content: { canvasInstanceId: "ci1" }, submission: sub({ canvasInstanceId: "ci1", content: { text: "t", canvasInstanceId: "  " } }) })).toMatchObject({ ok: false });
  });
});

describe("files are read back before a platform is called", () => {
  it("every file of the artifact is read", async () => {
    const readFile = vi.fn(async (_url: string) => Buffer.alloc(1));
    await resolve({ platform: "instagram", readFile });
    expect(readFile.mock.calls.map((c) => c[0])).toEqual(["/u/1.png", "/u/2.png", "/u/3.png"]);
  });

  it("an unreadable file fails without leaking its address", async () => {
    const readFile = vi.fn(async (url: string) => {
      if (url === "/u/2.png") throw new Error("ENOENT https://secret.example/2.png?token=abc");
      return Buffer.alloc(1);
    });
    const error = await failure({ platform: "instagram", readFile });
    expect(error).toMatch(/could not be read/);
    expect(error).not.toMatch(/secret|token|\/u\//);
  });

  it("never throws, whatever the inputs", async () => {
    const r = await resolveTargetMedia({ job, content: null as never, submission: sub(), platform: "instagram" });
    expect(r.ok).toBe(false);
  });
});

describe("selectArtifactMedia (the approval route's structural check)", () => {
  it("answers per platform without reading storage", () => {
    expect(selectArtifactMedia([IG, LI_PDF], "instagram")).toMatchObject({ ok: true });
    expect(selectArtifactMedia([IG], "linkedin")).toMatchObject({ ok: false });
  });
});
