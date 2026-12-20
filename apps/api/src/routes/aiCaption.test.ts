// POST /ai/caption regression: the Anthropic-backed route is independent of the AI_* generate-text settings. The SDK is mocked.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ctorArgs: [] as unknown[],
  createCalls: [] as unknown[],
  content: [{ type: "text", text: "  Better caption  " }] as unknown[],
}));

vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    constructor(opts: unknown) {
      h.ctorArgs.push(opts);
    }
    messages = {
      create: async (args: unknown) => {
        h.createCalls.push(args);
        return { content: h.content };
      },
    };
  },
}));
vi.mock("../lib/prisma.js", () => ({ prisma: {} }));
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async () => {},
  getUser: () => ({ id: "u1" }),
  getWorkspaceId: () => "ws-1",
  getWorkspaceRole: async () => "owner",
}));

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

const KEYS = ["ANTHROPIC_API_KEY", "AI_GENERATION_ENABLED", "AI_PROTOCOL", "AI_PROVIDER", "AI_API_BASE_URL", "AI_API_KEY", "AI_MODEL", "AI_MODEL_GENERATE_TEXT"];
const saved: Record<string, string | undefined> = {};
const post = (body: unknown) => app.inject({ method: "POST", url: "/ai/caption", payload: body as object });

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  h.ctorArgs = [];
  h.createCalls = [];
  h.content = [{ type: "text", text: "  Better caption  " }];
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("POST /ai/caption", () => {
  it("503 without ANTHROPIC_API_KEY, before reading the body", async () => {
    const res = await post({});
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "AI features not configured" });
    expect(h.createCalls).toEqual([]);
  });

  it("400 for blank text and for a missing or unknown action", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    for (const body of [{ action: "polish" }, { text: "   ", action: "polish" }]) {
      const res = await post(body);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: "text is required" });
    }
    for (const body of [{ text: "Hi" }, { text: "Hi", action: "nope" }]) {
      const res = await post(body);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: "invalid action" });
    }
    expect(h.createCalls).toEqual([]);
  });

  it("calls the SDK with the key, model, max_tokens and the action instruction + caption, and returns trimmed text", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    const res = await post({ text: "my caption", action: "concise" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ text: "Better caption" });
    expect(h.ctorArgs).toEqual([{ apiKey: "sk-ant-test" }]);
    expect(h.createCalls).toEqual([
      {
        model: "claude-haiku-4-5-20251001",
        max_tokens: 1024,
        messages: [
          {
            role: "user",
            content:
              "Make this social media caption shorter and more concise while keeping the core message. Do not use em dashes. Return only the revised caption with no explanation.\n\nCaption:\nmy caption",
          },
        ],
      },
    ]);
  });

  it("500 Unexpected response when the first block is not text", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    h.content = [{ type: "tool_use" }];
    const res = await post({ text: "x", action: "polish" });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "Unexpected response" });
  });

  it("works with generate-text AI disabled and no AI_* settings", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    process.env.AI_GENERATION_ENABLED = "false";
    expect((await post({ text: "x", action: "fix_grammar" })).statusCode).toBe(200);
  });
});
