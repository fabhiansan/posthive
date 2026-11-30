import type { FastifyInstance } from "fastify";
import { prisma } from "../lib/prisma.js";
import { getUser, getWorkspaceId, getWorkspaceRole, withAuth } from "../lib/auth/withAuth.js";
import {
  MY_TASK_PAGE_SIZE,
  MY_TASK_SELECT,
  allWhere,
  designReadyWhere,
  doneWhere,
  isMyTaskTab,
  mineWhere,
  myTaskOrder,
  myTaskTabWhere,
  toMyTaskItem,
  todoWhere,
  waitingWhere,
  type MyTaskCounts,
} from "../lib/myTasks.js";
import { rejectedWhere } from "../lib/reviewTasks.js";

export const MY_TASKS_FORBIDDEN = { error: "My task is Marketing's list of its own posts. The approvers and the design team have their own.", code: "FORBIDDEN" } as const;

export async function myTaskRoutes(app: FastifyInstance): Promise<void> {
  // One page of one tab of Marketing's My Task, with the numbers of the cards. Marketing (member) only, and only the person's
  // own posts: the one they wrote, sent for review, or asked a designer for. Marketing already sees every draft of the
  // workspace (jobVisibilityWhere), so the person is the only scope added here.
  app.get("/my-tasks", { preHandler: [withAuth], config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if ((await getWorkspaceRole(userId, workspaceId)) !== "member") return reply.status(403).send(MY_TASKS_FORBIDDEN);

    const query = req.query as { tab?: string; page?: string };
    const tab = isMyTaskTab(query.tab) ? query.tab : "todo";
    const now = new Date();
    const mine = { workspaceId, ...mineWhere(userId) };
    const count = (where: object) => prisma.postJob.count({ where: { AND: [mine, where] } });

    // the three tabs do not overlap (a draft goes to one place by its approval and its design request); "all" also holds the
    // plain drafts that are not due yet, so it is its own count
    const [todo, waiting, done, all, sentBack, designReady] = await Promise.all([
      count(todoWhere(now)),
      count(waitingWhere),
      count(doneWhere),
      count(allWhere(now)),
      count(rejectedWhere),
      count(designReadyWhere),
    ]);
    const counts: MyTaskCounts = { todo, waiting, done, all, sentBack, designReady };

    const total = counts[tab];
    const pageCount = Math.max(1, Math.ceil(total / MY_TASK_PAGE_SIZE));
    // a page past the end answers the last one
    const page = Math.min(Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1), pageCount);

    const rows = await prisma.postJob.findMany({
      where: { AND: [mine, myTaskTabWhere(tab, now)] },
      orderBy: myTaskOrder(tab),
      skip: (page - 1) * MY_TASK_PAGE_SIZE,
      take: MY_TASK_PAGE_SIZE,
      select: MY_TASK_SELECT,
    });
    return reply.send({ counts, tab, total, page, pageCount, pageSize: MY_TASK_PAGE_SIZE, items: rows.map(toMyTaskItem) });
  });
}
