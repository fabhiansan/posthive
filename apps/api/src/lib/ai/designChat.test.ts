import { describe, expect, it } from "vitest";
import { AiProviderError } from "./provider.js";
import { buildDesignChatPrompt, collectChatFields, designChatSchema, parseDesignChatResult, resolveChatScope, runDesignChat, type ChatField } from "./designChat.js";
import { addNode, createDocument, createImage, createText, updateNode, type NodePatch } from "../../../../canvas/src/document";
import { buildManifest, canvasDocument } from "../canvas.js";

const BODY = { instanceId: "d1", postId: "p1", instanceVersion: 1, scope: { kind: "design" }, messages: [{ role: "user", content: "Focus on safety" }] };
const text = (over: Partial<ChatField> = {}): ChatField => ({ kind: "text", slide: 1, nodeId: "h", label: "Headline", binding: "field_headline", text: "Original headline", limit: 20, ...over });
const FIELDS: ChatField[] = [text(), text({ nodeId: "b", label: "Body", binding: "field_body", text: "Body copy", limit: null }), { kind: "photo", slide: 1, nodeId: "img", label: "Photo", binding: "field_photo", text: "", limit: null }];
const DESIGN = { kind: "design" } as const;
const answer = (suggestions: unknown, message: unknown = "Here you go") => JSON.stringify({ message, suggestions });
const parse = (raw: string, scope: Parameters<typeof parseDesignChatResult>[2] = DESIGN) => parseDesignChatResult(raw, FIELDS, scope);

describe("designChatSchema", () => {
  it("accepts the documented shape, trims messages and takes a field scope", () => {
    expect(designChatSchema.parse({ ...BODY, messages: [{ role: "user", content: "  hi  " }] }).messages[0].content).toBe("hi");
    expect(designChatSchema.safeParse({ ...BODY, scope: { kind: "field", slide: 2, nodeId: "h" } }).success).toBe(true);
    expect(designChatSchema.safeParse({ ...BODY, messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }] }).success).toBe(true);
  });
  it("refuses bad messages (none, too many, empty, long, last not the person's, too long together), bad scopes and unknown keys", () => {
    const user = (content = "x") => ({ role: "user", content });
    const many = Array.from({ length: 13 }, () => user());
    const heavy = [user("x".repeat(2000)), { role: "assistant", content: "y".repeat(2000) }, user("x".repeat(2000)), { role: "assistant", content: "y".repeat(2000) }, user("x".repeat(2000)), { role: "assistant", content: "y".repeat(2000) }, user("z")];
    for (const bad of [
      { messages: [] },
      { messages: many },
      { messages: [user("   ")] },
      { messages: [user("x".repeat(2001))] },
      { messages: [user(), { role: "assistant", content: "ok" }] },
      { messages: [{ role: "system", content: "x" }] },
      { messages: [{ role: "user", content: "x", extra: 1 }] },
      { messages: heavy },
      { messages: [user("bad \u0000 char")] },
      { scope: { kind: "field", slide: 0, nodeId: "h" } },
      { scope: { kind: "field", slide: 1 } },
      { scope: { kind: "field", slide: 1, nodeId: "" } },
      { scope: { kind: "design", slide: 1 } },
      { scope: { kind: "other" } },
      { instanceVersion: 0 },
      { extra: 1 },
    ]) {
      expect(designChatSchema.safeParse({ ...BODY, ...bad }).success, JSON.stringify(bad).slice(0, 80)).toBe(false);
    }
  });
});

describe("buildDesignChatPrompt", () => {
  const messages = [{ role: "user" as const, content: "Make it shorter" }, { role: "assistant" as const, content: "Sure" }, { role: "user" as const, content: "Focus on safety" }];
  it("states the output shape, the rules and the fields, limits, history and latest message as data", () => {
    const { system, user } = buildDesignChatPrompt(FIELDS, { scope: DESIGN, messages, context: { title: "T", caption: "C", slides: [{ headline: "H", body: "", description: "D" }] } });
    expect(system).toContain('{"message":"...","suggestions":[{"slide":1,"nodeId":"...","after":"..."}]}');
    expect(system).toContain("whole design");
    expect(system).toContain("Never change fonts, colors, sizes, positions, layout");
    expect(system).toContain("data describing the job");
    // Conversation language (Bahasa by default) is separate from the content language of the suggestions.
    expect(system).toContain('Write "message" in Bahasa Indonesia by default');
    expect(system).toContain("explicitly asks");
    expect(system).toContain("Make a Bahasa version");
    expect(system).toContain("never translate them");
    expect(system).toContain("never HTML, links, buttons or action syntax");
    expect(system).not.toContain("No markdown");
    expect(JSON.parse(user)).toEqual({
      scope: { kind: "design" },
      fields: [
        { slide: 1, nodeId: "h", kind: "text", field: "Headline", binding: "field_headline", text: "Original headline", length: 17, limit: 20 },
        { slide: 1, nodeId: "b", kind: "text", field: "Body", binding: "field_body", text: "Body copy", length: 9, limit: null },
        { slide: 1, nodeId: "img", kind: "photo", field: "Photo", binding: "field_photo" },
      ],
      postTitle: "T",
      postCaption: "C",
      postCopywriting: [{ slide: 1, headline: "H", description: "D" }],
      conversation: [{ role: "user", content: "Make it shorter" }, { role: "assistant", content: "Sure" }],
      latestUserMessage: "Focus on safety",
    });
  });
  it("a field scope names the selected field and restricts the suggestions", () => {
    const { system, user } = buildDesignChatPrompt(FIELDS, { scope: { kind: "field", slide: 1, nodeId: "h" }, messages });
    expect(system).toContain("ONE selected field");
    expect(JSON.parse(user).scope).toEqual({ kind: "field", selectedField: { slide: 1, nodeId: "h" } });
    expect(JSON.parse(user)).not.toHaveProperty("postTitle");
  });
});

