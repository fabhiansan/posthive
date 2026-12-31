// Plan the Quarter: AI proposals, the conflicts they cause against the CURRENT plan, and what applying writes.
import { describe, expect, it } from "vitest";
import { AiProviderError } from "../ai/provider.js";
import { parseCopy, parseItems, parseItemsBatch, parseRevision } from "../ai/planQuarter.js";
import { buildProposal, conflictsOf, planMutations, type Proposal, type RevisionItem } from "./revision.js";
import type { ContextTemplate } from "./core.js";
import { toItemView } from "./view.js";

const item = (over: Partial<RevisionItem> = {}): RevisionItem => ({
  id: "i1", plannedDate: "2027-01-10", platform: "instagram", accountIds: ["a1"], pillar: "Educational", category: "Tips/How To", title: "Old title", format: "single",
  keyMessage: "Old message", suggestedTemplateId: null, lifecycleStatus: "planned", manualFields: [], ...over,
});
const templates: ContextTemplate[] = [{ id: "t1", name: "Tips carousel", pillar: "Educational", category: "Tips/How To", format: "carousel", platforms: ["instagram"] }];
const period = { start: "2027-01-01", end: "2027-03-31" };
const ctx = (items: RevisionItem[]) => ({ items, templates, accountsByPlatform: { instagram: ["a1"] }, period });
const raw = (over: Record<string, unknown>) => parseRevision(JSON.stringify({ summary: "s", ...over }));

const titleProposal = (): Proposal => ({ additions: [], updates: [{ itemId: "i1", title: "Old title", changes: { title: { from: "Old title", to: "New title" } } }], removals: [] });

describe("building a proposal from the AI's answer", () => {
  it("records from and to and ignores a change that changes nothing", () => {
    const p = buildProposal(raw({ updates: [{ itemId: "i1", changes: { title: "New title", keyMessage: "Old message" } }] }), ctx([item()]));
    expect(p?.updates[0].changes).toEqual({ title: { from: "Old title", to: "New title" } });
  });
  it("is null when nothing changes", () => {
    expect(buildProposal(raw({}), ctx([item()]))).toBeNull();
  });
  it.each([
    ["an unknown item", { updates: [{ itemId: "zzz", changes: { title: "x" } }] }],
    ["an unknown removal", { removals: ["zzz"] }],
    ["a date outside the quarter", { updates: [{ itemId: "i1", changes: { plannedDate: "2027-04-01" } }] }],
    ["an unknown category", { updates: [{ itemId: "i1", changes: { category: "Made up" } }] }],
    ["a template that does not fit", { updates: [{ itemId: "i1", changes: { suggestedTemplateId: "t1" } }] }],
    ["an addition on a platform outside the plan", { additions: [{ plannedDate: "2027-02-01", platform: "linkedin", category: "Tips/How To", title: "t", format: "single", keyMessage: "k" }] }],
  ])("rejects %s as an invalid answer", (_n, body) => {
    expect(() => buildProposal(raw(body), ctx([item()]))).toThrow(AiProviderError);
  });
  it("never touches an item that already has a draft", () => {
    const p = buildProposal(raw({ updates: [{ itemId: "i1", changes: { title: "x" } }], removals: ["i1"] }), ctx([item({ lifecycleStatus: "draft_created" })]));
    expect(p).toBeNull();
  });
  it("clears a template that stops fitting after the change, and derives nothing from the pillar", () => {
    const p = buildProposal(raw({ updates: [{ itemId: "i1", changes: { format: "single" } }] }), ctx([item({ format: "carousel", suggestedTemplateId: "t1" })]));
    expect(p?.updates[0].changes.suggestedTemplateId).toEqual({ from: "t1", to: null });
  });
  it("adds an item with the plan's accounts and the category's pillar", () => {
    const p = buildProposal(raw({ additions: [{ plannedDate: "2027-02-01", platform: "instagram", category: "Tips/How To", title: "New", format: "single", keyMessage: "k" }] }), ctx([item()]));
    expect(p?.additions[0]).toMatchObject({ platform: "instagram", accountIds: ["a1"], pillar: "Educational", suggestedTemplateId: null });
    expect(p?.additions[0].tempId).toMatch(/^add_/);
  });
});

