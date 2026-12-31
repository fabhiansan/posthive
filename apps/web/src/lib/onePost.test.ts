import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextTemplate } from "./planQuarter";

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", async (orig) => ({ ...(await orig<typeof import("@/lib/api")>()), apiFetch: h.apiFetch }));

import {
  chooseTemplate, compatibleOnePostTemplates, createOnePostDraft, getOnePostContext, onePostDraftProblem, onePostErrorMessage,
  platformsForAccounts, proposalInputOf, sendOnePostChat, type OnePostProposal,
} from "./onePost";

const tpl = (patch: Partial<ContextTemplate> = {}): ContextTemplate => ({
  id: "t1", name: "Tips both", pillar: "Educational", category: "Tips/How To", format: "single",
  platforms: ["instagram", "linkedin"], previewUrl: null, ...patch,
});

const accounts = [
  { id: "a1", platform: "instagram", displayName: "IG" },
  { id: "a2", platform: "linkedin", displayName: "LI" },
  { id: "a3", platform: "linkedin", displayName: "LI 2" },
];

const slide = (n: number) => ({ headline: `H${n}`, body: `B${n}`, description: `D${n}` });
const copy = (count: number) => ({ version: 1 as const, slides: Array.from({ length: count }, (_, i) => slide(i + 1)) });

const proposal = (patch: Partial<OnePostProposal> = {}): OnePostProposal => ({
  title: " Port safety ", pillar: "Educational", category: "Tips/How To", format: "single",
  caption: " Wear PPE. ", keyPoints: [" PPE ", ""], photoSuggestions: [" Dock "], copywriting: copy(1), suggestedTemplateId: "t1", suggestedTemplate: null, ...patch,
});

const fail = (status: number, data?: Record<string, unknown>) => Object.assign(new Error("x"), { status, data });
const message = (code: string, status = 400) => fail(status, { code, error: "server detail" });

beforeEach(() => {
  h.apiFetch.mockReset();
});

describe("API calls", () => {
  it("calls the one-post endpoints with the expected bodies", async () => {
    h.apiFetch.mockResolvedValue({});
    await getOnePostContext();
    expect(h.apiFetch).toHaveBeenLastCalledWith("/one-post/context");
    const chat = { messages: [{ role: "user" as const, content: "hello" }], proposal: null, manualFields: ["title" as const], accountIds: ["a1"] };
    await sendOnePostChat(chat);
    expect(h.apiFetch).toHaveBeenLastCalledWith("/one-post/chat", { method: "POST", body: JSON.stringify(chat) });
    const draft = { ...proposalInputOf(proposal()), accountIds: ["a1", "a2"] };
    await createOnePostDraft(draft);
    expect(h.apiFetch).toHaveBeenLastCalledWith("/one-post/drafts", { method: "POST", body: JSON.stringify(draft) });
  });
});

