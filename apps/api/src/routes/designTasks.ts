import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { designHistory } from "../lib/designHistory.js";
import { getUser, getWorkspaceId, getWorkspaceRole, withAuth } from "../lib/auth/withAuth.js";
import { contentOf, titleOf } from "../lib/dashboardData.js";
import {
  NOTE_MAX,
  TASK_PAGE_SIZE,
  TASK_SELECT,
  countTasks,
  isTaskTab,
  taskBase,
  taskOrder,
  taskTabWhere,
  toTaskDetail,
  toTaskItem,
  type TaskPreview,
} from "../lib/designTasks.js";
import { checkFigmaLink } from "../lib/figmaCheck.js";
import { isFigmaDesignUrl } from "../lib/figmaLink.js";
import { sendDesignDoneEmail, sendDesignResubmittedEmail } from "../lib/mailer.js";
import { REVIEW_CATEGORIES } from "../lib/reviewReject.js";
import { publicReviewTarget } from "../lib/reviewTargets.js";
import { notify } from "../lib/notifications.js";
import { logActivity } from "../lib/postActivity.js";
import { CLEARED_REVIEW, hasStaleReview } from "../lib/jobEditRules.js";

const FORBIDDEN = { error: "My Task is for the design team.", code: "FORBIDDEN" } as const;
const NOT_FOUND = { error: "Task not found", code: "NOT_FOUND" } as const;
/** An author whose account is gone (same word as the review page). */
const FORMER_MEMBER = "Former member";
const TASK_DONE = { error: "This design was already sent to Marketing.", code: "TASK_DONE" } as const;

/** "" and null clear the saved link; anything else is a Figma file, design, prototype or board link. */
const maybeFigma = z
  .string()
  .trim()
  .max(500)
  .nullish()
  .refine((v) => !v || isFigmaDesignUrl(v), "Use a Figma link, like https://www.figma.com/design/…");
const note = z.string().trim().max(NOTE_MAX).nullish();

