// POST /ai/generate-text: validation, workspace gate, config states and error mapping. The provider is a stubbed global fetch.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  workspaceId: "ws-1" as string | null,
  role: "owner" as string | null,
  names: { "ws-1": "Acme", "ws-2": "Other Co" } as Record<string, string>,
  roleCalls: [] as unknown[][],
  findCalls: [] as unknown[],
  failBrand: false,
}));

vi.mock("../lib/prisma.js", () => ({
  prisma: {
    workspace: {
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        h.findCalls.push(args);
        if (h.failBrand) throw new Error("db down");
        return { name: h.names[args.where.id] };
      }),
    },
  },
}));
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async () => {},
  getUser: () => ({ id: "u1" }),
  getWorkspaceId: () => {
    if (!h.workspaceId) throw new Error("no workspace");
    return h.workspaceId;
  },
  getWorkspaceRole: async (...a: unknown[]) => {
    h.roleCalls.push(a);
    return h.role;
  },
  // Only the legacy `context.post` reaches these: it needs a content editor (a solo owner here, no Marketing, approval off).
  getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: false }),
  isContentEditorRole: (role: string | null, approvalRequired: boolean) => role === "member" || ((role === "owner" || role === "admin") && !approvalRequired),
}));
vi.mock("@anthropic-ai/sdk", () => ({ default: class {} }));

import { aiRoutes } from "./ai.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(aiRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

const ENV = { AI_GENERATION_ENABLED: "true", AI_PROTOCOL: "openai-compatible", AI_API_BASE_URL: "https://api.example.test/v1", AI_API_KEY: "sk-secret-key", AI_MODEL: "model-x" };
const BODY = { prompt: "Write a headline", type: "headline", tone: "professional", length: "short" };
const completion = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const THREE = '{"suggestions":["One","Two","Three"]}';

let fetchMock: ReturnType<typeof vi.fn>;
const setEnv = (env: Record<string, string>) => {
  for (const k of [...Object.keys(ENV), "AI_PROVIDER", "AI_MODEL_GENERATE_TEXT"]) delete process.env[k];
  Object.assign(process.env, env);
};
const post = (body: unknown = BODY) => app.inject({ method: "POST", url: "/ai/generate-text", payload: body as object });

beforeEach(() => {
  h.workspaceId = "ws-1";
  h.role = "owner";
  h.roleCalls = [];
  h.findCalls = [];
  h.failBrand = false;
  fetchMock = vi.fn(async () => completion(THREE));
  vi.stubGlobal("fetch", fetchMock);
  setEnv(ENV);
});
afterEach(() => {
  vi.unstubAllGlobals();
  setEnv({});
});

describe("request validation", () => {
  it.each([
    ["empty prompt", { ...BODY, prompt: "   " }],
    ["missing prompt", { type: "headline", tone: "friendly", length: "short" }],
    ["301-char prompt", { ...BODY, prompt: "x".repeat(301) }],
    ["300-char prompt plus a space", { ...BODY, prompt: "x".repeat(300) + " " }],
    ["bad type", { ...BODY, type: "poem" }],
    ["bad tone", { ...BODY, tone: "angry" }],
    ["bad length", { ...BODY, length: "huge" }],
    ["client brand", { ...BODY, context: { brand: { voice: "x" } } }],
    ["top-level brand", { ...BODY, brand: { voice: "x" } }],
    ["too many slide texts", { ...BODY, context: { slide: { id: "s", texts: Array(21).fill("t") } } }],
    ["long layer text", { ...BODY, context: { selectedLayer: { id: "l", type: "text", text: "x".repeat(2001) } } }],
  ])("rejects %s with 400 INVALID_REQUEST and never calls the provider", async (_n, body) => {
    const res = await post(body);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("INVALID_REQUEST");
    expect(typeof res.json().error).toBe("string");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a 300-char prompt and no context", async () => {
    expect((await post({ ...BODY, prompt: "x".repeat(300) })).statusCode).toBe(200);
  });
});

