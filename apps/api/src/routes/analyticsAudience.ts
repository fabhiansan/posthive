import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { MANAGE_FORBIDDEN_MSG, getUser, getWorkspaceId, getWorkspaceRole, isContentRole, isManageRole, withAuth } from "../lib/auth/withAuth.js";
import { columnOfDay, utcDay } from "../lib/analyticsDays.js";
import { monthWindow, type AnalyticsPlatform, type BannerAccount } from "../lib/analyticsOverview.js";
import { buildAudience, parseAudienceTargets, readAudienceTargets } from "../lib/analyticsAudience.js";
import { FORBIDDEN, PLATFORMS, inspectAccount, parseQuestion, publishedTarget } from "../lib/analyticsQuery.js";
import { lastSyncedAt } from "../lib/analyticsSync.js";

/** A month of days for at most a few accounts per platform. */
const DAILY_LIMIT = 2000;

export async function analyticsAudienceRoutes(app: FastifyInstance): Promise<void> {
  // GET /analytics/audience?month=YYYY-MM — the Audience tab: new followers per day in the month, each platform's followers now and who
  // they are, read from what the sync stored (no platform is called here). Always both platforms. Owner, admin and Marketing.
  app.get("/analytics/audience", { preHandler: [withAuth] }, async (req, reply) => {
    const user = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if (!isContentRole(await getWorkspaceRole(user.id, workspaceId))) return reply.status(403).send(FORBIDDEN);

    const now = new Date();
    const question = parseQuestion({ month: (req.query as { month?: string }).month }, now);
    if (!question.ok) return reply.status(400).send(question.body);
    const { month } = question;
    const win = monthWindow(month, now);

    // Credentials are read only to ask the adapter "can this account be read, and when must it be reconnected"; they never go in the answer.
    const accounts = await prisma.account.findMany({ where: { workspaceId, platform: { in: PLATFORMS } }, select: { id: true, platform: true, expiresAt: true, credentials: true } });
    const inspected = accounts.map((a) => inspectAccount(a));
    const banner: BannerAccount[] = accounts.map((a, i) => ({ platform: a.platform as AnalyticsPlatform, expiresAt: inspected[i]!.reconnectBy ?? a.expiresAt, canRead: inspected[i]!.canRead, personal: inspected[i]!.personal }));
    const readable = accounts.filter((_, i) => inspected[i]!.canRead);
    const ids = readable.map((a) => a.id);
    const published = publishedTarget(ids);

    const [daily, audience, first, workspace, synced] = await Promise.all([
      prisma.accountDailyStats.findMany({
        where: { accountId: { in: ids }, day: { gte: columnOfDay(win.fromDay), lte: columnOfDay(win.toDay) } },
        take: DAILY_LIMIT,
        select: { day: true, followersGained: true, account: { select: { platform: true } } },
      }),
      prisma.accountAudience.findMany({
        where: { accountId: { in: ids } },
        select: { followers: true, demographics: true, demographicsAt: true, account: { select: { platform: true } } },
      }),
      prisma.postJobTarget.aggregate({ where: { ...published, postJob: { workspaceId, dryRun: false } }, _min: { publishedAt: true } }),
      prisma.workspace.findUnique({ where: { id: workspaceId }, select: { audienceTargets: true } }),
      lastSyncedAt(workspaceId, published),
    ]);

    return reply.send(buildAudience({
      month,
      now,
      daily: daily.map((d) => ({ platform: d.account.platform as AnalyticsPlatform, day: utcDay(d.day), views: null, followersGained: d.followersGained })),
      audience: audience.map((a) => ({ platform: a.account.platform as AnalyticsPlatform, followers: a.followers, demographics: a.demographics, demographicsAt: a.demographicsAt })),
      readable: { instagram: readable.some((a) => a.platform === "instagram"), linkedin: readable.some((a) => a.platform === "linkedin") },
      targets: readAudienceTargets(workspace?.audienceTargets),
      accounts: banner,
      lastSyncedAt: synced,
      firstPublishedAt: first._min.publishedAt,
    }));
  });

  // PUT /analytics/audience-targets { targets: { industries: ["urn:li:industry:56"], seniorities: ["urn:li:seniority:5"] } | null } — the
  // workspace's target market (LinkedIn codes, so a renamed industry still matches). Owner and admin only: Marketing reads it.
  app.put("/analytics/audience-targets", { preHandler: [withAuth] }, async (req, reply) => {
    const user = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if (!isManageRole(await getWorkspaceRole(user.id, workspaceId))) return reply.status(403).send({ error: MANAGE_FORBIDDEN_MSG, code: "FORBIDDEN" });

    const body = parseAudienceTargets(req.body);
    if (!body.ok) return reply.status(400).send(body.body);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { audienceTargets: body.targets ? { ...body.targets } : Prisma.DbNull } });
    return reply.send({ targets: body.targets });
  });
}
