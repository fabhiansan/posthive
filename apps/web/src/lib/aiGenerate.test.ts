import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch }));

import { CONTEXT_TEXT_MAX, OTHER_TEXTS_MAX, aiErrorMessage, aiImageError, aiTargetCheck, buildAiCapture, dataUrlToPngBlob, replaceRange, generateImage, generateText, isAbortError } from "./aiGenerate";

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

describe("buildAiCapture: marketing context and selection", () => {
  const MK: import("./aiGenerate").MarketingAiContext = { instanceId: "i1", postId: "p1", title: "Spring", caption: "Fresh\n deals ", cta: "", pillar: "  ", category: "Offer", format: "carousel", platforms: ["linkedin", "linkedin", " ", "instagram"], designCopy: "x".repeat(600), assetNotes: "notes" };

  it("keeps raw values, drops empty ones, dedupes platforms and bounds every field", () => {
    const { context } = buildAiCapture({ slideId: "s1", nodes: [], selectedId: null, marketing: MK });
    expect(context.marketing).toEqual({ instanceId: "i1", postId: "p1", title: "Spring", caption: "Fresh\n deals ", category: "Offer", format: "carousel", platforms: ["linkedin", "instagram"], designCopy: "x".repeat(500), assetNotes: "notes" });
    const big = buildAiCapture({ slideId: "s1", nodes: [], selectedId: null, marketing: { instanceId: "i", caption: `a${"😀".repeat(3000)}`, title: "t".repeat(300), platforms: Array.from({ length: 30 }, (_, i) => `p${i}`) } }).context.marketing!;
    expect(big.caption!.length).toBeLessThanOrEqual(5000);
    expect(big.caption!.charCodeAt(big.caption!.length - 1)).not.toBeLessThan(0xdc00); // no half emoji at the end
    expect(big.title).toHaveLength(200);
    expect(big.platforms).toHaveLength(20);
  });

  it("sends none without an instance and no key at all when absent (the old shape)", () => {
    expect("marketing" in buildAiCapture({ slideId: "s1", nodes: [], selectedId: null }).context).toBe(false);
    expect("marketing" in buildAiCapture({ slideId: "s1", nodes: [], selectedId: null, marketing: { instanceId: "" } }).context).toBe(false);
  });

  const sel = (t: string, start: number, end: number) => buildAiCapture({ slideId: "s1", nodes: [text("a", t)], selectedId: "a", selection: { start, end } });
  it("a selection carries the exact full text and pieces, never trimmed, and the target keeps the range", () => {
    const { context, target } = sel("  Hello big\nworld  ", 2, 11);
    expect(context.selection).toEqual({ layerId: "a", start: 2, end: 11, originalText: "  Hello big\nworld  ", selectedText: "Hello big", beforeText: "  ", afterText: "\nworld  " });
    expect(target).toEqual({ mode: "layer", slideId: "s1", layerId: "a", layerType: "text", layerName: "Name a", layerText: "  Hello big\nworld  ", selection: { start: 2, end: 11 } });
  });
  it("trims the highlight's edge whitespace into before/after, so applying never glues words", () => {
    const { context, target } = sel("Old title here", 4, 10); // "title " (a double-click takes the space)
    expect(context.selection).toEqual({ layerId: "a", start: 4, end: 9, originalText: "Old title here", selectedText: "title", beforeText: "Old ", afterText: " here" });
    expect(target.selection).toEqual({ start: 4, end: 9 });
    expect(replaceRange("Old title here", target.selection!, "New")).toBe("Old New here");
    expect(sel("A \n title\t B", 1, 11).context.selection).toMatchObject({ start: 4, end: 9, selectedText: "title", beforeText: "A \n ", afterText: "\t B" });
  });
  it("a partial highlight of only whitespace stays a real selection: only those spaces are replaced", () => {
    const { context, target } = sel("Old   here", 3, 6);
    expect(context.selection).toEqual({ layerId: "a", start: 3, end: 6, originalText: "Old   here", selectedText: "   ", beforeText: "Old", afterText: "here" });
    expect(target.selection).toEqual({ start: 3, end: 6 });
    expect(replaceRange("Old   here", target.selection!, " and ")).toBe("Old and here");
  });
  it("the whole text keeps its edge spaces: a full selection replaces everything exactly", () => {
    const { context, target } = sel(" hello ", 0, 7);
    expect(context.selection).toMatchObject({ start: 0, end: 7, selectedText: " hello ", beforeText: "", afterText: "" });
    expect(replaceRange(" hello ", target.selection!, "New")).toBe("New");
    expect(sel("   ", 0, 3).context.selection).toMatchObject({ start: 0, end: 3, selectedText: "   " });
  });
  it("a full selection of a 5000-character text is allowed and sent whole", () => {
    const t = "x".repeat(5000);
    expect(sel(t, 0, 5000).context.selection).toMatchObject({ start: 0, end: 5000, selectedText: t, beforeText: "", afterText: "" });
  });
  it.each([["empty", 3, 3], ["reversed", 5, 2], ["past the end", 2, 99], ["negative", -1, 2], ["fraction", 0.5, 2]])("ignores an invalid range (%s): the old shape, no empty keys", (_n, a, b) => {
    const { context, target } = sel("Hello", a, b);
    expect("selection" in context).toBe(false);
    expect("selection" in target).toBe(false);
  });
  it("ignores a selection on a non-text layer and without a selected layer", () => {
    expect("selection" in buildAiCapture({ slideId: "s1", nodes: [rect("r")], selectedId: "r", selection: { start: 0, end: 1 } }).context).toBe(false);
    expect("selection" in buildAiCapture({ slideId: "s1", nodes: [text("a", "Hello")], selectedId: null, selection: { start: 0, end: 1 } }).context).toBe(false);
  });
});