describe("workspace authorization", () => {
  it("403 WORKSPACE_FORBIDDEN with no workspace", async () => {
    h.workspaceId = null;
    const res = await post();
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "You don't have access to this workspace.", code: "WORKSPACE_FORBIDDEN" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("403 when the person is not a member of the resolved workspace", async () => {
    h.role = null;
    const res = await post();
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("WORKSPACE_FORBIDDEN");
    expect(h.roleCalls).toEqual([["u1", "ws-1"]]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("config states", () => {
  it("is disabled by default: 503 AI_DISABLED, no provider call", async () => {
    setEnv({});
    const res = await post();
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "AI text generation is currently disabled.", code: "AI_DISABLED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("is disabled with AI_GENERATION_ENABLED=false even with credentials", async () => {
    setEnv({ ...ENV, AI_GENERATION_ENABLED: "false" });
    expect((await post()).json().code).toBe("AI_DISABLED");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([
    ["missing key", { AI_API_KEY: "" }],
    ["missing model", { AI_MODEL: "" }],
    ["missing base url", { AI_API_BASE_URL: "" }],
    ["invalid base url", { AI_API_BASE_URL: "nope" }],
    ["unsupported protocol", { AI_PROTOCOL: "anthropic-messages" }],
  ])("enabled with %s: 503 AI_NOT_CONFIGURED, no provider call", async (_n, patch) => {
    setEnv({ ...ENV, ...patch });
    const res = await post();
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "AI text generation is not configured yet.", code: "AI_NOT_CONFIGURED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([
    ["no protocol (default)", {}],
    ["legacy AI_PROTOCOL=deepseek", { AI_PROTOCOL: "deepseek" }],
    ["legacy AI_PROVIDER=deepseek", { AI_PROVIDER: "deepseek" }],
    ["arbitrary AI_PROVIDER label", { AI_PROVIDER: "whatever" }],
  ])("is ready with %s", async (_n, patch) => {
    const { AI_PROTOCOL: _p, ...rest } = ENV;
    setEnv({ ...rest, ...patch });
    expect((await post()).statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("gateway and model are configuration only", () => {
  const RUNCOMPUTER = { AI_API_BASE_URL: "https://api.runcomputer.id/v1", AI_MODEL: "qwen4-35b-a3b" };
  it("calls an arbitrary OpenAI-compatible gateway with an arbitrary model id", async () => {
    setEnv({ ...ENV, ...RUNCOMPUTER });
    expect((await post()).statusCode).toBe(200);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.runcomputer.id/v1/chat/completions");
    expect(JSON.parse(init.body).model).toBe("qwen4-35b-a3b");
  });
  it("AI_MODEL_GENERATE_TEXT overrides AI_MODEL; blank falls back; works without AI_MODEL", async () => {
    setEnv({ ...ENV, ...RUNCOMPUTER, AI_MODEL_GENERATE_TEXT: "other-model" });
    await post();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe("other-model");

    setEnv({ ...ENV, ...RUNCOMPUTER, AI_MODEL_GENERATE_TEXT: "  " });
    await post();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).model).toBe("qwen4-35b-a3b");

    setEnv({ ...ENV, AI_MODEL: "", AI_MODEL_GENERATE_TEXT: "only-override" });
    await post();
    expect(JSON.parse(fetchMock.mock.calls[2][1].body).model).toBe("only-override");
  });
});

describe("success", () => {
  it("returns exactly three suggestions with ids; calls the configured endpoint, key and model", async () => {
    const res = await post({ ...BODY, context: { designTitle: "Spring", post: { platform: "instagram" } } });
    expect(res.statusCode).toBe(200);
    const { suggestions } = res.json();
    expect(suggestions.map((s: { text: string }) => s.text)).toEqual(["One", "Two", "Three"]);
    expect(new Set(suggestions.map((s: { id: string }) => s.id)).size).toBe(3);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.example.test/v1/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer sk-secret-key");
    const sent = JSON.parse(init.body);
    expect(sent.model).toBe("model-x");
    expect(sent.messages[1].content).toContain("Spring");
    expect(res.body).not.toContain("sk-secret-key");
  });

  it("adds brand context read for the authorized workspace only", async () => {
    await post();
    expect(h.findCalls).toEqual([{ where: { id: "ws-1" }, select: { name: true } }]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).messages[1].content).toContain("Acme");

    h.workspaceId = "ws-2";
    fetchMock.mockClear();
    await post();
    const user = JSON.parse(fetchMock.mock.calls[0][1].body).messages[1].content;
    expect(user).toContain("Other Co");
    expect(user).not.toContain("Acme");
  });

  it("still generates when the brand lookup fails", async () => {
    h.failBrand = true;
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).messages[1].content).not.toContain("Brand / workspace");
  });
});

describe("provider failures", () => {
  const abort = () => Object.assign(new Error("aborted"), { name: "AbortError" });
  it.each([
    ["timeout", () => { throw abort(); }, 504, "AI_TIMEOUT"],
    ["rate limit", () => new Response("sk-secret-key", { status: 429 }), 429, "AI_RATE_LIMITED"],
    ["provider 500", () => new Response("boom sk-secret-key", { status: 500 }), 502, "AI_PROVIDER_UNAVAILABLE"],
    ["network error", () => { throw new TypeError("fetch failed sk-secret-key"); }, 502, "AI_PROVIDER_UNAVAILABLE"],
    ["invalid JSON content", () => completion("not json"), 502, "AI_INVALID_RESPONSE"],
    ["wrong count", () => completion('{"suggestions":["a","b"]}'), 502, "AI_INVALID_RESPONSE"],
    ["empty content", () => completion(""), 502, "AI_EMPTY_RESULT"],
    ["empty list", () => completion('{"suggestions":[]}'), 502, "AI_EMPTY_RESULT"],
  ])("%s -> %i %s with no secret in the body", async (_n, impl, status, code) => {
    fetchMock.mockImplementation(async () => (impl as () => Response)());
    const res = await post();
    expect(res.statusCode).toBe(status);
    expect(res.json().code).toBe(code);
    expect(res.json().suggestions).toBeUndefined();
    expect(res.body).not.toContain("sk-secret-key");
    expect(Object.keys(res.json()).sort()).toEqual(["code", "error"]);
  });
});