export async function designTaskRoutes(app: FastifyInstance): Promise<void> {
  // Everything here is the design team's, and only for the tasks sent to the person asking: every query below carries
  // `assigneeId: me`, so a task of another designer is a 404, not a 403 (it does not say the post exists). This does NOT
  // widen isDraftVisibleTo: the post is read through the task, and only as the fields of lib/designTasks.ts.
  async function designerOnly(req: FastifyRequest, reply: FastifyReply) {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if ((await getWorkspaceRole(userId, workspaceId)) !== "designer") {
      reply.status(403).send(FORBIDDEN);
      return null;
    }
    return { userId, workspaceId };
  }

  // One page of one tab of My Task, with the counts of the cards. Soonest deadline first (none last), the Done tab newest first.
  app.get("/design-tasks", { preHandler: [withAuth], config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const who = await designerOnly(req, reply);
    if (!who) return;
    const query = req.query as { tab?: string; page?: string };
    const tab = isTaskTab(query.tab) ? query.tab : "all";

    const counts = await countTasks(prisma, who.workspaceId, who.userId);
    const total = { all: counts.assigned + counts.progress + counts.done, assigned: counts.assigned, progress: counts.progress, done: counts.done }[tab];
    const pageCount = Math.max(1, Math.ceil(total / TASK_PAGE_SIZE));
    // a page past the end answers the last one
    const page = Math.min(Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1), pageCount);

    const rows = await prisma.designRequest.findMany({
      where: { ...taskBase(who.workspaceId, who.userId), ...taskTabWhere(tab) },
      orderBy: taskOrder(tab),
      skip: (page - 1) * TASK_PAGE_SIZE,
      take: TASK_PAGE_SIZE,
      select: TASK_SELECT,
    });
    return reply.send({ counts, tab, total, page, pageCount, pageSize: TASK_PAGE_SIZE, items: rows.map(toTaskItem) });
  });

  // One task: what Marketing wrote about the post and the design, and the designer's own saved link and note.
  app.get("/design-tasks/:postId", { preHandler: [withAuth], config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const who = await designerOnly(req, reply);
    if (!who) return;
    const { postId } = req.params as { postId: string };
    const row = await prisma.designRequest.findFirst({
      where: { ...taskBase(who.workspaceId, who.userId), postJobId: postId, status: { in: ["sent", "done", "revision_submitted"] } },
      select: TASK_SELECT,
    });
    if (!row) return reply.status(404).send(NOT_FOUND);
    return reply.send({ task: toTaskDetail(row), preview: await rejectedPreview(postId, who.workspaceId) });
  });

  // "Is this link something Marketing can open?" for the line under the field. Figma's own answer, never saved.
  app.post("/design-tasks/check-link", { preHandler: [withAuth], config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const who = await designerOnly(req, reply);
    if (!who) return;
    const body = z.object({ url: z.string().trim().max(500) }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: "url is required", code: "VALIDATION" });
    return reply.send(await checkFigmaLink(body.data.url));
  });

  // Save draft: the designer's own link and note. Marketing sees nothing until Mark as done. Only while the task is open.
  app.put(
    "/design-tasks/:postId/draft",
    { preHandler: [withAuth], config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const who = await designerOnly(req, reply);
      if (!who) return;
      const { postId } = req.params as { postId: string };
      const parsed = z.object({ figmaUrl: maybeFigma, note }).safeParse(req.body);
      if (!parsed.success) return reply.status(400).send({ error: "Use a Figma link, like https://www.figma.com/design/… and a note of at most 2000 characters.", code: "VALIDATION" });

      const data = { figmaUrl: parsed.data.figmaUrl || null, designerNote: parsed.data.note || null };
      // the write itself refuses a task that is not open and mine, so a Mark as done at the same moment cannot be overwritten
      const { count } = await prisma.designRequest.updateMany({
        where: { ...taskBase(who.workspaceId, who.userId), postJobId: postId, status: "sent" },
        data,
      });
      if (count === 0) {
        const exists = await prisma.designRequest.findFirst({ where: { ...taskBase(who.workspaceId, who.userId), postJobId: postId, status: { in: ["done", "revision_submitted"] } }, select: { id: true } });
        return exists ? reply.status(409).send(TASK_DONE) : reply.status(404).send(NOT_FOUND);
      }
      return reply.send({ ok: true });
    },
  );

  // Mark as done: the link is checked again (a pasted link can change between the check and the click), the task is locked,
  // the link becomes the post's design link, and Marketing is told.
  app.post(
    "/design-tasks/:postId/done",
    { preHandler: [withAuth], config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const who = await designerOnly(req, reply);
      if (!who) return;
      const { postId } = req.params as { postId: string };
      const parsed = z.object({ figmaUrl: z.string().trim().min(1).max(500), note }).safeParse(req.body);
      if (!parsed.success) return reply.status(400).send({ error: "Add the Figma link to your design.", code: "FIGMA_FORMAT" });

      const check = await checkFigmaLink(parsed.data.figmaUrl);
      if (check.state === "format") return reply.status(400).send({ error: "Use a Figma link, like https://www.figma.com/design/… (file, design, proto or board).", code: "FIGMA_FORMAT" });
      if (check.state === "private") {
        return reply.status(422).send({ error: "Figma can't open this link. Set sharing to \"Anyone with the link can view\", then try again.", code: "FIGMA_PRIVATE" });
      }

      const task = await prisma.designRequest.findFirst({
        where: { ...taskBase(who.workspaceId, who.userId), postJobId: postId, status: { in: ["sent", "done", "revision_submitted"] } },
        select: { status: true, createdById: true, postJob: { select: { id: true, content: true, userId: true } } },
      });
      if (!task) return reply.status(404).send(NOT_FOUND);
      if (task.status !== "sent") return reply.status(409).send(TASK_DONE);

      const figmaUrl = parsed.data.figmaUrl;
      // "initial": the first answer (task done). "revision": the answer to Marketing's revision request, so the post stays in
      // Revision Required and the request is revision_submitted, not done. null: the task changed under us.
      const answered = await prisma.$transaction(async (tx): Promise<"initial" | "revision" | null> => {
        await tx.$queryRaw`SELECT id FROM "PostJob" WHERE id = ${postId} AND "workspaceId" = ${who.workspaceId} FOR UPDATE`;
        const current = await tx.designRequest.findFirst({ where: { ...taskBase(who.workspaceId, who.userId), postJobId: postId, status: "sent" }, select: { history: true, revisionNote: true, postJob: { select: { content: true, approvalStatus: true, approvedSubmissionId: true } } } });
        if (!current) return null;
        const revision = Boolean(current.revisionNote?.trim());
        const actor = await tx.user.findUnique({ where: { id: who.userId }, select: { name: true } });
        const history = designHistory(current.history, true);
        history.push({ kind: "submitted", at: new Date().toISOString(), by: actor?.name ?? null, byUserId: who.userId, figmaUrl, note: parsed.data.note || null });
        const { count } = await tx.designRequest.updateMany({
          where: { ...taskBase(who.workspaceId, who.userId), postJobId: postId, status: "sent" },
          // a revision keeps doneAt as it is (null: the request was reopened) and never says "done"
          data: { status: revision ? "revision_submitted" : "done", ...(revision ? {} : { doneAt: new Date() }), figmaUrl, designerNote: parsed.data.note || null, revisionNote: null, history: history.map((e) => ({ ...e })) },
        });
        if (count === 0) return null;
        // a revision answer touches only the link: the post stays rejected, with its note, reviewer and submission pointers
        await tx.postJob.update({ where: { id: postId }, data: { content: JSON.stringify({ ...contentOf(current.postJob.content), designFigmaUrl: figmaUrl }), ...(!revision && hasStaleReview(current.postJob) ? CLEARED_REVIEW : {}) } });
        return revision ? "revision" : "initial";
      });
      if (!answered) return reply.status(409).send(TASK_DONE);
      // the designer filled the post's design link: the history says who
      await logActivity({ workspaceId: who.workspaceId, postJobId: postId, actorId: who.userId, entries: [{ action: answered === "revision" ? "design_resubmitted" : "design_saved" }] });

      // Marketing: the person who sent the request, else the post's author
      const recipientId = task.createdById ?? task.postJob.userId;
      const title = titleOf(contentOf(task.postJob.content));
      await notify([{ workspaceId: who.workspaceId, userId: recipientId, kind: answered === "revision" ? "design_resubmitted" : "design_done", postJobId: postId, actorId: who.userId }]);
      void sendDoneEmail(recipientId, who.userId, { postId, title, note: parsed.data.note || null }, answered === "revision");

      return reply.send({ ok: true, title: check.state === "valid" ? check.title : null, checked: check.state === "valid" });
    },
  );
}