const BS = "\\"; // ONE backslash: a double-escaped line break leaves BS + "n" in the parsed text
describe("design chat text formatting", () => {
  it("asks for simple bold and italic markdown and for standard JSON newline escapes", () => {
    const { system } = buildDesignChatPrompt(FIELDS, { scope: DESIGN, messages: [{ role: "user", content: "hi" }] });
    expect(system).toContain("**bold** or __bold__ and *italic* or _italic_");
    expect(system).toContain(`standard JSON escape ${BS}n (one backslash)`);
    expect(system).toContain("Never double-escape");
    expect(system).toContain("never HTML, links, buttons or action syntax");
  });
  it("turns literal escaped newlines of the message into real ones and leaves the suggestions untouched", () => {
    const out = parse(answer([{ slide: 1, nodeId: "h", after: `A${BS}nB` }], `Satu${BS}nDua${BS}r${BS}nTiga ${BS}t`));
    expect(out.message).toBe(`Satu\nDua\nTiga ${BS}t`);
    expect(parse(answer([], `Lihat ${BS}${BS}srv${BS}new${BS}a.png${BS}n- C:${BS}new`)).message).toBe(`Lihat ${BS}${BS}srv${BS}new${BS}a.png\n- C:${BS}new`);
    expect(out.suggestions[0].after).toBe(`A${BS}nB`);
  });
});

describe("parseDesignChatResult", () => {
  it("returns the reply and suggestions, deriving `before` from the design, with an id, label and limit", () => {
    const out = parse(answer([{ slide: 1, nodeId: "h", after: "  Safety first  ", before: "model lies" }, { slide: 1, nodeId: "b", after: "New body" }]), DESIGN);
    expect(out.message).toBe("Here you go");
    expect(out.suggestions).toEqual([
      { id: expect.stringMatching(/^s-/), slide: 1, nodeId: "h", field: "Headline", before: "Original headline", after: "Safety first", limit: 20 },
      { id: expect.stringMatching(/^s-/), slide: 1, nodeId: "b", field: "Body", before: "Body copy", after: "New body", limit: null },
    ]);
    expect(new Set(out.suggestions.map((s) => s.id)).size).toBe(2);
  });
  it("accepts a fenced answer and an empty list", () => {
    expect(parse("```json\n" + answer([]) + "\n```")).toEqual({ message: "Here you go", suggestions: [] });
  });
  it("refuses a broken answer: not JSON, not an object, other keys, no message, a non-list, an empty or over-long reply, too many suggestions", () => {
    for (const raw of ["nope", "[]", "null", JSON.stringify({ message: "x" }), JSON.stringify({ suggestions: [] }), JSON.stringify({ message: "x", suggestions: [], extra: 1 }), JSON.stringify({ message: 1, suggestions: [] }), JSON.stringify({ message: "x", suggestions: {} }), answer([], "x".repeat(2001)), answer(Array.from({ length: 51 }, () => ({})))]) {
      expect(() => parse(raw), raw.slice(0, 60)).toThrow(AiProviderError);
    }
    expect(() => parse(answer([], "   "))).toThrow(AiProviderError);
    expect(() => parse("")).toThrow(AiProviderError);
  });
  it("drops what it must not offer: unknown, photo, wrong slide, over the limit (or 5000), empty, unchanged, malformed, duplicates", () => {
    const out = parse(
      answer([
        { slide: 1, nodeId: "nope", after: "x" },
        { slide: 1, nodeId: "img", after: "x" },
        { slide: 2, nodeId: "h", after: "x" },
        { slide: 1, nodeId: "h", after: "x".repeat(21) },
        { slide: 1, nodeId: "b", after: "x".repeat(5001) },
        { slide: 1, nodeId: "h", after: "   " },
        { slide: 1, nodeId: "h", after: "Original headline" },
        { slide: 1, nodeId: "h", after: " Original headline " },
        { slide: "1", nodeId: "h", after: "x" },
        { slide: 1, nodeId: "h", after: 5 },
        { slide: 1, nodeId: "h", after: "bad \u0000" },
        "text",
        null,
        { slide: 1, nodeId: "h", after: "First" },
        { slide: 1, nodeId: "h", after: "Second" },
      ]),
    );
    expect(out.suggestions.map((s) => s.after)).toEqual(["First"]);
    expect(parse(answer([{ slide: 1, nodeId: "b", after: "x".repeat(5000) }])).suggestions).toHaveLength(1);
  });
  it("a field scope keeps only the selected field", () => {
    const raw = answer([{ slide: 1, nodeId: "h", after: "A" }, { slide: 1, nodeId: "b", after: "B" }]);
    expect(parse(raw, { kind: "field", slide: 1, nodeId: "b" }).suggestions.map((s) => s.nodeId)).toEqual(["b"]);
    expect(parse(raw, { kind: "field", slide: 1, nodeId: "img" }).suggestions).toEqual([]);
  });
  it("a reply with every suggestion dropped is still a reply", () => {
    expect(parse(answer([{ slide: 1, nodeId: "nope", after: "x" }]))).toEqual({ message: "Here you go", suggestions: [] });
  });
});

