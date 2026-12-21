// What the Overview and the Posts tab of Analytics ask in the same way, kept in ONE place so the two can never disagree: the question
// (month and platform), whether an account's numbers can be read, and which published channels count. Tested in analyticsQuery.test.ts.
import type { Account } from "@prisma/client";
import { adapters } from "../adapters/index.js";
import { wibKey } from "./dashboardData.js";
import { PUBLISHED_STATUSES, parseMonth, type AnalyticsPlatform, type PlatformFilter } from "./analyticsOverview.js";

export const PLATFORMS = ["instagram", "linkedin"] satisfies AnalyticsPlatform[];

/**
 * A safety cap, not a page: a month holds tens of contents, and the page shows totals, so a workspace past this would show a cut month.
 * The Pillar & format and Mirroring tabs read up to a whole year with it: they ask for one more than this to know the period was cut and
 * answer `cap` (this number).
 * shortcut: contents of other months that have a channel in this one also count against it (they are dropped afterwards); a real month
 * never gets near it. Past a few thousand contents a month this needs the first channel's date in the query.
 */
export const JOB_LIMIT = 2000;

export const FORBIDDEN = { error: "Analytics is for the people who write and approve content.", code: "FORBIDDEN" } as const;

export type Question =
  | { ok: true; month: string; platform: PlatformFilter }
  | { ok: false; body: { error: string; code: "INVALID_MONTH" | "INVALID_PLATFORM" } };

/** `?month=2026-12&platform=all|instagram|linkedin`. No month = the one we are in (WIB); a month that has not started is refused. */
export function parseQuestion(query: { month?: string; platform?: string }, now: Date): Question {
  const thisMonth = wibKey(now).slice(0, 7);
  const month = query.month === undefined ? thisMonth : parseMonth(query.month);
  if (!month) return { ok: false, body: { error: "month must look like 2026-12.", code: "INVALID_MONTH" } };
  if (month > thisMonth) return { ok: false, body: { error: "That month has not started yet.", code: "INVALID_MONTH" } };
  const platform = query.platform ?? "all";
  if (platform !== "all" && !PLATFORMS.includes(platform as AnalyticsPlatform)) return { ok: false, body: { error: "platform must be all, instagram or linkedin.", code: "INVALID_PLATFORM" } };
  return { ok: true, month, platform: platform as PlatformFilter };
}

/**
 * What the adapter says about an account: can its statistics be read (a LinkedIn Company Page can, a personal profile cannot), and when
 * must the person reconnect it. `personal` is the adapter's own "no" (a personal profile: connected, but it has no statistics), so the banner
 * can say so; an account whose credentials do not open is not readable, not `personal`, and never a crash.
 */
export function inspectAccount(account: Pick<Account, "platform" | "credentials">): { canRead: boolean; personal: boolean; reconnectBy: Date | null } {
  const adapter = adapters.find((a) => a.name === account.platform);
  try {
    const canRead = adapter?.canReadAnalytics?.(account as Account) ?? true;
    return { canRead, personal: !canRead, reconnectBy: adapter?.reconnectBy?.(account as Account) ?? null };
  } catch {
    return { canRead: false, personal: false, reconnectBy: null };
  }
}

/**
 * A channel that really went out, on an account whose numbers the sync can read. Never a personal LinkedIn profile: it would count as
 * published and stay "no data" forever.
 */
export const publishedTarget = (accountIds: string[]) => ({
  status: { in: PUBLISHED_STATUSES },
  platformPostId: { not: null },
  accountId: { in: accountIds },
});
