import { describe, expect, it, vi } from "vitest";
import { chatCompletionsUrl, getAiConfig } from "./config.js";
import { AiProviderError, createDeepseekProvider } from "./provider.js";
import { buildInstructions, generateSuggestions, parseSuggestions } from "./generateText.js";

const READY = { AI_GENERATION_ENABLED: "true", AI_PROVIDER: "deepseek", AI_API_KEY: "sk-secret", AI_MODEL: "m-1" };
const URL_OUT = "https://api.deepseek.com/chat/completions";
const CFG = { provider: "deepseek" as const, endpoint: URL_OUT, apiKey: "sk-secret", model: "m-1" };

describe("getAiConfig", () => {
  it("is disabled by default and for anything but true/1", () => {
    expect(getAiConfig({})).toEqual({ status: "disabled" });
    expect(getAiConfig({ ...READY, AI_GENERATION_ENABLED: "false" })).toEqual({ status: "disabled" });
    expect(getAiConfig({ ...READY, AI_GENERATION_ENABLED: "yes" })).toEqual({ status: "disabled" });
  });
  it.each(["true", "1", " TRUE "])("is ready when enabled with %s", (flag) => {
    expect(getAiConfig({ ...READY, AI_GENERATION_ENABLED: flag })).toEqual({ status: "ready", config: CFG });
  });
  it.each([
    ["blank key", { AI_API_KEY: "  " }],
    ["no model", { AI_MODEL: "" }],
    ["no provider", { AI_PROVIDER: "" }],
    ["unknown provider", { AI_PROVIDER: "other" }],
    ["bad base url", { AI_API_BASE_URL: "not a url" }],
    ["ftp base url", { AI_API_BASE_URL: "ftp://x.test" }],
  ])("is not configured with a bad %s", (_n, patch) => {
    expect(getAiConfig({ ...READY, ...patch })).toEqual({ status: "not_configured" });
  });
  it("derives the endpoint from AI_API_BASE_URL", () => {
    expect(getAiConfig({ ...READY, AI_API_BASE_URL: " https://gw.test/v1 " })).toMatchObject({ config: { endpoint: "https://gw.test/v1/chat/completions" } });
  });
});

