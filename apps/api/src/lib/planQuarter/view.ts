// Plan the Quarter: a stored plan as the web reads it (the contract in apps/web/src/lib/planQuarter.ts). Rows hold facts; the
// conflicts of a proposal are decided here on every read from the CURRENT items, never stored.
import type { QuarterPlan, QuarterPlanItem, QuarterPlanRevision } from "@prisma/client";
import { contentLanguageOf, emptyDraftSettings, quarterPeriod, type Settings, type StoredDraftSettings } from "./core.js";
import { conflictsOf, type Proposal, type RevisionItem } from "./revision.js";
import { isQuarterKey } from "../quarter.js";

export interface PlanMessage { id: string; role: "assistant" | "user"; content: string; createdAt: string; kind?: string }

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const messagesOf = (plan: Pick<QuarterPlan, "messages">): PlanMessage[] => (Array.isArray(plan.messages) ? (plan.messages as unknown as PlanMessage[]) : []);
export const draftSettingsOf = (plan: Pick<QuarterPlan, "draftSettings">): StoredDraftSettings => {
  const stored = asObject(plan.draftSettings);
  return { ...emptyDraftSettings(), ...stored, contentLanguage: contentLanguageOf(stored.contentLanguage) } as StoredDraftSettings;
};
// A plan saved before the content language existed has none stored: it reads as the default (English), so no migration.
export const confirmedSettingsOf = (plan: Pick<QuarterPlan, "confirmedSettings">): (Settings & { periodStart: string; periodEnd: string }) | null =>
  plan.confirmedSettings
    ? { ...(plan.confirmedSettings as unknown as Settings & { periodStart: string; periodEnd: string }), contentLanguage: contentLanguageOf(asObject(plan.confirmedSettings).contentLanguage) }
    : null;

export const quarterOfPlan = (plan: Pick<QuarterPlan, "draftSettings" | "confirmedSettings">): string | null =>
  confirmedSettingsOf(plan)?.quarter ?? draftSettingsOf(plan).quarter ?? null;

export function toItemView(i: QuarterPlanItem) {
  const snap = asObject(i.suggestedTemplateSnapshot);
  return {
    id: i.id,
    plannedDate: i.plannedDate,
    platform: i.platform,
    accountIds: Array.isArray(i.accountIds) ? i.accountIds : [], // a column added with NULLs must not break the plan
    pillar: i.pillar,
    category: i.category,
    title: i.title,
    format: i.format,
    keyMessage: i.keyMessage,
    suggestedTemplateId: i.suggestedTemplateId,
    suggestedTemplate: i.suggestedTemplateId && snap.id ? snap : null,
    lifecycleStatus: i.lifecycleStatus,
    draftPostJobId: i.draftPostJobId,
    draftError: i.lifecycleStatus === "draft_creation_failed" && i.draftErrorCode ? { code: i.draftErrorCode, message: i.draftErrorMessage ?? "" } : null,
    manualFields: Array.isArray(i.manualFields) ? i.manualFields : [],
    orderIndex: i.orderIndex,
    createdAt: i.createdAt.toISOString(),
    updatedAt: i.updatedAt.toISOString(),
  };
}

export const proposalOf = (r: Pick<QuarterPlanRevision, "proposal">): Proposal => {
  const p = asObject(r.proposal);
  return { additions: (p.additions as Proposal["additions"]) ?? [], updates: (p.updates as Proposal["updates"]) ?? [], removals: (p.removals as Proposal["removals"]) ?? [] };
};

export function toRevisionView(r: QuarterPlanRevision, items: QuarterPlanItem[]) {
  const proposal = proposalOf(r);
  return {
    id: r.id,
    planId: r.planId,
    status: r.status,
    instruction: r.instruction,
    basePlanVersion: r.basePlanVersion,
    summary: {
      additions: proposal.additions,
      updates: proposal.updates.map((u) => ({ itemId: u.itemId, title: u.title, changes: Object.entries(u.changes).map(([field, c]) => ({ field, from: c.from, to: c.to })) })),
      removals: proposal.removals,
    },
    conflicts: r.status === "proposed" ? conflictsOf(proposal, items as unknown as RevisionItem[]) : [],
    createdAt: r.createdAt.toISOString(),
    appliedAt: r.appliedAt?.toISOString() ?? null,
    rejectedAt: r.rejectedAt?.toISOString() ?? null,
  };
}

export function toPlanDetail(plan: QuarterPlan, items: QuarterPlanItem[], revisions: QuarterPlanRevision[]) {
  const quarter = quarterOfPlan(plan);
  const confirmed = confirmedSettingsOf(plan);
  const pending = revisions.find((r) => r.status === "proposed") ?? null;
  const sorted = [...items].sort((a, b) => a.plannedDate.localeCompare(b.plannedDate) || a.orderIndex - b.orderIndex);
  return {
    id: plan.id,
    quarter,
    period: quarter && isQuarterKey(quarter) ? quarterPeriod(quarter) : null,
    status: plan.status,
    draftSettings: draftSettingsOf(plan),
    confirmedSettings: confirmed,
    brandContext: plan.brandContext ?? null,
    messages: messagesOf(plan),
    distributionExplanation: plan.distributionExplanation,
    version: plan.version,
    items: sorted.map(toItemView),
    pendingRevision: pending ? toRevisionView(pending, items) : null,
    revisions: revisions.map((r) => ({
      id: r.id, status: r.status, instruction: r.instruction, createdAt: r.createdAt.toISOString(),
      appliedAt: r.appliedAt?.toISOString() ?? null, rejectedAt: r.rejectedAt?.toISOString() ?? null,
    })),
    createdAt: plan.createdAt.toISOString(),
    updatedAt: plan.updatedAt.toISOString(),
  };
}

export function toPlanSummary(plan: QuarterPlan, counts: { itemCount: number; draftCreatedCount: number }) {
  return {
    id: plan.id,
    quarter: quarterOfPlan(plan),
    status: plan.status,
    objective: confirmedSettingsOf(plan)?.objective ?? draftSettingsOf(plan).objective ?? null,
    ...counts,
    createdAt: plan.createdAt.toISOString(),
    updatedAt: plan.updatedAt.toISOString(),
  };
}
