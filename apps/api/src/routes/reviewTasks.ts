import type { FastifyInstance } from "fastify";
import { prisma } from "../lib/prisma.js";
import { getUser, getWorkspaceId, requireManageRole, withAuth } from "../lib/auth/withAuth.js";
import {
  REVIEW_PAGE_SIZE,
  REVIEW_SELECT,
  bucketReview,
  isReviewTab,
  reviewOrder,
  reviewTabWhere,
  toReviewItem,
  urgentWhere,
  wibWeekStart,
  type ReviewCounts,
} from "../lib/reviewTasks.js";

export async function reviewTaskRoutes(app: FastifyInstance): Promise<void> {
  // One page of one tab of the approver's My Task, with the numbers of the cards. Owner and admin only: nobody else
  // answers a review. Owner and admin already see every post in review, sent back or approved (jobVisibilityWhere), so
  // the workspace is the only scope here.
  app.get("/review-tasks", { preHandler: [withAuth], config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    const forbidden = await requireManageRole(userId, workspaceId);
    if (forbidden) return reply.status(403).send(forbidden);

    const query = req.query as { tab?: string; page?: string };
    const tab = isReviewTab(query.tab) ? query.tab : "pending";
    const now = new Date();

    // three counts on the (workspace, approvalStatus) index; the tabs come out of the first
    const [groups, approvedThisWeek, urgent] = await Promise.all([
      prisma.postJob.groupBy({ by: ["status", "approvalStatus"], where: { workspaceId, ...reviewTabWhere("all") }, _count: true }),
      prisma.postJob.count({ where: { workspaceId, approvalStatus: "approved", reviewedAt: { gte: wibWeekStart(now) } } }),
      prisma.postJob.count({ where: { workspaceId, ...urgentWhere(now) } }),
    ]);
    const counts: ReviewCounts = { ...bucketReview(groups), approvedThisWeek, urgent };

    const total = counts[tab];
    const pageCount = Math.max(1, Math.ceil(total / REVIEW_PAGE_SIZE));
    // a page past the end answers the last one
    const page = Math.min(Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1), pageCount);

    const rows = await prisma.postJob.findMany({
      where: { workspaceId, ...reviewTabWhere(tab) },
      orderBy: reviewOrder(tab),
      skip: (page - 1) * REVIEW_PAGE_SIZE,
      take: REVIEW_PAGE_SIZE,
      select: REVIEW_SELECT,
    });
    return reply.send({ counts, tab, total, page, pageCount, pageSize: REVIEW_PAGE_SIZE, items: rows.map(toReviewItem) });
  });
}
