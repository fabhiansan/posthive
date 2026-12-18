// Which files each target is published with: the exact approved submission's artifact of ITS platform (Path A) or
// content.mediaUrls (Path B). A target whose approved files are unusable fails with a reason and never calls its platform.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  targetWrites: [] as Array<{ id: string; data: Record<string, any> }>,
  /** what contentSubmission.findUnique answers, by id */
  subs: new Map<string, Record<string, unknown>>(),
  findUniqueArgs: [] as Array<Record<string, any>>,
  findUniqueThrows: false,
  findManyCalled: false,
  /** one createPost per platform, so a test can see what each channel got */
  createPost: { instagram: vi.fn(), linkedin: vi.fn(), bluesky: vi.fn() } as Record<string, ReturnType<typeof vi.fn>>,
  createComment: vi.fn(),
  /** urls storage cannot read back */
  missing: new Set<string>(),
}));

vi.mock("../lib/mirroring.js", () => ({
  withMirrorTargets: async (_id: string, _ws: string | null, targets: unknown[]) => ({ targets, added: new Set<string>() }),
}));
vi.mock("../lib/prisma.js", () => ({
  prisma: {
    postJob: { update: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({ count: 1 })), findUnique: vi.fn(async () => null), create: vi.fn(async () => ({ id: "n" })) },
    workspace: { findUnique: vi.fn(async () => ({ plan: "pro", planStatus: "active" })) },
    postJobTarget: {
      update: vi.fn(async (args: { where: { id: string }; data: Record<string, any> }) => {
        h.targetWrites.push({ id: args.where.id, data: args.data });
        return {};
      }),
      // every claim and fenced write; the sweep for interrupted targets (AND) writes nothing here
      updateMany: vi.fn(async (args: { where: { id?: string; AND?: unknown }; data: Record<string, any> }) => {
        if (!args.where.AND && args.where.id) h.targetWrites.push({ id: args.where.id, data: args.data });
        return { count: 1 };
      }),
      findMany: vi.fn(async (args: { select?: { status?: boolean } }) => (args?.select?.status ? [{ status: "post_done" }] : [])),
    },
    user: { findUnique: vi.fn(async () => null) },
    upload: { deleteMany: vi.fn(async () => ({})) },
    contentSubmission: {
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        h.findUniqueArgs.push(args);
        if (h.findUniqueThrows) throw new Error("db down");
        return h.subs.get(args.where.id) ?? null;
      }),
      findMany: vi.fn(async () => {
        h.findManyCalled = true;
        throw new Error("the worker must never search for a submission");
      }),
      findFirst: vi.fn(async () => {
        h.findManyCalled = true;
        throw new Error("the worker must never search for a submission");
      }),
    },
  },
}));
vi.mock("../adapters/index.js", () => ({
  getAdapter: (platform: string) => ({ refreshTokenIfNeeded: async (a: unknown) => a, createPost: h.createPost[platform], createComment: h.createComment }),
}));
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn() }));
vi.mock("../lib/mailer.js", () => ({ sendPostFailedEmail: vi.fn(async () => {}) }));

import { runJob, setRunnerStorage } from "./jobRunner.js";

const art = (platform: string, format: string, files: string[], slides = files.length) => ({ platform, format, slides, width: 1080, height: 1350, files });
const IG = art("instagram", "png", ["/u/1.png", "/u/2.png"]);
const LI = art("linkedin", "pdf", ["/u/deck.pdf"], 2);
const approved = (patch: Record<string, unknown> = {}) => ({
  id: "sub-1", workspaceId: "ws-1", postJobId: "job-1", status: "approved", canvasInstanceId: "ci1", artifacts: [IG, LI],
  content: { text: "Snapshot", mediaUrls: ["/u/snap.png"], canvasInstanceId: "ci1", altTexts: ["snap alt"], mediaType: "reel", perAccount: { "a-t1": { text: "Snapshot only here" } } },
  commentText: "snapshot comment", ...patch,
});
const target = (id: string, platform: string) => ({ id, accountId: `a-${id}`, status: "pending", attempts: 0, replyContext: null, postJobId: "job-1", account: { platform } });
const canvasContent = { text: "Caption", mediaUrls: ["/u/manual.png"], canvasInstanceId: "ci1" };
const job = (content: object, platforms: string[], patch: Record<string, unknown> = {}) =>
  ({
    id: "job-1", status: "pending", dryRun: false, userId: "u1", workspaceId: "ws-1", scheduledFor: new Date("2026-11-10T02:00:00Z"),
    commentText: null, approvedSubmissionId: "sub-1", content: JSON.stringify(content),
    targets: platforms.map((p, i) => target(`t${i + 1}`, p)), ...patch,
  }) as never;
