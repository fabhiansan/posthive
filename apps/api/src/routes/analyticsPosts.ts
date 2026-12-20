import type { FastifyInstance } from "fastify";
import { prisma } from "../lib/prisma.js";
import { getUser, getWorkspaceId, getWorkspaceRole, isContentRole, withAuth } from "../lib/auth/withAuth.js";
import { contentOf } from "../lib/dashboardData.js";
import { monthWindow, type AnalyticsPlatform } from "../lib/analyticsOverview.js";
import { buildPosts, type PostContentRow } from "../lib/analyticsPosts.js";
import { FORBIDDEN, JOB_LIMIT, PLATFORMS, inspectAccount, parseQuestion, publishedTarget } from "../lib/analyticsQuery.js";

export async function analyticsPostsRoutes(app: FastifyInstance): Promise<void> {
  // GET /analytics/posts?month=YYYY-MM&platform=all|instagram|linkedin — the Posts tab: one row per content with its numbers per
  // platform, read from what the sync stored (no platform is called here). Owner, admin and Marketing; the design team has no analytics.
  app.get("/analytics/posts", { preHandler: [withAuth] }, async (req, reply) => {
    const user = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if (!isContentRole(await getWorkspaceRole(user.id, workspaceId))) return reply.status(403).send(FORBIDDEN);

    const now = new Date();
    const question = parseQuestion(req.query as { month?: string; platform?: string }, now);
    if (!question.ok) return reply.status(400).send(question.body);
    const { month, platform } = question;

    const win = monthWindow(month, now);

    // Credentials are read only to ask the adapter "can this account be read"; they never go in the answer.
    const accounts = await prisma.account.findMany({ where: { workspaceId, platform: { in: PLATFORMS } }, select: { id: true, platform: true, credentials: true } });
    const published = publishedTarget(accounts.filter((a) => inspectAccount(a).canRead).map((a) => a.id));

    const [jobs, first] = await Promise.all([
      prisma.postJob.findMany({
        // a content is in the month of its FIRST channel, so a channel published later (even in the next month) is read with it
        where: { workspaceId, dryRun: false, targets: { some: { ...published, publishedAt: { gte: win.from, lt: win.to } } } },
        take: JOB_LIMIT,
        orderBy: { id: "asc" },
        select: {
          id: true,
          content: true,
          // the designer is the person who finished the design; only a done (or resubmitted) request has one, and only the name leaves the database
          designRequest: { select: { status: true, assignee: { select: { name: true } } } },
          targets: {
            where: { ...published, publishedAt: { not: null } },
            select: {
              publishedAt: true,
              account: { select: { platform: true } },
              stats: { select: { likes: true, reposts: true, replies: true, views: true, reach: true, saves: true, clicks: true, profileVisits: true, follows: true } },
            },
          },
        },
      }),
      prisma.postJobTarget.aggregate({ where: { ...published, postJob: { workspaceId, dryRun: false } }, _min: { publishedAt: true } }),
    ]);

    const contents: PostContentRow[] = jobs.map((j) => ({
      id: j.id,
      content: contentOf(j.content),
      designPic: j.designRequest?.status === "done" || j.designRequest?.status === "revision_submitted" ? j.designRequest.assignee?.name ?? null : null,
      targets: j.targets.flatMap((t) => (t.publishedAt ? [{ platform: t.account.platform as AnalyticsPlatform, publishedAt: t.publishedAt, stats: t.stats }] : [])),
    }));

    return reply.send(buildPosts({ month, platform, now, contents, firstPublishedAt: first._min.publishedAt }));
  });
}

