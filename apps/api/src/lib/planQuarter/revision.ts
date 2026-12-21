// Plan the Quarter: AI revisions. A proposal is immutable: what to add, what to change ({ field: { from, to } }) and what to remove.
// Applying it re-reads the CURRENT items and decides again, field by field, what would overwrite something a person did. Pure.
import { randomUUID } from "node:crypto";
import { AiProviderError } from "../ai/provider.js";
import type { RawRevision } from "../ai/planQuarter.js";
import { isDateKey } from "../dashboardData.js";
import {
  AI_FIELDS, ITEM_FORMATS, KEY_MESSAGE_MAX, TITLE_MAX, isPlanCategory, pillarOfCategory, sameValue, templateFits,
  type ContextTemplate, type ItemValues,
} from "./core.js";

/** The part of an item row a revision reads. */
export interface RevisionItem extends ItemValues {
  id: string;
  lifecycleStatus: string;
  manualFields: string[];
}

export interface ProposalAddition extends ItemValues { tempId: string }
export interface ProposalUpdate { itemId: string; title: string; changes: Record<string, { from: unknown; to: unknown }> }
export interface Proposal {
  additions: ProposalAddition[];
  updates: ProposalUpdate[];
  removals: Array<{ itemId: string; title: string }>;
}

export const isEmptyProposal = (p: Proposal): boolean => p.additions.length + p.updates.length + p.removals.length === 0;
export const REMOVE_FIELD = "__remove__";
export const conflictKey = (itemId: string, field: string): string => `${itemId}:${field}`;

/** Draft-created items are read-only for plan fields: a revision never touches them. */
const editable = (i: RevisionItem | undefined): i is RevisionItem => !!i && i.lifecycleStatus !== "draft_created";

export interface ProposalContext {
  items: RevisionItem[];
  templates: ContextTemplate[];
  /** The confirmed accounts of every platform in the plan. */
  accountsByPlatform: Record<string, string[]>;
  period: { start: string; end: string };
}

const invalid = () => new AiProviderError("invalid_response");

function checkValue(field: string, value: unknown, period: { start: string; end: string }): unknown {
  switch (field) {
    case "plannedDate":
      if (typeof value !== "string" || !isDateKey(value) || value < period.start || value > period.end) throw invalid();
      return value;
    case "category":
      if (!isPlanCategory(value)) throw invalid();
      return value;
    case "format":
      if (!(ITEM_FORMATS as readonly unknown[]).includes(value)) throw invalid();
      return value;
    case "title":
    case "keyMessage": {
      const max = field === "title" ? TITLE_MAX : KEY_MESSAGE_MAX;
      if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw invalid();
      return value.trim();
    }
    default: // suggestedTemplateId
      if (value !== null && typeof value !== "string") throw invalid();
      return value || null;
  }
}

/**
 * The AI's answer as a proposal against the plan, or null when it changes nothing. Ids, dates, categories and templates are checked
 * here; an answer that names something that does not exist is an invalid response, never half-used. Platforms and accounts are never
 * changed by an AI (they are the person's settings), and the pillar always follows the category.
 */
export function buildProposal(raw: RawRevision, ctx: ProposalContext): Proposal | null {
  const byId = new Map(ctx.items.map((i) => [i.id, i]));
  const removed = new Set<string>();
  const removals: Proposal["removals"] = [];
  for (const id of new Set(raw.removals)) {
    const item = byId.get(id);
    if (!item) throw invalid();
    if (editable(item)) { removals.push({ itemId: id, title: item.title }); removed.add(id); }
  }

  const updates: ProposalUpdate[] = [];
  for (const u of raw.updates) {
    const item = byId.get(u.itemId);
    if (!item) throw invalid();
    if (!editable(item) || removed.has(item.id) || updates.some((x) => x.itemId === item.id)) continue;
    const changes: ProposalUpdate["changes"] = {};
    const next: Record<string, unknown> = { ...item };
    for (const field of AI_FIELDS) {
      if (!(field in u.changes)) continue;
      const to = checkValue(field, u.changes[field], ctx.period);
      if (!sameValue(item[field], to)) { changes[field] = { from: item[field], to }; next[field] = to; }
    }
    if (Object.keys(changes).length === 0) continue;
    // the template must still fit what the item becomes: one the AI proposes that does not is invalid; one that merely stopped fitting is cleared
    const templateId = next.suggestedTemplateId as string | null;
    if (templateId) {
      const t = ctx.templates.find((x) => x.id === templateId);
      const fits = !!t && templateFits(t, { platform: item.platform, category: next.category as string, format: next.format as string });
      if (!fits) {
        if (changes.suggestedTemplateId) throw invalid();
        changes.suggestedTemplateId = { from: item.suggestedTemplateId, to: null };
      }
    }
    updates.push({ itemId: item.id, title: item.title, changes });
  }

  const additions: ProposalAddition[] = raw.additions.map((a) => {
    const accountIds = ctx.accountsByPlatform[a.platform];
    if (!accountIds?.length) throw invalid();
    const category = checkValue("category", a.category, ctx.period) as string;
    const format = checkValue("format", a.format, ctx.period) as string;
    const templateId = a.suggestedTemplateId || null;
    if (templateId) {
      const t = ctx.templates.find((x) => x.id === templateId);
      if (!t || !templateFits(t, { platform: a.platform, category, format })) throw invalid();
    }
    return {
      tempId: `add_${randomUUID().slice(0, 8)}`,
      plannedDate: checkValue("plannedDate", a.plannedDate, ctx.period) as string,
      platform: a.platform,
      accountIds,
      pillar: pillarOfCategory(category as never),
      category,
      title: checkValue("title", a.title, ctx.period) as string,
      format,
      keyMessage: checkValue("keyMessage", a.keyMessage, ctx.period) as string,
      suggestedTemplateId: templateId,
    };
  });

  const proposal = { additions, updates, removals };
  return isEmptyProposal(proposal) ? null : proposal;
}