const written = (id: string) => h.targetWrites.filter((w) => w.id === id).map((w) => w.data);
const sentTo = (platform: string) => h.createPost[platform].mock.calls[0]?.[1] as Record<string, any> | undefined;

beforeEach(() => {
  h.targetWrites = [];
  h.subs = new Map([["sub-1", approved()]]);
  h.findUniqueArgs = [];
  h.findUniqueThrows = false;
  h.findManyCalled = false;
  h.missing = new Set();
  h.createComment.mockReset().mockResolvedValue({ platformCommentId: "c-1" });
  for (const fn of Object.values(h.createPost)) fn.mockReset().mockResolvedValue({ platformPostId: "p-1", replyContext: { uri: "u", cid: "c" } });
  setRunnerStorage({ getBuffer: async (url: string) => { if (h.missing.has(url)) throw new Error("ENOENT"); return Buffer.from(`bytes:${url}`); } } as never);
});

describe("runJob: Path A media", () => {
  it("Instagram gets the approved image files, in order, not the post's own uploads", async () => {
    await runJob(job(canvasContent, ["instagram"]));
    expect(sentTo("instagram")).toMatchObject({
      mediaUrls: ["/u/1.png", "/u/2.png"],
      media: { kind: "image_set", urls: ["/u/1.png", "/u/2.png"], format: "png", slides: 2 },
    });
  });

  it("a mixed post gives each channel its own artifact: LinkedIn the PDF (no image urls), Instagram the images", async () => {
    await runJob(job(canvasContent, ["instagram", "linkedin"]));
    expect(sentTo("instagram")!.media.kind).toBe("image_set");
    expect(sentTo("linkedin")).toMatchObject({ mediaUrls: [], media: { kind: "document", format: "pdf", url: "/u/deck.pdf", slides: 2, file: { filename: "deck.pdf", mimeType: "application/pdf", pages: 2 } } });
    expect(Buffer.from(sentTo("linkedin")!.media.file.bytes).toString()).toBe("bytes:/u/deck.pdf");
    expect(sentTo("instagram")!.media.file).toBeUndefined();
    expect(JSON.stringify(sentTo("instagram"))).not.toContain("deck.pdf");
  });

  it("an unreadable approved PDF fails only LinkedIn; Instagram still publishes its images", async () => {
    h.missing.add("/u/deck.pdf");
    await runJob(job(canvasContent, ["instagram", "linkedin"]));
    expect(h.createPost.linkedin).not.toHaveBeenCalled();
    expect(written("t2").find((d) => d.status === "post_failed")?.error).toMatch(/could not be read/);
    expect(h.createPost.instagram).toHaveBeenCalledTimes(1);
    expect(written("t1").some((d) => d.status === "post_done")).toBe(true);
  });

  it("a target that went out is stamped with the time it really went out; one that failed gets no publish time", async () => {
    h.createPost.linkedin.mockRejectedValue(new Error("LinkedIn could not process the PDF."));
    const before = Date.now();
    await runJob(job(canvasContent, ["instagram", "linkedin"]));
    const done = written("t1").find((d) => d.status === "post_done")!;
    expect(done.publishedAt).toBeInstanceOf(Date);
    expect((done.publishedAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect(written("t2").every((d) => d.publishedAt === undefined)).toBe(true);
  });

  it("a LinkedIn adapter failure leaves Instagram's success alone and Instagram never gets the PDF", async () => {
    h.createPost.linkedin.mockRejectedValue(new Error("LinkedIn could not process the PDF."));
    await runJob(job(canvasContent, ["instagram", "linkedin"]));
    expect(written("t2").some((d) => d.status === "post_failed")).toBe(true);
    expect(written("t1").some((d) => d.status === "post_done")).toBe(true);
    expect(sentTo("instagram")!.media.kind).toBe("image_set");
  });

  it("a re-run reads the same approved submission and the same PDF bytes, never a newer submission", async () => {
    h.subs.set("sub-2", approved({ id: "sub-2", artifacts: [art("linkedin", "pdf", ["/u/NEW.pdf"], 2)] }));
    await runJob(job(canvasContent, ["linkedin"]));
    await runJob(job(canvasContent, ["linkedin"]));
    expect(h.findUniqueArgs.map((a) => a.where.id)).toEqual(["sub-1", "sub-1"]);
    const [a, b] = h.createPost.linkedin.mock.calls.map((c) => c[1].media.file);
    expect(Buffer.from(a.bytes).toString()).toBe("bytes:/u/deck.pdf");
    expect(Buffer.from(b.bytes).toString()).toBe("bytes:/u/deck.pdf");
    expect(h.findManyCalled).toBe(false);
  });

  it("a channel outside the artifact contract keeps the approved snapshot's uploads, not the live post's", async () => {
    await runJob(job(canvasContent, ["bluesky"]));
    expect(sentTo("bluesky")).toMatchObject({ mediaUrls: ["/u/snap.png"] });
    expect(sentTo("bluesky")!.media).toBeUndefined();
  });

  it("the snapshot is read by its exact id, and a newer pending one is never searched for", async () => {
    h.subs.set("sub-2", approved({ id: "sub-2", status: "pending", artifacts: [art("instagram", "png", ["/u/NEW.png"])] }));
    await runJob(job(canvasContent, ["instagram"]));
    expect(h.findUniqueArgs).toHaveLength(1);
    expect(h.findUniqueArgs[0].where).toEqual({ id: "sub-1" });
    expect(h.findManyCalled).toBe(false);
    expect(sentTo("instagram")!.mediaUrls).not.toContain("/u/NEW.png");
  });

  it("a retry reads the same submission and sends the same files", async () => {
    await runJob(job(canvasContent, ["instagram"]));
    await runJob(job(canvasContent, ["instagram"]));
    expect(h.findUniqueArgs.map((a) => a.where.id)).toEqual(["sub-1", "sub-1"]);
    expect(h.createPost.instagram.mock.calls[1][1].mediaUrls).toEqual(h.createPost.instagram.mock.calls[0][1].mediaUrls);
  });

  it("publishes the approved snapshot's text, per-account override, alt texts, media type and comment, whatever the live post says now", async () => {
    const createComment = h.createComment;
    await runJob(job({ ...canvasContent, text: "LIVE edit", altTexts: ["live alt"], mediaType: "story", perAccount: { "a-t1": { text: "LIVE only here", commentText: "live override" } } }, ["instagram"], { commentText: "live comment" }));
    expect(sentTo("instagram")).toMatchObject({ text: "Snapshot only here", altTexts: ["snap alt"], mediaType: "reel", mediaUrls: ["/u/1.png", "/u/2.png"] });
    expect(createComment).toHaveBeenCalledTimes(1);
    expect((createComment.mock.calls[0] as unknown[])[2]).toBe("snapshot comment");
  });

  it("the snapshot's text goes to a channel with no override", async () => {
    await runJob(job({ ...canvasContent, text: "LIVE edit" }, ["instagram", "linkedin"])); // the snapshot's override is for the first account only
    expect(sentTo("linkedin")).toMatchObject({ text: "Snapshot" });
  });
});

describe("runJob: a post that is already out (post_done) never gets an unapproved first comment", () => {
  const done = (platform: string) => ({ ...target("t1", platform), status: "post_done", replyContext: JSON.stringify({ uri: "u", cid: "c" }) });
  const live = { commentText: "LIVE unreviewed comment" };
  const liveContent = { ...canvasContent, perAccount: { "a-t1": { commentText: "LIVE per-account comment" } } };

  it.each([
    ["the reference was cleared", { approvedSubmissionId: null, requiresApprovedSubmission: true }, undefined],
    ["the reference points at a missing row", { requiresApprovedSubmission: true }, () => h.subs.clear()],
    ["the submission is no longer approved", {}, () => h.subs.set("sub-1", approved({ status: "pending" }))],
  ])("%s: createComment is never called, nothing is republished, and the target fails with a reason", async (_n, patch, setup) => {
    setup?.();
    await runJob(job(liveContent, [], { ...live, ...patch, targets: [done("instagram")] }));
    expect(h.createComment).not.toHaveBeenCalled();
    expect(h.createPost.instagram).not.toHaveBeenCalled();
    const writes = written("t1");
    expect(writes.map((w) => w.status)).toEqual(["comment_failed"]);
    expect(writes[0].error).toMatch(/first comment was not added/);
    expect(writes.some((w) => w.status === "comment_done")).toBe(false);
  });

  it("a Path B post whose reference is gone never falls back to its live comment either, when the reference is bound but unusable", async () => {
    h.subs.clear();
    await runJob(job({ text: "Live", mediaUrls: ["/u/a.jpg"] }, [], { ...live, targets: [done("instagram")] }));
    expect(h.createComment).not.toHaveBeenCalled();
    expect(written("t1").map((w) => w.status)).toEqual(["comment_failed"]);
  });

  it("a valid Path A source still adds the approved snapshot's comment, not the live one", async () => {
    await runJob(job(liveContent, [], { ...live, targets: [done("instagram")] }));
    expect(h.createPost.instagram).not.toHaveBeenCalled();
    expect(h.createComment).toHaveBeenCalledTimes(1);
    expect((h.createComment.mock.calls[0] as unknown[])[2]).toBe("snapshot comment");
    expect(written("t1").map((w) => w.status)).toEqual(["comment_done"]);
  });
});

// A workspace without review: the post carries publishingSubmissionId (a publish_ready snapshot made when it was scheduled). The worker
// reads that exact row whatever Team Mode says today, and publishes the same content, comment, PDF bytes and image files as for an approved one.
describe("runJob: Path A from a publish_ready snapshot (publishingSubmissionId)", () => {
  const pub = (patch: Record<string, unknown> = {}) => ({ approvedSubmissionId: null, publishingSubmissionId: "sub-p", requiresApprovedSubmission: true, ...patch });
  beforeEach(() => {
    h.subs = new Map([["sub-p", approved({ id: "sub-p", status: "publish_ready" })]]);
  });

  it("publishes the snapshot's exact text, comment, Instagram files and LinkedIn PDF bytes, not the live post's", async () => {
    await runJob(job({ ...canvasContent, text: "LIVE edit" }, ["instagram", "linkedin"], pub({ commentText: "live comment" })));
    expect(h.findUniqueArgs.map((a) => a.where.id)).toEqual(["sub-p"]);
    expect(sentTo("instagram")).toMatchObject({ text: "Snapshot only here", mediaUrls: ["/u/1.png", "/u/2.png"], media: { kind: "image_set", slides: 2 } });
    expect(sentTo("linkedin")).toMatchObject({ text: "Snapshot", mediaUrls: [], media: { kind: "document", url: "/u/deck.pdf" } });
    expect(Buffer.from(sentTo("linkedin")!.media.file.bytes).toString()).toBe("bytes:/u/deck.pdf");
    expect((h.createComment.mock.calls[0] as unknown[])[2]).toBe("snapshot comment");
    expect(h.findManyCalled).toBe(false);
  });

  it("a retry reads the same row and sends the same files, never a newer snapshot", async () => {
    h.subs.set("sub-q", approved({ id: "sub-q", status: "publish_ready", artifacts: [art("instagram", "png", ["/u/NEW.png"])] }));
    await runJob(job(canvasContent, ["instagram"], pub()));
    await runJob(job(canvasContent, ["instagram"], pub()));
    expect(h.findUniqueArgs.map((a) => a.where.id)).toEqual(["sub-p", "sub-p"]);
    expect(h.createPost.instagram.mock.calls[1][1].mediaUrls).toEqual(["/u/1.png", "/u/2.png"]);
  });

  it("a post already out gets only the snapshot's first comment", async () => {
    const done = { ...target("t1", "instagram"), status: "post_done", replyContext: JSON.stringify({ uri: "u", cid: "c" }) };
    await runJob(job(canvasContent, [], pub({ commentText: "LIVE", targets: [done] })));
    expect(h.createPost.instagram).not.toHaveBeenCalled();
    expect((h.createComment.mock.calls[0] as unknown[])[2]).toBe("snapshot comment");
    expect(written("t1").map((w) => w.status)).toEqual(["comment_done"]);
  });

  it.each([
    ["the row is approved (the wrong kind for this pointer)", () => h.subs.set("sub-p", approved({ id: "sub-p", status: "approved" })), {}],
    ["the row is superseded", () => h.subs.set("sub-p", approved({ id: "sub-p", status: "superseded" })), {}],
    ["the row is missing", () => h.subs.clear(), {}],
    ["both pointers are set", () => h.subs.set("sub-1", approved()), { approvedSubmissionId: "sub-1" }],
  ])("fails closed when %s: nothing is published and no live fallback", async (_n, setup, patch) => {
    setup();
    await runJob(job(canvasContent, ["instagram"], pub(patch)));
    expect(h.createPost.instagram).not.toHaveBeenCalled();
    expect(written("t1").some((d) => d.status === "post_failed")).toBe(true);
  });
});

describe("runJob: Path A requires the exact approved snapshot of this design", () => {
  it.each([
    ["the post's link is gone", { text: "Caption", mediaUrls: ["/u/manual.png"] }, {}],
    ["the post links another design", { ...canvasContent, canvasInstanceId: "other" }, {}],
    ["the submission has no link", canvasContent, { canvasInstanceId: null }],
    ["the snapshot has no link", canvasContent, { content: { text: "Snapshot" } }],
    ["the snapshot links another design", canvasContent, { content: { text: "S", canvasInstanceId: "other" } }],
    ["the snapshot is not an object", canvasContent, { content: "nope" }],
    ["it belongs to another workspace", canvasContent, { workspaceId: "ws-9" }],
  ])("when %s, no channel is called", async (_n, content, patch) => {
    h.subs.set("sub-1", approved(patch));
    await runJob(job(content, ["instagram", "bluesky"], { requiresApprovedSubmission: true }));
    expect(h.createPost.instagram).not.toHaveBeenCalled();
    expect(h.createPost.bluesky).not.toHaveBeenCalled();
  });

  it("a flagged post whose reference is gone (the submission was deleted) fails closed and never publishes its live uploads", async () => {
    await runJob(job({ text: "Caption", mediaUrls: ["/u/manual.png"] }, ["instagram", "bluesky"], { requiresApprovedSubmission: true, approvedSubmissionId: null }));
    expect(h.createPost.instagram).not.toHaveBeenCalled();
    expect(h.createPost.bluesky).not.toHaveBeenCalled();
    expect(written("t1").find((d) => d.status === "post_failed")?.error).toMatch(/no approved submission/);
    expect(h.findUniqueArgs).toHaveLength(0);
  });

  it("a flagged post whose reference points at a missing row fails closed", async () => {
    h.subs.clear();
    await runJob(job(canvasContent, ["bluesky"], { requiresApprovedSubmission: true }));
    expect(h.createPost.bluesky).not.toHaveBeenCalled();
  });

  it("the approved-media reason is kept even when the text is too long for the channel", async () => {
    h.subs.clear();
    await runJob(job({ ...canvasContent, text: "x".repeat(5000) }, ["bluesky"]));
    expect(written("t1").find((d) => d.status === "post_failed")?.error).toMatch(/could not be loaded/);
  });
});

describe("runJob: Path A fails safely", () => {
  const failedBefore = (platform: string, id = "t1") => {
    expect(h.createPost[platform]).not.toHaveBeenCalled();
    const w = written(id).find((d) => d.status === "post_failed");
    expect(w?.error).toBeTruthy();
    expect(w!.error).not.toMatch(/https?:|token/i);
    return w!.error as string;
  };

  it.each([
    ["the approved submission row is gone", () => h.subs.clear()],
    ["it is not approved", () => h.subs.set("sub-1", approved({ status: "pending" }))],
    ["it belongs to another post", () => h.subs.set("sub-1", approved({ postJobId: "job-9" }))],
    ["it has no Instagram artifact", () => h.subs.set("sub-1", approved({ artifacts: [LI] }))],
    ["its Instagram artifact is a PDF", () => h.subs.set("sub-1", approved({ artifacts: [art("instagram", "pdf", ["/u/d.pdf"], 2)] }))],
    ["its artifacts are garbage", () => h.subs.set("sub-1", approved({ artifacts: "nope" }))],
    ["a file cannot be read", () => h.missing.add("/u/2.png")],
    ["the database cannot be read", () => { h.findUniqueThrows = true; }],
  ])("when %s, the target fails with a reason and the platform is not called", async (_n, setup) => {
    setup();
    await runJob(job(canvasContent, ["instagram"]));
    failedBefore("instagram");
  });

  it("a Canvas post with no reference at all fails its target", async () => {
    await runJob(job(canvasContent, ["instagram"], { approvedSubmissionId: null }));
    expect(failedBefore("instagram")).toMatch(/no approved submission/);
    expect(h.findUniqueArgs).toHaveLength(0);
  });

  it("one failing channel does not stop the other", async () => {
    h.subs.set("sub-1", approved({ artifacts: [LI] })); // no Instagram artifact: nothing approved to build Instagram from
    await runJob(job(canvasContent, ["instagram", "linkedin"]));
    expect(h.createPost.linkedin).toHaveBeenCalledTimes(1);
    failedBefore("instagram", "t1");
    expect(written("t2").some((d) => d.status === "post_done")).toBe(true);
  });
});

describe("runJob: a carousel on LinkedIn is a document, however the post got there", () => {
  const pictures = async () => {
    const sharp = (await import("sharp")).default;
    const make = (c: string) => sharp({ create: { width: 108, height: 135, channels: 3, background: c } }).png().toBuffer();
    const map = new Map<string, Buffer>([["/u/1.png", await make("#cc3333")], ["/u/2.png", await make("#33cc33")], ["/u/3.png", await make("#3333cc")]]);
    setRunnerStorage({ getBuffer: async (url: string) => { const b = map.get(url); if (!b) throw new Error("ENOENT"); return b; } } as never);
  };
  const carousel = { text: "Caption", title: "Q4 launch", mediaUrls: ["/u/1.png", "/u/2.png", "/u/3.png"] };

  it("Path B: Instagram gets the three pictures, LinkedIn one three-page document named after the post", async () => {
    await pictures();
    await runJob(job(carousel, ["instagram", "linkedin"], { approvedSubmissionId: null }));
    expect(sentTo("instagram")).toMatchObject({ mediaUrls: ["/u/1.png", "/u/2.png", "/u/3.png"] });
    expect(sentTo("instagram")!.media).toBeUndefined();
    expect(sentTo("linkedin")).toMatchObject({ mediaUrls: [], media: { kind: "document", slides: 3, title: "Q4 launch", file: { pages: 3, mimeType: "application/pdf" } } });
  });

  it("a LinkedIn account that an account group mirrors Instagram to gets the same document (the runner decides per target, not per tick)", async () => {
    await pictures();
    const mirrored = job(carousel, ["instagram", "linkedin"], { approvedSubmissionId: null }) as unknown as { targets: Array<Record<string, unknown>> };
    mirrored.targets[1].mirrored = true;
    await runJob(mirrored as never);
    expect(sentTo("linkedin")).toMatchObject({ media: { kind: "document", slides: 3 } });
  });

  it("Path A with only an Instagram package approved: LinkedIn (added by mirroring) gets a document of the approved slides", async () => {
    await pictures();
    h.subs.set("sub-1", approved({ artifacts: [art("instagram", "png", ["/u/1.png", "/u/2.png", "/u/3.png"])], content: { text: "Snapshot", title: "Approved title", canvasInstanceId: "ci1" } }));
    await runJob(job(canvasContent, ["instagram", "linkedin"]));
    expect(sentTo("instagram")).toMatchObject({ media: { kind: "image_set", urls: ["/u/1.png", "/u/2.png", "/u/3.png"] } });
    expect(sentTo("linkedin")).toMatchObject({ mediaUrls: [], media: { kind: "document", slides: 3, title: "Approved title" } });
  });

  it("a carousel with a video: LinkedIn fails with its reason and Instagram still goes out", async () => {
    await pictures();
    await runJob(job({ text: "Caption", mediaUrls: ["/u/1.png", "/u/2.png", "/u/v.mp4"] }, ["instagram", "linkedin"], { approvedSubmissionId: null }));
    expect(h.createPost.instagram).toHaveBeenCalledTimes(1);
    expect(h.createPost.linkedin).not.toHaveBeenCalled();
    const failed = written("t2").find((d) => d.status === "post_failed");
    expect(failed?.error).toMatch(/a document, which cannot hold a video/);
    expect(written("t1").some((d) => d.status === "post_done")).toBe(true);
  });

  it("a picture that cannot be read fails the LinkedIn target with its number and posts no document, no bare text", async () => {
    await pictures();
    await runJob(job({ ...carousel, mediaUrls: ["/u/1.png", "/u/gone.png"] }, ["linkedin"], { approvedSubmissionId: null }));
    expect(h.createPost.linkedin).not.toHaveBeenCalled();
    expect(written("t1").find((d) => d.status === "post_failed")?.error).toMatch(/Picture 2 of the carousel could not be read/);
  });
});

describe("runJob: Path B media", () => {
  const plain = (urls: string[]) => ({ text: "Caption", mediaUrls: urls });

  it.each([[["/u/a.jpg"]], [["/u/a.jpg", "/u/b.jpg"]]])("uses content.mediaUrls (%j) and loads no submission", async (urls) => {
    await runJob(job(plain(urls), ["instagram"], { approvedSubmissionId: null }));
    expect(sentTo("instagram")).toMatchObject({ mediaUrls: urls });
    expect(sentTo("instagram")!.media).toBeUndefined();
    expect(h.findUniqueArgs).toHaveLength(0);
  });

  it("a bound Path B reference is still checked, but the live post and comment are what goes out", async () => {
    h.subs.set("sub-1", approved({ canvasInstanceId: null, content: { text: "Old snapshot", mediaUrls: ["/u/old.png"] }, commentText: "old comment" }));
    await runJob(job({ text: "Live", mediaUrls: ["/u/a.jpg"] }, ["instagram"], { commentText: "live comment" }));
    expect(h.findUniqueArgs).toHaveLength(1);
    expect(sentTo("instagram")).toMatchObject({ text: "Live", mediaUrls: ["/u/a.jpg"] });
    expect((h.createComment.mock.calls[0] as unknown[])[2]).toBe("live comment");
  });

  it("a bound Path B reference that is not approved fails the target", async () => {
    h.subs.set("sub-1", approved({ canvasInstanceId: null, status: "pending" }));
    await runJob(job(plain(["/u/a.jpg"]), ["instagram"]));
    expect(h.createPost.instagram).not.toHaveBeenCalled();
  });

  it("text-only LinkedIn is unchanged", async () => {
    await runJob(job({ text: "Hi" }, ["linkedin"], { approvedSubmissionId: null }));
    expect(sentTo("linkedin")).toMatchObject({ text: "Hi", mediaUrls: [] });
    expect(sentTo("linkedin")!.media).toBeUndefined();
  });
});
