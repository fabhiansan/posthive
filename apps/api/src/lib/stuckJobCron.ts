/**
 * Stuck job recovery cron — re-enqueues pending PostJobs dropped from Redis.
 *
 * BullMQ jobs can be lost on Redis eviction or restart, leaving PostJob rows
 * with status="pending" and scheduledFor in the past with no active queue entry.
 * This cron finds them and re-enqueues via schedulePostJob().
 *
 * Runs every 5 minutes.
 */

import { prisma } from "./prisma.js";
import { postJobQueue, schedulePostJob } from "./queue.js";
import { settleInterrupted } from "../runner/jobRunner.js";

const GRACE_MINUTES = 5;
/** A run that has not touched its post for this long, with no active queue entry, died (a restart, a kill). */
const RUNNING_MINUTES = 30;

/** Running posts whose worker is gone go back to pending (their interrupted targets settled) and are queued again. */
async function recoverRunningJobs(): Promise<void> {
  const stale = await prisma.postJob.findMany({
    where: { status: "running", updatedAt: { lt: new Date(Date.now() - RUNNING_MINUTES * 60 * 1000) } },
    select: { id: true },
  });
  for (const { id } of stale) {
    try {
      // Redis unreachable (this throws) or the run is still alive: leave it alone
      if (await (await postJobQueue.getJob(id))?.isActive()) continue;
      const recovered = await prisma.$transaction(async (tx) => {
        const moved = await tx.postJob.updateMany({ where: { id, status: "running" }, data: { status: "pending" } });
        if (moved.count !== 1) return false;
        await settleInterrupted(tx, { postJobId: id });
        return true;
      });
      if (!recovered) continue;
      await postJobQueue.remove(id).catch(() => {}); // a finished queue entry with the same id would swallow the new one
      await schedulePostJob(id, new Date());
      console.log(`[stuckJobCron] recovered running job ${id}`);
    } catch (err) {
      console.error(`[stuckJobCron] failed to recover running job ${id}:`, err);
    }
  }
}

export async function recoverStuckJobs(): Promise<void> {
  await recoverRunningJobs();
  const cutoff = new Date(Date.now() - GRACE_MINUTES * 60 * 1000);

  const stuck = await prisma.postJob.findMany({
    where: {
      status: "pending",
      scheduledFor: { lte: cutoff },
    },
    select: { id: true, scheduledFor: true },
  });

  if (stuck.length === 0) return;

  console.log(`[stuckJobCron] found ${stuck.length} stuck job(s) — re-enqueuing`);

  for (const job of stuck) {
    try {
      await postJobQueue.remove(job.id).catch(() => {}); // a finished entry with the same id (kept after it completed or failed) would swallow the new one
      await schedulePostJob(job.id, job.scheduledFor!);
      console.log(`[stuckJobCron] re-enqueued job ${job.id}`);
    } catch (err) {
      console.error(`[stuckJobCron] failed to re-enqueue job ${job.id}:`, err);
    }
  }
}

export function startStuckJobCron(): void {
  // Run immediately on startup, then every 5 minutes
  recoverStuckJobs().catch((err) => console.error("[stuckJobCron] initial run failed:", err));
  setInterval(() => {
    recoverStuckJobs().catch((err) => console.error("[stuckJobCron] run failed:", err));
  }, 5 * 60 * 1000);

  console.log("[stuckJobCron] started — checking every 5 minutes");
}
