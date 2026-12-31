// Plan the Quarter: Create drafts. One item at a time, each independent: a failure on one never stops or undoes another.
// An item is claimed atomically (draftAttemptAt) so two clicks, two tabs or a retry can never make two drafts; the link from the item
// to its draft is written in the SAME transaction that stores the post. The draft is plain: status draft, no date, no media, never
// submitted or queued.
import type { QuarterPlan, QuarterPlanItem } from "@prisma/client";
import { prisma } from "../prisma.js";
import type { StorageAdapter } from "../storage.js";
import { mapAiError } from "../ai/generateText.js";
import { buildCopyPrompt, parseCopy, runStep, type DraftCopy } from "../ai/planQuarter.js";
import { createPostJob } from "../createPostJob.js";
import { templateFits } from "./core.js";
import { loadEligible, loadTemplates } from "./data.js";
import { PlanError, type AiEnv, fresh } from "./service.js";
import { confirmedSettingsOf } from "./view.js";
import { refusal } from "./core.js";

export interface DraftResult {
  itemId: string;
  status: "draft_created" | "failed" | "already_created";
  draft?: { id: string; editUrl: string };
  error?: { code: string; message: string };
}

/** An attempt that never ended (a crashed process) is retryable after this long. */
const CLAIM_TTL_MS = 5 * 60_000;
const CONCURRENCY = 4;

class ItemFailure extends Error {
  constructor(readonly code: string, readonly userMessage: string) { super(code); }
}

const draftText = (c: DraftCopy): string => [c.caption, c.cta, c.hashtags.length ? c.hashtags.map((h) => `#${h}`).join(" ") : null].filter(Boolean).join("\n\n");

async function claim(item: QuarterPlanItem, now: Date): Promise<boolean> {
  const done = await prisma.quarterPlanItem.updateMany({
    where: {
      id: item.id,
      planId: item.planId,
      lifecycleStatus: { not: "draft_created" },
      OR: [{ draftAttemptAt: null }, { draftAttemptAt: { lt: new Date(now.getTime() - CLAIM_TTL_MS) } }],
    },
    data: { draftAttemptAt: now },
  });
  return done.count === 1;
}

// only the attempt that holds the claim (draftAttemptAt = its own start) may fail the item: one that was taken over must not clear the new claim
async function markFailed(item: QuarterPlanItem, f: { code: string; message: string }, claimedAt: Date): Promise<void> {
  await prisma.quarterPlanItem.updateMany({
    where: { id: item.id, planId: item.planId, lifecycleStatus: { not: "draft_created" }, draftAttemptAt: claimedAt },
    data: { lifecycleStatus: "draft_creation_failed", draftErrorCode: f.code, draftErrorMessage: f.message, draftAttemptAt: null },
  });
}

const created = (itemId: string, id: string, status: DraftResult["status"]): DraftResult => ({ itemId, status, draft: { id, editUrl: `/jobs/${id}/edit` } });