describe("runDesignChat", () => {
  it("sends the prompt and the signal to the provider and parses the answer", async () => {
    const seen: Array<{ system: string; user: string; signal?: AbortSignal }> = [];
    const signal = new AbortController().signal;
    const out = await runDesignChat({ complete: async (i) => (seen.push(i), answer([{ slide: 1, nodeId: "h", after: "Short" }])) }, FIELDS, { scope: DESIGN, messages: [{ role: "user", content: "hi" }], signal });
    expect(out.suggestions[0]).toMatchObject({ nodeId: "h", after: "Short" });
    expect(seen[0].signal).toBe(signal);
    expect(JSON.parse(seen[0].user).latestUserMessage).toBe("hi");
  });
});

describe("collectChatFields / resolveChatScope", () => {
  const page = () => {
    let doc = createDocument();
    doc = addNode(doc, { ...createText(doc), id: "h", name: "Head", permission: "text", text: "Orig" });
    doc = updateNode(doc, "h", { marketingBinding: "field_headline", maxChars: 30 } as NodePatch);
    doc = addNode(doc, { ...createText(doc), id: "free", name: "Free", permission: "text", text: "Free text" });
    doc = addNode(doc, { ...createText(doc), id: "lock", name: "Lock", permission: "protected", text: "Locked" });
    doc = addNode(doc, { ...createImage(doc, { id: "a1", width: 10, height: 10 }), id: "img", name: "Photo", permission: "image" } as never);
    doc = addNode(doc, { ...createImage(doc, { id: "a2", width: 10, height: 10 }), id: "plain", name: "Plain", permission: "image" } as never);
    doc = updateNode(doc, "img", { marketingBinding: "field_photo" } as NodePatch);
    return canvasDocument.parse(JSON.parse(JSON.stringify(doc)));
  };
  const doc = page();
  const pages = [{ document: doc, manifest: buildManifest(doc).manifest, overrides: [{ nodeId: "h", text: "Edited" }] }];
  it("lists the editable text layers (with the person's change) and the Photo layer, never a locked or unbound image one", () => {
    const got = collectChatFields(pages);
    if (!got.ok) throw new Error("expected fields");
    expect(got.fields.map((f) => [f.kind, f.nodeId, f.label, f.binding, f.text, f.limit])).toEqual([
      ["text", "h", "Headline", "field_headline", "Edited", 30],
      ["text", "free", "Free", null, "Free text", null],
      ["photo", "img", "Photo", "field_photo", "", null],
    ]);
  });
  it("hides a layer the stored manifest does not list, and refuses an unreadable page", () => {
    const hidden = collectChatFields([{ document: doc, manifest: { schemaVersion: 1, fields: [{ nodeId: "free", kind: "text" }] } }]);
    expect(hidden.ok && hidden.fields.map((f) => f.nodeId)).toEqual(["free"]);
    const bad = collectChatFields([{ document: { nope: 1 }, manifest: {} }]);
    expect(bad).toMatchObject({ ok: false, refusal: { status: 422, code: "PAGE_UNREADABLE" } });
  });
  it("a scope names an eligible layer, or says why not", () => {
    const got = collectChatFields(pages);
    if (!got.ok) throw new Error("expected fields");
    const at = (slide: number, nodeId: string) => resolveChatScope(pages, got.fields, { kind: "field", slide, nodeId });
    expect(resolveChatScope(pages, got.fields, DESIGN)).toEqual({ ok: true });
    expect(at(1, "h")).toMatchObject({ ok: true, field: { nodeId: "h" } });
    expect(at(1, "img")).toMatchObject({ ok: true, field: { kind: "photo" } });
    expect(at(1, "lock")).toMatchObject({ ok: false, refusal: { status: 422, code: "FIELD_NOT_EDITABLE" } });
    expect(at(1, "plain")).toMatchObject({ ok: false, refusal: { status: 422, code: "FIELD_NOT_TEXT" } });
    expect(at(1, "nope")).toMatchObject({ ok: false, refusal: { status: 404, code: "FIELD_NOT_FOUND" } });
    expect(at(2, "h")).toMatchObject({ ok: false, refusal: { status: 404, code: "FIELD_NOT_FOUND" } });
  });
});
