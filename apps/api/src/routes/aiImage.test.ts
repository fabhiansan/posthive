// POST /ai/generate-image: auth, workspace gate, validation, config states, storage gate and error mapping.
// The provider is the real deterministic mock or a fake; nothing is stored and no network is used.
import http from "node:http";
import { tmpdir } from "node:os";
import Fastify, { type FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  workspaceId: "ws-1" as string | null,
  role: "owner" as string | null,
  unauthenticated: false,
  roleCalls: [] as unknown[][],
  assetCreate: vi.fn(),
}));

vi.mock("../lib/prisma.js", () => ({ prisma: { designAsset: { create: h.assetCreate } } }));
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async (_req: unknown, reply: { status: (n: number) => { send: (b: unknown) => unknown } }) => {
    if (h.unauthenticated) return reply.status(401).send({ error: "Unauthorized" });
  },
  getUser: () => ({ id: "u1" }),
  getWorkspaceId: () => {
    if (!h.workspaceId) throw new Error("no workspace");
    return h.workspaceId;
  },
  getWorkspaceRole: async (...a: unknown[]) => {
    h.roleCalls.push(a);
    return h.role;
  },
}));

import { LocalDiskStorage, type StorageAdapter } from "../lib/storage.js";
import { ImageProviderError, createImageProvider, type ImageProvider } from "../lib/ai/imageProvider.js";
import { aiImageRoutes } from "./aiImage.js";

const ENV = {
  AI_IMAGE_GENERATION_ENABLED: "true",
  AI_IMAGE_PROVIDER: "mock",
  AI_IMAGE_API_BASE_URL: "https://img.example.test/v1",
  AI_IMAGE_API_KEY: "sk-image-secret",
  AI_IMAGE_MODEL: "img-model",
};
const BODY = { prompt: "A red fox", style: "Photo", aspectRatio: "4:5" };

const localStorage = new LocalDiskStorage(tmpdir());
const upload = vi.spyOn(localStorage, "upload");
const remoteStorage = { upload: vi.fn(), getBuffer: vi.fn(), delete: vi.fn(), listFolder: vi.fn(), ownsUrl: vi.fn() } as unknown as StorageAdapter;

let generate: ReturnType<typeof vi.fn>;
let app: FastifyInstance;
let remoteApp: FastifyInstance;

const build = async (storage: StorageAdapter) => {
  const a = Fastify();
  // The real mock by default; `generate` is replaced per test to inject a fake.
  await a.register(aiImageRoutes, { storage, createProvider: () => ({ generate: (...args: unknown[]) => generate(...args) }) as ImageProvider });
  await a.ready();
  return a;
};
const setEnv = (env: Record<string, string>) => {
  for (const k of Object.keys(ENV)) delete process.env[k];
  Object.assign(process.env, env);
};
const post = (body: unknown = BODY, a = app) => a.inject({ method: "POST", url: "/ai/generate-image", payload: body as object });
const fourPngs = async () =>
  Promise.all([10, 70, 130, 190].map((r) => sharp({ create: { width: 8, height: 8, channels: 3, background: { r, g: 0, b: 0 } } }).png().toBuffer()));

beforeAll(async () => {
  app = await build(localStorage);
  remoteApp = await build(remoteStorage);
});
afterAll(async () => {
  await app.close();
  await remoteApp.close();
});
beforeEach(async () => {
  h.workspaceId = "ws-1";
  h.role = "owner";
  h.unauthenticated = false;
  h.roleCalls = [];
  h.assetCreate.mockClear();
  upload.mockClear();
  const images = await fourPngs();
  generate = vi.fn(async () => ({ images }));
  setEnv(ENV);
});
afterEach(() => setEnv({}));

describe("auth and workspace", () => {
  it("is protected by withAuth: 401 before anything else", async () => {
    h.unauthenticated = true;
    const res = await post();
    expect(res.statusCode).toBe(401);
    expect(h.roleCalls).toEqual([]);
    expect(generate).not.toHaveBeenCalled();
  });
  it("403 WORKSPACE_FORBIDDEN with no workspace", async () => {
    h.workspaceId = null;
    const res = await post();
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "You don't have access to this workspace.", code: "WORKSPACE_FORBIDDEN" });
    expect(generate).not.toHaveBeenCalled();
  });
  it("403 when the person is not a member of the resolved workspace", async () => {
    h.role = null;
    const res = await post();
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("WORKSPACE_FORBIDDEN");
    expect(h.roleCalls).toEqual([["u1", "ws-1"]]);
    expect(generate).not.toHaveBeenCalled();
  });
});

