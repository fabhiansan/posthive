import { describe, expect, it, vi } from "vitest";
import { AI_PROTOCOLS, featureModelKey, getAiConfig, getDesignVisionConfig } from "./config.js";
import { AiProviderError, chatCompletionsUrl, createAiProvider, createOpenAiCompatibleProvider } from "./provider.js";
import { buildInstructions, generateSuggestions, mapAiError, parseSuggestions } from "./generateText.js";

const READY = { AI_GENERATION_ENABLED: "true", AI_API_BASE_URL: "https://api.example.test/v1", AI_API_KEY: "sk-secret", AI_MODEL: "m-1" };
const CFG = { protocol: "openai-compatible" as const, baseUrl: "https://api.example.test/v1", apiKey: "sk-secret", model: "m-1" };
const URL_OUT = "https://api.example.test/v1/chat/completions";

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
    ["no base url", { AI_API_BASE_URL: "" }],
    ["bad base url", { AI_API_BASE_URL: "not a url" }],
    ["ftp base url", { AI_API_BASE_URL: "ftp://x.test" }],
    ["unknown protocol", { AI_PROTOCOL: "anthropic-messages" }],
    ["object-prototype protocol", { AI_PROTOCOL: "constructor" }],
  ])("is not configured with a bad %s", (_n, patch) => {
    expect(getAiConfig({ ...READY, ...patch })).toEqual({ status: "not_configured" });
  });
  it("defaults the protocol and accepts its aliases, case and spaces ignored", () => {
    expect(AI_PROTOCOLS).toEqual(["openai-compatible"]);
    for (const p of [undefined, "", "  ", "openai-compatible", "OpenAI", "openai-chat-completions", " chat-completions ", "deepseek"]) {
      expect(getAiConfig({ ...READY, ...(p === undefined ? {} : { AI_PROTOCOL: p }) })).toEqual({ status: "ready", config: CFG });
    }
  });
  it("ignores AI_PROVIDER entirely (legacy or any gateway label)", () => {
    for (const label of ["deepseek", "runcomputer", "anything", ""]) {
      expect(getAiConfig({ ...READY, AI_PROVIDER: label })).toEqual({ status: "ready", config: CFG });
    }
  });
  it("takes any gateway and any model id as data", () => {
    const env = { ...READY, AI_API_BASE_URL: " https://api.runcomputer.id/v1 ", AI_MODEL: " qwen4-35b-a3b " };
    expect(getAiConfig(env)).toEqual({
      status: "ready",
      config: { protocol: "openai-compatible", baseUrl: "https://api.runcomputer.id/v1", apiKey: "sk-secret", model: "qwen4-35b-a3b" },
    });
  });
  it("names the per-feature model key", () => {
    expect(featureModelKey("generate_text")).toBe("AI_MODEL_GENERATE_TEXT");
    expect(featureModelKey("caption")).toBe("AI_MODEL_CAPTION");
    expect(featureModelKey("plan_quarter")).toBe("AI_MODEL_PLAN_QUARTER");
    expect(featureModelKey("one_post")).toBe("AI_MODEL_ONE_POST");
    expect(featureModelKey("generate_design")).toBe("AI_MODEL_GENERATE_DESIGN");
    expect(getAiConfig({ ...READY, AI_MODEL_PLAN_QUARTER: "plan-model" }, "plan_quarter")).toMatchObject({ config: { model: "plan-model" } });
    expect(getAiConfig({ ...READY, AI_MODEL_ONE_POST: "one-post-model" }, "one_post")).toMatchObject({ config: { model: "one-post-model" } });
  });
  it("prefers the feature's model, falls back to AI_MODEL when the override is blank, and works with only the override", () => {
    expect(getAiConfig({ ...READY, AI_MODEL_GENERATE_TEXT: " big-model " }, "generate_text")).toMatchObject({ config: { model: "big-model" } });
    expect(getAiConfig({ ...READY, AI_MODEL_GENERATE_TEXT: "big-model" })).toMatchObject({ config: { model: "m-1" } });
    expect(getAiConfig({ ...READY, AI_MODEL_GENERATE_TEXT: "big-model" }, "caption")).toMatchObject({ config: { model: "m-1" } });
    expect(getAiConfig({ ...READY, AI_MODEL_GENERATE_TEXT: "  " }, "generate_text")).toMatchObject({ config: { model: "m-1" } });
    const { AI_MODEL: _unused, ...noDefault } = READY;
    expect(getAiConfig({ ...noDefault, AI_MODEL_GENERATE_TEXT: "only-this" }, "generate_text")).toMatchObject({ config: { model: "only-this" } });
    expect(getAiConfig(noDefault, "generate_text")).toEqual({ status: "not_configured" });
  });
});

