import { describe, expect, it } from "vitest";
import type { ContextTemplate } from "../planQuarter/core.js";
import {
  compatibleTemplates, onePostChatSchema, onePostDraftBodySchema, snapshotTemplate,
} from "./core.js";

const tpl = (patch: Partial<ContextTemplate> = {}): ContextTemplate => ({
  id: "t1",
  name: "Tips single",
  pillar: "Educational",
  category: "Tips/How To",
  format: "single",
  platforms: ["instagram", "linkedin"],
  previewUrl: null,
  ...patch,
});

describe("compatibleTemplates", () => {
  const templates = [
    tpl({ id: "both" }),
    tpl({ id: "ig", platforms: ["instagram"] }),
    tpl({ id: "carousel", format: "carousel" }),
    tpl({ id: "case", category: "Case Study", pillar: "Promotional" }),
  ];

  it("needs the category, the format and every selected account platform", () => {
    expect(compatibleTemplates(templates, ["instagram"], "Tips/How To", "single").map((t) => t.id)).toEqual(["both", "ig"]);
    expect(compatibleTemplates(templates, ["instagram", "linkedin"], "Tips/How To", "single").map((t) => t.id)).toEqual(["both"]);
    expect(compatibleTemplates(templates, ["instagram", "linkedin"], "Tips/How To", "carousel").map((t) => t.id)).toEqual(["carousel"]);
    expect(compatibleTemplates(templates, ["instagram", "linkedin"], "Case Study", "single").map((t) => t.id)).toEqual(["case"]);
  });

  it("offers none when no template covers every selected platform; before an account is picked it fits category and format", () => {
    expect(compatibleTemplates(templates, [], "Tips/How To", "single").map((t) => t.id)).toEqual(["both", "ig"]);
    expect(compatibleTemplates(templates, ["instagram", "linkedin", "twitter"], "Tips/How To", "single")).toEqual([]);
    expect(compatibleTemplates(templates, ["twitter"], "Tips/How To", "single")).toEqual([]);
  });
});

describe("schemas and snapshot", () => {
  const proposal = {
    title: "Port safety", category: "Case Study", format: "single", caption: "Wear PPE.",
    keyPoints: ["PPE"], photoSuggestions: ["Dock at dawn"], suggestedTemplateId: null,
    copywriting: { version: 1, slides: [{ headline: "H", body: "B", description: "D" }] },
  };

  it("requires a valid copywriting shape (empty fields allowed for manual editing) and never trusts extra keys", () => {
    const empty = { version: 1, slides: [{ headline: "", body: "", description: "" }] };
    expect(onePostDraftBodySchema.safeParse({ ...proposal, accountIds: ["a1"], copywriting: empty }).success).toBe(true);
    const { copywriting: _omit, ...without } = proposal;
    expect(onePostDraftBodySchema.safeParse({ ...without, accountIds: ["a1"] }).success).toBe(false);
    for (const bad of [
      { version: 2, slides: empty.slides },
      { version: 1, slides: [] },
      { version: 1, slides: Array(21).fill(empty.slides[0]) },
      { version: 1, slides: [{ headline: "x".repeat(5001), body: "", description: "" }] },
      { version: 1, slides: [{ headline: "", body: "", description: "", extra: "x" }] },
    ]) {
      expect(onePostDraftBodySchema.safeParse({ ...proposal, accountIds: ["a1"], copywriting: bad }).success).toBe(false);
      expect(onePostChatSchema.safeParse({ messages: [{ role: "user", content: "x" }], proposal: { ...proposal, copywriting: bad } }).success).toBe(false);
    }
    expect(onePostChatSchema.safeParse({ messages: [{ role: "user", content: "x" }], proposal, manualFields: ["copywriting"] }).success).toBe(true);
  });

  it("accepts a proposal and gives defaults for omitted optional fields", () => {
    expect(onePostDraftBodySchema.parse({ ...proposal, accountIds: ["a1"] })).toMatchObject({ suggestedTemplateId: null, keyPoints: ["PPE"] });
    const chat = onePostChatSchema.parse({ messages: [{ role: "user", content: "hello" }] });
    expect(chat).toMatchObject({ accountIds: [], manualFields: [] });
    expect(chat.proposal).toBeUndefined();
  });

  it("rejects an unknown category, wrong format, empty account list, and ignores an untrusted pillar", () => {
    expect(() => onePostDraftBodySchema.parse({ ...proposal, category: "Nope", accountIds: ["a1"] })).toThrow();
    expect(() => onePostDraftBodySchema.parse({ ...proposal, format: "reel", accountIds: ["a1"] })).toThrow();
    expect(() => onePostDraftBodySchema.parse({ ...proposal, accountIds: [] })).toThrow();
    const parsed = onePostDraftBodySchema.parse({ ...proposal, accountIds: ["a1"], pillar: "Entertainment" });
    expect(parsed).not.toHaveProperty("pillar");
    expect(onePostChatSchema.parse({ messages: [{ role: "user", content: "hi" }], accountIds: ["a1"], extra: true })).not.toHaveProperty("extra");
  });

  it("accepts the exact bounds the web checks before enabling Create draft, and rejects one past them", () => {
    const ok = {
      ...proposal, accountIds: ["a1"], title: "t".repeat(200), caption: "c".repeat(5000),
      keyPoints: Array(20).fill("k".repeat(500)), photoSuggestions: Array(20).fill("p"),
    };
    expect(onePostDraftBodySchema.safeParse(ok).success).toBe(true);
    for (const bad of [{ title: "t".repeat(201) }, { caption: "c".repeat(5001) }, { keyPoints: Array(21).fill("k") }, { photoSuggestions: ["p".repeat(501)] }]) {
      expect(onePostDraftBodySchema.safeParse({ ...ok, ...bad }).success).toBe(false);
    }
  });

  it("snapshots the template fields the client shows", () => {
    expect(snapshotTemplate(tpl({ previewUrl: "/p.png" }))).toEqual({
      id: "t1", name: "Tips single", previewUrl: "/p.png", format: "single",
      platforms: ["instagram", "linkedin"], category: "Tips/How To",
    });
  });
});
