// What happens to a post's pictures when it goes out. The Content List's drawer and the dashboard show a published post's
// design, and a repeating post's next occurrence copies the same files. The runner used to delete the files and their
// upload rows after a post went out, which left a published post whose pictures answer 404 in the drawer.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  /** the submission the exact lookup (findUnique by id) answers */
  submission: null as null | Record<string, unknown>,
  submissionAsked: [] as unknown[],
  calls: [] as string[],
  /** what each postJobTarget.update wrote: the status and the reason a person reads in the drawer */
  targetWrites: [] as Array<Record<string, any>>,
  /** what postJob.findUnique answers: the finished post, as the runner reads it back to spawn its next repeat */
  full: null as null | Record<string, unknown>,
  created: [] as Array<Record<string, any>>,
  createPost: vi.fn(async () => ({ platformPostId: "p-1", replyContext: { uri: "u", cid: "c" } })),
  /** the target a mirroring group adds when it runs (none by default) */
  mirror: null as null | { id: string; accountId: string },
}));
// Account-group mirroring has its own tests (lib/mirroring.test.ts); here only what the runner does with the result
vi.mock("../lib/mirroring.js", () => ({
  withMirrorTargets: async (_id: string, _ws: string | null, targets: Array<Record<string, unknown>>) => {
    if (!h.mirror) return { targets, added: new Set<string>() };
    const extra = { ...targets[0], id: h.mirror.id, accountId: h.mirror.accountId, mirrored: true, account: { platform: "linkedin" } };
    return { targets: [...targets, extra], added: new Set([h.mirror.id]) };
  },
}));

vi.mock("../lib/prisma.js", () => {
  const note = (name: string, result: unknown = {}) =>
    vi.fn(async () => {
      h.calls.push(name);
      return typeof result === "function" ? (result as () => unknown)() : result;
    });
  const prisma = {
      postJob: {
        update: note("postJob.update"),
        // the claim (pending -> running) and the finalize (running -> done) each win once
        updateMany: note("postJob.updateMany", { count: 1 }),
        findFirst: note("postJob.findFirst", null),
        findUnique: note("postJob.findUnique", () => h.full),
        create: vi.fn(async (args: { data: Record<string, any> }) => {
          h.created.push(args.data);
          return { id: "next-1" };
        }),
      },
      // a plan that may post: without one, the runner reads the workspace as cancelled and spawns nothing
      workspace: { findUnique: note("workspace.findUnique", { plan: "pro", planStatus: "active", _count: { members: 1 } }) },
      postJobTarget: {
        update: vi.fn(async (args: { data: Record<string, any> }) => {
          h.calls.push("postJobTarget.update");
          h.targetWrites.push(args.data);
          return {};
        }),
        // every claim and every fenced write; the data is what a person later reads in the drawer
        updateMany: vi.fn(async (args: { where: { AND?: unknown }; data: Record<string, any> }) => {
          h.calls.push("postJobTarget.updateMany");
          if (!args.where.AND) h.targetWrites.push(args.data); // the interrupted-target sweep (AND) writes nothing here: no row is left posting
          return { count: 1 };
        }),
        // the final read selects the status; the interrupted-target read selects ids (nothing is left posting here)
        findMany: vi.fn(async (args: { select?: { status?: boolean } }) => (args?.select?.status ? [{ status: "post_done" }] : [])),
      },
      contentSubmission: {
        findUnique: vi.fn(async (args: unknown) => { h.submissionAsked.push(args); return h.submission; }),
        // the worker publishes the exact approved submission: it never searches for "the latest"
        findFirst: vi.fn(async () => { throw new Error("the worker must never search for a submission"); }),
        findMany: vi.fn(async () => { throw new Error("the worker must never search for a submission"); }),
      },
      user: { findUnique: note("user.findUnique", null) },
      upload: { deleteMany: note("upload.deleteMany") },
      $executeRaw: vi.fn(async () => 0),
      $transaction: async (fn: (tx: unknown) => unknown) => fn(prisma),
    };
  return { prisma };
});
vi.mock("../adapters/index.js", () => ({
  getAdapter: () => ({ refreshTokenIfNeeded: async (a: unknown) => a, createPost: h.createPost, createComment: vi.fn() }),
}));
vi.mock("../lib/queue.js", () => ({ schedulePostJob: vi.fn() }));
vi.mock("../lib/mailer.js", () => ({ sendPostFailedEmail: vi.fn(async () => {}) }));

import { runJob } from "./jobRunner.js";

