// Plan the Quarter: the operations on a stored plan. Each one checks the plan's state, does its AI call (if any) BEFORE its write, and writes
// guarded by the plan's version or status, so two requests at the same moment can never both win. A refusal is thrown as PlanError.
import { randomUUID } from "node:crypto";
import { Prisma, type QuarterPlan, type QuarterPlanItem } from "@prisma/client";
import { prisma } from "../prisma.js";
import { AiProviderError, type AiTextProvider } from "../ai/provider.js";
import {
  accountRedactor, buildChatPrompt, buildItemsPrompt, buildRevisionPrompt, parseChatReply, parseItemsBatch, parseRevision, promptAccounts, resolveAccountChoices, runStep, settingsForPrompt,
  type GeneratedItem, type ItemsInput,
} from "../ai/planQuarter.js";
import { wibKey } from "../dashboardData.js";
import { platformName } from "../publishError.js";
import { quarterLabel } from "../quarter.js";
import {
  DEFAULT_CONTENT_LANGUAGE, FREQUENCY, emptyDraftSettings, itemPatchSchema, mergeSettings, pillarOfCategory, quarterOptions, quarterPeriod, refusal, sameValue, templateFits,
  sanitizeSuggestion, validateConfirmable, valuesOf, type ContextTemplate, type ItemPatch, type Refusal, type SettingsPatch, type StoredDraftSettings,
} from "./core.js";
import { loadAccountLabels, loadEligible, loadOccupancy, loadTemplates } from "./data.js";
import { buildProposal, planMutations, type Conflict, type Resolution, type RevisionItem } from "./revision.js";
import { computeSlots, explainDistribution, type Slot } from "./schedule.js";
import { confirmedSettingsOf, draftSettingsOf, messagesOf, proposalOf, toPlanDetail, toPlanSummary, toRevisionView, type PlanMessage } from "./view.js";

export class PlanError extends Error {
  constructor(readonly refusal: Refusal, readonly extra: Record<string, unknown> = {}) { super(refusal.body.code); }
}
const fail = (status: number, code: string, error: string, extra?: Record<string, unknown>): never => { throw new PlanError(refusal(status, code, error), extra); };

export interface Env { workspaceId: string; userId: string; now: Date }
export interface AiEnv extends Env { ai: AiTextProvider }

const MESSAGES_KEPT = 100;
const HISTORY_SENT = 12;
const REVISIONS_SHOWN = 50;
const STATE_CHANGED = "This plan changed in the meantime. Reload it and try again.";
const stateError = (what: string) => fail(409, "PLAN_STATE", what);

