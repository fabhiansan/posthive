// Plan the Quarter's AI step text: the chat prose is cleaned (line breaks, account ids), and the model sees accounts only as refs and names.
import { describe, expect, it } from "vitest";
import { accountRedactor, buildChatPrompt, buildItemsPrompt, buildRevisionPrompt, parseChatReply, parseRevision, promptAccounts, resolveAccountChoices, settingsForPrompt } from "./planQuarter.js";
import { normalizeAssistantNewlines } from "./assistantText.js";
import type { ContextPlatform } from "../planQuarter/core.js";

const BS = "\\"; // ONE backslash: a double-escaped line break leaves BS + "n" in the parsed text
const acc = (id: string, displayName: string) => ({ id, displayName, platform: "instagram" });
const platforms: ContextPlatform[] = [
  { platform: "instagram", label: "Instagram", accounts: [acc("a1", "IG"), acc("a2", "IG Two"), acc("a3", "Shared"), acc("a4", " shared ")] },
  { platform: "linkedin", label: "LinkedIn", accounts: [{ id: "l1", displayName: "Company", platform: "linkedin" }] },
] as never;
const accounts = promptAccounts(platforms);

describe("normalizeAssistantNewlines", () => {
  it("changes only literal escaped line breaks", () => {
    expect(normalizeAssistantNewlines(`a${BS}nb${BS}r${BS}nc${BS}rd`)).toBe("a\nb\nc\nd");
    expect(normalizeAssistantNewlines(`tab${BS}t quote${BS}" back${BS}${BS} &amp; real\nline`)).toBe(`tab${BS}t quote${BS}" back${BS}${BS} &amp; real\nline`);
  });

  it("repairs escaped formatting breaks (paragraphs, headings, lists, tables) and leaves real ones", () => {
    expect(normalizeAssistantNewlines(`Line 1${BS}n${BS}n## Title${BS}n- item${BS}n| a | b |${BS}r${BS}n1. one\nreal`)).toBe("Line 1\n\n## Title\n- item\n| a | b |\n1. one\nreal");
  });

  it("keeps Windows drive and UNC paths whose name starts with n or r", () => {
    for (const p of [`C:${BS}new`, `C:${BS}new${BS}file`, `D:${BS}reports${BS}new${BS}nr.txt`, `${BS}${BS}server${BS}share${BS}new`, `${BS}${BS}srv${BS}new${BS}run.txt`]) {
      expect(normalizeAssistantNewlines(`Open ${p} now`)).toBe(`Open ${p} now`);
      expect(normalizeAssistantNewlines(p)).toBe(p);
    }
  });

  it("repairs the breaks around a path in the same text", () => {
    const p = `C:${BS}new${BS}file.txt`;
    const unc = `${BS}${BS}server${BS}share${BS}new`;
    expect(normalizeAssistantNewlines(`Save to ${p}${BS}n${BS}n## Next${BS}n- ${unc}${BS}n- done`)).toBe(`Save to ${p}\n\n## Next\n- ${unc}\n- done`);
    expect(normalizeAssistantNewlines(`Intro${BS}n${p}${BS}r${BS}n${unc}`)).toBe(`Intro\n${p}\n${unc}`);
    expect(normalizeAssistantNewlines(`${p}${BS}n${BS}nEnd`)).toBe(`${p}\n\nEnd`);
  });
});

describe("the chat reply and the revision summary", () => {
  it("normalizes the reply, leaves settings alone, and asks for bold, italic and JSON newlines", () => {
    const out = parseChatReply(JSON.stringify({ reply: `Satu${BS}nDua`, settings: { objective: `Goal${BS}nTwo` } }));
    expect(out.reply).toBe("Satu\nDua");
    expect(out.settings).toEqual({ objective: `Goal${BS}nTwo` });
    const { system } = buildChatPrompt({ history: [], message: "hi", available: { quarters: [], platforms: [], postsPerWeek: { min: 1, max: 7 } }, current: {} });
    expect(system).toContain("**bold** or __bold__ and *italic* or _italic_");
    expect(system).toContain(`standard JSON escape ${BS}n (one backslash)`);
    expect(system).toContain("never HTML, links, buttons or action syntax");
  });

  it("normalizes the summary and leaves the changes' text alone", () => {
    const out = parseRevision(JSON.stringify({ summary: `Satu${BS}nDua`, additions: [{ plannedDate: "2027-02-01", platform: "instagram", category: "Case Study", title: `T${BS}n`, format: "single", keyMessage: `K${BS}n` }], updates: [{ itemId: "i1", changes: { title: `X${BS}n` } }] }));
    expect(out.summary).toBe("Satu\nDua");
    expect(out.additions[0]).toMatchObject({ title: `T${BS}n`, keyMessage: `K${BS}n` });
    expect(out.updates[0].changes).toEqual({ title: `X${BS}n` });
    const { system } = buildRevisionPrompt({ instruction: "x", quarter: "2027-Q1", period: { start: "2027-01-01", end: "2027-03-31" }, objective: "", contentLanguage: "en", brand: { brandDescription: "", targetAudience: "", tone: "", keyMessages: "" }, platforms: [], items: [], templates: [] });
    expect(system).toContain("**bold** or __bold__ and *italic* or _italic_");
    expect(system).toContain("Never write an account id or an account ref there");
  });
});

