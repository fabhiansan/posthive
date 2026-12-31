// Plan the Quarter: what the workspace offers (eligible accounts, platforms, templates) and what its calendar already holds.
import { prisma } from "../prisma.js";
import { adapters } from "../../adapters/index.js";
import { PLATFORMS, inspectAccount } from "../analyticsQuery.js";
import { needsReconnect } from "../accountGroups.js";
import { accountsNotAllowed } from "../accountAccess.js";
import { isLibraryVisible } from "../templates.js";
import { platformName } from "../publishError.js";
import { addDays, wibKey, wibStart } from "../dashboardData.js";
import { isUsableTemplateForPlatform, type ContextAccount, type ContextPlatform, type ContextTemplate } from "./core.js";
import type { AccountLabel } from "../ai/planQuarter.js";
import type { Occupancy } from "./schedule.js";

const TEMPLATE_LIMIT = 500;

/** The templates Marketing may use (published, with a real source): the same rule as the Template Library. */
export async function loadTemplates(workspaceId: string, ids?: string[]): Promise<ContextTemplate[]> {
  const rows = await prisma.template.findMany({
    where: { workspaceId, published: true, category: { not: null }, ...(ids ? { id: { in: ids } } : {}) },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: TEMPLATE_LIMIT,
    select: {
      id: true, name: true, pillar: true, category: true, format: true, platforms: true, previewUrl: true, linkUrl: true, designId: true,
      design: { select: { revisions: { orderBy: { number: "desc" }, take: 1, select: { number: true } } } },
    },
  });
  return rows
    .filter((t) => isLibraryVisible({ designId: t.designId, linkUrl: t.linkUrl, canvasRevision: t.design?.revisions[0]?.number ?? null }))
    .map(({ id, name, pillar, category, format, platforms, previewUrl }) => ({ id, name, pillar, category, format, platforms, previewUrl }));
}

/**
 * Platforms and accounts a plan may target (spec 6.1): the account publishes through an adapter, its statistics can be read (a LinkedIn
 * personal profile cannot), it is not waiting for a reconnect, the person may post to it, and the platform has at least one published
 * template a plan item can use (a plan category, single or carousel). A platform with no usable account is not offered.
 */
export async function loadEligible(
  workspaceId: string,
  userId: string,
  now: Date,
  /** false: every platform with a usable account (draft creation only needs the accounts; a template is just a suggestion on the item). */
  requireTemplate = true,
): Promise<{ platforms: ContextPlatform[]; templates: ContextTemplate[] }> {
  const [accounts, templates] = await Promise.all([
    prisma.account.findMany({
      where: { workspaceId, platform: { in: [...PLATFORMS] } },
      orderBy: [{ platform: "asc" }, { displayName: "asc" }, { id: "asc" }],
      take: 200,
      select: { id: true, platform: true, displayName: true, avatarUrl: true, credentials: true, expiresAt: true },
    }),
    loadTemplates(workspaceId),
  ]);
  const usable = accounts.filter((a) => adapters.some((x) => x.name === a.platform) && inspectAccount(a).canRead && !needsReconnect(a, now));
  const blocked = new Set(await accountsNotAllowed(userId, workspaceId, usable.map((a) => a.id)));
  const byPlatform = new Map<string, ContextAccount[]>();
  for (const a of usable) {
    if (blocked.has(a.id)) continue;
    byPlatform.set(a.platform, [...(byPlatform.get(a.platform) ?? []), { id: a.id, displayName: a.displayName, platform: a.platform, avatarUrl: a.avatarUrl }]);
  }
  const platforms = [...byPlatform]
    .filter(([platform]) => !requireTemplate || templates.some((t) => isUsableTemplateForPlatform(t, platform)))
    .map(([platform, list]) => ({ platform, label: platformName(platform), accounts: list }));
  return { platforms, templates };
}

const LABEL_LIMIT = 1000;

/** Every account of the workspace by id with its display name only (no credentials): turns an id found in assistant text into a name. */
export async function loadAccountLabels(workspaceId: string): Promise<AccountLabel[]> {
  return prisma.account.findMany({ where: { workspaceId }, take: LABEL_LIMIT, select: { id: true, platform: true, displayName: true } });
}

const HARD_STATUSES = ["pending", "running", "done", "comment_done", "post_done"];
const OCCUPANCY_LIMIT = 5000;

/**
 * What the calendar already holds on the selected accounts between two WIB days: scheduled and published posts (hard) and drafts with a
 * future date (soft). Only read; nothing existing is ever changed.
 */
export async function loadOccupancy(
  workspaceId: string,
  accountsByPlatform: Record<string, string[]>,
  from: string,
  to: string,
): Promise<{ occupancy: Occupancy; hard: number; soft: number }> {
  const platformOf = new Map(Object.entries(accountsByPlatform).flatMap(([p, ids]) => ids.map((id) => [id, p] as const)));
  const occupancy: Occupancy = { hard: new Map(), soft: new Map() };
  let hard = 0;
  let soft = 0;
  if (platformOf.size === 0) return { occupancy, hard, soft };
  const jobs = await prisma.postJob.findMany({
    where: {
      workspaceId,
      scheduledFor: { gte: wibStart(from), lt: wibStart(addDays(to, 1)) },
      status: { in: [...HARD_STATUSES, "draft"] },
      targets: { some: { accountId: { in: [...platformOf.keys()] } } },
    },
    take: OCCUPANCY_LIMIT,
    select: { scheduledFor: true, status: true, targets: { select: { accountId: true } } },
  });
  for (const job of jobs) {
    if (!job.scheduledFor) continue;
    const day = wibKey(job.scheduledFor);
    const into = job.status === "draft" ? occupancy.soft : occupancy.hard;
    job.status === "draft" ? soft++ : hard++;
    for (const p of new Set(job.targets.map((t) => platformOf.get(t.accountId)).filter((p): p is string => !!p))) {
      into.set(p, (into.get(p) ?? new Set()).add(day));
    }
  }
  return { occupancy, hard, soft };
}