const job = (content: object, patch: Record<string, unknown> = {}) =>
  ({
    id: "job-1",
    status: "pending",
    dryRun: false,
    userId: "u1",
    workspaceId: null,
    scheduledFor: new Date("2026-11-10T02:00:00Z"),
    commentText: null,
    content: JSON.stringify(content),
    targets: [{ id: "t1", accountId: "a1", status: "pending", attempts: 0, replyContext: null, postJobId: "job-1", account: { platform: "instagram" } }],
    ...patch,
  }) as never;

beforeEach(() => {
  h.calls = [];
  h.targetWrites = [];
  h.full = null;
  h.created = [];
  h.mirror = null;
  h.createPost.mockClear();
  h.submission = null;
  h.submissionAsked = [];
});

describe("runJob: the pictures of a post that went out", () => {
  const content = { text: "Caption", mediaUrls: ["https://pub-x.r2.dev/a.jpg", "https://pub-x.r2.dev/b.jpg"], youtubeThumbnailUrl: "https://pub-x.r2.dev/t.jpg" };

  it("keep their upload rows, so a later cleanup or a duplicate of the post still knows the files", async () => {
    await runJob(job(content));
    expect(h.createPost).toHaveBeenCalledTimes(1);
    expect(h.calls).not.toContain("upload.deleteMany");
  });

  it("the post is still marked done", async () => {
    await runJob(job(content));
    expect(h.calls.filter((c) => c === "postJob.updateMany")).toHaveLength(2); // running, then done
  });
});

describe("runJob: a repeating post's next occurrence", () => {
  const content = { text: "Caption", mediaUrls: [] };
  const finished = (patch: Record<string, unknown>) => ({
    repeatInterval: "weekly",
    repeatEndsAt: null,
    repeatParentId: null,
    scheduledFor: new Date("2026-11-10T02:00:00Z"),
    content: JSON.stringify(content),
    commentText: null,
    userId: "putri",
    workspaceId: "ws-1",
    targets: [{ accountId: "a1" }],
    ...patch,
  });

  it("went through review: the next one is a draft in review again, stamped as a first send by the same person", async () => {
    h.full = finished({ approvalStatus: "approved" });
    await runJob(job(content));
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({ status: "draft", approvalStatus: "pending", submittedById: "putri", submitCount: 1 });
    expect(h.created[0].submittedAt).toBeInstanceOf(Date);
    expect(h.created[0].scheduledFor).toEqual(new Date("2026-11-17T02:00:00Z"));
  });

  it("never needed review: the next one is queued as before, with no stamp", async () => {
    h.full = finished({ approvalStatus: null });
    await runJob(job(content));
    expect(h.created[0]).toMatchObject({ status: "pending", approvalStatus: null });
    expect(h.created[0]).not.toHaveProperty("submittedAt");
    expect(h.created[0]).not.toHaveProperty("submitCount");
  });

  it("an account a group mirrored this post to is not copied into the next one: the group decides again when it goes out", async () => {
    h.mirror = { id: "t-mirror", accountId: "a-linkedin" };
    h.full = finished({ targets: [{ id: "t1", accountId: "a1", mirrored: false }, { id: "t-mirror", accountId: "a-linkedin", mirrored: true }] });
    await runJob(job(content));
    expect(h.createPost).toHaveBeenCalledTimes(2); // it went out to the source and to the mirror
    expect((h.created[0].targets as { create: Array<{ accountId: string }> }).create).toEqual([{ accountId: "a1" }]);
  });

  it("a plain (Path B) post's next one does not share a stale Studio template link: that is copied by no one", async () => {
    h.full = finished({ content: JSON.stringify({ ...content, canvasTemplateId: "ct" }) });
    await runJob(job(content));
    expect(JSON.parse(h.created[0].content as string)).toEqual(content);
  });
});

