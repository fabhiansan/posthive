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
  copywriting: { version: 1, slides: [{ headline: "PPE first", body: "Wear it on the dock.", description: "Safety starts with you." }] },
};
const slideOf = (n: number) => ({ headline: `H${n}`, body: `B${n}`, description: `D${n}` });
const slides = (n: number) => Array.from({ length: n }, (_, i) => slideOf(i + 1));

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

  it("separates the chat language (Bahasa by default) from the content language (English by default)", () => {
    const { system } = buildOnePostPrompt({ messages: [{ role: "user", content: "Buat postingan" }], proposal: null, manualFields: [], platforms: [] });
    expect(system).toContain('Write "reply" in Bahasa Indonesia by default');
    expect(system).toContain("write it in English by default");
    expect(system).toContain("Do not switch the content language just because the person writes to you in Indonesian");
    expect(system).toContain("only when the person explicitly asks");
    expect(system).toContain("never HTML, links, buttons or action syntax");
    expect(system).not.toContain("No markdown");
  });

  it("asks for Headline, Body and Description on every slide, 1 for single and 2 to 20 for a carousel", () => {
    const { system } = buildOnePostPrompt({ messages: [{ role: "user", content: "x" }], proposal: null, manualFields: [], platforms: [] });
    expect(system).toContain('"copywriting":{"version":1,"slides":[{"headline":');
    expect(system).toContain("a Headline");
    expect(system).toContain("EVERY slide");
    expect(system).toContain("exactly 1 slide");
    expect(system).toContain("2 to 20 slides");
    expect(system).toContain("3 slides unless the person asks");
  });

  it("sends the current copywriting as data and lists it as a manual field", () => {
    const { user } = buildOnePostPrompt({ messages: [{ role: "user", content: "x" }], proposal: { ...proposal, suggestedTemplateId: null } as never, manualFields: ["copywriting"], platforms: [] });
    const data = JSON.parse(user);
    expect(data.currentProposal.copywriting).toEqual(proposal.copywriting);
    expect(data.manualFields).toEqual(["copywriting"]);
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

// BS is ONE backslash: a model that double-escapes a line break leaves BS + "n" in the parsed text
const BS = "\\";
describe("assistant text formatting", () => {
  it("asks for simple bold and italic markdown and for standard JSON newline escapes", () => {
    const { system } = buildOnePostPrompt({ messages: [{ role: "user", content: "hi" }], proposal: null, manualFields: [], platforms: [] });
    expect(system).toContain("**bold** or __bold__ and *italic* or _italic_");
    expect(system).toContain(`standard JSON escape ${BS}n (one backslash)`);
    expect(system).toContain("Never double-escape");
    expect(system).toContain("never HTML, links, buttons or action syntax");
  });

  it("turns the literal escaped newlines of a reply into real ones, and leaves the proposal's own text alone", () => {
    const reply = `Line 1${BS}nLine 2${BS}r${BS}nLine 3${BS}rLine 4 ${BS}t ${BS}"q${BS}" &amp;`;
    const raw = JSON.stringify({ status: "proposed", reply, proposal: { ...proposal, title: `A${BS}nB`, caption: `C${BS}nD`, keyPoints: [`K${BS}nP`], photoSuggestions: [`P${BS}nS`] } });
    const out = parseOnePostReply(raw);
    expect(out.reply).toBe(`Line 1\nLine 2\nLine 3\nLine 4 ${BS}t ${BS}"q${BS}" &amp;`);
    if (out.status !== "proposed") throw new Error("expected a proposal");
    expect(out.proposal).toMatchObject({ title: `A${BS}nB`, caption: `C${BS}nD`, keyPoints: [`K${BS}nP`], photoSuggestions: [`P${BS}nS`] });
    expect(parseOnePostReply(JSON.stringify({ status: "need_more_info", reply: `Satu${BS}nDua` })).reply).toBe("Satu\nDua");
    // a Windows path in the prose keeps its "\n" folder name, the formatting break beside it is repaired
    expect(parseOnePostReply(JSON.stringify({ status: "need_more_info", reply: `Open C:${BS}new${BS}file${BS}n${BS}n- ok` })).reply).toBe(`Open C:${BS}new${BS}file\n\n- ok`);
    // a real JSON \n is already a newline and stays one
    expect(parseOnePostReply('{"status":"need_more_info","reply":"Satu\\nDua"}').reply).toBe("Satu\nDua");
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

  it("returns a canonical copywriting: trimmed, a single image keeps its first slide, a carousel keeps all", () => {
    const messy = { version: 1, slides: [{ headline: "  A  ", body: " B ", description: " C ", extra: 1 }, slideOf(2)] };
    const single = parseOnePostReply(proposed({ copywriting: messy }));
    expect(single.status === "proposed" && single.proposal.copywriting).toEqual({ version: 1, slides: [{ headline: "A", body: "B", description: "C" }] });
    const carousel = parseOnePostReply(proposed({ format: "carousel", copywriting: { version: 1, slides: slides(5) } }));
    expect(carousel.status === "proposed" && carousel.proposal.copywriting.slides).toHaveLength(5);
    const max = parseOnePostReply(proposed({ format: "carousel", copywriting: { version: 1, slides: slides(20) } }));
    expect(max.status === "proposed" && max.proposal.copywriting.slides).toHaveLength(20);
  });

  it.each([
    ["missing copywriting", { copywriting: undefined }],
    ["null copywriting", { copywriting: null }],
    ["a wrong version", { copywriting: { version: 2, slides: slides(1) } }],
    ["no slides", { copywriting: { version: 1, slides: [] } }],
    ["a blank headline", { copywriting: { version: 1, slides: [{ ...slideOf(1), headline: "  " }] } }],
    ["a missing description", { copywriting: { version: 1, slides: [{ headline: "H", body: "B" }] } }],
    ["a non-string body", { copywriting: { version: 1, slides: [{ ...slideOf(1), body: 4 }] } }],
    ["a field over 5000 characters", { copywriting: { version: 1, slides: [{ ...slideOf(1), body: "x".repeat(5001) }] } }],
    ["a field with a lone surrogate", { copywriting: { version: 1, slides: [{ ...slideOf(1), body: "a\uD800" }] } }],
    ["a carousel with 1 slide", { format: "carousel", copywriting: { version: 1, slides: slides(1) } }],
    ["a carousel with 21 slides", { format: "carousel", copywriting: { version: 1, slides: slides(21) } }],
  ])("rejects %s", (_label, patch) => {
    expect(kindOf(() => parseOnePostReply(proposed(patch)))).toBe("invalid_response");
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
