import type { FastifyInstance } from "fastify";
import { prisma } from "../lib/prisma.js";
import { getUser, getWorkspaceId, getWorkspaceRole, isContentRole, withAuth } from "../lib/auth/withAuth.js";
import { contentOf } from "../lib/dashboardData.js";
import type { AnalyticsPlatform, BannerAccount } from "../lib/analyticsOverview.js";
import { yearTo } from "../lib/analyticsPillars.js";
import { buildMirroring, mirrorsAcross, type MirrorContent } from "../lib/analyticsMirroring.js";
import { FORBIDDEN, JOB_LIMIT, PLATFORMS, inspectAccount, parseQuestion, publishedTarget } from "../lib/analyticsQuery.js";
import { lastSyncedAt } from "../lib/analyticsSync.js";

export async function analyticsMirroringRoutes(app: FastifyInstance): Promise<void> {
  // GET /analytics/mirroring?month=YYYY-MM — the Mirroring tab: the contents an account group mirrored between Instagram and LinkedIn, read
  // from what the sync stored (no platform is called here). Always both platforms. Owner, admin and Marketing; the design team has no analytics.
  app.get("/analytics/mirroring", { preHandler: [withAuth] }, async (req, reply) => {
    const user = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if (!isContentRole(await getWorkspaceRole(user.id, workspaceId))) return reply.status(403).send(FORBIDDEN);

    const now = new Date();
    const question = parseQuestion({ month: (req.query as { month?: string }).month }, now);
    if (!question.ok) return reply.status(400).send(question.body);
    const { month } = question;
    const pattern = yearTo(month); // the rows are the month, the pattern per category runs from January: one read covers both

    // Credentials are read only to ask the adapter "can this account be read, and when must it be reconnected"; they never go in the answer.
    const accounts = await prisma.account.findMany({ where: { workspaceId, platform: { in: PLATFORMS } }, select: { id: true, platform: true, expiresAt: true, credentials: true } });
    const inspected = accounts.map((a) => inspectAccount(a));
    const banner: BannerAccount[] = accounts.map((a, i) => ({ platform: a.platform as AnalyticsPlatform, expiresAt: inspected[i]!.reconnectBy ?? a.expiresAt, canRead: inspected[i]!.canRead, personal: inspected[i]!.personal }));
    const readableAccounts = accounts.filter((_, i) => inspected[i]!.canRead);
    const published = publishedTarget(readableAccounts.map((a) => a.id));

    const [jobs, first, groups, synced] = await Promise.all([
      prisma.postJob.findMany({
        where: {
          workspaceId,
          dryRun: false,
          AND: [
            { targets: { some: { ...published, mirrored: true } } },
            // a content is in the month of its FIRST channel, so a channel published later is read with it
            { targets: { some: { ...published, publishedAt: { gte: pattern.from, lt: pattern.to } } } },
          ],
        },
        take: JOB_LIMIT + 1, // one more than the cap tells us the period was cut
        orderBy: { id: "asc" },
        select: {
          id: true,
          content: true,
          targets: {
            where: { ...published, publishedAt: { not: null } },
            select: {
              publishedAt: true,
              mirrored: true,
              account: { select: { platform: true } },
              stats: { select: { likes: true, reposts: true, replies: true, views: true, reach: true, saves: true, clicks: true } },
            },
          },
        },
      }),
      prisma.postJobTarget.aggregate({ where: { ...published, postJob: { workspaceId, dryRun: false } }, _min: { publishedAt: true } }),
      // a workspace has a handful of groups: read them all to tell "nothing mirrored this month" from "nothing is set up to mirror"
      prisma.accountGroup.findMany({
        where: { workspaceId, mirroring: true, sourceAccountId: { not: null } },
        select: { sourceAccountId: true, members: { select: { accountId: true, account: { select: { platform: true } } } } },
      }),
      lastSyncedAt(workspaceId, published),
    ]);

    const cap = jobs.length > JOB_LIMIT ? JOB_LIMIT : null;
    const contents: MirrorContent[] = jobs.slice(0, JOB_LIMIT).map((j) => ({
      id: j.id,
      content: contentOf(j.content),
      targets: j.targets.flatMap((t) => (t.publishedAt ? [{ platform: t.account.platform as AnalyticsPlatform, publishedAt: t.publishedAt, mirrored: t.mirrored, stats: t.stats }] : [])),
    }));
    const setup = {
      readable: { instagram: readableAccounts.some((a) => a.platform === "instagram"), linkedin: readableAccounts.some((a) => a.platform === "linkedin") },
      mirroringGroup: mirrorsAcross(groups.map((g) => ({
        sourcePlatform: g.members.find((m) => m.accountId === g.sourceAccountId)?.account.platform ?? null,
        memberPlatforms: g.members.map((m) => m.account.platform),
      }))),
    };

    return reply.send(buildMirroring({ month, now, contents, firstPublishedAt: first._min.publishedAt, setup, cap, accounts: banner, lastSyncedAt: synced }));
  });
}
