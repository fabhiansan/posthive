import type { FastifyInstance } from "fastify";
import { prisma } from "../lib/prisma.js";
import { getUser, getWorkspaceId, getWorkspaceRole, isContentRole, withAuth } from "../lib/auth/withAuth.js";
import { columnOfDay } from "../lib/analyticsDays.js";
import {
  buildOverview, compareWindow, monthWindow,
  type AnalyticsPlatform, type BannerAccount, type ContentRow, type DailyRow,
} from "../lib/analyticsOverview.js";
import { contentOf } from "../lib/dashboardData.js";
import { FORBIDDEN, JOB_LIMIT, PLATFORMS, inspectAccount, parseQuestion, publishedTarget } from "../lib/analyticsQuery.js";

/** Two months of days for at most a few accounts per platform. */
const DAILY_LIMIT = 4000;

export async function analyticsOverviewRoutes(app: FastifyInstance): Promise<void> {
  // GET /analytics/overview?month=YYYY-MM&platform=all|instagram|linkedin — the Overview tab, read from what the sync stored
  // (no platform is called here). Owner, admin and Marketing; the design team has no analytics.
  app.get("/analytics/overview", { preHandler: [withAuth] }, async (req, reply) => {
    const user = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if (!isContentRole(await getWorkspaceRole(user.id, workspaceId))) return reply.status(403).send(FORBIDDEN);

    const now = new Date();
    const question = parseQuestion(req.query as { month?: string; platform?: string }, now);
    if (!question.ok) return reply.status(400).send(question.body);
    const { month, platform } = question;

    const win = monthWindow(month, now);
    const cmp = compareWindow(month, now);
    const accountFilter = { workspaceId, platform: { in: PLATFORMS } };

    // Credentials are read only to ask the adapter "can this account be read, and when must it be reconnected"; they never go in the answer.
    const accounts = await prisma.account.findMany({ where: accountFilter, select: { id: true, platform: true, expiresAt: true, credentials: true } });
    const inspected = accounts.map((a) => inspectAccount(a));
    const banner: BannerAccount[] = accounts.map((a, i) => ({ platform: a.platform as AnalyticsPlatform, expiresAt: inspected[i]!.reconnectBy ?? a.expiresAt, canRead: inspected[i]!.canRead, personal: inspected[i]!.personal }));
    const published = publishedTarget(accounts.filter((_, i) => inspected[i]!.canRead).map((a) => a.id));

    const [jobs, daily, first, lastDaily, lastPost] = await Promise.all([
      prisma.postJob.findMany({
        where: { workspaceId, dryRun: false, targets: { some: { ...published, publishedAt: { gte: cmp.from, lt: win.to } } } },
        take: JOB_LIMIT,
        orderBy: { id: "asc" },
        select: {
          id: true,
          content: true,
          targets: {
            where: { ...published, publishedAt: { not: null } },
            select: {
              publishedAt: true,
              account: { select: { platform: true } },
              stats: { select: { likes: true, reposts: true, replies: true, views: true, reach: true, saves: true, clicks: true } },
            },
          },
        },
      }),
      prisma.accountDailyStats.findMany({
        where: { account: accountFilter, day: { gte: columnOfDay(cmp.fromDay), lte: columnOfDay(win.toDay) } },
        take: DAILY_LIMIT,
        select: { day: true, views: true, followersGained: true, account: { select: { platform: true } } },
      }),
      prisma.postJobTarget.aggregate({ where: { ...published, postJob: { workspaceId, dryRun: false } }, _min: { publishedAt: true } }),
      prisma.accountDailyStats.aggregate({ where: { account: accountFilter }, _max: { fetchedAt: true } }),
      prisma.postStats.aggregate({ where: { target: { ...published, postJob: { workspaceId, dryRun: false } } }, _max: { fetchedAt: true } }),
    ]);

    const contents: ContentRow[] = jobs.map((j) => ({
      id: j.id,
      content: contentOf(j.content),
      targets: j.targets.flatMap((t) => (t.publishedAt ? [{ platform: t.account.platform as AnalyticsPlatform, publishedAt: t.publishedAt, stats: t.stats }] : [])),
    }));
    const days: DailyRow[] = daily.map((d) => ({ platform: d.account.platform as AnalyticsPlatform, day: d.day.toISOString().slice(0, 10), views: d.views, followersGained: d.followersGained }));
    const newest = [lastDaily._max.fetchedAt, lastPost._max.fetchedAt].filter((d): d is Date => d !== null).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;

    return reply.send(
      buildOverview({ month, platform, now, contents, daily: days, accounts: banner, lastSyncedAt: newest, firstPublishedAt: first._min.publishedAt }),
    );
  });
}

