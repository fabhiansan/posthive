// The e-mail to the owners and admins when Marketing sends posts for approval. The bell notification (lib/notifications.ts)
// is the record; this is the nudge. It never fails the send: a missing key, a refused mail or a broken lookup is logged and
// reported, and the post stays in review for the approver to find in the bell and in My Task.
import * as Sentry from "@sentry/node";
import { prisma } from "./prisma.js";
import { MANAGE_ROLES } from "./auth/withAuth.js";
import { channelsOf } from "./contentList.js";
import { contentOf, realDate, text, titleOf } from "./dashboardData.js";
import { sendReviewSubmittedEmail, type ReviewEmailPost } from "./mailer.js";

/** Owners and admins of a workspace are a handful; the same cap as the bell. */
const ADMINS_MAX = 100;
const EXCERPT_MAX = 200;

const wibWhen = (d: Date): string => `${d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Jakarta" })} WIB`;

const fail = (what: string, err: unknown) => {
  console.warn(`[review-email] ${what}:`, (err as Error).message);
  Sentry.captureException(err, { tags: { component: "review-email" } });
};

export async function emailAdminsReviewSubmitted(workspaceId: string, postIds: string[], senderId: string): Promise<void> {
  if (postIds.length === 0) return;
  try {
    const [admins, jobs, sender] = await Promise.all([
      // the sender is left out: an admin who sends a post (approval off for them) needs no nudge about their own send
      prisma.workspaceMember.findMany({
        where: { workspaceId, role: { in: [...MANAGE_ROLES] }, userId: { not: senderId } },
        take: ADMINS_MAX,
        select: { user: { select: { email: true, name: true } } },
      }),
      prisma.postJob.findMany({
        where: { id: { in: postIds }, workspaceId },
        select: { id: true, content: true, scheduledFor: true, targets: { select: { account: { select: { platform: true } } } } },
      }),
      prisma.user.findUnique({ where: { id: senderId }, select: { name: true } }),
    ]);
    const posts: ReviewEmailPost[] = jobs.map((j) => {
      const content = contentOf(j.content);
      const date = realDate(j.scheduledFor);
      return {
        id: j.id,
        title: titleOf(content),
        when: date ? wibWhen(date) : null,
        channels: channelsOf(content, j.targets),
        format: content.format === "single" || content.format === "carousel" ? content.format : null,
        excerpt: text(content.text).slice(0, EXCERPT_MAX),
      };
    });
    if (posts.length === 0) return;
    // One after the other: Resend allows about 2 requests a second, and a workspace has a handful of approvers, so a parallel
    // burst only buys refusals. One admin's refused mail never stops the others'.
    for (const m of admins) {
      if (!m.user.email) continue;
      await sendReviewSubmittedEmail(m.user.email, { senderName: sender?.name ?? "A teammate", posts }).catch((err) => fail(`could not mail ${m.user.email}`, err));
    }
  } catch (err) {
    fail("could not prepare the e-mail", err);
  }
}