describe("accounts in the prompts", () => {
  it("numbers the accounts and sends refs and names, never ids", () => {
    expect(accounts.map((a) => a.ref)).toEqual(["account_1", "account_2", "account_3", "account_4", "account_5"]);
    const { system, user } = buildChatPrompt({
      history: [],
      message: "hi",
      available: { quarters: ["2027-Q1"], platforms: [{ platform: "instagram", accounts: [{ ref: "account_1", displayName: "IG" }] }], postsPerWeek: { min: 1, max: 7 } },
      current: settingsForPrompt({ accountsByPlatform: { instagram: ["a2", "gone"], linkedin: ["a1"] } }, accounts),
    });
    expect(JSON.parse(user).available.platforms[0].accounts).toEqual([{ ref: "account_1", displayName: "IG" }]);
    expect(JSON.parse(user).currentSettings.accountsByPlatform).toEqual({ instagram: ["account_2"], linkedin: [] }); // an account of another platform or not offered is left out
    expect(user).not.toContain('"id"');
    expect(system).toContain('use only the "ref" values');
    expect(system).toContain("refer to an account only by its display name");
    expect(system).toContain("Never write an account id or an account ref");
    expect(system).toContain("list their display names");
    expect(system).not.toContain("accountId");
  });

  it("keeps the slots' account ids and order out of the items prompt", () => {
    const slots = [{ plannedDate: "2027-01-04", platform: "instagram", accountIds: ["a1"], orderIndex: 3 }];
    const { user } = buildItemsPrompt({ quarter: "2027-Q1", objective: "x", contentLanguage: "en", brand: { brandDescription: "", targetAudience: "", tone: "", keyMessages: "" }, slots, templates: [] });
    expect(JSON.parse(user).slots).toEqual([{ slot: 0, plannedDate: "2027-01-04", platform: "instagram" }]);
    expect(user).not.toMatch(/accountIds|orderIndex|"a1"/);
  });
});

describe("accountRedactor", () => {
  it("rewrites only known ids and refs, whole tokens, longest first", () => {
    const redact = accountRedactor([{ id: "a1", platform: "instagram", displayName: " IG " }, { id: "a10", platform: "instagram", displayName: "Ten" }, { id: "x_1", platform: "x", displayName: "" }], accounts);
    expect(redact("a1, a10, a1x, xa1, a1_b, (a1). account_2 and account_20 and x_1 and cmxo123")).toBe("IG, Ten, a1x, xa1, a1_b, (IG). IG Two and account_20 and X and cmxo123");
  });
  it("falls back to the platform label, then a neutral label, never the id", () => {
    const redact = accountRedactor([{ id: "z9", platform: "nowhere", displayName: "  " }, { id: "z8", platform: "", displayName: "" }]);
    expect(redact("z9 z8")).not.toMatch(/z\d/);
    expect(redact("z8")).toBe("Unavailable account");
  });
  it("is the identity with no known account", () => {
    expect(accountRedactor([])("a1")).toBe("a1");
  });
});

describe("resolveAccountChoices", () => {
  const pick = (values: string[], platform = "instagram") => resolveAccountChoices({ accountsByPlatform: { [platform]: values } }, accounts).accountsByPlatform?.[platform];
  it("accepts a ref, a real id and a unique name (trimmed, any case), each id once", () => {
    expect(pick(["account_2", "a1", "  ig two ", "IG", "account_1"])).toEqual(["a2", "a1"]);
  });
  it("drops an unknown value, an ambiguous name and an account of another platform", () => {
    expect(pick(["nope", "Shared", "account_5", "l1", "", "  "])).toEqual([]);
    expect(pick(["account_1", "a1"], "linkedin")).toEqual([]);
    expect(pick(["account_5", "Company"], "linkedin")).toEqual(["l1"]);
  });
  it("leaves a patch with no accounts as it is", () => {
    expect(resolveAccountChoices({ postsPerWeek: 2 }, accounts)).toEqual({ postsPerWeek: 2 });
  });
});
