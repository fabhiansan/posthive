// The e-mail to the approvers when Marketing sends posts for approval. It never fails the send: a missing key, a refused
// mail or a broken lookup is logged and the bell notification stays as the fallback.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  admins: [] as { user: { email: string | null; name: string } }[],
  posts: [] as Record<string, unknown>[],
  sender: { name: "Putri" } as { name: string } | null,
  sent: [] as { to: string; a: { posts: { id: string; title: string; when: string | null }[]; senderName: string } }[],
  /** how many sends are running at the same moment, and the most there ever were */
  running: 0,
  peak: 0,
  findAdminsError: null as Error | null,
  captured: [] as unknown[],
}));

vi.mock("./prisma.js", () => ({
  prisma: {
    workspaceMember: {
      findMany: vi.fn(async () => {
        if (h.findAdminsError) throw h.findAdminsError;
        return h.admins;
      }),
    },
    postJob: { findMany: vi.fn(async () => h.posts) },
    user: { findUnique: vi.fn(async () => h.sender) },
  },
}));
vi.mock("./mailer.js", () => ({
  sendReviewSubmittedEmail: vi.fn(async (to: string, a: { posts: { id: string; title: string; when: string | null }[]; senderName: string }) => {
    h.running++;
    h.peak = Math.max(h.peak, h.running);
    await new Promise((r) => setTimeout(r, 1)); // a real send takes time: parallel sends would overlap here
    h.running--;
    h.sent.push({ to, a });
  }),
}));
vi.mock("@sentry/node", () => ({ captureException: (e: unknown) => h.captured.push(e) }));

import { emailAdminsReviewSubmitted } from "./reviewEmail.js";

const post = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  content: JSON.stringify({ title: `Post ${id}`, text: "Caption of the post.", format: "carousel" }),
  scheduledFor: new Date("2030-03-07T01:00:00Z"),
  targets: [{ account: { platform: "linkedin" } }],
  ...patch,
});

beforeEach(() => {
  h.admins = [{ user: { email: "admin@x.co", name: "Dewi" } }, { user: { email: "owner@x.co", name: "Budi" } }];
  h.posts = [post("p1")];
  h.sender = { name: "Putri" };
  h.sent = [];
  h.running = 0;
  h.peak = 0;
  h.findAdminsError = null;
  h.captured = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("emailAdminsReviewSubmitted", () => {
  it("sends one e-mail to each owner and admin, naming the sender", async () => {
    await emailAdminsReviewSubmitted("ws-1", ["p1"], "u-marketing");
    expect(h.sent.map((s) => s.to)).toEqual(["admin@x.co", "owner@x.co"]);
    expect(h.sent[0].a.senderName).toBe("Putri");
    expect(h.sent[0].a.posts).toMatchObject([{ id: "p1", title: "Post p1" }]);
  });

  it("a bulk send is one e-mail per admin with every post in it, not one per post", async () => {
    h.posts = [post("p1"), post("p2"), post("p3")];
    await emailAdminsReviewSubmitted("ws-1", ["p1", "p2", "p3"], "u-marketing");
    expect(h.sent).toHaveLength(2);
    expect(h.sent[0].a.posts.map((p) => p.id)).toEqual(["p1", "p2", "p3"]);
  });

  it("sends to the admins one after the other, never in a parallel burst (Resend allows about 2 a second)", async () => {
    h.admins = [1, 2, 3, 4].map((n) => ({ user: { email: `a${n}@x.co`, name: `A${n}` } }));
    await emailAdminsReviewSubmitted("ws-1", ["p1"], "u-marketing");
    expect(h.sent.map((s) => s.to)).toEqual(["a1@x.co", "a2@x.co", "a3@x.co", "a4@x.co"]);
    expect(h.peak).toBe(1);
  });

  it("a post with no date, or the epoch (the app's \"no date yet\"), says no date instead of 1970", async () => {
    h.posts = [post("p1", { scheduledFor: null }), post("p2", { scheduledFor: new Date(0) }), post("p3")];
    await emailAdminsReviewSubmitted("ws-1", ["p1", "p2", "p3"], "u-marketing");
    expect(h.sent[0].a.posts.map((p) => p.when)).toEqual([null, null, "Thu, 7 Mar 2030, 08:00 WIB"]);
  });

  it("skips an admin with no e-mail address and sends nothing when no post is left", async () => {
    h.admins = [{ user: { email: null, name: "No mail" } }, { user: { email: "admin@x.co", name: "Dewi" } }];
    await emailAdminsReviewSubmitted("ws-1", ["p1"], "u-marketing");
    expect(h.sent.map((s) => s.to)).toEqual(["admin@x.co"]);
    h.sent = [];
    h.posts = [];
    await emailAdminsReviewSubmitted("ws-1", ["p1"], "u-marketing");
    expect(h.sent).toHaveLength(0);
  });

  it("never throws: a refused mail is logged and reported, and the other admins still get theirs", async () => {
    const { sendReviewSubmittedEmail } = await import("./mailer.js");
    vi.mocked(sendReviewSubmittedEmail).mockRejectedValueOnce(new Error("resend down")); // the first admin's mail is refused
    await expect(emailAdminsReviewSubmitted("ws-1", ["p1"], "u-marketing")).resolves.toBeUndefined();
    expect(h.sent.map((s) => s.to)).toEqual(["owner@x.co"]);
    expect(h.captured).toHaveLength(1);
  });

  it("never throws when the lookup itself breaks", async () => {
    h.findAdminsError = new Error("db down");
    await expect(emailAdminsReviewSubmitted("ws-1", ["p1"], "u-marketing")).resolves.toBeUndefined();
    expect(h.sent).toHaveLength(0);
    expect(h.captured).toHaveLength(1);
  });

  it("the sender's own e-mail is not among the admins (an admin who is also the sender is not mailed about their own send)", async () => {
    await emailAdminsReviewSubmitted("ws-1", ["p1"], "u-marketing");
    const { prisma } = await import("./prisma.js");
    const args = vi.mocked(prisma.workspaceMember.findMany).mock.calls.at(-1)![0] as { where: { userId?: { not: string }; role: { in: string[] } } };
    expect(args.where.role.in).toEqual(["owner", "admin"]);
    expect(args.where.userId).toEqual({ not: "u-marketing" });
  });
});
