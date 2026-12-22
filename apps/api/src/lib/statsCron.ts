/**
 * Analytics sync — runs at 00:00 and 12:00 UTC. Instagram and LinkedIn only (the Analytics page shows nothing else).
 *
 * Two jobs, each one pass:
 *  1. Posts: the lifetime numbers of every published Instagram / LinkedIn target go into PostStats. A post with no numbers yet is taken
 *     up to 90 days after it went out (this is also the one-time backfill of posts that went out before Analytics existed); a post that
 *     has numbers is refreshed while it is younger than 30 days and its numbers are older than 11 hours.
 *  2. Accounts: each connected account's own numbers per day go into AccountDailyStats. A new account gets its history (Instagram keeps 30
 *     days of followers, LinkedIn 12 months; we take 90 for LinkedIn), later runs read again from 3 days before the newest stored day,
 *     because the platforms correct the last two days after the fact. Then the account's followers now (AccountAudience): the total every
 *     run, who they are once a day (they change slowly, and Meta is up to 48 hours behind). The platforms keep no history of these.
 *
 * What a platform did not give is stored as null, never 0, and a write never turns a number we have into null. Other platforms' PostStats
 * rows are left alone and no longer refreshed.
 */

import cron from "node-cron";
import type { Account, Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { adapters } from "../adapters/index.js";
import type { AudienceResult, DailyStat, Demographics, PlatformAdapter } from "../adapters/types.js";
import { addDays, columnOfDay, utcDay } from "./analyticsDays.js";
import { PUBLISHED_STATUSES } from "./analyticsOverview.js";

export const ANALYTICS_PLATFORMS = ["instagram", "linkedin"] as const;
const RECENCY_MS = 11 * 60 * 60 * 1000; // skip targets synced within 11h
const REFRESH_DAYS = 30; // a post younger than this is refreshed
const FIRST_FETCH_DAYS = 90; // a post with no numbers yet is taken up to this old
const DAILY_BACKFILL_DAYS: Record<string, number> = { instagram: 30, linkedin: 90 };
const DAILY_REREAD_DAYS = 3;
const BATCH = 5; // concurrent platform API calls
const BATCH_DELAY_MS = 300; // pause between batches (rate-limit headroom)
const PAGE_SIZE = 500;
const DAY_MS = 86_400_000;
const DEMOGRAPHICS_EVERY_MS = 20 * 60 * 60 * 1000; // with a run every 12 hours: once a day, and again soon after a missed run

let isRunning = false;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runStatsCronNow(): Promise<void> {
  if (isRunning) {
    console.log("[stats-cron] previous run still in progress, skipping tick");
    return;
  }
  isRunning = true;
  try {
    await syncPostStats();
    await syncAccountDaily();
  } finally {
    isRunning = false;
  }
}

/** The numbers of the targets that are due, written to PostStats. */
export async function syncPostStats(now: number = Date.now()): Promise<{ ok: number; fail: number; total: number }> {
  const recentCutoff = new Date(now - RECENCY_MS);
  const where = {
    status: { in: PUBLISHED_STATUSES },
    platformPostId: { not: null },
    account: { platform: { in: [...ANALYTICS_PLATFORMS] } },
    postJob: { dryRun: false }, // a dry run has a made-up post id: the platform would be asked about it for 90 days
    OR: [
      { stats: null, publishedAt: { gte: new Date(now - FIRST_FETCH_DAYS * DAY_MS) } },
      { stats: { fetchedAt: { lt: recentCutoff } }, publishedAt: { gte: new Date(now - REFRESH_DAYS * DAY_MS) } },
    ],
  };
  let ok = 0, fail = 0, total = 0;
  let cursor: string | undefined;

  // Cursor-paginated loop — never loads more than PAGE_SIZE rows at once
  for (;;) {
    const page = await prisma.postJobTarget.findMany({
      where,
      orderBy: { id: "asc" },
      take: PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, platformPostId: true, account: true },
    });
    if (!page.length) break;
    cursor = page[page.length - 1].id;
    total += page.length;

    for (let i = 0; i < page.length; i += BATCH) {
      await Promise.allSettled(
        page.slice(i, i + BATCH).map(async (t) => {
          const adapter = adapters.find((a) => a.name === t.account.platform);
          if (!adapter?.getAnalytics || adapter.canReadAnalytics?.(t.account) === false) return;
          try {
            const account = await adapter.refreshTokenIfNeeded(t.account);
            const stats = await adapter.getAnalytics(account, t.platformPostId!);
            const data = {
              likes: stats.likes ?? 0,
              reposts: stats.reposts ?? 0,
              replies: stats.replies ?? 0,
              views: stats.views ?? null,
              reach: stats.reach ?? null,
              saves: stats.saves ?? null,
              clicks: stats.clicks ?? null,
              fetchedAt: new Date(stats.fetchedAt),
            };
            // Instagram's profile visits and follows are only asked for a post's first month and a Reel never has them: a run that
            // did not get them leaves the stored ones alone (a new row has them empty: the column's default)
            const profile = {
              ...(stats.profileVisits !== undefined ? { profileVisits: stats.profileVisits } : {}),
              ...(stats.follows !== undefined ? { follows: stats.follows } : {}),
            };
            await prisma.postStats.upsert({ where: { targetId: t.id }, create: { targetId: t.id, ...data, ...profile }, update: { ...data, ...profile } });
            ok++;
          } catch (e) {
            fail++;
            console.warn(`[stats-cron] target ${t.id} failed:`, (e as Error).message);
          }
        }),
      );
      if (i + BATCH < page.length) await pause(BATCH_DELAY_MS);
    }
  }

  if (!total) console.log("[stats-cron] no post numbers are due");
  else console.log(`[stats-cron] posts — ${ok} synced, ${fail} failed (${total} due)`);
  return { ok, fail, total };
}