const isSqlite = () => !!process.env.DATABASE_URL?.startsWith("file:");
/** Serializes the writes of ONE plan (Postgres only; a sqlite file has one writer anyway). */
async function lockPlan(tx: Prisma.TransactionClient, planId: string): Promise<void> {
  if (!isSqlite()) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`quarter-plan:${planId}`}))`;
}

const message = (role: PlanMessage["role"], content: string, kind?: string): PlanMessage => ({ id: randomUUID(), role, content, createdAt: new Date().toISOString(), ...(kind ? { kind } : {}) });
const appended = (plan: QuarterPlan, ...add: PlanMessage[]): PlanMessage[] => [...messagesOf(plan), ...add].slice(-MESSAGES_KEPT);

const snapshotOf = (t: ContextTemplate) => ({ id: t.id, name: t.name, previewUrl: t.previewUrl ?? null, format: t.format, platforms: t.platforms, category: t.category });
const snapshotColumn = (id: string | null, templates: ContextTemplate[]) => {
  const t = id ? templates.find((x) => x.id === id) : undefined;
  return t ? snapshotOf(t) : Prisma.DbNull;
};

// ── Reading ─────────────────────────────────────────────────────────────────

export async function findPlan(workspaceId: string, planId: string): Promise<QuarterPlan> {
  const plan = await prisma.quarterPlan.findFirst({ where: { id: planId, workspaceId } });
  return plan ?? fail(404, "PLAN_NOT_FOUND", "Plan not found.");
}

export async function detail(plan: QuarterPlan) {
  const [items, revisions, labels] = await Promise.all([
    prisma.quarterPlanItem.findMany({ where: { planId: plan.id }, orderBy: [{ plannedDate: "asc" }, { orderIndex: "asc" }] }),
    prisma.quarterPlanRevision.findMany({ where: { planId: plan.id }, orderBy: { createdAt: "desc" }, take: REVISIONS_SHOWN }),
    loadAccountLabels(plan.workspaceId),
  ]);
  // the plan row may have moved on since it was read: the caller passes the row it wants described
  const view = toPlanDetail(plan, items, revisions);
  // a message stored before replies were cleaned may still name an account by id: shown by name, the stored row is not changed.
  // shortcut: the id of an account that was removed has no name to show and stays as stored.
  const redact = accountRedactor(labels);
  return { ...view, messages: view.messages.map((m) => (m.role === "assistant" ? { ...m, content: redact(m.content) } : m)) };
}

/** Re-reads the plan and describes it. */
export async function fresh(workspaceId: string, planId: string) {
  return detail(await findPlan(workspaceId, planId));
}

export async function listPlans(workspaceId: string) {
  const plans = await prisma.quarterPlan.findMany({ where: { workspaceId }, orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }], take: 100 });
  const counts = plans.length
    ? await prisma.quarterPlanItem.groupBy({ by: ["planId", "lifecycleStatus"], where: { planId: { in: plans.map((p) => p.id) } }, _count: { _all: true } })
    : [];
  return plans.map((p) => {
    const mine = counts.filter((c) => c.planId === p.id);
    return toPlanSummary(p, {
      itemCount: mine.reduce((n, c) => n + c._count._all, 0),
      draftCreatedCount: mine.filter((c) => c.lifecycleStatus === "draft_created").reduce((n, c) => n + c._count._all, 0),
    });
  });
}

export async function context(env: Env, access: { canManage: boolean }) {
  const { platforms, templates } = await loadEligible(env.workspaceId, env.userId, env.now);
  const workspace = await prisma.workspace.findUnique({ where: { id: env.workspaceId }, select: { id: true, name: true } });
  const quarter = quarterOptions(env.now);
  return {
    canView: true,
    canManage: access.canManage,
    workspace: { id: env.workspaceId, name: workspace?.name ?? "" },
    quarter: { current: quarter.current, options: quarter.options, suggested: quarter.suggested },
    platforms,
    templates,
    suggestedDefaults: { ...emptyDraftSettings(), quarter: quarter.suggested },
    frequency: { ...FREQUENCY },
  };
}

// ── Creating and collecting ─────────────────────────────────────────────────

export async function createPlan(env: Env) {
  const plan = await prisma.quarterPlan.create({
    data: {
      workspaceId: env.workspaceId,
      createdById: env.userId,
      draftSettings: emptyDraftSettings() as unknown as Prisma.InputJsonValue,
      messages: [message("assistant", "Ceritakan kuartal yang ingin Anda rencanakan: periodenya, tujuan utama, dan brand Anda. Saya akan menanyakan hal lain yang masih saya butuhkan.", "greeting")] as unknown as Prisma.InputJsonValue,
    },
  });
  return detail(plan);
}

const assertStatus = (plan: QuarterPlan, status: string, what: string) => { if (plan.status !== status) stateError(what); };

/** The person's own answers on the settings card. A guarded write: a plan that moved on in the meantime answers 409. */
export async function saveSettings(plan: QuarterPlan, patch: SettingsPatch) {
  assertStatus(plan, "collecting", "The settings are confirmed and can no longer be changed here.");
  const next = mergeSettings(draftSettingsOf(plan), patch, "person");
  const done = await prisma.quarterPlan.updateMany({
    where: { id: plan.id, status: "collecting", version: plan.version },
    data: { draftSettings: next as unknown as Prisma.InputJsonValue, version: { increment: 1 } },
  });
  if (done.count === 0) stateError(STATE_CHANGED);
  return fresh(plan.workspaceId, plan.id);
}

const isEmptyValue = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);

/** What the AI may still suggest: never a field the person has set themselves (a set field that is not marked as suggested). */
function suggestionOnly(current: StoredDraftSettings, patch: SettingsPatch): SettingsPatch {
  const out: Record<string, unknown> = { ...patch };
  for (const key of ["quarter", "platforms", "accountsByPlatform", "postsPerWeek", "frequencyScope", "objective"] as const) {
    if (key in out && !isEmptyValue(current[key]) && !current.suggestedFields.includes(key)) delete out[key];
  }
  // The default English is not "set by the person": the AI may move it to Indonesian when asked in the chat. A value the person chose stays.
  if (current.contentLanguage !== DEFAULT_CONTENT_LANGUAGE && !current.suggestedFields.includes("contentLanguage")) delete out.contentLanguage;
  if (out.contentLanguage === current.contentLanguage) delete out.contentLanguage; // nothing to suggest
  if (patch.brandContext) {
    const mine = current.suggestedFields.includes("brandContext") ? {} : current.brandContext;
    const fill = Object.fromEntries(Object.entries(patch.brandContext).filter(([k]) => isEmptyValue((mine as Record<string, unknown>)[k])));
    if (Object.keys(fill).length > 0) out.brandContext = fill; else delete out.brandContext;
  }
  return out as SettingsPatch;
}

export async function chat(env: AiEnv, plan: QuarterPlan, userText: string) {
  assertStatus(plan, "collecting", "This plan is already confirmed.");
  const [{ platforms }, labels] = await Promise.all([loadEligible(env.workspaceId, env.userId, env.now), loadAccountLabels(env.workspaceId)]);
  const current = draftSettingsOf(plan);
  // the model sees refs and names, never an account id; ids in older messages are shown to it by name too
  const accounts = promptAccounts(platforms);
  const redact = accountRedactor([...labels, ...accounts], accounts);
  const reply = await runStep(
    env.ai,
    buildChatPrompt({
      history: messagesOf(plan).slice(-HISTORY_SENT).map((m) => ({ role: m.role, content: m.role === "assistant" ? redact(m.content) : m.content })),
      message: userText,
      available: {
        quarters: quarterOptions(env.now).options,
        platforms: platforms.map((p) => ({ platform: p.platform, accounts: accounts.filter((a) => a.platform === p.platform).map((a) => ({ ref: a.ref, displayName: a.displayName })) })),
        postsPerWeek: { ...FREQUENCY },
      },
      current: settingsForPrompt(current, accounts),
    }),
    parseChatReply,
  );
  const suggestion = reply.settings ? suggestionOnly(current, sanitizeSuggestion(resolveAccountChoices(reply.settings, accounts), platforms, env.now)) : {};
  const next = mergeSettings(current, suggestion, "ai");
  const done = await prisma.quarterPlan.updateMany({
    where: { id: plan.id, status: "collecting", version: plan.version },
    data: {
      draftSettings: next as unknown as Prisma.InputJsonValue,
      messages: appended(plan, message("user", userText), message("assistant", redact(reply.reply))) as unknown as Prisma.InputJsonValue,
      version: { increment: 1 },
    },
  });
  if (done.count === 0) stateError(STATE_CHANGED);
  return fresh(plan.workspaceId, plan.id);
}

// ── Confirming and generating ───────────────────────────────────────────────

export async function confirm(env: AiEnv, plan: QuarterPlan, patch?: SettingsPatch) {
  assertStatus(plan, "collecting", "This plan is already confirmed.");
  // Confirming IS the person's yes to the card, suggested values included: they are validated like any other, then stored as confirmed.
  const settings = patch ? mergeSettings(draftSettingsOf(plan), patch, "person") : draftSettingsOf(plan);
  const { platforms } = await loadEligible(env.workspaceId, env.userId, env.now);
  const checked = validateConfirmable(settings, platforms, env.now);
  if (!checked.ok) throw new PlanError(checked.refusal);
  const { quarter, ...rest } = checked.settings;
  const period = quarterPeriod(quarter);
  const confirmed = { quarter, ...rest, periodStart: period.start, periodEnd: period.end };
  const done = await prisma.quarterPlan.updateMany({
    where: { id: plan.id, status: "collecting", version: plan.version },
    data: {
      draftSettings: { ...settings, ...checked.settings, suggestedFields: [] } as unknown as Prisma.InputJsonValue,
      confirmedSettings: confirmed as unknown as Prisma.InputJsonValue,
      brandContext: checked.settings.brandContext as unknown as Prisma.InputJsonValue,
      status: "confirmed",
      messages: appended(plan, message("assistant", "Pengaturan dikonfirmasi. Saya sedang menyusun rencana Anda.")) as unknown as Prisma.InputJsonValue,
      version: { increment: 1 },
    },
  });
  if (done.count === 0) stateError(STATE_CHANGED);
  // a failure from here leaves the plan confirmed with no items: the person retries through /generate
  return generate(env, await findPlan(env.workspaceId, plan.id));
}

/** A plan with more items than this is refused before any AI call. */
export const PLAN_ITEMS_MAX = 300;
/** Slots per AI call: a whole quarter in one answer is too long to come back complete. */
export const PLAN_BATCH_MAX = 15;
const BATCH_PARALLEL = 3;
const BATCH_MAX_TOKENS = 4096;

type ItemsBase = Omit<ItemsInput, "slots" | "templates">;

/** One batch: its slots are numbered 0..k-1 for the model; the items missing from a readable answer are asked once more, then it fails. */
async function generateBatch(ai: AiTextProvider, base: ItemsBase, slots: Slot[], templates: ContextTemplate[]): Promise<GeneratedItem[]> {
  const platforms = new Set(slots.map((s) => s.platform));
  const fitting = templates.filter((t) => t.platforms.some((p) => platforms.has(p)));
  const ask = (asked: Slot[]) => ai.complete({ ...buildItemsPrompt({ ...base, slots: asked, templates: fitting }), maxTokens: BATCH_MAX_TOKENS });
  const first = parseItemsBatch(await ask(slots), slots, fitting);
  const items = first.items;
  if (first.missing.length > 0) {
    const asked = first.missing.map((at) => slots[at]);
    const raw = await ask(asked);
    // an empty repair is the same as a repair that did not fill the holes
    const again = (() => { try { return parseItemsBatch(raw, asked, fitting); } catch { throw new AiProviderError("invalid_response"); } })();
    first.missing.forEach((at, i) => { items[at] = again.items[i]; });
  }
  if (items.some((it) => !it)) throw new AiProviderError("invalid_response");
  return items as GeneratedItem[];
}

/** The items of every slot, in slot order. Nothing is returned (so nothing is written) unless every batch is complete. */
async function generateItems(ai: AiTextProvider, base: ItemsBase, slots: Slot[], templates: ContextTemplate[]): Promise<GeneratedItem[]> {
  const batches: Slot[][] = [];
  for (let i = 0; i < slots.length; i += PLAN_BATCH_MAX) batches.push(slots.slice(i, i + PLAN_BATCH_MAX));
  const out: GeneratedItem[] = [];
  for (let i = 0; i < batches.length; i += BATCH_PARALLEL) {
    for (const items of await Promise.all(batches.slice(i, i + BATCH_PARALLEL).map((b) => generateBatch(ai, base, b, templates)))) out.push(...items);
  }
  return out;
}

export async function generate(env: AiEnv, plan: QuarterPlan) {
  assertStatus(plan, "confirmed", "The plan is not waiting for its items.");
  const confirmed = confirmedSettingsOf(plan);
  if (!confirmed?.quarter || confirmed.postsPerWeek === null || !confirmed.frequencyScope) return stateError("The confirmed settings are incomplete.");
  const today = wibKey(env.now);
  const from = confirmed.periodStart > today ? confirmed.periodStart : today;
  if (from > confirmed.periodEnd) fail(400, "PAST_QUARTER", "That quarter is over, so it can't be planned any more.");

  const [{ platforms, templates }, existing] = await Promise.all([
    loadEligible(env.workspaceId, env.userId, env.now),
    loadOccupancy(env.workspaceId, confirmed.accountsByPlatform, from, confirmed.periodEnd),
  ]);
  // access can be lost between confirming and a retry: refuse before any AI call; the plan stays confirmed and /generate can be retried
  const eligible = validateConfirmable(confirmed, platforms, env.now);
  if (!eligible.ok) throw new PlanError(eligible.refusal);
  const result = computeSlots({
    from,
    to: confirmed.periodEnd,
    platforms: confirmed.platforms.map((platform) => ({ platform, accountIds: confirmed.accountsByPlatform[platform] ?? [] })),
    postsPerWeek: confirmed.postsPerWeek,
    scope: confirmed.frequencyScope,
    occupancy: existing.occupancy,
  });
  if (result.slots.length === 0) fail(400, "INVALID_REQUEST", "There are no days left in this quarter to plan.");

  // before any AI call: a plan this big cannot be written reliably, and the plan stays confirmed
  if (result.slots.length > PLAN_ITEMS_MAX) fail(400, "PLAN_TOO_LARGE", `This plan would create ${result.slots.length} items. Lower posts per week or choose fewer platforms.`);

  const generated = await generateItems(
    env.ai,
    { quarter: confirmed.quarter, objective: confirmed.objective ?? "", contentLanguage: confirmed.contentLanguage, brand: confirmed.brandContext },
    result.slots,
    templates,
  );
  const explanation = explainDistribution({
    quarterLabel: quarterLabel(confirmed.quarter as never), from, to: confirmed.periodEnd, postsPerWeek: confirmed.postsPerWeek, scope: confirmed.frequencyScope,
    platforms: confirmed.platforms.map((platform) => ({ platform, label: platformName(platform) })), result, existing: { hard: existing.hard, soft: existing.soft },
  });

  await prisma.$transaction(async (tx) => {
    await lockPlan(tx, plan.id);
    const now = await tx.quarterPlan.findUnique({ where: { id: plan.id }, select: { status: true, _count: { select: { items: true } } } });
    if (!now || now.status !== "confirmed" || now._count.items > 0) stateError(STATE_CHANGED);
    await tx.quarterPlanItem.createMany({
      data: result.slots.map((slot, i) => ({
        planId: plan.id,
        plannedDate: slot.plannedDate,
        platform: slot.platform,
        accountIds: slot.accountIds,
        pillar: generated[i].pillar,
        category: generated[i].category,
        title: generated[i].title,
        format: generated[i].format,
        keyMessage: generated[i].keyMessage,
        suggestedTemplateId: generated[i].suggestedTemplateId,
        suggestedTemplateSnapshot: snapshotColumn(generated[i].suggestedTemplateId, templates),
        orderIndex: slot.orderIndex,
      })),
    });
    await tx.quarterPlan.update({
      where: { id: plan.id },
      data: {
        status: "active",
        distributionExplanation: explanation,
        messages: appended(plan, message("assistant", `Rencana Anda sudah siap: ${result.slots.length} item. ${explanation}`, "plan_ready")) as unknown as Prisma.InputJsonValue,
        version: { increment: 1 },
      },
    });
  }, { timeout: 30_000 });
  return fresh(plan.workspaceId, plan.id);
}

// ── Editing an item ─────────────────────────────────────────────────────────

export async function patchItem(env: Env, plan: QuarterPlan, itemId: string, patchBody: ItemPatch) {
  assertStatus(plan, "active", "The plan has no items to edit yet.");
  const confirmed = confirmedSettingsOf(plan);
  if (!confirmed) return stateError("The plan is not confirmed.");
  const item = (await prisma.quarterPlanItem.findFirst({ where: { id: itemId, planId: plan.id } })) ?? fail(404, "ITEM_NOT_FOUND", "Item not found.");
  if (item.lifecycleStatus === "draft_created") fail(409, "ITEM_DRAFT_CREATED", "A draft was already created from this item, so its plan fields can no longer be edited.");

  const bad = (error: string) => fail(400, "INVALID_REQUEST", error);
  const patch = { ...patchBody };
  const next = { ...valuesOf(item) } as ReturnType<typeof valuesOf>;
  Object.assign(next, patch);
  if (patch.plannedDate && (patch.plannedDate < confirmed.periodStart || patch.plannedDate > confirmed.periodEnd)) bad("Choose a date inside the planned quarter.");
  if (patch.platform && !confirmed.platforms.includes(patch.platform)) bad("That platform is not part of this plan.");
  const allowed = confirmed.accountsByPlatform[next.platform] ?? [];
  if (patch.platform && patch.platform !== item.platform && !patch.accountIds) next.accountIds = allowed;
  if (next.accountIds.length === 0 || next.accountIds.some((id) => !allowed.includes(id))) bad("Choose accounts that this plan targets on that platform.");
  if (patch.category) {
    const pillar = pillarOfCategory(patch.category as never);
    if (patch.pillar && patch.pillar !== pillar) bad(`${patch.category} belongs to ${pillar}.`);
    next.pillar = pillar;
  } else if (patch.pillar && patch.pillar !== item.pillar) bad("Change the category to change the pillar: the pillar follows the category.");

  let templates: ContextTemplate[] = [];
  if (next.suggestedTemplateId) {
    templates = await loadTemplates(env.workspaceId, [next.suggestedTemplateId]);
    const t = templates[0];
    if (patch.suggestedTemplateId && (!t || !templateFits(t, next))) bad("That template is not available for this item.");
    if (!t || !templateFits(t, next)) next.suggestedTemplateId = null; // it stopped fitting because of this edit: cleared, not kept
  }

  const changed = Object.keys(patch).filter((k) => !sameValue((item as Record<string, unknown>)[k], (next as unknown as Record<string, unknown>)[k]));
  if (changed.length === 0 && sameValue(item.suggestedTemplateId, next.suggestedTemplateId)) return detail(plan);
  const at = new Date().toISOString();
  const manualEdits = { ...((item.manualEdits as Record<string, unknown> | null) ?? {}), ...Object.fromEntries(changed.map((k) => [k, { by: env.userId, at }])) };

  await prisma.$transaction(async (tx) => {
    await lockPlan(tx, plan.id);
    const done = await tx.quarterPlanItem.updateMany({
      // updatedAt: the item is still the one this edit was worked out from (another edit or an applied revision moves it)
      where: { id: item.id, planId: plan.id, lifecycleStatus: { not: "draft_created" }, updatedAt: item.updatedAt },
      data: {
        ...next,
        suggestedTemplateSnapshot: snapshotColumn(next.suggestedTemplateId, templates),
        manualFields: [...new Set([...(item.manualFields ?? []), ...changed])],
        manualEdits: manualEdits as Prisma.InputJsonValue,
      },
    });
    if (done.count === 0) {
      const now = await tx.quarterPlanItem.findFirst({ where: { id: item.id, planId: plan.id }, select: { lifecycleStatus: true } });
      if (now?.lifecycleStatus === "draft_created") fail(409, "ITEM_DRAFT_CREATED", "A draft was already created from this item, so its plan fields can no longer be edited.");
      stateError("This item changed while you were editing it. Reload the plan and try again.");
    }
    await tx.quarterPlan.update({ where: { id: plan.id }, data: { version: { increment: 1 } } });
  }, { timeout: 30_000 });
  return fresh(plan.workspaceId, plan.id);
}

// ── Revisions ───────────────────────────────────────────────────────────────

const itemsOf = (workspaceItems: QuarterPlanItem[]) => workspaceItems as unknown as RevisionItem[];

export async function requestRevision(env: AiEnv, plan: QuarterPlan, instruction: string) {
  assertStatus(plan, "active", "The plan has no items to revise yet.");
  const confirmed = confirmedSettingsOf(plan);
  if (!confirmed) return stateError("The plan is not confirmed.");
  const open = await prisma.quarterPlanRevision.findFirst({ where: { planId: plan.id, status: "proposed" }, select: { id: true } });
  if (open) fail(409, "REVISION_PENDING", "A proposed change is still waiting. Apply or discard it first.");
  const [items, templates, labels] = await Promise.all([
    prisma.quarterPlanItem.findMany({ where: { planId: plan.id }, orderBy: [{ plannedDate: "asc" }, { orderIndex: "asc" }] }),
    loadTemplates(env.workspaceId),
    loadAccountLabels(env.workspaceId),
  ]);
  const period = { start: confirmed.periodStart, end: confirmed.periodEnd };

  const raw = await runStep(
    env.ai,
    buildRevisionPrompt({
      instruction, quarter: confirmed.quarter ?? "", period, objective: confirmed.objective ?? "", contentLanguage: confirmed.contentLanguage, brand: confirmed.brandContext,
      platforms: confirmed.platforms.map((platform) => ({ platform })),
      // the model may not change accounts (AI_FIELDS), so their ids are not sent
      items: items.map((i) => { const { accountIds: _accounts, ...values } = valuesOf(i); return { id: i.id, ...values, lifecycleStatus: i.lifecycleStatus }; }),
      templates,
    }),
    parseRevision,
  );
  const proposal = buildProposal(raw, { items: itemsOf(items), templates, accountsByPlatform: confirmed.accountsByPlatform, period });
  const summary = accountRedactor(labels)(raw.summary);
  const reply = summary || (proposal ? "Berikut perubahan yang saya usulkan." : "Tidak ada yang perlu diubah untuk permintaan itu.");

  const revision = await prisma.$transaction(async (tx) => {
    await lockPlan(tx, plan.id);
    const stillOpen = await tx.quarterPlanRevision.findFirst({ where: { planId: plan.id, status: "proposed" }, select: { id: true } });
    if (stillOpen) fail(409, "REVISION_PENDING", "A proposed change is still waiting. Apply or discard it first.");
    await tx.quarterPlan.update({ where: { id: plan.id }, data: { messages: appended(plan, message("user", instruction), message("assistant", reply, "revision")) as unknown as Prisma.InputJsonValue } });
    if (!proposal) return null;
    return tx.quarterPlanRevision.create({
      data: { planId: plan.id, instruction, basePlanVersion: plan.version, proposal: proposal as unknown as Prisma.InputJsonValue, summary, createdById: env.userId },
    });
  }, { timeout: 30_000 });
  const after = await fresh(plan.workspaceId, plan.id);
  return { plan: after, revision: revision ? after.pendingRevision : null };
}

export class ConflictsError extends PlanError {
  constructor(readonly conflicts: Conflict[]) {
    super(refusal(409, "REVISION_CONFLICTS", "The plan changed since this proposal was made. The conflicts were checked again; review them and apply once more."), { conflicts });
  }
}

export async function applyRevision(env: Env, plan: QuarterPlan, revisionId: string, resolutions: Resolution[]) {
  const templates = await loadTemplates(env.workspaceId);
  await prisma.$transaction(async (tx) => {
    await lockPlan(tx, plan.id);
    const revision = (await tx.quarterPlanRevision.findFirst({ where: { id: revisionId, planId: plan.id } })) ?? fail(404, "REVISION_NOT_FOUND", "Revision not found.");
    if (revision.status !== "proposed") fail(409, "REVISION_ALREADY_DECIDED", "This proposal was already applied or discarded.");
    const current = await tx.quarterPlan.findUnique({ where: { id: plan.id }, select: { status: true } });
    if (current?.status !== "active") stateError("The plan has no items to revise.");
    // decided again from the CURRENT items, inside the lock
    const items = await tx.quarterPlanItem.findMany({ where: { planId: plan.id }, orderBy: [{ plannedDate: "asc" }, { orderIndex: "asc" }] });
    const proposal = proposalOf(revision);
    const planned = planMutations(proposal, itemsOf(items), resolutions, templates);
    if (!planned.ok) throw new ConflictsError(planned.conflicts);

    const claimed = await tx.quarterPlanRevision.updateMany({
      where: { id: revision.id, status: "proposed" },
      data: { status: "applied", appliedById: env.userId, appliedAt: new Date(), resolutions: resolutions as unknown as Prisma.InputJsonValue },
    });
    if (claimed.count === 0) fail(409, "REVISION_ALREADY_DECIDED", "This proposal was already applied or discarded.");

    const { updates, creates, deletes } = planned.mutations;
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const u of updates) {
      const before = byId.get(u.id)!;
      const edits = Object.fromEntries(Object.entries((before.manualEdits as Record<string, unknown> | null) ?? {}).filter(([k]) => u.manualFields.includes(k)));
      // a draft claim does not take the plan lock: an item that got its draft since the read above is no longer editable, so nothing is applied
      const wrote = await tx.quarterPlanItem.updateMany({
        where: { id: u.id, planId: plan.id, lifecycleStatus: { not: "draft_created" } },
        data: {
          ...u.data,
          ...("suggestedTemplateId" in u.data ? { suggestedTemplateSnapshot: snapshotColumn(u.data.suggestedTemplateId ?? null, templates) } : {}),
          manualFields: u.manualFields,
          manualEdits: edits as Prisma.InputJsonValue,
        },
      });
      if (wrote.count === 0) stateError("An item was turned into a draft while this change was being applied. Review the plan and ask again.");
    }
    if (deletes.length > 0) {
      const ids = [...new Set(deletes)];
      const removed = await tx.quarterPlanItem.deleteMany({ where: { planId: plan.id, id: { in: ids }, lifecycleStatus: { not: "draft_created" } } });
      // a draft claim does not take the plan lock: a removal that cannot be completed (item drafted or gone since the read) rolls the whole apply back
      if (removed.count !== ids.length) stateError("An item was turned into a draft while this change was being applied. Review the plan and ask again.");
    }
    const top = items.reduce((m, i) => Math.max(m, i.orderIndex), -1);
    if (creates.length > 0) {
      await tx.quarterPlanItem.createMany({
        data: creates.map(({ tempId: _tempId, ...a }, i) => ({ ...a, planId: plan.id, suggestedTemplateSnapshot: snapshotColumn(a.suggestedTemplateId, templates), orderIndex: top + 1 + i })),
      });
    }
    await tx.quarterPlan.update({ where: { id: plan.id }, data: { version: { increment: 1 } } });
    const after = await tx.quarterPlanItem.findMany({ where: { planId: plan.id }, orderBy: [{ plannedDate: "asc" }, { orderIndex: "asc" }] });
    await tx.quarterPlanRevision.update({
      where: { id: revision.id },
      data: { beforeSnapshot: JSON.parse(JSON.stringify(items)), afterSnapshot: JSON.parse(JSON.stringify(after)) },
    });
  }, { timeout: 30_000 });
  return revisionAnswer(env.workspaceId, plan.id, revisionId);
}

export async function rejectRevision(env: Env, plan: QuarterPlan, revisionId: string) {
  const revision = (await prisma.quarterPlanRevision.findFirst({ where: { id: revisionId, planId: plan.id }, select: { id: true } })) ?? fail(404, "REVISION_NOT_FOUND", "Revision not found.");
  const done = await prisma.quarterPlanRevision.updateMany({
    where: { id: revision.id, planId: plan.id, status: "proposed" },
    data: { status: "rejected", rejectedById: env.userId, rejectedAt: new Date() },
  });
  if (done.count === 0) fail(409, "REVISION_ALREADY_DECIDED", "This proposal was already applied or discarded.");
  return revisionAnswer(env.workspaceId, plan.id, revisionId);
}

/** The plan and the revision as they are now. */
export async function revisionAnswer(workspaceId: string, planId: string, revisionId: string) {
  const plan = await fresh(workspaceId, planId);
  const all = await prisma.quarterPlanRevision.findFirst({ where: { id: revisionId, planId } });
  const items = await prisma.quarterPlanItem.findMany({ where: { planId } });
  return { plan, revision: all ? toRevisionView(all, items) : null };
}