describe("chatCompletionsUrl", () => {
  it("does not double the chat completions path", () => {
    expect(chatCompletionsUrl("https://a.test/v1/chat/completions")).toBe("https://a.test/v1/chat/completions");
    expect(chatCompletionsUrl("https://a.test/")).toBe("https://a.test/chat/completions");
  });
  it("strips query, hash and trailing slashes; rejects non-http", () => {
    expect(chatCompletionsUrl("https://gw.test/v1//?k=1#h")).toBe("https://gw.test/v1/chat/completions");
    expect(chatCompletionsUrl("ftp://a.test")).toBeNull();
    expect(chatCompletionsUrl("nope")).toBeNull();
  });
});
const okFetch = (content: unknown, init: { status?: number } = {}) =>
  vi.fn(async () => new Response(JSON.stringify(content), { status: init.status ?? 200 })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
const completion = (content: unknown) => ({ choices: [{ message: { content } }] });
const kindOf = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as AiProviderError | null;

describe("createDeepseekProvider", () => {
  it("posts to the configured endpoint with bearer key, model and both messages, and returns choices[0].message.content", async () => {
    const f = okFetch(completion("hello"));
    const out = await createDeepseekProvider(CFG, { fetchImpl: f }).complete({ system: "S", user: "U" });
    expect(out).toBe("hello");
    const [url, init] = (f as any).mock.calls[0];
    expect(url).toBe(URL_OUT);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer sk-secret");
    expect(JSON.parse(init.body)).toEqual({ model: "m-1", messages: [{ role: "system", content: "S" }, { role: "user", content: "U" }] });
  });
  it("maps 429 to rate_limited and other failures to unavailable, without the body", async () => {
    expect((await kindOf(createDeepseekProvider(CFG, { fetchImpl: okFetch({ error: "sk-secret" }, { status: 429 }) }).complete({ system: "", user: "" })))?.kind).toBe("rate_limited");
    for (const status of [401, 500, 503]) {
      const e = await kindOf(createDeepseekProvider(CFG, { fetchImpl: okFetch({ error: "sk-secret" }, { status }) }).complete({ system: "", user: "" }));
      expect(e?.kind).toBe("unavailable");
      expect(e?.message).not.toContain("sk-secret");
    }
  });
  it("maps a network failure to unavailable", async () => {
    const f = vi.fn(async () => { throw new TypeError("fetch failed https://x?key=sk-secret"); }) as unknown as typeof fetch;
    const e = await kindOf(createDeepseekProvider(CFG, { fetchImpl: f }).complete({ system: "", user: "" }));
    expect(e?.kind).toBe("unavailable");
    expect(e?.message).not.toContain("sk-secret");
  });
  it("aborts after the timeout and reports timeout", async () => {
    const f = vi.fn((_u: unknown, init: RequestInit) => new Promise((_res, rej) => {
      init.signal!.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })) as unknown as typeof fetch;
    const e = await kindOf(createDeepseekProvider(CFG, { fetchImpl: f, timeoutMs: 10 }).complete({ system: "", user: "" }));
    expect(e?.kind).toBe("timeout");
  });
  it("maps non-JSON, missing content and blank content", async () => {
    const bad = vi.fn(async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    expect((await kindOf(createDeepseekProvider(CFG, { fetchImpl: bad }).complete({ system: "", user: "" })))?.kind).toBe("invalid_response");
    for (const body of [{}, { choices: [] }, completion(42), completion(null)]) {
      expect((await kindOf(createDeepseekProvider(CFG, { fetchImpl: okFetch(body) }).complete({ system: "", user: "" })))?.kind).toBe("invalid_response");
    }
    expect((await kindOf(createDeepseekProvider(CFG, { fetchImpl: okFetch(completion("  ")) }).complete({ system: "", user: "" })))?.kind).toBe("empty_result");
  });
});

describe("parseSuggestions", () => {
  it("accepts exactly three strings, with or without a markdown fence, and trims", () => {
    expect(parseSuggestions('{"suggestions":[" a ","b","c"]}')).toEqual(["a", "b", "c"]);
    expect(parseSuggestions('```json\n{"suggestions":["a","b","c"]}\n```')).toEqual(["a", "b", "c"]);
  });
  it.each([
    ["not json", "nope", "invalid_response"],
    ["no suggestions key", '{"x":1}', "invalid_response"],
    ["two items", '{"suggestions":["a","b"]}', "invalid_response"],
    ["four items", '{"suggestions":["a","b","c","d"]}', "invalid_response"],
    ["non-string", '{"suggestions":["a","b",3]}', "invalid_response"],
    ["too long", JSON.stringify({ suggestions: ["a", "b", "x".repeat(5001)] }), "invalid_response"],
    ["empty list", '{"suggestions":[]}', "empty_result"],
    ["blank item", '{"suggestions":["a"," ","c"]}', "empty_result"],
    ["empty fence", "```\n```", "empty_result"],
  ])("rejects %s", (_n, raw, kind) => {
    expect(() => parseSuggestions(raw)).toThrow(expect.objectContaining({ kind }));
  });
});

describe("generateSuggestions / buildInstructions", () => {
  const req = {
    prompt: "Launch week", type: "cta" as const, tone: "friendly" as const, length: "short" as const,
    context: { selectedLayer: { id: "l1", type: "text", text: "Old" }, slide: { id: "s1", texts: ["T1"] }, designTitle: "Spring", post: { platform: "instagram", caption: "Cap", campaign: "Camp" } },
  };
  it("puts type, tone, length and every context field in the instructions", () => {
    const { system, user } = buildInstructions(req, { workspaceName: "Acme" });
    expect(system).toContain('{"suggestions"');
    for (const s of ["CTA", "friendly", "short", "Launch week", "id l1", "Old", "id s1", "T1", "Spring", "instagram", "Cap", "Camp", "Acme"]) expect(user).toContain(s);
  });
  it("returns three suggestions with server ids", async () => {
    const out = await generateSuggestions({ complete: async () => '{"suggestions":["a","b","c"]}' }, req);
    expect(out.map((s) => s.text)).toEqual(["a", "b", "c"]);
    expect(new Set(out.map((s) => s.id)).size).toBe(3);
  });
});