describe("template and account rules", () => {
  const templates = [
    tpl({ id: "both" }),
    tpl({ id: "ig", platforms: ["instagram"] }),
    tpl({ id: "carousel", format: "carousel" }),
  ];

  it("uses each selected account's platform (duplicates count once) and no platform when none is selected", () => {
    expect(platformsForAccounts(accounts, ["a1", "a2", "a3"])).toEqual(["instagram", "linkedin"]);
    expect(platformsForAccounts(accounts, [])).toEqual([]);
    expect(platformsForAccounts(accounts, ["missing"])).toEqual([]);
  });

  it("offers only templates that fit category, format and every selected platform (any before one is selected)", () => {
    expect(compatibleOnePostTemplates(templates, ["instagram"], "Tips/How To", "single").map((t) => t.id)).toEqual(["both", "ig"]);
    expect(compatibleOnePostTemplates(templates, ["instagram", "linkedin"], "Tips/How To", "single").map((t) => t.id)).toEqual(["both"]);
    expect(compatibleOnePostTemplates(templates, ["instagram", "linkedin"], "Tips/How To", "carousel").map((t) => t.id)).toEqual(["carousel"]);
    expect(compatibleOnePostTemplates(templates, [], "Tips/How To", "single").map((t) => t.id)).toEqual(["both", "ig"]);
    expect(compatibleOnePostTemplates(templates, ["instagram", "twitter"], "Tips/How To", "single")).toEqual([]);
    expect(compatibleOnePostTemplates([], ["instagram"], "Tips/How To", "single")).toEqual([]);
  });

  it("keeps a manual choice while it fits, clears an unfit manual choice, and otherwise picks the first compatible or none", () => {
    const platforms = ["instagram", "linkedin"];
    expect(chooseTemplate(templates, platforms, "Tips/How To", "single", "both", false)).toMatchObject({ suggestedTemplateId: "both", suggestedTemplate: { id: "both" } });
    expect(chooseTemplate(templates, platforms, "Tips/How To", "single", "ig", false)).toMatchObject({ suggestedTemplateId: "both" });
    expect(chooseTemplate(templates, platforms, "Tips/How To", "single", "ig", true)).toEqual({ suggestedTemplateId: null, suggestedTemplate: null });
    expect(chooseTemplate(templates, platforms, "Tips/How To", "single", null, true)).toEqual({ suggestedTemplateId: null, suggestedTemplate: null });
    expect(chooseTemplate(templates, platforms, "Tips/How To", "single", null, false)).toMatchObject({ suggestedTemplateId: "both" });
    expect(chooseTemplate([], platforms, "Tips/How To", "single", null, false)).toEqual({ suggestedTemplateId: null, suggestedTemplate: null });
    // With no account selected, a template that matches category/format is suggested until accounts narrow it.
    expect(chooseTemplate(templates, [], "Tips/How To", "single", null, false)).toMatchObject({ suggestedTemplateId: "both" });
    expect(chooseTemplate([], [], "Tips/How To", "single", null, false)).toEqual({ suggestedTemplateId: null, suggestedTemplate: null });
  });

  it("sends trimmed proposal fields without derived/display fields", () => {
    expect(proposalInputOf(proposal())).toEqual({
      title: "Port safety", category: "Tips/How To", format: "single", caption: "Wear PPE.",
      keyPoints: ["PPE"], photoSuggestions: ["Dock"], copywriting: copy(1), suggestedTemplateId: "t1",
    });
  });

  it("sends a single post's first slide only and a carousel every slide", () => {
    expect(proposalInputOf(proposal({ format: "single", copywriting: copy(3) })).copywriting).toEqual(copy(1));
    expect(proposalInputOf(proposal({ format: "carousel", copywriting: copy(3) })).copywriting).toEqual(copy(3));
  });

  it("reads a chat proposal's Copywriting strictly: missing or damaged is one empty slide, a valid one is kept", async () => {
    const empty = { version: 1, slides: [{ headline: "", body: "", description: "" }] };
    const chat = { messages: [], proposal: null, manualFields: [], accountIds: [] };
    h.apiFetch.mockResolvedValueOnce({ status: "proposed", reply: "ok", proposal: proposal({ copywriting: undefined as never }) });
    expect((await sendOnePostChat(chat)).proposal?.copywriting).toEqual(empty);
    h.apiFetch.mockResolvedValueOnce({ status: "proposed", reply: "ok", proposal: proposal({ copywriting: { version: 2, slides: [] } as never }) });
    expect((await sendOnePostChat(chat)).proposal?.copywriting).toEqual(empty);
    h.apiFetch.mockResolvedValueOnce({ status: "proposed", reply: "ok", proposal: proposal({ format: "carousel", copywriting: copy(3) }) });
    expect((await sendOnePostChat(chat)).proposal?.copywriting).toEqual(copy(3));
  });
});