describe("getDesignVisionConfig", () => {
  const VISION = { ...READY, AI_VISION_INPUT_ENABLED: "true" };
  it("is unsupported unless the operator declares vision (true or 1, alias too), whatever the model is called", () => {
    expect(getDesignVisionConfig(READY)).toEqual({ status: "unsupported" });
    expect(getDesignVisionConfig({ ...READY, AI_MODEL: "gpt-4o-vision", AI_VISION_INPUT_ENABLED: "yes" })).toEqual({ status: "unsupported" });
    expect(getDesignVisionConfig(VISION)).toEqual({ status: "ready", config: CFG });
    expect(getDesignVisionConfig({ ...READY, AI_VISION_INPUT_ENABLED: " 1 " })).toEqual({ status: "ready", config: CFG });
    expect(getDesignVisionConfig({ ...READY, AI_VISION_ENABLED: "TRUE" })).toEqual({ status: "ready", config: CFG });
  });
  it("needs the base config first", () => {
    expect(getDesignVisionConfig({ AI_VISION_INPUT_ENABLED: "true" })).toEqual({ status: "disabled" });
    expect(getDesignVisionConfig({ ...VISION, AI_API_KEY: "" })).toEqual({ status: "not_configured" });
  });
  it("model: vision override, then the design override, then AI_MODEL", () => {
    expect(featureModelKey("generate_design_vision")).toBe("AI_MODEL_GENERATE_DESIGN_VISION");
    expect(getDesignVisionConfig({ ...VISION, AI_MODEL_GENERATE_DESIGN: "d-1" })).toMatchObject({ config: { model: "d-1" } });
    expect(getDesignVisionConfig({ ...VISION, AI_MODEL_GENERATE_DESIGN: "d-1", AI_MODEL_GENERATE_DESIGN_VISION: "v-1" })).toMatchObject({ config: { model: "v-1" } });
    expect(getDesignVisionConfig(VISION)).toMatchObject({ config: { model: "m-1" } });
  });
});

describe("chatCompletionsUrl", () => {
  it("does not double the chat completions path", () => {
    expect(chatCompletionsUrl("https://a.test/v1/chat/completions")).toBe("https://a.test/v1/chat/completions");
    expect(chatCompletionsUrl("https://a.test/")).toBe("https://a.test/chat/completions");
  });
  it("strips query, hash and trailing slashes; rejects non-http", () => {
    expect(chatCompletionsUrl("https://api.runcomputer.id/v1//?k=1#h")).toBe("https://api.runcomputer.id/v1/chat/completions");
    expect(chatCompletionsUrl("ftp://a.test")).toBeNull();
    expect(chatCompletionsUrl("nope")).toBeNull();
  });
});

