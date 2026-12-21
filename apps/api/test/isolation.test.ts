// Proves the defaults test/setup.ts gives every API test: no repo .env, AI off, no network through fetch.
import dotenv from "dotenv";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAiConfig } from "../src/lib/ai/config.js";
import { AiProviderError, createOpenAiCompatibleProvider } from "../src/lib/ai/provider.js";

afterEach(() => vi.unstubAllGlobals());

const ENABLED = { AI_GENERATION_ENABLED: "true", AI_PROTOCOL: "openai-compatible", AI_API_BASE_URL: "https://ai.example.test/v1", AI_API_KEY: "k", AI_MODEL: "m" } as NodeJS.ProcessEnv;

describe("test isolation defaults", () => {
  it("AI is disabled", () => {
    expect(getAiConfig(process.env, "plan_quarter").status).toBe("disabled");
  });

  it("dotenv points at a file that does not exist, so no repo .env is loaded", () => {
    expect(process.env.DOTENV_CONFIG_PATH).toBe("does-not-exist.env");
    const out = dotenv.config({ path: process.env.DOTENV_CONFIG_PATH, processEnv: {} });
    expect(out.parsed).toEqual({});
    expect((out.error as NodeJS.ErrnoException).code).toBe("ENOENT");
  });

  it("an unmocked fetch is refused", async () => {
    await expect(fetch("https://ai.example.test/v1/chat/completions")).rejects.toThrow("Network calls are disabled in tests: https://ai.example.test/v1/chat/completions");
  });

  it("an explicit stub overrides the guard, and the guard comes back after unstubAllGlobals", async () => {
    const stub = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", stub);
    expect(await (await fetch("https://stubbed.example.test")).text()).toBe("ok");
    vi.unstubAllGlobals();
    await expect(fetch("https://stubbed.example.test")).rejects.toThrow(/Network calls are disabled/);
  });

  it("an enabled AI config with no fetch stub ends as 'unavailable' without any request", async () => {
    const cfg = getAiConfig(ENABLED, "plan_quarter");
    if (cfg.status !== "ready") throw new Error("expected a ready config");
    const err = await createOpenAiCompatibleProvider(cfg.config).complete({ system: "S", user: "U" }).catch((e) => e);
    expect(err).toBeInstanceOf(AiProviderError);
    expect((err as AiProviderError).kind).toBe("unavailable");
  });
});
