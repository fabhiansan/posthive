// When the numbers on the Analytics tabs were last read by the sync, asked the same way by every tab that shows the sync banner
// (Overview, Mirroring). Its own file because it reads the database; the rules of the banner are in analyticsOverview.ts (accountBanner).
import { prisma } from "./prisma.js";
import { PLATFORMS, type publishedTarget } from "./analyticsQuery.js";

/** The newer of the posts' and the account days' last sync; null = nothing was ever read. */
export async function lastSyncedAt(workspaceId: string, published: ReturnType<typeof publishedTarget>): Promise<Date | null> {
  const [lastDaily, lastPost] = await Promise.all([
    prisma.accountDailyStats.aggregate({ where: { account: { workspaceId, platform: { in: PLATFORMS } } }, _max: { fetchedAt: true } }),
    prisma.postStats.aggregate({ where: { target: { ...published, postJob: { workspaceId, dryRun: false } } }, _max: { fetchedAt: true } }),
  ]);
  return [lastDaily._max.fetchedAt, lastPost._max.fetchedAt].filter((d): d is Date => d !== null).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
}
