/**
 * Creates the review slide targets of PENDING submissions that were sent before targets existed (docs/comments/02).
 * Dry run by default: nothing is written without --apply. Only ReviewSlideTarget rows are inserted (one transaction per submission);
 * a submission that already has ANY target row, or whose post no longer agrees with its snapshot, is skipped and logged. No sourceKey.
 * Safe to run twice: the second run finds the rows and skips them.
 *
 * Usage (from apps/api, DATABASE_URL set like the API):
 *   pnpm review:backfill-targets            # report only
 *   pnpm review:backfill-targets --apply    # write the targets
 */
import "dotenv/config";
import { PrismaClient, type Prisma } from "@prisma/client";
import { runBackfill, type BackfillRow, type BackfillStore } from "../lib/reviewTargetBackfill.js";

const prisma = new PrismaClient();

const SELECT = {
  id: true, workspaceId: true, postJobId: true, status: true, content: true, canvasInstanceId: true, instanceVersion: true, artifacts: true,
  _count: { select: { reviewTargets: true } },
  postJob: { select: { workspaceId: true, status: true, approvalStatus: true, content: true, designSource: true, requiresApprovedSubmission: true, designRequest: { select: { id: true } } } },
} satisfies Prisma.ContentSubmissionSelect;
type Loaded = Prisma.ContentSubmissionGetPayload<{ select: typeof SELECT }>;

const toRow = (s: Loaded): BackfillRow => ({
  submission: { id: s.id, workspaceId: s.workspaceId, postJobId: s.postJobId, status: s.status, content: s.content, canvasInstanceId: s.canvasInstanceId, instanceVersion: s.instanceVersion, artifacts: s.artifacts, targetCount: s._count.reviewTargets },
  post: s.postJob && {
    workspaceId: s.postJob.workspaceId, status: s.postJob.status, approvalStatus: s.postJob.approvalStatus, content: s.postJob.content,
    designSource: s.postJob.designSource, requiresApprovedSubmission: s.postJob.requiresApprovedSubmission, hasDesignRequest: s.postJob.designRequest !== null,
  },
});

const store: BackfillStore = {
  async listPending(after, take) {
    const rows = await prisma.contentSubmission.findMany({ where: { status: "pending", ...(after ? { id: { gt: after } } : {}) }, orderBy: { id: "asc" }, take, select: SELECT });
    return rows.map(toRow);
  },
  apply: (id, decide) => prisma.$transaction(async (tx) => {
    const fresh = await tx.contentSubmission.findUnique({ where: { id }, select: SELECT });
    if (!fresh) return { plan: { action: "skip" as const, reason: "NOT_PENDING" as const, detail: "the submission is gone" }, rows: 0 };
    const row = toRow(fresh);
    const plan = decide(row);
    if (plan.action !== "create") return { plan, rows: 0 };
    const { count } = await tx.reviewSlideTarget.createMany({
      data: plan.drafts.map((d) => ({ workspaceId: row.submission.workspaceId, postJobId: row.submission.postJobId, submissionId: id, ...d })),
      skipDuplicates: true,
    });
    return { plan, rows: count };
  }),
};

const apply = process.argv.includes("--apply");
console.log(apply ? "Backfilling review targets (--apply)" : "Dry run: nothing is written (use --apply)");
try {
  const s = await runBackfill(store, { apply, log: (l) => console.log(l) });
  console.log(`scanned=${s.scanned} already=${s.already} planned=${s.planned} created=${s.created} rows=${s.rows} failed=${s.failed}`);
  for (const [reason, n] of Object.entries(s.skipped)) console.log(`skipped ${reason}=${n}`);
  if (s.failed > 0) process.exitCode = 1;
} catch (e) {
  console.error(`Backfill stopped: ${e instanceof Error ? e.name : "error"}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