describe("conflicts, decided from the CURRENT items", () => {
  it("has none when the field is untouched", () => {
    expect(conflictsOf(titleProposal(), [item()])).toEqual([]);
  });
  it("is a manual edit conflict when a person edited the field", () => {
    const [c] = conflictsOf(titleProposal(), [item({ title: "Mine", manualFields: ["title"] })]);
    expect(c).toMatchObject({ key: "i1:title", kind: "field", reason: "manual_edit", currentValue: "Mine", proposedValue: "New title" });
  });
  it("is a changed-since-proposal conflict when the value matches neither side", () => {
    const [c] = conflictsOf(titleProposal(), [item({ title: "Drifted" })]);
    expect(c.reason).toBe("changed_since_proposal");
  });
  it("is not a conflict when the item already holds the proposed value", () => {
    expect(conflictsOf(titleProposal(), [item({ title: "New title", manualFields: ["title"] })])).toEqual([]);
  });
  it("makes removing an item with a hand-edited field a conflict", () => {
    const p: Proposal = { additions: [], updates: [], removals: [{ itemId: "i1", title: "Old title" }] };
    expect(conflictsOf(p, [item({ manualFields: ["keyMessage"] })])).toMatchObject([{ key: "i1:__remove__", kind: "remove" }]);
    expect(conflictsOf(p, [item()])).toEqual([]);
  });
});

describe("applying", () => {
  it("writes nothing and returns the recomputed conflicts while any is unresolved", () => {
    const out = planMutations(titleProposal(), [item({ title: "Mine", manualFields: ["title"] })], [], templates);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.conflicts.map((c) => c.key)).toEqual(["i1:title"]);
  });
  it("keep leaves the person's value and its mark", () => {
    const out = planMutations(titleProposal(), [item({ title: "Mine", manualFields: ["title"] })], [{ itemId: "i1", field: "title", resolution: "keep" }], templates);
    expect(out).toEqual({ ok: true, mutations: { updates: [], creates: [], deletes: [] } });
  });
  it("accept_ai takes the value and clears that field's hand-edit mark", () => {
    const out = planMutations(titleProposal(), [item({ title: "Mine", manualFields: ["title", "keyMessage"] })], [{ itemId: "i1", field: "title", resolution: "accept_ai" }], templates);
    expect(out.ok && out.mutations.updates).toEqual([{ id: "i1", data: { title: "New title" }, manualFields: ["keyMessage"] }]);
  });
  it("applies a clean change without any resolution, and the same proposal again changes nothing", () => {
    const first = planMutations(titleProposal(), [item()], [], templates);
    expect(first.ok && first.mutations.updates).toHaveLength(1);
    const again = planMutations(titleProposal(), [item({ title: "New title" })], [], templates);
    expect(again.ok && again.mutations.updates).toEqual([]);
  });
  it("removes an item only when it has no hand edit or the person accepts", () => {
    const p: Proposal = { additions: [], updates: [], removals: [{ itemId: "i1", title: "Old title" }] };
    expect(planMutations(p, [item()], [], templates)).toMatchObject({ ok: true, mutations: { deletes: ["i1"] } });
    expect(planMutations(p, [item({ manualFields: ["title"] })], [{ itemId: "i1", field: "__remove__", resolution: "keep" }], templates)).toMatchObject({ ok: true, mutations: { deletes: [] } });
    expect(planMutations(p, [item({ manualFields: ["title"] })], [{ itemId: "i1", field: "__remove__", resolution: "accept_ai" }], templates)).toMatchObject({ ok: true, mutations: { deletes: ["i1"] } });
  });
  it("skips an item that got a draft in the meantime", () => {
    const out = planMutations(titleProposal(), [item({ lifecycleStatus: "draft_created" })], [], templates);
    expect(out.ok && out.mutations.updates).toEqual([]);
  });
  it("moves the pillar with an accepted category", () => {
    const p: Proposal = { additions: [], updates: [{ itemId: "i1", title: "t", changes: { category: { from: "Tips/How To", to: "Product Features" } } }], removals: [] };
    const out = planMutations(p, [item()], [], templates);
    expect(out.ok && out.mutations.updates[0].data).toMatchObject({ category: "Product Features", pillar: expect.any(String) });
  });
});

