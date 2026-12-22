import { describe, expect, it } from "vitest";
import { getImageConfig } from "./imageConfig.js";

const READY = {
  AI_IMAGE_GENERATION_ENABLED: "true",
  AI_IMAGE_PROVIDER: "mock",
  AI_IMAGE_API_BASE_URL: "https://img.example.test/v1",
  AI_IMAGE_API_KEY: "sk-image-secret",
  AI_IMAGE_MODEL: "img-1",
};
const CFG = { provider: "mock", baseUrl: "https://img.example.test/v1", apiKey: "sk-image-secret", model: "img-1" };
const TEXT_ENV = { AI_GENERATION_ENABLED: "true", AI_PROTOCOL: "openai-compatible", AI_API_BASE_URL: "https://t.test/v1", AI_API_KEY: "k", AI_MODEL: "m" };

describe("getImageConfig", () => {
  it("is disabled when unset, false or anything but true/1, whatever else is set", () => {
    expect(getImageConfig({})).toEqual({ status: "disabled" });
    for (const flag of ["false", "0", "yes", "", "  "]) {
      expect(getImageConfig({ ...READY, AI_IMAGE_GENERATION_ENABLED: flag })).toEqual({ status: "disabled" });
    }
  });

  it.each(["true", "1", " TRUE "])("is ready when enabled with %j", (flag) => {
    expect(getImageConfig({ ...READY, AI_IMAGE_GENERATION_ENABLED: flag })).toEqual({ status: "ready", config: CFG });
  });

  it("trims values and lowercases the provider; accepts NODE_ENV test and development", () => {
    const env = { ...READY, AI_IMAGE_PROVIDER: " MOCK ", AI_IMAGE_API_BASE_URL: " http://localhost:9/x ", AI_IMAGE_API_KEY: " k ", AI_IMAGE_MODEL: " m " };
    for (const NODE_ENV of [undefined, "test", "development"]) {
      expect(getImageConfig({ ...env, NODE_ENV })).toEqual({
        status: "ready",
        config: { provider: "mock", baseUrl: "http://localhost:9/x", apiKey: "k", model: "m" },
      });
    }
  });

  it.each([
    ["missing provider", { AI_IMAGE_PROVIDER: undefined }],
    ["blank provider", { AI_IMAGE_PROVIDER: "  " }],
    ["unknown provider", { AI_IMAGE_PROVIDER: "openai" }],
    ["object-prototype provider", { AI_IMAGE_PROVIDER: "constructor" }],
  ])("is not configured with %s", (_n, patch) => {
    const state = getImageConfig({ ...READY, ...patch });
    expect(state).toEqual({ status: "not_configured" });
    expect(JSON.stringify(state)).not.toContain("sk-image-secret");
  });

  it("mock needs only the flag and the provider: base url, key and model are not required or validated", () => {
    const only = { AI_IMAGE_GENERATION_ENABLED: "true", AI_IMAGE_PROVIDER: "mock" };
    const empty = { provider: "mock", baseUrl: "", apiKey: "", model: "" };
    expect(getImageConfig(only)).toEqual({ status: "ready", config: empty });
    expect(getImageConfig({ ...only, AI_IMAGE_API_BASE_URL: " ", AI_IMAGE_API_KEY: "", AI_IMAGE_MODEL: "  " })).toEqual({ status: "ready", config: empty });
    expect(getImageConfig({ ...only, AI_IMAGE_API_BASE_URL: "not a url", AI_IMAGE_API_KEY: "k" }).status).toBe("ready");
    expect(getImageConfig({ ...only, NODE_ENV: "production" })).toEqual({ status: "not_configured" });
    expect(getImageConfig({ AI_IMAGE_GENERATION_ENABLED: "false", AI_IMAGE_PROVIDER: "mock" })).toEqual({ status: "disabled" });
  });

  it.each(["production", " Production "])("never allows the mock provider with NODE_ENV=%j", (NODE_ENV) => {
    expect(getImageConfig({ ...READY, NODE_ENV })).toEqual({ status: "not_configured" });
  });

  it("reads the environment on every call", () => {
    const env: NodeJS.ProcessEnv = { ...READY, AI_IMAGE_GENERATION_ENABLED: "false" };
    expect(getImageConfig(env).status).toBe("disabled");
    env.AI_IMAGE_GENERATION_ENABLED = "true";
    expect(getImageConfig(env).status).toBe("ready");
  });

  it("is independent from the text AI variables", () => {
    expect(getImageConfig(TEXT_ENV)).toEqual({ status: "disabled" });
    expect(getImageConfig({ ...TEXT_ENV, AI_IMAGE_GENERATION_ENABLED: "true" })).toEqual({ status: "not_configured" });
    expect(getImageConfig({ ...READY, AI_GENERATION_ENABLED: "false" })).toEqual({ status: "ready", config: CFG });
  });

  it("is disabled under the test defaults (process.env)", () => {
    expect(getImageConfig(process.env)).toEqual({ status: "disabled" });
    expect(getImageConfig()).toEqual({ status: "disabled" });
  });
});
