import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { getUser, getWorkspaceAccess, getWorkspaceId, isDraftVisibleTo, jobVisibilityWhere, withAuth } from "../lib/auth/withAuth.js";
import { bucketJobCounts, jobFilterWhere, type JobCounts } from "../lib/jobFilters.js";
import { CALENDAR_LIMIT, MAX_CALENDAR_DAYS, QUARTER_LIMIT, addDays, isDateKey, rangeWhere, wibStart } from "../lib/dashboardData.js";
import { LIST_PAGE_MAX, LIST_PAGE_SIZE, toDetail, toListItem } from "../lib/contentList.js";
import { isQuarterKey, quarterCounts, quarterKey, quarterWhere, type QuarterKey } from "../lib/quarter.js";
import { historyOf } from "../lib/postActivity.js";

const LIST_SELECT = {
  id: true,
  status: true,
  approvalStatus: true,
  scheduledFor: true,
  content: true,
  targets: { select: { account: { select: { platform: true } } } },
} satisfies Prisma.PostJobSelect;

const DETAIL_SELECT = {
  id: true,
  status: true,
  approvalStatus: true,
  scheduledFor: true,
  content: true,
  commentText: true,
  createdAt: true,
  userId: true,
  reviewNote: true,
  reviewedAt: true,
  requiresApprovedSubmission: true,
  approvedSubmissionId: true,
  publishingSubmissionId: true,
  designSource: true,
  submissions: { orderBy: { number: "desc" }, select: { id: true, number: true, status: true, artifacts: true, canvasInstanceId: true } },
  reviewedBy: { select: { name: true } },
  user: { select: { name: true } },
  targets: { select: { id: true, status: true, error: true, account: { select: { platform: true, displayName: true } } } },
  designRequest: { select: { status: true, deadline: true, doneAt: true, brief: true, referenceUrl: true, sentAt: true, figmaUrl: true, designerNote: true, revisionNote: true, history: true, assignee: { select: { name: true } } } },
} satisfies Prisma.PostJobSelect;

/**
 * Who made the SOURCE template of the Canvas design a Path A post was built from: instance -> pinned revision -> template design ->
 * its Template's creator, else the template design's own createdByUserId. Never the instance's creator (that is Marketing), the
 * post's owner, a reviewer or a design-request assignee. Two reads at most, whatever the post; null when anything is missing.
 * shortcut: a name is read as it is NOW (a user who left or was renamed shows as such or as null), nothing is snapshotted.
 */
async function canvasDesignerName(job: { content: string; requiresApprovedSubmission?: boolean; approvedSubmissionId?: string | null; publishingSubmissionId?: string | null; submissions?: { id: string; canvasInstanceId: string | null }[] }, workspaceId: string): Promise<string | null> {
  let linked: unknown;
  try { linked = (JSON.parse(job.content) as { canvasInstanceId?: unknown } | null)?.canvasInstanceId; } catch { linked = undefined; }
  const fromContent = typeof linked === "string" && linked ? linked : null;
  // Path A only: the flag, or a Canvas design the post was opened from. An approved submission alone proves nothing.
  if (job.requiresApprovedSubmission !== true && !fromContent) return null;
  const subs = job.submissions ?? [];
  const instanceId = fromContent
    ?? subs.find((s) => s.id === (job.approvedSubmissionId ?? job.publishingSubmissionId) && s.canvasInstanceId)?.canvasInstanceId
    ?? subs.find((s) => s.canvasInstanceId)?.canvasInstanceId
    ?? null;
  if (!instanceId) return null;
  const source = (await prisma.design.findFirst({
    where: { id: instanceId, workspaceId, kind: "instance" },
    select: { baseRevision: { select: { design: { select: { createdByUserId: true, template: { select: { user: { select: { name: true } } } } } } } } },
  }))?.baseRevision?.design;
  if (!source) return null;
  if (source.template?.user?.name) return source.template.user.name;
  if (!source.createdByUserId) return null;
  return (await prisma.user.findUnique({ where: { id: source.createdByUserId }, select: { name: true } }))?.name ?? null;
}

/** The plan a posts list is about, with who imported it and how many of its posts this person sees. */
async function planCard(workspaceId: string, visible: Prisma.PostJobWhereInput, id: string) {
  const plan = await prisma.contentPlan.findFirst({
    where: { id, workspaceId },
    select: { id: true, name: true, fileName: true, importedAt: true, importedBy: { select: { name: true, avatarUrl: true } } },
  });
  if (!plan) return null;
  const count = await prisma.postJob.count({ where: { AND: [visible, { planId: id }] } });
  return { id: plan.id, name: plan.name, fileName: plan.fileName, importedAt: plan.importedAt.toISOString(), importedBy: plan.importedBy, count };
}

