import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch }));

import { CONTEXT_TEXT_MAX, OTHER_TEXTS_MAX, aiErrorMessage, aiTargetCheck, buildAiCapture, generateText } from "./aiGenerate";

const text = (id: string, t: string, extra: Record<string, unknown> = {}) => ({ id, type: "text", name: `Name ${id}`, text: t, ...extra });
const rect = (id: string) => ({ id, type: "rect", name: "Box", fill: "#fff", brand: "x" });

beforeEach(() => h.apiFetch.mockReset());

describe("buildAiCapture", () => {
  it("is a new layer with no selection, and leaves out everything that is missing", () => {
    const { target, context } = buildAiCapture({ slideId: "s1", nodes: [], selectedId: null });
    expect(target).toEqual({ mode: "new", slideId: "s1" });
    expect(context).toEqual({ slide: { id: "s1", texts: [] } });
  });

  it("targets a selected text layer and sends its id, type and text, not the same text twice", () => {
    const { target, context } = buildAiCapture({ slideId: "s1", nodes: [text("a", "Hello"), text("b", "World")], selectedId: "a", designTitle: "Spring" });
    expect(target).toEqual({ mode: "layer", slideId: "s1", layerId: "a", layerType: "text", layerName: "Name a", layerText: "Hello" });
    expect(context).toEqual({ selectedLayer: { id: "a", type: "text", text: "Hello" }, slide: { id: "s1", texts: ["World"] }, designTitle: "Spring" });
  });

  it("treats a non-text layer as new and never sends text for it", () => {
    const { target, context } = buildAiCapture({ slideId: "s1", nodes: [rect("r")], selectedId: "r" });
    expect(target.mode).toBe("new");
    expect(context.selectedLayer).toEqual({ id: "r", type: "rect" });
  });

  it("bounds the other texts (20, trimmed, 2000 characters, no hidden or blank layers)", () => {
    const nodes = [
      ...Array.from({ length: 30 }, (_, i) => text(`t${i}`, `  line ${i}  `)),
      text("long", "x".repeat(5000)),
    ];
    const { context } = buildAiCapture({ slideId: "s1", nodes: [text("hid", "hidden", { visible: false }), text("blank", "   "), ...nodes], selectedId: null });
    expect(context.slide!.texts).toHaveLength(OTHER_TEXTS_MAX);
    expect(context.slide!.texts[0]).toBe("line 0");
    const long = buildAiCapture({ slideId: "s1", nodes: [text("long", "x".repeat(5000))], selectedId: null }).context.slide!.texts[0];
    expect(long).toHaveLength(CONTEXT_TEXT_MAX);
    expect(context.slide!.texts).not.toContain("hidden");
  });

  it("sends post words that exist and nothing else: no document, fills, brand, role or members", () => {
    const { context } = buildAiCapture({ slideId: "s1", nodes: [rect("r"), text("a", "Hi")], selectedId: "a", post: { platform: "linkedin, instagram", caption: "A caption", campaign: "" } });
    expect(context.post).toEqual({ platform: "linkedin, instagram", caption: "A caption" });
    const json = JSON.stringify(context);
    for (const leak of ["fill", "brand", "role", "members", "billing", "nodes"]) expect(json).not.toContain(leak);
  });

  it("does not cut a surrogate pair in half", () => {
    const { context } = buildAiCapture({ slideId: "s1", nodes: [text("a", `a${"😀".repeat(1500)}`)], selectedId: null });
    expect(context.slide!.texts[0]).toBe(`a${"😀".repeat(999)}`);
  });
});

describe("aiTargetCheck", () => {
  const target = { mode: "layer", slideId: "s1", layerId: "a", layerName: "Title" } as const;
  const node = { id: "a", type: "text", name: "Title" };
  it("is valid for a live text layer on the same slide and for any new target", () => {
    expect(aiTargetCheck(target, { slideId: "s1", node, editable: true })).toEqual({ valid: true });
    expect(aiTargetCheck({ mode: "new", slideId: "s1" }, { slideId: "s9", node: undefined, editable: false })).toEqual({ valid: true });
  });
  it("explains each way a layer can go stale", () => {
    expect(aiTargetCheck(target, { slideId: "s2", node, editable: true }).reason).toMatch(/another slide/);
    expect(aiTargetCheck(target, { slideId: "s1", node: undefined, editable: true }).reason).toMatch(/deleted/);
    expect(aiTargetCheck(target, { slideId: "s1", node: { ...node, type: "rect" }, editable: true }).reason).toMatch(/no longer a text layer/);
    expect(aiTargetCheck(target, { slideId: "s1", node, editable: false }).reason).toMatch(/can't change/);
  });
});

describe("aiErrorMessage", () => {
  const api = (status: number, code: string, error = "raw provider words") => ({ status, data: { code, error } });
  it.each([
    "AI_DISABLED", "AI_NOT_CONFIGURED", "AI_TIMEOUT", "AI_RATE_LIMITED", "AI_PROVIDER_UNAVAILABLE",
    "AI_INVALID_RESPONSE", "AI_EMPTY_RESULT", "INVALID_REQUEST", "WORKSPACE_FORBIDDEN", "AI_GENERATION_FAILED",
  ])("maps %s to a fixed safe sentence", (code) => {
    const msg = aiErrorMessage(api(500, code));
    expect(msg).not.toContain("raw provider words");
    expect(msg.length).toBeGreaterThan(10);
  });
  it("handles a lost session, no network and an unknown code", () => {
    expect(aiErrorMessage({ status: 401, data: {} })).toMatch(/session/);
    expect(aiErrorMessage(new TypeError("Failed to fetch"))).toMatch(/connection/);
    expect(aiErrorMessage(api(500, "SOMETHING_NEW", "Short safe sentence."))).toBe("Short safe sentence.");
    expect(aiErrorMessage(api(500, "SOMETHING_NEW", "x".repeat(500)))).toMatch(/Something went wrong/);
  });
});

describe("generateText", () => {
  const request = { prompt: "p", type: "headline", tone: "professional", length: "short" } as const;
  it("posts the request as JSON to /ai/generate-text and returns three suggestions", async () => {
    h.apiFetch.mockResolvedValue({ suggestions: [{ id: "a", text: "A" }, { id: "b", text: "B" }, { id: "c", text: "C" }] });
    const out = await generateText(request);
    expect(out.map((s) => s.text)).toEqual(["A", "B", "C"]);
    const [path, init] = h.apiFetch.mock.calls[0];
    expect(path).toBe("/ai/generate-text");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual(request);
  });
  it("refuses an answer that is not exactly three non-empty suggestions", async () => {
    h.apiFetch.mockResolvedValue({ suggestions: [{ id: "a", text: "A" }, { id: "b", text: " " }, { id: "c", text: "C" }] });
    await expect(generateText(request)).rejects.toMatchObject({ code: "AI_INVALID_RESPONSE" });
  });
});
