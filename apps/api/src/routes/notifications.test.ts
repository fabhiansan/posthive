// The bell and the drawer: every role reads only its own rows of the workspace, and nothing else.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ fn: string; args: unknown }>,
  rows: [] as unknown[],
  unread: 0,
  marked: 1,
}));

vi.mock("../lib/prisma.js", () => {
  const record = (fn: string, result: () => unknown) =>
    vi.fn(async (args: unknown) => {
      h.calls.push({ fn, args });
      return result();
    });
  return {
    prisma: {
      notification: {
        findMany: record("findMany", () => h.rows),
        count: record("count", () => h.unread),
        updateMany: record("updateMany", () => ({ count: h.marked })),
      },
    },
  };
});
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async () => {},
  getUser: () => ({ id: "rina" }),
  getWorkspaceId: () => "ws-1",
}));

import { notificationRoutes } from "./notifications.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(notificationRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.calls = [];
  h.rows = [];
  h.unread = 0;
  h.marked = 1;
});

const call = (fn: string) => h.calls.filter((c) => c.fn === fn);
const argsOf = (c: { args: unknown }) => c.args as Record<string, any>;
const MINE = { userId: "rina", workspaceId: "ws-1" };

describe("GET /notifications", () => {
  it("reads the latest fifty rows of this person in this workspace, newest first, and the unread count of all of them", async () => {
    h.unread = 7;
    const res = await app.inject({ method: "GET", url: "/notifications" });
    expect(res.json()).toEqual({ items: [], unread: 7 });
    expect(argsOf(call("findMany")[0])).toMatchObject({ where: MINE, take: 50, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    expect(argsOf(call("count")[0]).where).toEqual({ ...MINE, readAt: null });
  });

  it("sends the post's title and picture (read from the post), who did it, and the reviewer's note only for a post sent back", async () => {
    h.rows = [
      { id: "n1", kind: "post_sent_back", postJobId: "p1", readAt: null, createdAt: new Date("2026-11-13T03:24:00Z"), actor: { name: "Putri A." }, postJob: { content: JSON.stringify({ title: "Backcasting", mediaUrls: ["/uploads/a.png"], designCopy: "secret" }), reviewNote: "Make the timeline readable" } },
      { id: "n2", kind: "design_done", postJobId: "p2", readAt: new Date("2026-11-12T09:40:00Z"), createdAt: new Date("2026-11-12T09:00:00Z"), actor: null, postJob: { content: JSON.stringify({ title: "Platform" }), reviewNote: "left over from an old review" } },
    ];
    const res = await app.inject({ method: "GET", url: "/notifications" });
    expect(res.json().items).toEqual([
      { id: "n1", kind: "post_sent_back", postId: "p1", title: "Backcasting", thumbnail: "/uploads/a.png", by: "Putri A.", note: "Make the timeline readable", read: false, at: "2026-11-13T03:24:00.000Z" },
      { id: "n2", kind: "design_done", postId: "p2", title: "Platform", thumbnail: null, by: null, note: null, read: true, at: "2026-11-12T09:00:00.000Z" },
    ]);
    expect(res.body).not.toContain("secret");
  });

  it("a post sent back shows the excerpt stored on the row (a later rejection cannot overwrite it); a row with no note still reads the live reviewNote", async () => {
    const at = new Date("2026-11-13T03:24:00Z");
    const postJob = { content: JSON.stringify({ title: "T" }), reviewNote: "Slide 1: the NEWER rejection" };
    h.rows = [
      { id: "n1", kind: "post_sent_back", postJobId: "p1", readAt: null, createdAt: at, actor: null, note: "Slide 2: the older rejection", postJob },
      { id: "n2", kind: "post_sent_back", postJobId: "p1", readAt: null, createdAt: at, actor: null, note: null, postJob },
      { id: "n3", kind: "post_sent_back", postJobId: "p1", readAt: null, createdAt: at, actor: null, note: "x".repeat(400), postJob },
    ];
    const items = (await app.inject({ method: "GET", url: "/notifications" })).json().items;
    expect(items.map((i: { note: string }) => i.note)).toEqual(["Slide 2: the older rejection", "Slide 1: the NEWER rejection", "x".repeat(300)]);
  });
});

describe("GET /notifications: the picture of the post", () => {
  const art = (platform: string, format: string, files: string[]) => ({ platform, format, slides: files.length, width: 1080, height: 1350, files });
  const sub = (id: string, status: string, artifacts: unknown[]) => ({ id, number: 1, status, artifacts, canvasInstanceId: null });
  const row = (content: object, postJob: Record<string, unknown> = {}) => ({
    id: "n", kind: "design_done", postJobId: "p", readAt: null, createdAt: new Date("2026-11-13T03:24:00Z"), actor: null,
    postJob: { content: JSON.stringify(content), reviewNote: null, approvalStatus: null, approvedSubmissionId: null, publishingSubmissionId: null, submissions: [], ...postJob },
  });
  const thumb = async (r: unknown) => {
    h.rows = [r];
    return (await app.inject({ method: "GET", url: "/notifications" })).json().items[0].thumbnail;
  };

  it("asks for the pointers and the submissions the Content List previews", async () => {
    await app.inject({ method: "GET", url: "/notifications" });
    expect(argsOf(call("findMany")[0]).select.postJob.select).toEqual({
      content: true, reviewNote: true, approvalStatus: true, approvedSubmissionId: true, publishingSubmissionId: true,
      submissions: { orderBy: { number: "desc" }, select: { id: true, number: true, status: true, artifacts: true, canvasInstanceId: true } },
    });
  });

  it("Path A: the approved submission's first picture (Instagram's pack first), never its PDF", async () => {
    const approved = sub("s1", "approved", [art("linkedin", "pdf", ["/uploads/li.pdf"]), art("linkedin", "png", ["/uploads/li1.png"]), art("instagram", "png", ["/uploads/ig1.png", "/uploads/ig2.png"])]);
    expect(await thumb(row({ canvasInstanceId: "c" }, { approvalStatus: "approved", approvedSubmissionId: "s1", submissions: [sub("s2", "pending", [art("instagram", "png", ["/uploads/other.png"])]), approved] }))).toBe("/uploads/ig1.png");
  });

  it("Path A: a submission with only a PDF falls to the Studio export's first slide, and a pending one is previewed while waiting", async () => {
    const content = { canvasInstanceId: "c", canvasExport: { instanceId: "c", version: 1, format: "carousel", slides: 2, files: [
      { format: "pdf", mediaUrl: "/uploads/d.pdf" }, { format: "png", mediaUrl: "/uploads/s2.png", slide: 2 }, { format: "png", mediaUrl: "/uploads/s1.png", slide: 1 },
    ] } };
    expect(await thumb(row(content, { approvalStatus: "pending", submissions: [sub("s1", "pending", [art("linkedin", "pdf", ["/uploads/li.pdf"])])] }))).toBe("/uploads/s1.png");
    expect(await thumb(row(content))).toBe("/uploads/s1.png");
    expect(await thumb(row({ canvasInstanceId: "c" }, { approvalStatus: "pending", submissions: [sub("s1", "pending", [art("instagram", "jpeg", ["/uploads/p1.jpg", "/uploads/p2.jpg"])])] }))).toBe("/uploads/p1.jpg");
  });

  it("Path A scheduled without review: its publish_ready snapshot", async () => {
    const snap = sub("s1", "publish_ready", [art("instagram", "png", ["/uploads/ready.png"])]);
    expect(await thumb(row({ canvasInstanceId: "c" }, { publishingSubmissionId: "s1", submissions: [snap] }))).toBe("/uploads/ready.png");
    // a pointer that names no such submission shows nothing of the others
    expect(await thumb(row({ canvasInstanceId: "c" }, { publishingSubmissionId: "gone", submissions: [snap] }))).toBeNull();
  });

  it("Path A direct upload: a picture is its own thumbnail; a video shows its stored still, never the video, and null without one", async () => {
    expect(await thumb(row({ mediaUrls: ["/uploads/a.jpg"] }))).toBe("/uploads/a.jpg");
    const video = { mediaUrls: ["/uploads/v.mp4"], videoPosters: { "/uploads/v.mp4": "/uploads/v-poster.jpg" } };
    expect(await thumb(row(video))).toBe("/uploads/v-poster.jpg");
    expect(await thumb(row({ mediaUrls: ["/uploads/v.mp4"] }))).toBeNull();
    // a video listed first, a picture second: the picture wins
    expect(await thumb(row({ ...video, mediaUrls: ["/uploads/v.mp4", "/uploads/a.jpg"] }))).toBe("/uploads/a.jpg");
    // a still that is itself a video, or a map for another video, is no picture
    expect(await thumb(row({ mediaUrls: ["/uploads/v.mp4"], videoPosters: { "/uploads/v.mp4": "/uploads/other.mp4" } }))).toBeNull();
    expect(await thumb(row({ mediaUrls: ["/uploads/v.mp4"], videoPosters: { "/uploads/x.mp4": "/uploads/p.jpg" } }))).toBeNull();
  });

  it("Path B: the post's own picture, with no artifacts", async () => {
    expect(await thumb(row({ designFigmaUrl: "https://www.figma.com/file/abc", mediaUrls: ["/uploads/b.jpeg"] }, { submissions: [sub("s1", "pending", [])] }))).toBe("/uploads/b.jpeg");
  });

  it("a deleted post has none, and an address that is not a stored picture is never sent", async () => {
    expect(await thumb({ ...row({}), postJob: null, title: "Gone" })).toBeNull();
    for (const bad of ["javascript:alert(1)", "/uploads/a/b/c.png", "/canvas/assets/x/content", "/uploads/../x.png"]) {
      const content = { canvasExport: { instanceId: "c", version: 1, files: [{ format: "png", mediaUrl: bad, slide: 1 }] } };
      expect(await thumb(row(content, { approvalStatus: "pending", submissions: [sub("s1", "pending", [art("instagram", "png", [bad])])] }))).toBeNull();
    }
  });
});

describe("the bell", () => {
  it("unread-count is one count of this person's unread rows", async () => {
    h.unread = 3;
    expect((await app.inject({ method: "GET", url: "/notifications/unread-count" })).json()).toEqual({ unread: 3 });
    expect(argsOf(call("count")[0]).where).toEqual({ ...MINE, readAt: null });
  });
});

describe("marking read", () => {
  it("read-all marks only this person's unread rows of this workspace", async () => {
    const res = await app.inject({ method: "POST", url: "/notifications/read-all" });
    expect(res.json()).toEqual({ marked: 1 });
    const q = argsOf(call("updateMany")[0]);
    expect(q.where).toEqual({ ...MINE, readAt: null });
    expect(q.data.readAt).toBeInstanceOf(Date);
  });

  it("one row is marked only when it is this person's: another person's id changes nothing", async () => {
    h.marked = 0;
    const res = await app.inject({ method: "POST", url: "/notifications/someone-elses/read" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ marked: 0 });
    expect(argsOf(call("updateMany")[0]).where).toEqual({ ...MINE, id: "someone-elses", readAt: null });
  });
});