describe("MARKETING_CONTEXT_FORBIDDEN", () => {
  it("has its own safe sentence for text and image", () => {
    const err = { status: 403, data: { code: "MARKETING_CONTEXT_FORBIDDEN", error: "server words" } };
    expect(aiErrorMessage(err)).toMatch(/Reopen the design from the post/);
    expect(aiImageError(err)).toEqual({ promptRejected: false, message: aiErrorMessage(err) });
  });
});

describe("replaceRange", () => {
  it("replaces only the range and keeps the rest exactly", () => {
    expect(replaceRange("  Hello big\nworld  ", { start: 2, end: 11 }, "Hi")).toBe("  Hi\nworld  ");
    expect(replaceRange("Hello", { start: 0, end: 5 }, "Bye")).toBe("Bye");
    expect(replaceRange("a😀b", { start: 1, end: 3 }, "")).toBe("ab");
  });
});

describe("aiTargetCheck: selection", () => {
  const target = { mode: "layer", slideId: "s1", layerId: "a", layerName: "Title", layerText: "Hello world", selection: { start: 0, end: 5 } } as const;
  const node = (t: string) => ({ id: "a", type: "text", name: "Title", text: t });
  it("is valid only for the exact text the range was made on", () => {
    expect(aiTargetCheck(target, { slideId: "s1", node: node("Hello world"), editable: true })).toEqual({ valid: true });
    expect(aiTargetCheck(target, { slideId: "s1", node: node("Hello world!"), editable: true }).reason).toMatch(/changed since/);
    expect(aiTargetCheck(target, { slideId: "s1", node: node("Hi"), editable: true }).valid).toBe(false);
  });
  it("a layer target without a selection never goes stale because of its text", () => {
    const { selection: _s, ...plain } = target;
    expect(aiTargetCheck(plain, { slideId: "s1", node: node("anything else"), editable: true })).toEqual({ valid: true });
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

describe("generateImage", () => {
  const PNG = "data:image/png;base64,iVBORw0KGgo=";
  const preview = (over: Record<string, unknown> = {}) => ({ dataUrl: PNG, width: 1024, height: 1024, mimeType: "image/png", bytes: 8, ...over });
  const four = (over: Record<string, unknown> = {}) => [preview(over), preview(), preview(), preview()];
  const request = { prompt: "A lake", style: "Photo", aspectRatio: "1:1" } as const;

  it("posts the request as JSON with the abort signal and returns exactly four previews", async () => {
    h.apiFetch.mockResolvedValue({ images: four() });
    const ac = new AbortController();
    const out = await generateImage(request, ac.signal);
    expect(out).toHaveLength(4);
    expect(h.apiFetch).toHaveBeenCalledWith("/ai/generate-image", { method: "POST", body: JSON.stringify(request), signal: ac.signal });
  });

  it.each([
    ["not an array", { images: "x" }],
    ["three images", { images: four().slice(0, 3) }],
    ["five images", { images: [...four(), preview()] }],
    ["no body", undefined],
    ["a jpeg mime type", { images: four({ mimeType: "image/jpeg" }) }],
    ["a fractional width", { images: four({ width: 10.5 }) }],
    ["a zero height", { images: four({ height: 0 }) }],
    ["a negative byte count", { images: four({ bytes: -1 }) }],
    ["a data url of another type", { images: four({ dataUrl: "data:image/jpeg;base64,AAAA" }) }],
    ["an empty payload", { images: four({ dataUrl: "data:image/png;base64," }) }],
    ["a remote url", { images: four({ dataUrl: "https://evil.example/a.png" }) }],
    ["a null entry", { images: [null, preview(), preview(), preview()] }],
  ])("refuses %s with a safe AI_INVALID_RESPONSE that never carries the data", async (_n, body) => {
    h.apiFetch.mockResolvedValue(body);
    const err = await generateImage(request).catch((e) => e);
    expect(err).toMatchObject({ code: "AI_INVALID_RESPONSE" });
    expect(String(err.message)).not.toMatch(/data:|iVBOR|evil/);
  });
});

describe("aiImageError", () => {
  const api = (status: number, code?: string) => Object.assign(new Error("raw provider words https://secret.example"), { status, data: { code, error: "raw provider words" } });

  it("marks a rejected prompt (by code, or a bare 422)", () => {
    expect(aiImageError(api(422, "AI_PROMPT_REJECTED"))).toEqual({ promptRejected: true, message: "This prompt can't be used" });
    expect(aiImageError(api(422)).promptRejected).toBe(true);
  });

  it.each([
    ["AI_DISABLED", 503, /switched off/],
    ["AI_NOT_CONFIGURED", 503, /isn't set up/],
    ["CANVAS_STORAGE_UNSUPPORTED", 501, /storage/],
    ["AI_TIMEOUT", 504, /in time/],
    ["AI_RATE_LIMITED", 429, /lot of requests/],
    ["AI_PROVIDER_UNAVAILABLE", 502, /isn't available/],
    ["AI_INVALID_RESPONSE", 502, /couldn't use/],
    ["AI_EMPTY_RESULT", 502, /didn't return any images/],
    ["AI_CANCELLED", 499, /cancelled/],
    ["AI_GENERATION_FAILED", 500, /Something went wrong/],
  ] as const)("maps %s to fixed safe words", (code, status, re) => {
    const out = aiImageError(api(status, code));
    expect(out.promptRejected).toBe(false);
    expect(out.message).toMatch(re);
    expect(out.message).not.toMatch(/raw|secret/);
  });

  it("covers a lost connection, a lost session, and anything unknown with the generic sentence", () => {
    expect(aiImageError(new TypeError("Failed to fetch")).message).toMatch(/connection/);
    expect(aiImageError(api(401)).message).toMatch(/Sign in again/);
    expect(aiImageError(api(500)).message).toBe("Couldn't generate images. Please try again.");
    expect(aiImageError(api(418, "SOMETHING_NEW")).message).toBe("Couldn't generate images. Please try again.");
    expect(aiImageError(null).promptRejected).toBe(false);
  });
});

describe("dataUrlToPngBlob / isAbortError", () => {
  it("decodes a PNG data URL to a Blob of type image/png with the right bytes", async () => {
    const blob = dataUrlToPngBlob("data:image/png;base64,iVBORw0KGgo=");
    expect(blob.type).toBe("image/png");
    expect(blob.size).toBe(8);
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it.each(["", "data:image/jpeg;base64,AAAA", "data:image/png;base64,", "data:image/png;base64,@@@", "https://x/a.png"])("refuses %j with the safe error", (bad) => {
    expect(() => dataUrlToPngBlob(bad)).toThrowError(expect.objectContaining({ code: "AI_INVALID_RESPONSE" }));
  });

  it("recognises an AbortError and nothing else", () => {
    expect(isAbortError(Object.assign(new Error("a"), { name: "AbortError" }))).toBe(true);
    expect(isAbortError(new Error("a"))).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });
});