async function one(
  env: AiEnv & { storage: StorageAdapter },
  plan: QuarterPlan,
  item: QuarterPlanItem,
  eligible: Awaited<ReturnType<typeof loadEligible>>,
): Promise<DraftResult> {
  if (item.lifecycleStatus === "draft_created" && item.draftPostJobId) return created(item.id, item.draftPostJobId, "already_created");
  if (!(await claim(item, env.now))) {
    const now = await prisma.quarterPlanItem.findUnique({ where: { id: item.id }, select: { lifecycleStatus: true, draftPostJobId: true } });
    if (now?.lifecycleStatus === "draft_created" && now.draftPostJobId) return created(item.id, now.draftPostJobId, "already_created");
    return { itemId: item.id, status: "failed", error: { code: "DRAFT_IN_PROGRESS", message: "A draft is already being created for this item. Try again in a moment." } };
  }
  try {
    // 1. What the item points at must still be there, BEFORE any AI call
    const offered = eligible.platforms.find((p) => p.platform === item.platform);
    if (!offered || item.accountIds.length === 0 || item.accountIds.some((id) => !offered.accounts.some((a) => a.id === id))) {
      throw new ItemFailure("ACCOUNT_UNAVAILABLE", "One of this item's accounts is no longer available for planning. Edit the plan and try again.");
    }
    let guideline: string | null = null;
    if (item.suggestedTemplateId) {
      const t = (await loadTemplates(env.workspaceId, [item.suggestedTemplateId]))[0];
      if (!t || !templateFits(t, item)) throw new ItemFailure("TEMPLATE_UNAVAILABLE", "The suggested template is no longer available. Pick another template or clear it, then try again.");
      guideline = null; // a caption guideline is not part of the planning context (it is never copied into a post)
    }
    const confirmed = confirmedSettingsOf(plan);
    if (!confirmed) throw new ItemFailure("PLAN_STATE", "The plan is not confirmed.");

    // 2. The copy
    let copy: DraftCopy;
    try {
      copy = await runStep(
        env.ai,
        buildCopyPrompt({
          brand: confirmed.brandContext, objective: confirmed.objective ?? "", platform: item.platform,
          item: { title: item.title, pillar: item.pillar, category: item.category, format: item.format, keyMessage: item.keyMessage },
          templateGuideline: guideline,
          contentLanguage: confirmed.contentLanguage,
        }),
        (raw) => parseCopy(raw, item.format),
      );
    } catch (err) {
      const m = mapAiError(err);
      throw new ItemFailure(m.code, m.error);
    }

    // 3. The draft and its link, one transaction
    const made = await createPostJob({
      userId: env.userId,
      workspaceId: env.workspaceId,
      storage: env.storage,
      body: {
        draft: true,
        accountIds: item.accountIds,
        content: { text: draftText(copy), title: item.title, pillar: item.pillar, category: item.category, format: item.format, copywriting: copy.copywriting },
      },
      onCreated: async (tx, job) => {
        const linked = await tx.quarterPlanItem.updateMany({
          // draftAttemptAt: only the attempt that still holds the claim may link (one taken over rolls back and the post is not stored)
          where: { id: item.id, planId: item.planId, lifecycleStatus: { not: "draft_created" }, draftAttemptAt: env.now },
          data: { lifecycleStatus: "draft_created", draftPostJobId: job.id, draftErrorCode: null, draftErrorMessage: null, draftAttemptAt: null },
        });
        if (linked.count === 0) throw new ItemFailure("DRAFT_IN_PROGRESS", "A draft was already created for this item.");
      },
    });
    if (!made.ok) {
      const body = made.body as { error?: unknown; code?: unknown };
      throw new ItemFailure(typeof body.code === "string" ? body.code : "DRAFT_CREATION_FAILED", typeof body.error === "string" ? body.error : "The draft could not be created. Check the item and try again.");
    }
    return created(item.id, made.job.id, "draft_created");
  } catch (err) {
    const f = err instanceof ItemFailure ? { code: err.code, message: err.userMessage } : { code: "DRAFT_CREATION_FAILED", message: "The draft could not be created. Try again." };
    if (!(err instanceof ItemFailure)) console.error("[plan-quarter] draft creation failed", err instanceof Error ? err.name : "unknown");
    // a duplicate-link race: the other attempt won, and its row is already draft_created
    await markFailed(item, f, env.now).catch(() => undefined);
    return { itemId: item.id, status: "failed", error: f };
  }
}

export async function createDrafts(env: AiEnv & { storage: StorageAdapter }, plan: QuarterPlan, itemIds: string[]) {
  if (plan.status !== "active") throw new PlanError(refusal(409, "PLAN_STATE", "The plan has no items yet."));
  const ids = [...new Set(itemIds)];
  const items = await prisma.quarterPlanItem.findMany({ where: { planId: plan.id, id: { in: ids } } });
  if (items.length !== ids.length) throw new PlanError(refusal(404, "ITEM_NOT_FOUND", "Item not found."));
  const eligible = await loadEligible(env.workspaceId, env.userId, env.now, false); // a template is only the item's own suggestion, checked per item
  const byId = new Map(items.map((i) => [i.id, i]));
  const results: DraftResult[] = [];
  for (let i = 0; i < ids.length; i += CONCURRENCY) {
    results.push(...(await Promise.all(ids.slice(i, i + CONCURRENCY).map((id) => one(env, plan, byId.get(id)!, eligible)))));
  }
  // a created, failed or retried item is a change of the plan (updatedAt orders the list); asking again for drafts that all exist is not
  if (results.some((r) => r.status !== "already_created")) await prisma.quarterPlan.update({ where: { id: plan.id }, data: { version: { increment: 1 } } });
  return { plan: await fresh(plan.workspaceId, plan.id), results };
}