/** The window of days one account needs read: its whole history when it has none stored, else from 3 days before the newest. */
export function dailyWindow(platform: string, newestStored: string | null, today: string): { from: string; to: string } {
  const back = addDays(today, -(DAILY_BACKFILL_DAYS[platform] ?? 30));
  const from = newestStored ? addDays(newestStored, -DAILY_REREAD_DAYS) : back;
  return { from: from < back ? back : from, to: today };
}

/**
 * Writes one account's days. A field the platform did not give is not written, so a number we already hold is never wiped by a later
 * run that could not read it; a day with nothing at all is skipped.
 */
export async function saveDailyStats(accountId: string, days: DailyStat[], fetchedAt: Date): Promise<number> {
  let written = 0;
  for (const d of days) {
    const data: { views?: number; reach?: number; followersGained?: number } = {};
    if (d.views !== undefined) data.views = d.views;
    if (d.reach !== undefined) data.reach = d.reach;
    if (d.followersGained !== undefined) data.followersGained = d.followersGained;
    if (Object.keys(data).length === 0) continue;
    const day = columnOfDay(d.day);
    await prisma.accountDailyStats.upsert({
      where: { accountId_day: { accountId, day } },
      create: { accountId, day, ...data, fetchedAt },
      update: { ...data, fetchedAt },
    });
    written++;
  }
  return written;
}

/** Each connected Instagram and LinkedIn account's own numbers per day. */
export async function syncAccountDaily(now: number = Date.now()): Promise<{ ok: number; fail: number }> {
  const today = utcDay(now);
  let ok = 0, fail = 0;
  let cursor: string | undefined;

  for (;;) {
    const page: Account[] = await prisma.account.findMany({
      where: { platform: { in: [...ANALYTICS_PLATFORMS] }, workspaceId: { not: null } },
      orderBy: { id: "asc" },
      take: 100,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!page.length) break;
    cursor = page[page.length - 1].id;

    for (const acct of page) {
      const adapter = adapters.find((a) => a.name === acct.platform);
      if (!adapter?.getAccountDaily) continue;
      try {
        if (adapter.canReadAnalytics?.(acct) === false) continue; // inside the try: it opens the credentials, and one bad account must not stop the rest
        const newest = await prisma.accountDailyStats.findFirst({ where: { accountId: acct.id }, orderBy: { day: "desc" }, select: { day: true } });
        const { from, to } = dailyWindow(acct.platform, newest ? utcDay(newest.day) : null, today);
        const account = await adapter.refreshTokenIfNeeded(acct);
        const { days, notes } = await adapter.getAccountDaily(account, from, to);
        for (const note of notes) console.warn(`[stats-cron] account ${acct.id} (${acct.platform}): ${note}`);
        await saveDailyStats(acct.id, days, new Date(now));
        if (adapter.getAudience) await syncAudience(acct.id, adapter, account, now);
        // an account that gave nothing at all and said why is a failure; one that simply had nothing new is not
        if (days.length === 0 && notes.length > 0) fail++;
        else ok++;
      } catch (e) {
        fail++;
        console.warn(`[stats-cron] account ${acct.id} (${acct.platform}) failed:`, (e as Error).message);
      }
      await pause(BATCH_DELAY_MS);
    }
  }

  if (ok + fail > 0) console.log(`[stats-cron] accounts — ${ok} synced, ${fail} failed`);
  return { ok, fail };
}

/**
 * Writes what came. A total or a breakdown that did not come keeps the stored one (a breakdown that came replaces its own old one), so
 * a run that could not read leaves the page as it was and the dates stay true.
 */
export async function saveAudience(accountId: string, got: AudienceResult, held: Demographics | null, at: Date): Promise<void> {
  const data: { followers?: number; followersAt?: Date; demographics?: Prisma.InputJsonValue; demographicsAt?: Date } = {};
  if (got.followers !== undefined) Object.assign(data, { followers: got.followers, followersAt: at });
  if (got.demographics && Object.keys(got.demographics).length) {
    Object.assign(data, { demographics: { ...held, ...got.demographics } as Prisma.InputJsonValue, demographicsAt: at });
  }
  if (!Object.keys(data).length) return;
  await prisma.accountAudience.upsert({ where: { accountId }, create: { accountId, ...data }, update: data });
}

/** One account's followers now; who they are when that was last read 20 hours ago or more. Its failure is the log's, not the days'. */
async function syncAudience(accountId: string, adapter: PlatformAdapter, account: Account, now: number): Promise<void> {
  try {
    const held = await prisma.accountAudience.findUnique({ where: { accountId }, select: { demographics: true, demographicsAt: true } });
    const due = !held?.demographicsAt || now - held.demographicsAt.getTime() >= DEMOGRAPHICS_EVERY_MS;
    const got = await adapter.getAudience!(account, due);
    for (const note of got.notes) console.warn(`[stats-cron] account ${accountId} audience: ${note}`);
    await saveAudience(accountId, got, (held?.demographics ?? null) as Demographics | null, new Date(now));
  } catch (e) {
    console.warn(`[stats-cron] account ${accountId} audience failed:`, (e as Error).message);
  }
}

export function startStatsCron(): void {
  // Fixed wall-clock schedule: 00:00 and 12:00 UTC — survives Railway restarts
  cron.schedule("0 0,12 * * *", () => {
    runStatsCronNow().catch((e) => console.error("[stats-cron] error:", e));
  });
  console.log("[stats-cron] started — daily at 00:00 and 12:00 UTC");
}