describe("the AI's answers are parsed strictly", () => {
  const slots = [{ platform: "instagram" }, { platform: "instagram" }];
  const row = (extra: object = {}) => ({ category: "Tips/How To", title: "T", format: "single", keyMessage: "K", ...extra });

  it("reads a fenced answer", () => {
    const out = parseItems("```json\n" + JSON.stringify({ items: [row({ slot: 0 }), row({ slot: 1 })] }) + "\n```", slots, templates);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ pillar: "Educational", suggestedTemplateId: null });
  });
  it.each([
    ["not JSON", "hello"],
    ["the wrong count", JSON.stringify({ items: [row()] })],
    ["an unknown category", JSON.stringify({ items: [row({ category: "Nope" }), row()] })],
    ["Ask Me Anything (it has no pillar)", JSON.stringify({ items: [row({ category: "Ask Me Anything" }), row()] })],
    ["a bad format", JSON.stringify({ items: [row({ format: "video" }), row()] })],
    ["an empty list", JSON.stringify({ items: [] })],
    ["an empty title", JSON.stringify({ items: [row({ title: "  " }), row()] })],
    ["a truncated answer", JSON.stringify({ items: [row(), row()] }).slice(0, 60)],
    ["a repeated slot", JSON.stringify({ items: [row({ slot: 0 }), row({ slot: 0 })] })],
  ])("refuses %s", (_n, body) => {
    expect(() => parseItems(body, slots, templates)).toThrow(AiProviderError);
  });
  it("drops a suggested template that is invented or does not fit the slot, but keeps the item", () => {
    for (const suggestedTemplateId of ["t9", "t1"]) { // t1 is a carousel template, the items are single
      const out = parseItems(JSON.stringify({ items: [row({ suggestedTemplateId }), row()] }), slots, templates);
      expect(out).toHaveLength(2);
      expect(out[0]).toMatchObject({ title: "T", suggestedTemplateId: null });
    }
  });
  it("normalizes the letter case of a category and a format, and cuts an over-long text to its limit", () => {
    const out = parseItems(JSON.stringify({ items: [row({ category: " tips/how to ", format: "Single", title: "x".repeat(500), keyMessage: "y".repeat(2000) }), row()] }), slots, templates);
    expect(out[0]).toMatchObject({ category: "Tips/How To", pillar: "Educational", format: "single" });
    expect(out[0].title).toHaveLength(200);
    expect(out[0].keyMessage).toHaveLength(1000);
  });
  it("accepts a template that fits", () => {
    const out = parseItems(JSON.stringify({ items: [row({ format: "carousel", suggestedTemplateId: "t1" }), row()] }), slots, templates);
    expect(out[0].suggestedTemplateId).toBe("t1");
  });
  describe("a batch of a big plan is read one item at a time", () => {
    const three = [{ platform: "instagram" }, { platform: "instagram" }, { platform: "instagram" }];
    it("keeps the valid items and lists the slots that are malformed, out of range, repeated or absent", () => {
      const raw = JSON.stringify({ items: [row({ slot: 0 }), row({ slot: 1, category: "Nope" }), row({ slot: 9 }), row({ slot: 2, title: " " })] });
      const out = parseItemsBatch(raw, three, templates);
      expect(out.missing).toEqual([1, 2]);
      expect(out.items[0]).toMatchObject({ category: "Tips/How To", suggestedTemplateId: null });
      const dup = parseItemsBatch(JSON.stringify({ items: [row({ slot: 0 }), row({ slot: 0 }), row({ slot: 1 }), row({ slot: 2 })] }), three, templates);
      expect(dup.missing).toEqual([0]); // a slot named twice is ambiguous
    });
    it("normalizes like the strict parser and returns no missing slot for a full answer", () => {
      const out = parseItemsBatch(JSON.stringify({ items: [row({ category: " tips/how to ", format: "Carousel", suggestedTemplateId: "t1" }), row(), row()] }), three, templates);
      expect(out.missing).toEqual([]);
      expect(out.items[0]).toMatchObject({ category: "Tips/How To", format: "carousel", suggestedTemplateId: "t1" });
    });
    it.each([["not JSON", "hello"], ["a wrong root", "[]"], ["no items list", "{}"], ["an empty list", '{"items":[]}'], ["a truncated answer", '{"items":[{"slot":0,"cat']])("throws for %s, so nothing is repaired", (_n, body) => {
      expect(() => parseItemsBatch(body, three, templates)).toThrow(AiProviderError);
    });
  });
  it("reads a stored item with NULL array columns as empty lists instead of crashing the plan", () => {
    const stored = { ...item(), accountIds: null, manualFields: null, suggestedTemplateSnapshot: null, draftPostJobId: null, draftErrorCode: null, createdAt: new Date(0), updatedAt: new Date(0), orderIndex: 0 };
    expect(toItemView(stored as never)).toMatchObject({ accountIds: [], manualFields: [], suggestedTemplate: null });
  });
  it("cleans the hashtags of a draft's copy", () => {
    const cw = { version: 1, slides: [{ headline: "H", body: "B", description: "D" }] };
    const raw = (o: object) => JSON.stringify({ caption: " Hi ", cta: "", hashtags: ["#One", "two words"], ...o });
    expect(parseCopy(raw({ copywriting: cw }), "single")).toEqual({ caption: "Hi", cta: null, hashtags: ["One", "twowords"], copywriting: cw });
    expect(() => parseCopy('{"caption":""}', "single")).toThrow(AiProviderError);
    // Copywriting is required and must fit the format
    expect(() => parseCopy(raw({}), "single")).toThrow(AiProviderError);
    expect(() => parseCopy(raw({ copywriting: cw }), "carousel")).toThrow(AiProviderError);
    expect(() => parseCopy(raw({ copywriting: cw }), "reel")).toThrow(AiProviderError);
    const two = { version: 1, slides: [cw.slides[0], cw.slides[0]] };
    expect(parseCopy(raw({ copywriting: two }), "carousel").copywriting.slides).toHaveLength(2);
    expect(parseCopy(raw({ copywriting: two }), "single").copywriting.slides).toHaveLength(1);
  });
});
