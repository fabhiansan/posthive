import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { MANAGE_FORBIDDEN_MSG, getUser, getWorkspaceId, getWorkspaceRole, isContentRole, isManageRole, withAuth } from "../lib/auth/withAuth.js";
import { contentOf } from "../lib/dashboardData.js";
import type { AnalyticsPlatform } from "../lib/analyticsOverview.js";
import { buildPillars, parsePillarQuestion, parseTargets, readTargets, type PillarContent } from "../lib/analyticsPillars.js";
import { FORBIDDEN, JOB_LIMIT, PLATFORMS, inspectAccount, publishedTarget } from "../lib/analyticsQuery.js";

export async function analyticsPillarsRoutes(app: FastifyInstance): Promise<void> {
  // GET /analytics/pillars?month=ytd|YYYY|YYYY-MM&platform=all|instagram|linkedin — the Pillar & format tab, read from what the sync stored
  // (no platform is called here). Owner, admin and Marketing; the design team has no analytics.
  app.get("/analytics/pillars", { preHandler: [withAuth] }, async (req, reply) => {
    const user = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if (!isContentRole(await getWorkspaceRole(user.id, workspaceId))) return reply.status(403).send(FORBIDDEN);

    const now = new Date();
    const question = parsePillarQuestion(req.query as { month?: string; platform?: string }, now);
    if (!question.ok) return reply.status(400).send(question.body);
    const { period, platform } = question;

    // Credentials are read only to ask the adapter "can this account be read"; they never go in the answer.
    const accounts = await prisma.account.findMany({ where: { workspaceId, platform: { in: PLATFORMS } }, select: { id: true, platform: true, credentials: true } });
    const published = publishedTarget(accounts.filter((a) => inspectAccount(a).canRead).map((a) => a.id));

    const [jobs, first, workspace] = await Promise.all([
      prisma.postJob.findMany({
        // a content is in the period of its FIRST channel, so a channel published later (even after the period) is read with it
        where: { workspaceId, dryRun: false, targets: { some: { ...published, publishedAt: { gte: period.from, lt: period.to } } } },
        take: JOB_LIMIT + 1, // one more than the cap tells us the period was cut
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
      prisma.postJobTarget.aggregate({ where: { ...published, postJob: { workspaceId, dryRun: false } }, _min: { publishedAt: true } }),
      prisma.workspace.findUnique({ where: { id: workspaceId }, select: { pillarTargets: true } }),
    ]);

    const cap = jobs.length > JOB_LIMIT ? JOB_LIMIT : null;
    const contents: PillarContent[] = jobs.slice(0, JOB_LIMIT).map((j) => ({
      id: j.id,
      content: contentOf(j.content),
      targets: j.targets.flatMap((t) => (t.publishedAt ? [{ platform: t.account.platform as AnalyticsPlatform, publishedAt: t.publishedAt, stats: t.stats }] : [])),
    }));

    return reply.send(buildPillars({ period, platform, now, contents, firstPublishedAt: first._min.publishedAt, targets: readTargets(workspace?.pillarTargets), cap }));
  });

  // PUT /analytics/pillar-targets { targets: { Educational: 35, … } | null } — the share of posts wanted per pillar, for the whole workspace
  // and every period. Owner and admin only: Marketing reads it.
  app.put("/analytics/pillar-targets", { preHandler: [withAuth] }, async (req, reply) => {
    const user = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if (!isManageRole(await getWorkspaceRole(user.id, workspaceId))) return reply.status(403).send({ error: MANAGE_FORBIDDEN_MSG, code: "FORBIDDEN" });

    const body = parseTargets(req.body);
    if (!body.ok) return reply.status(400).send(body.body);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { pillarTargets: body.targets ?? Prisma.DbNull } });
    return reply.send({ targets: body.targets });
  });
}