describe("onePostDraftProblem", () => {
  const ids = ["a1"];
  const long = (n: number) => "x".repeat(n);

  it("is null for a complete proposal and names the first missing piece otherwise", () => {
    expect(onePostDraftProblem(proposal(), ids)).toBeNull();
    expect(onePostDraftProblem(proposal(), [])).toBe("Select at least one account to create the draft.");
    expect(onePostDraftProblem(proposal({ title: "  " }), ids)).toMatch(/Add a title/);
    expect(onePostDraftProblem(proposal({ caption: "" }), ids)).toMatch(/Add a caption/);
    expect(onePostDraftProblem(proposal({ category: "Nope" as never }), ids)).toMatch(/category/);
    expect(onePostDraftProblem(proposal({ format: "reel" as never }), ids)).toMatch(/format/);
  });

  it("needs valid Copywriting: a single post any valid value, a carousel 2 to 20 slides", () => {
    expect(onePostDraftProblem(proposal({ format: "single", copywriting: copy(3) }), ids)).toBeNull();
    expect(onePostDraftProblem(proposal({ copywriting: undefined as never }), ids)).toMatch(/Copywriting/);
    expect(onePostDraftProblem(proposal({ copywriting: { version: 1, slides: [] } }), ids)).toMatch(/Copywriting/);
    expect(onePostDraftProblem(proposal({ copywriting: { version: 1, slides: [{ headline: "x".repeat(5001), body: "", description: "" }] } }), ids)).toMatch(/Copywriting/);
    expect(onePostDraftProblem(proposal({ format: "carousel", copywriting: copy(1) }), ids)).toMatch(/2 to 20 slides.*now 1/);
    expect(onePostDraftProblem(proposal({ format: "carousel", copywriting: copy(2) }), ids)).toBeNull();
    expect(onePostDraftProblem(proposal({ format: "carousel", copywriting: copy(20) }), ids)).toBeNull();
    expect(onePostDraftProblem(proposal({ format: "carousel", copywriting: copy(21) }), ids)).toMatch(/Copywriting/);
  });

  it("mirrors the server bounds on the trimmed values", () => {
    expect(onePostDraftProblem(proposal({ title: ` ${long(200)} ` }), ids)).toBeNull();
    expect(onePostDraftProblem(proposal({ title: long(201) }), ids)).toMatch(/title to 200/);
    expect(onePostDraftProblem(proposal({ caption: long(5000) }), ids)).toBeNull();
    expect(onePostDraftProblem(proposal({ caption: long(5001) }), ids)).toMatch(/caption to 5000.*5001/);
    expect(onePostDraftProblem(proposal({ keyPoints: Array.from({ length: 20 }, () => "k") }), ids)).toBeNull();
    expect(onePostDraftProblem(proposal({ keyPoints: Array.from({ length: 21 }, () => "k") }), ids)).toMatch(/Key Points.*20.*21/);
    expect(onePostDraftProblem(proposal({ keyPoints: ["", " ", ...Array.from({ length: 20 }, () => "k")] }), ids)).toBeNull();
    expect(onePostDraftProblem(proposal({ keyPoints: [long(501)] }), ids)).toMatch(/Key Points.*500/);
    expect(onePostDraftProblem(proposal({ photoSuggestions: Array.from({ length: 21 }, () => "p") }), ids)).toMatch(/Photos to add/);
    expect(onePostDraftProblem(proposal({ photoSuggestions: [long(501)] }), ids)).toMatch(/Photos to add.*500/);
  });
});

describe("onePostErrorMessage", () => {
  it("shows the first issue of a flattened validation answer instead of the fallback", () => {
    const flat = fail(400, { error: { formErrors: [], fieldErrors: { caption: ["Too long"] } } });
    expect(onePostErrorMessage(flat, "Couldn't create the draft. Try again.")).toBe("caption: Too long");
    expect(onePostErrorMessage(fail(400, { error: { formErrors: ["Bad body"], fieldErrors: {} } }))).toBe("Bad body");
    expect(onePostErrorMessage(fail(400, { error: { formErrors: [], fieldErrors: {} } }), "Custom")).toBe("Custom");
  });

  it("maps a refused workspace to its own sentence", () => {
    expect(onePostErrorMessage(message("WORKSPACE_FORBIDDEN", 403))).toMatch(/access to this workspace/);
  });

  it("maps server codes and statuses to safe sentences, never provider text", () => {
    for (const code of ["AI_DISABLED", "AI_NOT_CONFIGURED", "AI_TIMEOUT", "AI_RATE_LIMITED", "AI_PROVIDER_UNAVAILABLE", "AI_INVALID_RESPONSE", "AI_EMPTY_RESULT", "AI_GENERATION_FAILED", "ACCOUNT_NOT_ALLOWED", "TEMPLATE_UNAVAILABLE", "INVALID_ACCOUNTS"]) {
      expect(onePostErrorMessage(message(code))).not.toBe("Something went wrong. Try again.");
    }
    expect(onePostErrorMessage(message("AI_PROVIDER_UNAVAILABLE", 502))).toMatch(/isn't available/);
    expect(onePostErrorMessage(message("AI_TIMEOUT", 504))).toMatch(/in time/);
    expect(onePostErrorMessage(message("TEMPLATE_UNAVAILABLE"))).toMatch(/Choose another template or none/);
  });

  it("falls back safely for unknown errors and short server messages", () => {
    expect(onePostErrorMessage(fail(500, { error: "x".repeat(201) }), "Custom")).toBe("Custom");
    expect(onePostErrorMessage({}, "Custom")).toBe("Couldn't reach the server. Check your connection and try again.");
    expect(onePostErrorMessage(fail(403, {}))).toMatch(/Marketing/);
    expect(onePostErrorMessage(fail(400, { error: "Choose at least one account." }))).toBe("Choose at least one account.");
    expect(onePostErrorMessage(fail(429, {}))).toMatch(/Wait a moment/);
  });
});
