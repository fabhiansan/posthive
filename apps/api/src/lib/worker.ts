/**
 * BullMQ worker — processes post-jobs queue.
 *
 * When BullMQ fires a job, the worker:
 *   1. Loads the full PostJob + targets from Prisma
 *   2. Hands it to the existing runJob() state machine
 *
 * BullMQ handles retries automatically (3 attempts, exponential backoff)
 * if runJob() throws. Per-target errors are handled inside runJob() and
 * persisted to PostJobTarget.error — they don't throw up to the worker.
 */

import * as Sentry from "@sentry/node";
import { Worker } from "bullmq";
import { prisma } from "./prisma.js";
import { type PostJobPayload } from "./queue.js";
import { runJob, settleInterrupted } from "../runner/jobRunner.js";

const connection = { url: process.env.REDIS_URL! };

/** One transaction: the post leaves "running" only together with its interrupted and pending targets being settled. A failure inside rolls
 *  all of it back, so the post stays running and the stuck-job cron recovers it (never a failed post with posting/pending targets). */
async function failAbandonedRun(postJobId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const failed = await tx.postJob.updateMany({ where: { id: postJobId, status: "running" }, data: { status: "failed" } });
    if (failed.count !== 1) return;
    await settleInterrupted(tx, { postJobId });
    await tx.postJobTarget.updateMany({
      where: { postJobId, status: "pending" },
      data: { status: "post_failed", error: "Something went wrong on our side before this post was sent, so nothing was published. Send it again." },
    });
  });
}

export function startWorker(): void {
  const worker = new Worker<PostJobPayload>(
    "post-jobs",
    async (job) => {
      const { postJobId } = job.data;

      const postJob = await prisma.postJob.findUnique({
        where: { id: postJobId },
        include: { targets: { include: { account: true } } },
      });

      if (!postJob) {
        // Job was deleted before it fired — nothing to do
        console.warn(`[worker] PostJob ${postJobId} not found in DB — skipping`);
        return;
      }

      if (postJob.status !== "pending") {
        // Already ran (e.g. manually triggered or duplicate) — skip
        console.warn(`[worker] PostJob ${postJobId} status is "${postJob.status}" — skipping`);
        return;
      }

      console.log(`[worker] processing PostJob ${postJobId}`);
      try {
        await runJob(postJob);
      } catch (err) {
        console.error(`[worker] runJob threw for PostJob ${postJobId}:`, err);
        Sentry.captureException(err, { tags: { component: "worker" }, extra: { postJobId } });
        // Only a run that holds the claim (running) may fail the post. One that threw before claiming leaves it pending, so the BullMQ
        // retry still runs it; a run that lost the claim touches nothing.
        await failAbandonedRun(postJobId).catch((e) => console.error(`[worker] could not settle PostJob ${postJobId}:`, e));
        throw err;
      }
    },
    {
      connection,
      concurrency: 3, // reduced from 5 — saves ~100MB at low traffic
    }
  );

  worker.on("completed", (job) => {
    console.log(`[worker] job ${job.data.postJobId} completed`);
  });

  worker.on("failed", (job, err) => {
    console.error(`[worker] job ${job?.data.postJobId} failed:`, err.message);
    Sentry.captureException(err, {
      tags: { component: "worker" },
      extra: { postJobId: job?.data.postJobId },
    });
  });

  console.log("[worker] started — waiting for jobs");
}