/** The where of a status filter: `{}` for "all", null when it is not a filter we know. */
const filterWhereOf = (filter: string): Prisma.PostJobWhereInput | null => (filter === "all" ? {} : jobFilterWhere(filter));

/** How many quarter pills the list draws: the newest ones. Older plans are reached from Plan Quartal (?plan=). */
const PILLS_MAX = 8;

export async function jobsListRoutes(app: FastifyInstance): Promise<void> {
  // One page of the Content List: the rows of a status filter, soonest first (drafts with no date last), with the
  // count of every filter. The role decides which drafts are visible (the Posts page's rule), so a count here is
  // a count there. The list is about ONE QUARTER (`quarter=2026-Q1`, the one we are in, or the newest with posts, when it is
  // left out) or ONE PLAN (`plan=<id>`, from Plan Quartal): the rows and the counts follow it. `meta=1` also answers the quarter
  // pills and the plan card: the page asks once per scope, not on every page turn. The one exception is `filter=rejected` with neither
  // `quarter` nor `plan`: it spans ALL quarters (rows, counts), answers `quarter: null` and no plan card; the pills still list the quarters.
  app.get(
    "/jobs/list",
    { preHandler: [withAuth], config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const { id: userId } = getUser(req);
      const workspaceId = getWorkspaceId(req);
      const query = req.query as { filter?: string; page?: string; limit?: string; meta?: string; quarter?: string; plan?: string };

      const filter = query.filter ?? "all";
      const filterWhere = filterWhereOf(filter);
      if (!filterWhere) return reply.status(400).send({ error: "Unknown filter.", code: "INVALID_FILTER" });
      if (query.quarter !== undefined && !isQuarterKey(query.quarter)) return reply.status(400).send({ error: "The quarter must look like 2026-Q1.", code: "INVALID_QUARTER" });
      const size = Math.min(Math.max(Math.trunc(Number(query.limit)) || LIST_PAGE_SIZE, 1), LIST_PAGE_MAX);

      const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
      const visible: Prisma.PostJobWhereInput = { workspaceId, AND: [jobVisibilityWhere(role, userId, approvalRequired)] };
      const now = new Date();

      // shortcut: the quarters come from the dates of the posts this person sees (at most QUARTER_LIMIT), counted here; fine for a
      // team's plans, move to a grouped query when a workspace holds more
      const needQuarters = query.meta === "1" || (query.quarter === undefined && !query.plan && filter !== "rejected");
      const dates = needQuarters ? (await prisma.postJob.findMany({ where: visible, select: { scheduledFor: true }, orderBy: { scheduledFor: "desc" }, take: QUARTER_LIMIT })).map((d) => d.scheduledFor) : [];
      const all = quarterCounts(dates, now);
      // "Sent back" is about work that needs a person, whatever quarter it was planned for: with no plan and no quarter asked for, that
      // filter looks across all quarters (quarter null, no plan card). An explicit quarter or plan keeps its own scope.
      const acrossQuarters = filter === "rejected" && !query.plan && query.quarter === undefined;
      let quarter: QuarterKey | null = null;
      if (!query.plan && !acrossQuarters) quarter = (query.quarter as QuarterKey | undefined) ?? (all.find((q) => q.count > 0 && q.key === quarterKey(now)) ?? all.find((q) => q.count > 0) ?? all[0]).key;

      const base: Prisma.PostJobWhereInput = { AND: [visible, ...(acrossQuarters ? [] : [query.plan ? { planId: query.plan } : quarterWhere(quarter as QuarterKey, now)])] };

      const groups = await prisma.postJob.groupBy({ by: ["status", "approvalStatus"], where: base, _count: true });
      const counts = bucketJobCounts(groups);
      const total = filter === "all" ? counts.all : counts[filter as keyof JobCounts];
      const pageCount = Math.max(1, Math.ceil(total / size));
      const page = Math.min(Math.max(Math.trunc(Number(query.page)) || 1, 1), pageCount);

      const rows = await prisma.postJob.findMany({
        where: { AND: [base, filterWhere] },
        orderBy: [{ scheduledFor: { sort: "asc", nulls: "last" } }, { id: "asc" }],
        skip: (page - 1) * size,
        take: size,
        select: LIST_SELECT,
      });

      let meta = {};
      if (query.meta === "1") {
        // the plan of a quarter: the one most of its posts came in with
        let planId = query.plan ?? null;
        if (!planId && !acrossQuarters) {
          const byPlan = await prisma.postJob.groupBy({ by: ["planId"], where: { AND: [base, { planId: { not: null } }] }, _count: true });
          planId = byPlan.sort((x, y) => y._count - x._count)[0]?.planId ?? null;
        }
        const pills = all.slice(0, PILLS_MAX);
        if (quarter && !pills.some((p) => p.key === quarter)) pills.push({ key: quarter, count: all.find((p) => p.key === quarter)?.count ?? 0 });
        meta = { quarters: pills, plan: planId ? await planCard(workspaceId, visible, planId) : null };
      }

      return reply.send({ items: rows.map(toListItem), total, page, pageSize: size, pageCount, counts, quarter, ...meta });
    },
  );

  // The posts of a range of days (a month grid is at most 42), for the calendar view of the list: the same rows as
  // /jobs/list, cut by the same status filter and visibility. `next` and `prev` are the closest dated posts outside the
  // range: the Day view names the next one, and a calendar whose month is empty jumps to one of them.
  app.get(
    "/jobs/calendar",
    { preHandler: [withAuth], config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const { id: userId } = getUser(req);
      const workspaceId = getWorkspaceId(req);
      const query = req.query as { filter?: string; from?: string; to?: string; quarter?: string; plan?: string };

      const filterWhere = filterWhereOf(query.filter ?? "all");
      if (!filterWhere) return reply.status(400).send({ error: "Unknown filter.", code: "INVALID_FILTER" });
      const { from, to } = query;
      if (!isDateKey(from) || !isDateKey(to)) {
        return reply.status(400).send({ error: "from and to must be days like 2026-11-09.", code: "INVALID_RANGE" });
      }
      if (to < from || addDays(from, MAX_CALENDAR_DAYS - 1) < to) {
        return reply.status(400).send({ error: `The range must be 1 to ${MAX_CALENDAR_DAYS} days.`, code: "INVALID_RANGE" });
      }

      if (query.quarter !== undefined && !isQuarterKey(query.quarter)) return reply.status(400).send({ error: "The quarter must look like 2026-Q1.", code: "INVALID_QUARTER" });

      const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
      // the same scope as the list: one plan, or one quarter, when the page asks for it (none: every quarter, which is also what the
      // list's rejected filter without a scope shows)
      const scope: Prisma.PostJobWhereInput = query.plan ? { planId: query.plan } : query.quarter ? quarterWhere(query.quarter as QuarterKey) : {};
      const base: Prisma.PostJobWhereInput = { AND: [{ workspaceId, AND: [jobVisibilityWhere(role, userId, approvalRequired)] }, filterWhere, scope] };
      const closest = (scheduledFor: Prisma.DateTimeNullableFilter, sort: "asc" | "desc") =>
        prisma.postJob.findFirst({
          where: { AND: [base, { scheduledFor }] },
          orderBy: [{ scheduledFor: sort }, { id: sort }],
          select: LIST_SELECT,
        });

      // one more than the limit tells us there were more
      const [rows, next, prev] = await Promise.all([
        prisma.postJob.findMany({
          where: rangeWhere(base, from, to),
          orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
          take: CALENDAR_LIMIT + 1,
          select: LIST_SELECT,
        }),
        closest({ gte: wibStart(addDays(to, 1)) }, "asc"),
        closest({ lt: wibStart(from) }, "desc"),
      ]);
      const truncated = rows.length > CALENDAR_LIMIT;
      return reply.send({
        from,
        to,
        items: (truncated ? rows.slice(0, CALENDAR_LIMIT) : rows).map(toListItem),
        truncated,
        next: next ? toListItem(next) : null,
        prev: prev ? toListItem(prev) : null,
      });
    },
  );

  // One post for the drawer. A draft the role may not see answers 404, as GET /jobs/:id does: no probing by id.
  app.get(
    "/jobs/:id/detail",
    { preHandler: [withAuth], config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const { id: userId } = getUser(req);
      const workspaceId = getWorkspaceId(req);
      const { id } = req.params as { id: string };

      const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
      const job = await prisma.postJob.findFirst({ where: { id, workspaceId }, select: DETAIL_SELECT });
      if (!job || !isDraftVisibleTo(role, userId, job, approvalRequired)) return reply.status(404).send({ error: "Job not found" });
      // `mine`: the server lets a person delete or retry only their own post (an admin any), so the drawer offers those
      // only on posts that are theirs. Editing and submitting a draft is open to the team: it is not about who made it.
      const history = await historyOf(role, workspaceId, id);
      // A name that cannot be read never fails the drawer.
      const designer = await canvasDesignerName(job, workspaceId).catch((err) => { req.log.warn({ err }, "canvas designer lookup failed"); return null; });
      // approvalRequired is today's policy, for display only: how a Canvas post is published follows its own pointer, never this.
      return reply.send({ ...toDetail(job), approvalRequired, canvasDesignerName: designer, mine: job.userId === userId, ...(history ? { history } : {}) });
    },
  );
}