describe("runJob: a post that does not go out says why in words a person can use", () => {
  const withPlatform = (platform: string, text: string) => {
    const j = job({ text, mediaUrls: [] }) as unknown as { targets: Array<{ account: { platform: string } }> };
    j.targets[0].account.platform = platform;
    return j as never;
  };
  const failedWith = () => h.targetWrites.find((w) => w.status === "post_failed")?.error as string | undefined;

  it("the T7 backstop: an approved Canvas design is refused for Instagram before the adapter is called", async () => {
    const design = { submissionId: "s1", mediaUrl: "/uploads/canvas-designs/s1/p.png", bytes: 1200 };
    await runJob(job({ text: "Caption", mediaUrls: [design.mediaUrl], canvasDesigns: [design] }));
    expect(h.createPost).not.toHaveBeenCalled();
    expect(failedWith()).toMatch(/Instagram.*JPEG/);
  });

  it("the report: LinkedIn answers 426 NONEXISTENT_VERSION, and the drawer gets a sentence, not the JSON", async () => {
    h.createPost.mockRejectedValueOnce(new Error('LinkedIn post failed: {"status":426,"code":"NONEXISTENT_VERSION","message":"Requested version 20251101 is not active"}'));
    await runJob(withPlatform("linkedin", "Hello"));
    expect(failedWith()).toMatch(/^LinkedIn changed how its connection works/);
    expect(failedWith()).not.toMatch(/[{}]|NONEXISTENT|426/);
  });

  it("a post too long for the platform is stopped before the platform is called, with the numbers", async () => {
    await runJob(withPlatform("linkedin", "x".repeat(3214)));
    expect(h.createPost).not.toHaveBeenCalled();
    expect(failedWith()).toBe("This post has 3,214 characters. LinkedIn allows up to 3,000. Shorten it and try again.");
  });

  it("a mirror target is held to its own platform's rules: a post that fits LinkedIn but not the mirror fails ONLY on the mirror, with its reason", async () => {
    h.mirror = { id: "t-mirror", accountId: "a-linkedin" }; // the mock gives the mirror target the "linkedin" platform
    // 3,100 characters: over LinkedIn's 3,000, fine for the Instagram source (2,200 is its limit, so use a source with room: tiktok cuts its own text)
    const j = job({ text: "x".repeat(3100), mediaUrls: [] }) as unknown as { targets: Array<{ account: { platform: string } }> };
    j.targets[0].account.platform = "tiktok";
    await runJob(j as never);
    expect(h.createPost).toHaveBeenCalledTimes(1); // the source went out
    expect(failedWith()).toMatch(/LinkedIn allows up to 3,000/); // the mirror did not, and says why
  });

  it("a post that fits goes out as before", async () => {
    await runJob(withPlatform("linkedin", "x".repeat(3000)));
    expect(h.createPost).toHaveBeenCalledTimes(1);
    expect(failedWith()).toBeUndefined();
  });

  it("a platform that cuts its own text is not refused for being long", async () => {
    await runJob(withPlatform("tiktok", "x".repeat(5000)));
    expect(h.createPost).toHaveBeenCalledTimes(1);
  });
});

describe("runJob: a Studio post publishes the files of the exact submission its admin approved", () => {
  const ig = { platform: "instagram", format: "png", slides: 1, width: 1080, height: 1080, files: ["/uploads/approved.png"] };
  const studio = { text: "Caption", mediaUrls: [] as string[], canvasInstanceId: "d1" };
  const bound = { approvedSubmissionId: "sub-1", requiresApprovedSubmission: true, workspaceId: "ws-1" };
  const approved = (patch: Record<string, unknown> = {}) => ({
    id: "sub-1", workspaceId: "ws-1", postJobId: "job-1", status: "approved", canvasInstanceId: "d1", artifacts: [ig],
    content: { text: "Caption", mediaUrls: [], canvasInstanceId: "d1" }, commentText: null, ...patch,
  });

  it("the approved package is what the channel gets: this post used to go out with NO picture (\"requires at least one image\")", async () => {
    h.submission = approved();
    await runJob(job(studio, bound));
    expect(h.createPost.mock.calls[0][1].mediaUrls).toEqual(["/uploads/approved.png"]);
  });

  it("reads the submission the post is bound to by its exact id, never the newest approved one", async () => {
    h.submission = approved();
    await runJob(job(studio, bound));
    expect(h.submissionAsked).toHaveLength(1);
    expect((h.submissionAsked[0] as { where: unknown }).where).toEqual({ id: "sub-1" });
  });

  it("a post that is not from the Studio asks for no submission and keeps its own files", async () => {
    await runJob(job({ text: "Caption", mediaUrls: ["/uploads/own.jpg"] }));
    expect(h.submissionAsked).toEqual([]);
    expect(h.createPost.mock.calls[0][1].mediaUrls).toEqual(["/uploads/own.jpg"]);
  });

  it("a Studio post bound to no approved submission fails closed: nothing is invented from its live files", async () => {
    await runJob(job({ ...studio, mediaUrls: ["/uploads/own.jpg"] }));
    expect(h.createPost).not.toHaveBeenCalled();
    expect(h.submissionAsked).toEqual([]);
  });
});