const okFetch = (content: unknown, init: { status?: number } = {}) =>
  vi.fn(async () => new Response(JSON.stringify(content), { status: init.status ?? 200 })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
const completion = (content: unknown) => ({ choices: [{ message: { content } }] });
const kindOf = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as AiProviderError | null;

describe("createAiProvider", () => {
  it("dispatches the openai-compatible protocol to the chat completions adapter", async () => {
    const f = okFetch(completion("via factory"));
    expect(await createAiProvider(CFG, { fetchImpl: f }).complete({ system: "S", user: "U" })).toBe("via factory");
    expect((f as any).mock.calls[0][0]).toBe(URL_OUT);
  });
  it("serves any gateway and model id with the same adapter", async () => {
    const f = okFetch(completion("hi"));
    const cfg = { ...CFG, baseUrl: "https://api.runcomputer.id/v1", model: "qwen4-35b-a3b" };
    await createAiProvider(cfg, { fetchImpl: f }).complete({ system: "S", user: "U" });
    const [url, init] = (f as any).mock.calls[0];
    expect(url).toBe("https://api.runcomputer.id/v1/chat/completions");
    expect(JSON.parse(init.body).model).toBe("qwen4-35b-a3b");
  });
});

describe("createOpenAiCompatibleProvider", () => {
  it("posts to the configured endpoint with bearer key, model and both messages, and returns choices[0].message.content", async () => {
    const f = okFetch(completion("hello"));
    const out = await createOpenAiCompatibleProvider(CFG, { fetchImpl: f }).complete({ system: "S", user: "U" });
    expect(out).toBe("hello");
    const [url, init] = (f as any).mock.calls[0];
    expect(url).toBe(URL_OUT);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer sk-secret");
    expect(JSON.parse(init.body)).toEqual({ model: "m-1", messages: [{ role: "system", content: "S" }, { role: "user", content: "U" }] });
  });
  it("maps 429 to rate_limited and other failures to unavailable, without the body", async () => {
    expect((await kindOf(createOpenAiCompatibleProvider(CFG, { fetchImpl: okFetch({ error: "sk-secret" }, { status: 429 }) }).complete({ system: "", user: "" })))?.kind).toBe("rate_limited");
    for (const status of [401, 500, 503]) {
      const e = await kindOf(createOpenAiCompatibleProvider(CFG, { fetchImpl: okFetch({ error: "sk-secret" }, { status }) }).complete({ system: "", user: "" }));
      expect(e?.kind).toBe("unavailable");
      expect(e?.message).not.toContain("sk-secret");
    }
  });
  it("maps a network failure to unavailable", async () => {
    const f = vi.fn(async () => { throw new TypeError("fetch failed https://x?key=sk-secret"); }) as unknown as typeof fetch;
    const e = await kindOf(createOpenAiCompatibleProvider(CFG, { fetchImpl: f }).complete({ system: "", user: "" }));
    expect(e?.kind).toBe("unavailable");
    expect(e?.message).not.toContain("sk-secret");
  });
  it("aborts after the timeout and reports timeout", async () => {
    const f = vi.fn((_u: unknown, init: RequestInit) => new Promise((_res, rej) => {
      init.signal!.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })) as unknown as typeof fetch;
    const e = await kindOf(createOpenAiCompatibleProvider(CFG, { fetchImpl: f, timeoutMs: 10 }).complete({ system: "", user: "" }));
    expect(e?.kind).toBe("timeout");
  });
  it("sends images as data-URL parts next to the text, and plain text stays a string", async () => {
    const f = okFetch(completion("ok"));
    await createOpenAiCompatibleProvider(CFG, { fetchImpl: f }).complete({
      system: "S",
      user: "U",
      images: [{ mimeType: "image/jpeg", data: "QUJD", name: "a.jpg" }, { mimeType: "image/png", data: "REVG" }],
    });
    const body = JSON.parse((f as any).mock.calls[0][1].body);
    expect(body.messages[1]).toEqual({
      role: "user",
      content: [
        { type: "text", text: "U" },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } },
        { type: "image_url", image_url: { url: "data:image/png;base64,REVG" } },
      ],
    });
    const g = okFetch(completion("ok"));
    await createOpenAiCompatibleProvider(CFG, { fetchImpl: g }).complete({ system: "S", user: "U", images: [] });
    expect(JSON.parse((g as any).mock.calls[0][1].body).messages[1]).toEqual({ role: "user", content: "U" });
  });
  const hang = () => vi.fn((_u: unknown, init: RequestInit) => new Promise((_res, rej) => {
    init.signal!.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
  })) as unknown as typeof fetch;
  it("an external abort aborts the upstream fetch and reports cancelled, not timeout; an already-aborted signal never calls it", async () => {
    const f = hang();
    const ctrl = new AbortController();
    const p = kindOf(createOpenAiCompatibleProvider(CFG, { fetchImpl: f, timeoutMs: 5_000 }).complete({ system: "", user: "", signal: ctrl.signal }));
    await new Promise((r) => setTimeout(r, 5));
    ctrl.abort();
    expect((await p)?.kind).toBe("cancelled");
    expect(((f as any).mock.calls[0][1] as RequestInit).signal!.aborted).toBe(true);
    const g = hang();
    expect((await kindOf(createOpenAiCompatibleProvider(CFG, { fetchImpl: g }).complete({ system: "", user: "", signal: AbortSignal.abort() })))?.kind).toBe("cancelled");
    expect(g).not.toHaveBeenCalled();
  });
  it("a per-call timeoutMs overrides the provider's, and still reports timeout with a live signal", async () => {
    const e = await kindOf(createOpenAiCompatibleProvider(CFG, { fetchImpl: hang(), timeoutMs: 5_000 }).complete({ system: "", user: "", timeoutMs: 10, signal: new AbortController().signal }));
    expect(e?.kind).toBe("timeout");
  });
  it("sends max_tokens only when asked, and the body without it stays exactly model + messages", async () => {
    const plain = okFetch(completion("ok"));
    await createOpenAiCompatibleProvider(CFG, { fetchImpl: plain }).complete({ system: "S", user: "U" });
    expect(Object.keys(JSON.parse((plain as any).mock.calls[0][1].body))).toEqual(["model", "messages"]);
    const capped = okFetch(completion("ok"));
    await createOpenAiCompatibleProvider(CFG, { fetchImpl: capped }).complete({ system: "S", user: "U", maxTokens: 4096 });
    expect(JSON.parse((capped as any).mock.calls[0][1].body)).toMatchObject({ model: "m-1", max_tokens: 4096 });
  });
  it.each(["length", "max_tokens"])("an answer the provider cut off (finish_reason %s) is truncated, never returned as partial text", async (finish_reason) => {
    const f = okFetch({ choices: [{ finish_reason, message: { content: '{"items":[{"slot":0' } }] });
    const e = await kindOf(createOpenAiCompatibleProvider(CFG, { fetchImpl: f }).complete({ system: "", user: "" }));
    expect(e?.kind).toBe("truncated");
    expect(e?.message).not.toContain("items");
    expect(mapAiError(e)).toMatchObject({ status: 502, code: "AI_RESPONSE_TRUNCATED" });
    const done = okFetch({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] });
    expect(await createOpenAiCompatibleProvider(CFG, { fetchImpl: done }).complete({ system: "", user: "" })).toBe("ok");
  });
  it("maps non-JSON, missing content and blank content", async () => {
    const bad = vi.fn(async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    expect((await kindOf(createOpenAiCompatibleProvider(CFG, { fetchImpl: bad }).complete({ system: "", user: "" })))?.kind).toBe("invalid_response");
    for (const body of [{}, { choices: [] }, completion(42), completion(null)]) {
      expect((await kindOf(createOpenAiCompatibleProvider(CFG, { fetchImpl: okFetch(body) }).complete({ system: "", user: "" })))?.kind).toBe("invalid_response");
    }
    expect((await kindOf(createOpenAiCompatibleProvider(CFG, { fetchImpl: okFetch(completion("  ")) }).complete({ system: "", user: "" })))?.kind).toBe("empty_result");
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
