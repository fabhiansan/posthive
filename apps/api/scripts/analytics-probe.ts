/**
 * Read-only check of what Instagram and LinkedIn really give for the accounts connected to THIS database. Nothing is written and no
 * token is printed. Run it on your own machine (or wherever the database and ENCRYPTION_KEY of the accounts are):
 *
 *   pnpm --filter api analytics:probe             every connected Instagram account and LinkedIn Page
 *   pnpm --filter api analytics:probe <accountId> one account only
 *
 * It answers: does `views` come for a Reel and a carousel, does the LinkedIn Page scope (r_organization_admin) read statistics,
 * which numbers LinkedIn will not give, and which Instagram metric fails for which post. Paste the output back; it holds no secret.
 */

import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { adapters } from "../src/adapters/index.js";
import { instagramApiVersion, probeMediaInsights } from "../src/adapters/instagram.js";
import { linkedInVersion } from "../src/adapters/linkedin.js";
import { addDays, utcDay } from "../src/lib/analyticsDays.js";

const prisma = new PrismaClient();
const only = process.argv[2];
const PLATFORMS = ["instagram", "linkedin"];

const line = (text = "") => console.log(text);
const short = (v: unknown) => JSON.stringify(v);

async function probePosts(accountId: string, platform: string, account: Awaited<ReturnType<typeof prisma.account.findFirstOrThrow>>): Promise<void> {
  const targets = await prisma.postJobTarget.findMany({
    where: { accountId, platformPostId: { not: null }, status: { in: ["post_done", "comment_done", "comment_failed"] } },
    orderBy: { publishedAt: "desc" },
    take: 5,
    select: { id: true, platformPostId: true, publishedAt: true, postJob: { select: { content: true } } },
  });
  if (!targets.length) return line("  posts: none published yet, nothing to read");
  const adapter = adapters.find((a) => a.name === platform)!;
  for (const t of targets) {
    let kind = "?";
    try { const c = JSON.parse(t.postJob.content) as { mediaType?: string; mediaUrls?: string[] }; kind = `${c.mediaType ?? "post"}, ${c.mediaUrls?.length ?? 0} file(s)`; } catch { /* */ }
    line(`  post ${t.platformPostId} (${kind}, published ${t.publishedAt?.toISOString() ?? "?"})`);
    if (platform === "instagram") {
      const each = await probeMediaInsights(account, t.platformPostId!);
      for (const [metric, r] of Object.entries(each)) line(`    ${metric.padEnd(14)} ${r.ok ? (r.value === undefined ? "answered, no value" : String(r.value)) : "REFUSED: " + r.error}`);
    }
    try {
      const s = await adapter.getAnalytics!(account, t.platformPostId!);
      line(`    -> what the app would store: ${short({ views: s.views, reach: s.reach, likes: s.likes, comments: s.replies, shares: s.reposts, saves: s.saves, clicks: s.clicks, profileVisits: s.profileVisits, follows: s.follows })}`);
      for (const n of s.notes ?? []) line(`    note: ${n}`);
    } catch (e) {
      line(`    -> getAnalytics FAILED: ${(e as Error).message}`);
    }
  }
}

async function main(): Promise<void> {
  line(`Instagram API version: ${instagramApiVersion()}   LinkedIn API version: ${linkedInVersion()}`);
  const accounts = await prisma.account.findMany({
    where: { platform: { in: PLATFORMS }, ...(only ? { id: only } : {}) },
    orderBy: { createdAt: "asc" },
  });
  if (!accounts.length) return line("No Instagram or LinkedIn account found.");

  for (const raw of accounts) {
    const adapter = adapters.find((a) => a.name === raw.platform)!;
    line();
    line(`== ${raw.platform} · ${raw.displayName} · ${raw.id}`);
    if (adapter.canReadAnalytics?.(raw) === false) {
      line("  skipped: a personal LinkedIn profile has no statistics (only a Company Page does)");
      continue;
    }
    let account = raw;
    try {
      account = await adapter.refreshTokenIfNeeded(raw);
    } catch (e) {
      line(`  token: could not be renewed (${(e as Error).message}). The account needs a reconnect.`);
      continue;
    }
    const today = utcDay(Date.now());
    try {
      const { days, notes } = await adapter.getAccountDaily!(account, addDays(today, -7), today);
      line(`  per day, last 7 days: ${days.length} day(s) answered`);
      for (const d of days) line(`    ${d.day}  views=${d.views ?? "-"}  reach=${d.reach ?? "-"}  newFollowers=${d.followersGained ?? "-"}`);
      for (const n of notes) line(`    note: ${n}`);
    } catch (e) {
      line(`  per day FAILED: ${(e as Error).message}`);
    }
    await probePosts(raw.id, raw.platform, account);
  }
  line();
  line("Done. Nothing was written.");
}

main()
  .catch((e) => { console.error("probe failed:", (e as Error).message); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
