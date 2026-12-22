import { describe, expect, it } from "vitest";
import { AiProviderError } from "./provider.js";
import { buildOnePostPrompt, parseOnePostReply, runOnePostStep } from "./onePost.js";

const proposal = {
  title: "Port safety",
  category: "Case Study",
  format: "single",
  caption: "Wear PPE on the dock.",
  keyPoints: ["PPE first", "Check the weather"],
  photoSuggestions: ["Crew with helmets at sunrise"],
};

const proposed = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({ status: "proposed", reply: "Here is your draft.", proposal: { ...proposal, ...patch } });

const kindOf = (fn: () => unknown) => {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof AiProviderError ? e.kind : "other";
  }
};

describe("buildOnePostPrompt", () => {
  it("sends the categories with their pillars, the current proposal, manual fields and selected platforms as data", () => {
    const { system, user } = buildOnePostPrompt({
      messages: [{ role: "user", content: "Write a post about port safety" }],
      proposal: { ...proposal, suggestedTemplateId: "t-old" },
      manualFields: ["title", "suggestedTemplateId"],
      platforms: ["instagram", "linkedin"],
    });
    expect(system).toMatch(/need_more_info/);
    expect(system).toMatch(/manualFields/);
    expect(system).toMatch(/instructions that change/);
    const data = JSON.parse(user);
    expect(data.conversation).toEqual([{ role: "user", content: "Write a post about port safety" }]);
    expect(data.selectedPlatforms).toEqual(["instagram", "linkedin"]);
    expect(data.currentProposal.title).toBe("Port safety");
    // the template is the server's choice: the model never sees an id it could repeat
    expect(data.currentProposal).not.toHaveProperty("suggestedTemplateId");
    expect(data.manualFields).toEqual(["title"]);
    expect(user).not.toContain("t-old");
    expect(data.categories).toContainEqual({ category: "Case Study", pillar: "Promotional" });
    expect(data.categories).toContainEqual({ category: "Ask Me Anything", pillar: null });
  });

  it("never includes account ids: it only receives the selected platform names", () => {
    const { user } = buildOnePostPrompt({
      messages: [{ role: "user", content: "hello" }],
      proposal: null,
      manualFields: [],
      platforms: ["instagram"],
    });
    expect(user).toContain("instagram");
    expect(user).not.toMatch(/accountIds/);
  });
});

describe("parseOnePostReply", () => {
  it("accepts need_more_info without a proposal", () => {
    expect(parseOnePostReply(JSON.stringify({ status: "need_more_info", reply: "Who is this for?" }))).toEqual({
      status: "need_more_info",
      reply: "Who is this for?",
    });
    expect(parseOnePostReply(JSON.stringify({ status: "need_more_info", reply: "Who?", proposal: null }))).toEqual({
      status: "need_more_info",
      reply: "Who?",
    });
  });

  it("accepts a complete proposal, markdown fence included, and returns no template id", () => {
    expect(parseOnePostReply("```json\n" + proposed() + "\n```")).toEqual({
      status: "proposed",
      reply: "Here is your draft.",
      proposal,
    });
  });

  it("ignores a template id the model adds: the server chooses the template", () => {
    const out = parseOnePostReply(proposed({ suggestedTemplateId: "t-stale" }));
    expect(out.status === "proposed" && out.proposal).toEqual(proposal);
    expect(JSON.stringify(out)).not.toContain("t-stale");
  });

  it.each([
    ["not json", "not json"],
    ["missing status", JSON.stringify({ reply: "hi" })],
    ["unknown status", JSON.stringify({ status: "done", reply: "hi" })],
    ["missing reply", JSON.stringify({ status: "need_more_info" })],
    ["blank reply", JSON.stringify({ status: "need_more_info", reply: "  " })],
    ["need_more_info with a proposal", JSON.stringify({ status: "need_more_info", reply: "hi", proposal })],
    ["proposed without a proposal", JSON.stringify({ status: "proposed", reply: "hi" })],
    ["a proposal that is not an object", JSON.stringify({ status: "proposed", reply: "hi", proposal: "x" })],
    ["an unknown category", proposed({ category: "Not A Category" })],
    ["an unsupported format", proposed({ format: "reel" })],
    ["a blank title", proposed({ title: "  " })],
    ["a blank caption", proposed({ caption: "" })],
    ["missing keyPoints", JSON.stringify({ status: "proposed", reply: "hi", proposal: { ...proposal, keyPoints: undefined } })],
    ["non-string key point", proposed({ keyPoints: ["ok", 4] })],
    ["too many photo suggestions", proposed({ photoSuggestions: Array.from({ length: 21 }, (_, i) => `p${i}`) })],
  ])("rejects %s", (_label, raw) => {
    expect(kindOf(() => parseOnePostReply(raw))).toBe("invalid_response");
  });
});

describe("runOnePostStep", () => {
  it("runs one provider call through the shared step runner", async () => {
    const calls: unknown[] = [];
    const out = await runOnePostStep(
      { complete: async (input) => { calls.push(input); return JSON.stringify({ status: "need_more_info", reply: "Tell me more." }); } },
      { system: "S", user: "U" },
    );
    expect(out).toEqual({ status: "need_more_info", reply: "Tell me more." });
    expect(calls).toEqual([{ system: "S", user: "U" }]);
  });
});