describe("request validation", () => {
  it.each([
    ["empty prompt", { ...BODY, prompt: "   " }],
    ["missing prompt", { style: "Photo", aspectRatio: "1:1" }],
    ["301-char prompt", { ...BODY, prompt: "x".repeat(301) }],
    ["bad style", { ...BODY, style: "Anime" }],
    ["bad aspect ratio", { ...BODY, aspectRatio: "3:2" }],
    ["missing style", { prompt: "x", aspectRatio: "1:1" }],
    ["extra provider", { ...BODY, provider: "openai" }],
    ["extra key", { ...BODY, apiKey: "sk-x" }],
    ["extra model", { ...BODY, model: "m" }],
    ["extra count", { ...BODY, count: 1 }],
    ["extra reference", { ...BODY, reference: "https://x.test/a.png" }],
  ])("rejects %s with 400 INVALID_REQUEST and never calls the provider", async (_n, body) => {
    const res = await post(body);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("INVALID_REQUEST");
    expect(typeof res.json().error).toBe("string");
    expect(generate).not.toHaveBeenCalled();
  });
  it("accepts a 300-char prompt", async () => {
    expect((await post({ ...BODY, prompt: "x".repeat(300) })).statusCode).toBe(200);
  });
});

describe("config states", () => {
  it("is disabled by default: 503 AI_DISABLED, no provider call", async () => {
    setEnv({});
    const res = await post();
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "AI image generation is currently disabled.", code: "AI_DISABLED" });
    expect(generate).not.toHaveBeenCalled();
  });
  it("is disabled with the flag off even with credentials", async () => {
    setEnv({ ...ENV, AI_IMAGE_GENERATION_ENABLED: "false" });
    expect((await post()).json().code).toBe("AI_DISABLED");
  });
  it("ignores the text AI variables", async () => {
    setEnv({});
    for (const [k, v] of Object.entries({ AI_GENERATION_ENABLED: "true", AI_API_BASE_URL: "https://t.test", AI_API_KEY: "k", AI_MODEL: "m" })) vi.stubEnv(k, v);
    try {
      expect((await post()).json().code).toBe("AI_DISABLED");
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each([
    ["missing provider", { AI_IMAGE_PROVIDER: "" }],
    ["unknown provider", { AI_IMAGE_PROVIDER: "openai" }],
  ])("enabled with %s: 503 AI_NOT_CONFIGURED, no provider call", async (_n, patch) => {
    setEnv({ ...ENV, ...patch });
    const res = await post();
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "AI image generation is not configured yet.", code: "AI_NOT_CONFIGURED" });
    expect(generate).not.toHaveBeenCalled();
  });
  it("mock with only the flag and the provider (no url, key or model) is ready: 200", async () => {
    setEnv({ AI_IMAGE_GENERATION_ENABLED: "true", AI_IMAGE_PROVIDER: "mock" });
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(res.json().images).toHaveLength(4);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it("mock with blank or invalid url, key and model is still ready: 200", async () => {
    setEnv({ ...ENV, AI_IMAGE_API_BASE_URL: "nope", AI_IMAGE_API_KEY: " ", AI_IMAGE_MODEL: "" });
    expect((await post()).statusCode).toBe(200);
  });
  it("mock in production is refused: 503 AI_NOT_CONFIGURED", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      const res = await post();
      expect([res.statusCode, res.json().code]).toEqual([503, "AI_NOT_CONFIGURED"]);
      expect(generate).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("storage gate", () => {
  it("501 CANVAS_STORAGE_UNSUPPORTED on non-local storage, before the provider is touched", async () => {
    const res = await post(BODY, remoteApp);
    expect(res.statusCode).toBe(501);
    expect(res.json()).toEqual({
      error: "Canvas image assets need local storage (STORAGE_PROVIDER=local). R2 and Supabase private storage is not supported yet.",
      code: "CANVAS_STORAGE_UNSUPPORTED",
    });
    expect(generate).not.toHaveBeenCalled();
    expect(remoteStorage.upload).not.toHaveBeenCalled();
  });
  it("disabled and not configured win over the storage gate", async () => {
    setEnv({});
    expect((await post(BODY, remoteApp)).json().code).toBe("AI_DISABLED");
  });
});

describe("success", () => {
  it("returns four PNG previews and stores nothing", async () => {
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const { images } = res.json();
    expect(images).toHaveLength(4);
    for (const img of images) {
      expect([img.width, img.height, img.mimeType]).toEqual([8, 8, "image/png"]);
      const bytes = Buffer.from(img.dataUrl.replace("data:image/png;base64,", ""), "base64");
      expect(bytes.length).toBe(img.bytes);
      expect((await sharp(bytes).metadata()).format).toBe("png");
    }
    expect(h.assetCreate).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    for (const secret of ["sk-image-secret", "img.example.test", "img-model", "storageRef"]) expect(res.body).not.toContain(secret);
  });

  it("gives the provider the prompt, style, ratio and a signal, and nothing else", async () => {
    await post({ ...BODY, prompt: "  A red fox  " });
    expect(generate).toHaveBeenCalledTimes(1);
    const [input, options] = generate.mock.calls[0];
    expect(input).toEqual({ prompt: "A red fox", style: "Photo", aspectRatio: "4:5" });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it("works end to end with the real deterministic mock", async () => {
    const a = Fastify();
    await a.register(aiImageRoutes, { storage: localStorage });
    const res = await post({ ...BODY, aspectRatio: "9:16" }, a);
    expect(res.statusCode).toBe(200);
    expect(res.json().images.map((i: { width: number; height: number }) => [i.width, i.height])).toEqual(Array(4).fill([450, 800]));
    expect(upload).not.toHaveBeenCalled();
    await a.close();
  });
});

describe("provider failures", () => {
  it.each([
    ["timeout", 504, "AI_TIMEOUT"],
    ["rate_limited", 429, "AI_RATE_LIMITED"],
    ["unavailable", 502, "AI_PROVIDER_UNAVAILABLE"],
    ["invalid_response", 502, "AI_INVALID_RESPONSE"],
    ["empty_result", 502, "AI_EMPTY_RESULT"],
    ["prompt_rejected", 422, "AI_PROMPT_REJECTED"],
    ["cancelled", 499, "AI_CANCELLED"],
  ] as const)("%s -> %i %s with only error and code in the body", async (k, status, code) => {
    generate.mockImplementation(async () => { throw new ImageProviderError(k); });
    const res = await post();
    expect(res.statusCode).toBe(status);
    expect(res.json().code).toBe(code);
    expect(Object.keys(res.json()).sort()).toEqual(["code", "error"]);
    expect(h.assetCreate).not.toHaveBeenCalled();
  });
  it("prompt_rejected says the prompt can't be used", async () => {
    generate.mockImplementation(async () => { throw new ImageProviderError("prompt_rejected"); });
    expect((await post()).json().error).toBe("This prompt can't be used.");
  });
  it("an unexpected error -> 500 AI_GENERATION_FAILED with no secret", async () => {
    generate.mockImplementation(async () => { throw new Error("boom sk-image-secret https://img.example.test"); });
    const res = await post();
    expect(res.statusCode).toBe(500);
    expect(res.json().code).toBe("AI_GENERATION_FAILED");
    expect(res.body).not.toContain("sk-image-secret");
    expect(res.body).not.toContain("img.example.test");
  });
  it("a bad provider output (three images) -> 502 AI_INVALID_RESPONSE", async () => {
    generate.mockImplementation(async () => ({ images: (await fourPngs()).slice(0, 3) }));
    const res = await post();
    expect([res.statusCode, res.json().code]).toEqual([502, "AI_INVALID_RESPONSE"]);
    expect(res.json().images).toBeUndefined();
  });
  it("a provider that cannot be created -> 502 AI_PROVIDER_UNAVAILABLE", async () => {
    const a = Fastify();
    await a.register(aiImageRoutes, { storage: localStorage, createProvider: () => { throw new ImageProviderError("unavailable"); } });
    const res = await post(BODY, a);
    expect([res.statusCode, res.json().code]).toEqual([502, "AI_PROVIDER_UNAVAILABLE"]);
    await a.close();
  });
});

describe("cloudflare provider (fake fetch, never the network)", () => {
  const CF_ENV = {
    AI_IMAGE_GENERATION_ENABLED: "true",
    AI_IMAGE_PROVIDER: "cloudflare",
    AI_IMAGE_API_BASE_URL: "https://api.cloudflare.com/client/v4/accounts/acct123/ai/run",
    AI_IMAGE_API_KEY: "cf-secret-token",
    AI_IMAGE_MODEL: "@cf/black-forest-labs/flux-1-schnell",
  };
  const buildCf = async (fetchImpl: typeof fetch) => {
    const a = Fastify();
    await a.register(aiImageRoutes, { storage: localStorage, createProvider: (cfg) => createImageProvider(cfg, { fetchImpl }) });
    await a.ready();
    return a;
  };
  const answer = async () => {
    const jpg = await sharp({ create: { width: 320, height: 200, channels: 3, background: { r: 20, g: 90, b: 160 } } }).jpeg().toBuffer();
    return () => new Response(JSON.stringify({ result: { image: jpg.toString("base64") }, success: true, errors: [], messages: [] }), { status: 200 });
  };

  it("returns four PNG previews at the target size; nothing is stored and nothing leaks", async () => {
    const respond = await answer();
    const fetchImpl = vi.fn(async () => respond()) as unknown as typeof fetch;
    const a = await buildCf(fetchImpl);
    setEnv(CF_ENV);
    const res = await post({ ...BODY, aspectRatio: "9:16" }, a);
    expect(res.statusCode).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    const { images } = res.json();
    expect(images.map((i: { width: number; height: number; mimeType: string }) => [i.width, i.height, i.mimeType])).toEqual(Array(4).fill([450, 800, "image/png"]));
    for (const img of images) expect((await sharp(Buffer.from(img.dataUrl.split(",")[1], "base64")).metadata()).format).toBe("png");
    expect(h.assetCreate).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    for (const secret of ["cf-secret-token", "api.cloudflare.com", "acct123", "flux-1-schnell", "storageRef"]) expect(res.body).not.toContain(secret);
    await a.close();
  });

  it("a provider failure answers with the fixed error only and no upstream text", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ errors: [{ message: "bad cf-secret-token" }] }), { status: 429 })) as unknown as typeof fetch;
    const a = await buildCf(fetchImpl);
    setEnv(CF_ENV);
    const res = await post(BODY, a);
    expect([res.statusCode, res.json().code]).toEqual([429, "AI_RATE_LIMITED"]);
    expect(Object.keys(res.json()).sort()).toEqual(["code", "error"]);
    expect(res.body).not.toContain("cf-secret-token");
    expect(h.assetCreate).not.toHaveBeenCalled();
    await a.close();
  });

  it.each([
    ["a wrong host", { AI_IMAGE_API_BASE_URL: "https://img.example.test/client/v4/accounts/a/ai/run" }],
    ["a missing key", { AI_IMAGE_API_KEY: "" }],
  ])("%s: 503 AI_NOT_CONFIGURED, no request", async (_n, patch) => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const a = await buildCf(fetchImpl);
    setEnv({ ...CF_ENV, ...patch });
    const res = await post(BODY, a);
    expect([res.statusCode, res.json().code]).toEqual([503, "AI_NOT_CONFIGURED"]);
    expect(fetchImpl).not.toHaveBeenCalled();
    await a.close();
  });

  it("is refused in production: 503 AI_NOT_CONFIGURED, no request", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const a = await buildCf(fetchImpl);
    setEnv(CF_ENV);
    vi.stubEnv("NODE_ENV", "production");
    try {
      const res = await post(BODY, a);
      expect([res.statusCode, res.json().code]).toEqual([503, "AI_NOT_CONFIGURED"]);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      await a.close();
    }
  });

  it("works in production only with AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME=true; the mock stays refused", async () => {
    const respond = await answer();
    const fetchImpl = vi.fn(async () => respond()) as unknown as typeof fetch;
    const a = await buildCf(fetchImpl);
    setEnv(CF_ENV);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME", "true");
    try {
      const res = await post(BODY, a);
      expect(res.statusCode).toBe(200);
      expect(fetchImpl).toHaveBeenCalledTimes(4);
      expect(res.body).not.toContain("cf-secret-token");
      setEnv(ENV); // provider "mock"
      expect((await post(BODY, a)).json().code).toBe("AI_NOT_CONFIGURED");
      expect(fetchImpl).toHaveBeenCalledTimes(4);
    } finally {
      vi.unstubAllEnvs();
      await a.close();
    }
  });
});

describe("client disconnect", () => {
  it("aborts the provider's signal when the client goes away", async () => {
    let signal: AbortSignal | undefined;
    let started!: () => void;
    const hasStarted = new Promise<void>((r) => (started = r));
    generate.mockImplementation((_i: unknown, o: { signal: AbortSignal }) => {
      signal = o.signal;
      started();
      return new Promise(() => {}); // never answers: only the abort ends the request
    });
    const server = await build(localStorage);
    await server.listen({ port: 0, host: "127.0.0.1" });
    const { port } = server.server.address() as { port: number };
    const body = JSON.stringify(BODY);
    const req = http.request({ host: "127.0.0.1", port, path: "/ai/generate-image", method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } });
    req.on("error", () => {});
    req.end(body);
    await hasStarted;
    expect(signal?.aborted).toBe(false);
    req.destroy();
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    await server.close();
  });
});
