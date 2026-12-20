// What the e-mails say and where their logo comes from. The logo used to point at a fixed address on another domain that
// answered 404, so no inbox showed it; it must come from the address the web app really runs on (WEB_URL).
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  // stubbed, not set: put back after this file so no other test file sees them
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("WEB_URL", "https://marketing.example.com/");
  return { send: vi.fn(async (_mail: { html: string; subject: string }) => ({ id: "m1" } as unknown)) };
});

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: h.send };
  },
}));

import { sendDay3NudgeEmail, sendPasswordResetEmail, sendReviewSubmittedEmail, sendWelcomeEmail } from "./mailer.js";

const lastHtml = () => (h.send.mock.calls.at(-1)?.[0] as { html: string }).html;

beforeEach(() => h.send.mockClear());
afterAll(() => vi.unstubAllEnvs());

describe("the logo and the footer link", () => {
  it("come from WEB_URL, never from the old domain", async () => {
    await sendWelcomeEmail("a@b.co", "Ica");
    const html = lastHtml();
    expect(html).toContain('<img src="https://marketing.example.com/lilt-icon.png"');
    expect(html).toContain('<a href="https://marketing.example.com" style="color:#555;">marketing.example.com</a>');
    expect(html).not.toContain("posthive.co");
  });

  it("every e-mail uses the same shell", async () => {
    await sendPasswordResetEmail("a@b.co", "https://marketing.example.com/reset-password?token=x");
    expect(lastHtml()).toContain("https://marketing.example.com/lilt-icon.png");
    expect(lastHtml()).not.toContain("posthive.co");
  });
});

describe("what the e-mails promise", () => {
  it("the welcome e-mail says multiple platforms and names the two that work, not 14", async () => {
    await sendWelcomeEmail("a@b.co", "Ica");
    const html = lastHtml();
    expect(html).toContain("Schedule posts to multiple platforms from one place.");
    expect(html).toContain("LinkedIn and Instagram</strong> are ready to connect.");
    expect(html).not.toMatch(/14 platforms|Bluesky|Mastodon|Discord/);
  });

  it("the day-3 reminder names LinkedIn and Instagram only", async () => {
    await sendDay3NudgeEmail("a@b.co", "Ica");
    const html = lastHtml();
    expect(html).toContain("LinkedIn and Instagram</strong> from one place.");
    expect(html).not.toMatch(/14 platforms|YouTube|TikTok|Bluesky/);
  });
});

describe("the e-mail to the approvers about posts waiting for approval", () => {
  const base = { senderName: "Putri", posts: [{ id: "p1", title: "When Data Leads", when: "Thu, 7 Mar 2030, 08:00 WIB", channels: ["linkedin"], format: "carousel" as const, excerpt: "Most regional monitoring fails." }] };

  it("names the sender and the post, and the button opens that post in the Content List", async () => {
    await sendReviewSubmittedEmail("admin@x.co", base);
    const mail = h.send.mock.calls.at(-1)![0] as { html: string; subject: string };
    expect(mail.subject).toBe("Putri sent “When Data Leads” for approval — Lilt");
    expect(mail.html).toContain("When Data Leads");
    expect(mail.html).toContain("Most regional monitoring fails.");
    expect(mail.html).toContain("LinkedIn");
    expect(mail.html).toContain('href="https://marketing.example.com/review?job=p1"');
  });

  it("text people typed reaches the page escaped", async () => {
    await sendReviewSubmittedEmail("admin@x.co", { senderName: "<b>Putri</b>", posts: [{ ...base.posts[0], title: "<script>x</script>", excerpt: "a & b <i>" }] });
    const html = lastHtml();
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>Putri</b>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).toContain("a &amp; b &lt;i&gt;");
  });

  it("several posts become one e-mail: a list, with the button going to the review queue", async () => {
    const more = { ...base.posts[0], id: "p2", title: "Second post" };
    await sendReviewSubmittedEmail("admin@x.co", { ...base, posts: [base.posts[0], more] });
    const mail = h.send.mock.calls.at(-1)![0] as { html: string; subject: string };
    expect(mail.subject).toBe("Putri sent 2 posts for approval — Lilt");
    expect(mail.html).toContain("When Data Leads");
    expect(mail.html).toContain("Second post");
    expect(mail.html).toContain('href="https://marketing.example.com/tasks"');
  });

  it("a mail Resend refuses (it answers {error}, it does not throw) is a failure the caller can see", async () => {
    h.send.mockResolvedValueOnce({ error: { name: "validation_error", message: "bad from" } } as never);
    await expect(sendReviewSubmittedEmail("admin@x.co", base)).rejects.toThrow(/bad from/);
  });
});