/**
 * The latest rejected submission of the post with its slide targets and pins, read-only, for the designer's task page. Same order,
 * author names and fallback as the review page (routes/reviewPage.ts); never the content, artifacts, channels or any author id.
 */
async function rejectedPreview(postJobId: string, workspaceId: string): Promise<TaskPreview | null> {
  const sub = await prisma.contentSubmission.findFirst({
    where: { postJobId, workspaceId, status: "changes_requested" },
    orderBy: [{ number: "desc" }, { submittedAt: "desc" }],
    select: { id: true, number: true, submittedAt: true },
  });
  if (!sub) return null;
  const rows = await prisma.reviewSlideTarget.findMany({
    where: { submissionId: sub.id, workspaceId },
    orderBy: { position: "asc" },
    select: {
      id: true, position: true, kind: true, mediaUrl: true, posterUrl: true, width: true, height: true, sourceKey: true,
      comments: { select: { id: true, body: true, categories: true, authorId: true, createdAt: true, anchorX: true, anchorY: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    },
  });
  const authorIds = [...new Set(rows.flatMap((r) => r.comments.map((c) => c.authorId)))];
  const users = authorIds.length ? await prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name?.trim() || FORMER_MEMBER]));
  return {
    submissionId: sub.id,
    number: sub.number,
    submittedAt: sub.submittedAt.toISOString(),
    targets: rows.map(publicReviewTarget),
    comments: rows.flatMap((r) =>
      r.comments.map((c) => ({
        id: c.id, targetId: r.id, position: r.position, body: c.body, categories: REVIEW_CATEGORIES.filter((k) => c.categories.includes(k)),
        authorName: names.get(c.authorId) ?? FORMER_MEMBER, createdAt: c.createdAt.toISOString(), anchorX: c.anchorX ?? null, anchorY: c.anchorY ?? null,
      })),
    ),
  };
}

/** Fire and forget: an e-mail that cannot be sent never undoes the design. */
async function sendDoneEmail(recipientId: string, designerId: string, a: { postId: string; title: string; note: string | null }, resubmitted = false): Promise<void> {
  try {
    const [to, designer] = await Promise.all([
      prisma.user.findUnique({ where: { id: recipientId }, select: { email: true } }),
      prisma.user.findUnique({ where: { id: designerId }, select: { name: true } }),
    ]);
    if (!to?.email) return;
    await (resubmitted ? sendDesignResubmittedEmail : sendDesignDoneEmail)(to.email, { postTitle: a.title, designerName: designer?.name ?? "A designer", postId: a.postId, note: a.note });
  } catch (err) {
    console.warn(`[design-tasks] could not send the done e-mail for ${a.postId}:`, (err as Error).message);
  }
}