// ── Conflicts ───────────────────────────────────────────────────────────────

export interface Conflict {
  key: string;
  itemId: string;
  itemTitle: string;
  field: string;
  kind: "field" | "remove";
  currentValue: unknown;
  proposedValue: unknown;
  reason: "manual_edit" | "changed_since_proposal";
}

/**
 * What the proposal would overwrite RIGHT NOW. A field is a conflict when a person edited it by hand (and the proposal would change its
 * value), or when it holds neither the value the proposal started from nor the one it proposes. A removal is a conflict when the item
 * has any hand-edited field. An item that is gone or already has a draft is not in conflict: its changes are skipped.
 */
export function conflictsOf(proposal: Proposal, items: RevisionItem[]): Conflict[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out: Conflict[] = [];
  for (const u of proposal.updates) {
    const item = byId.get(u.itemId);
    if (!editable(item)) continue;
    for (const [field, { from, to }] of Object.entries(u.changes)) {
      const current = item[field as keyof ItemValues];
      if (sameValue(current, to)) continue;
      const reason = item.manualFields.includes(field) ? "manual_edit" : !sameValue(current, from) ? "changed_since_proposal" : null;
      if (reason) out.push({ key: conflictKey(item.id, field), itemId: item.id, itemTitle: item.title, field, kind: "field", currentValue: current, proposedValue: to, reason });
    }
  }
  for (const r of proposal.removals) {
    const item = byId.get(r.itemId);
    if (editable(item) && item.manualFields.length > 0) {
      out.push({ key: conflictKey(item.id, REMOVE_FIELD), itemId: item.id, itemTitle: item.title, field: REMOVE_FIELD, kind: "remove", currentValue: null, proposedValue: null, reason: "manual_edit" });
    }
  }
  return out;
}

export type Resolution = { itemId: string; field: string; resolution: "keep" | "accept_ai" };

export interface Mutations {
  updates: Array<{ id: string; data: Partial<ItemValues>; manualFields: string[] }>;
  creates: ProposalAddition[];
  deletes: string[];
}

/**
 * What to write, given the conflicts and the person's resolutions. Returns the conflicts still unresolved when there are any (nothing is
 * written then). "keep" leaves the field (or the item) as it is; "accept_ai" takes the proposed value and clears the field's hand-edit mark.
 */
export function planMutations(
  proposal: Proposal,
  items: RevisionItem[],
  resolutions: Resolution[],
  templates: ContextTemplate[],
): { ok: true; mutations: Mutations } | { ok: false; conflicts: Conflict[] } {
  const conflicts = conflictsOf(proposal, items);
  const chosen = new Map(resolutions.map((r) => [conflictKey(r.itemId, r.field), r.resolution]));
  if (conflicts.some((c) => !chosen.has(c.key))) return { ok: false, conflicts };
  const conflicting = new Set(conflicts.map((c) => c.key));
  const byId = new Map(items.map((i) => [i.id, i]));

  const updates: Mutations["updates"] = [];
  for (const u of proposal.updates) {
    const item = byId.get(u.itemId);
    if (!editable(item)) continue;
    const data: Record<string, unknown> = {};
    let manual = item.manualFields;
    for (const [field, { to }] of Object.entries(u.changes)) {
      const key = conflictKey(item.id, field);
      if (sameValue(item[field as keyof ItemValues], to)) continue;
      if (conflicting.has(key)) {
        if (chosen.get(key) !== "accept_ai") continue;
        manual = manual.filter((f) => f !== field);
      }
      data[field] = to;
    }
    if (typeof data.category === "string") {
      data.pillar = pillarOfCategory(data.category as never);
      manual = manual.filter((f) => f !== "pillar"); // the pillar follows the category that was just accepted
    }
    // a template that no longer fits what the item became is cleared, never kept
    const finalTemplate = (data.suggestedTemplateId ?? item.suggestedTemplateId) as string | null;
    if (finalTemplate) {
      const t = templates.find((x) => x.id === finalTemplate);
      const final = { ...item, ...data } as ItemValues;
      if (!t || !templateFits(t, final)) data.suggestedTemplateId = null;
    }
    if (Object.keys(data).length > 0) updates.push({ id: item.id, data: data as Partial<ItemValues>, manualFields: manual });
  }

  const deletes = proposal.removals
    .filter((r) => editable(byId.get(r.itemId)) && (!conflicting.has(conflictKey(r.itemId, REMOVE_FIELD)) || chosen.get(conflictKey(r.itemId, REMOVE_FIELD)) === "accept_ai"))
    .map((r) => r.itemId);
  // an added item's template is checked again against the templates available NOW: one that stopped fitting is cleared, never kept
  const creates = proposal.additions.map((a) => {
    const t = a.suggestedTemplateId ? templates.find((x) => x.id === a.suggestedTemplateId) : undefined;
    return a.suggestedTemplateId && (!t || !templateFits(t, a)) ? { ...a, suggestedTemplateId: null } : a;
  });
  return { ok: true, mutations: { updates, creates, deletes } };
}
