import { describe, expect, it } from "vitest";
import { getImageConfig, validCloudflareConfig } from "./imageConfig.js";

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

  it("mock stays ready for any base url, key or model, whatever the provider casing", () => {
    expect(getImageConfig({ ...READY, AI_IMAGE_PROVIDER: "Mock", AI_IMAGE_API_BASE_URL: "https://api.cloudflare.com/x?y#z", AI_IMAGE_MODEL: "../x" })).toMatchObject({ status: "ready", config: { provider: "mock" } });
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

describe("getImageConfig: cloudflare (temporary, local/testing only)", () => {
  const BASE = "https://api.cloudflare.com/client/v4/accounts/acct_ID-1/ai/run";
  const CF = {
    AI_IMAGE_GENERATION_ENABLED: "true",
    AI_IMAGE_PROVIDER: "cloudflare",
    AI_IMAGE_API_BASE_URL: BASE,
    AI_IMAGE_API_KEY: "cf-secret-token",
    AI_IMAGE_MODEL: "@cf/black-forest-labs/flux-1-schnell",
  };
  const READY_CF = { status: "ready", config: { provider: "cloudflare", baseUrl: BASE, apiKey: "cf-secret-token", model: "@cf/black-forest-labs/flux-1-schnell" } };
  const notConfigured = (patch: Record<string, string | undefined>) => {
    const state = getImageConfig({ ...CF, ...patch });
    expect(state).toEqual({ status: "not_configured" });
    expect(JSON.stringify(state)).not.toContain("cf-secret-token");
  };

  it("is ready with a valid base url, key and model; trims, lowercases the provider and drops one trailing slash", () => {
    expect(getImageConfig(CF)).toEqual(READY_CF);
    expect(getImageConfig({ ...CF, AI_IMAGE_PROVIDER: " Cloudflare " })).toEqual(READY_CF);
    expect(getImageConfig({ ...CF, AI_IMAGE_API_BASE_URL: ` ${BASE}/ `, AI_IMAGE_API_KEY: " cf-secret-token ", AI_IMAGE_MODEL: " @cf/black-forest-labs/flux-1-schnell " })).toEqual(READY_CF);
    for (const NODE_ENV of [undefined, "test", "development"]) expect(getImageConfig({ ...CF, NODE_ENV })).toEqual(READY_CF);
  });

  it.each([
    "@cf/stabilityai/stable-diffusion-xl-base-1.0",
    "some_model.v2",
    "@cf/black-forest-labs/flux-1-schnell/",
    "@cf/black-forest-labs/flux-1-schnell-2",
    "@CF/black-forest-labs/flux-1-schnell",
  ])("pins the model: %j is not configured", (model) => {
    notConfigured({ AI_IMAGE_MODEL: model });
  });

  it.each(["tok en", "tok\ten", "tok\nen", "tok\u0000en", "tok\u007fen", "tok\u00a0en"])("rejects an API key with whitespace or control characters (%j)", (key) => {
    notConfigured({ AI_IMAGE_API_KEY: key });
  });

  it("is disabled without the flag, not configured without the provider", () => {
    expect(getImageConfig({ ...CF, AI_IMAGE_GENERATION_ENABLED: "false" })).toEqual({ status: "disabled" });
    notConfigured({ AI_IMAGE_PROVIDER: undefined });
  });

  it.each([
    ["missing", undefined],
    ["blank", "   "],
    ["http", BASE.replace("https", "http")],
    ["uppercase scheme", BASE.replace("https", "HTTPS")],
    ["another host", BASE.replace("api.cloudflare.com", "api.cloudflare.com.evil.test")],
    ["a subdomain", BASE.replace("api.", "x.api.")],
    ["an unrelated host", "https://img.example.test/client/v4/accounts/acct/ai/run"],
    ["credentials", BASE.replace("https://", "https://user:pw@")],
    ["a port", BASE.replace(".com", ".com:8443")],
    ["the default port spelled out", BASE.replace(".com", ".com:443")],
    ["a query", `${BASE}?x=1`],
    ["an empty query marker", `${BASE}?`],
    ["a fragment", `${BASE}#x`],
    ["an empty fragment marker", `${BASE}#`],
    ["a missing account", "https://api.cloudflare.com/client/v4/accounts//ai/run"],
    ["a missing ai/run", "https://api.cloudflare.com/client/v4/accounts/acct"],
    ["a wrong path", "https://api.cloudflare.com/client/v3/accounts/acct/ai/run"],
    ["an extra trailing segment", `${BASE}/v1`],
    ["two trailing slashes", `${BASE}//`],
    ["an extra account segment", "https://api.cloudflare.com/client/v4/accounts/a/b/ai/run"],
    ["a dot account", "https://api.cloudflare.com/client/v4/accounts/./ai/run"],
    ["a dot-dot account", "https://api.cloudflare.com/client/v4/accounts/../ai/run"],
    ["a percent-encoded account", "https://api.cloudflare.com/client/v4/accounts/a%2Fb/ai/run"],
    ["a percent-encoded dot", "https://api.cloudflare.com/client/v4/accounts/%2e%2e/ai/run"],
    ["a backslash", "https://api.cloudflare.com/client/v4/accounts/a\\b/ai/run"],
    ["whitespace inside", "https://api.cloudflare.com/client/v4/accounts/a b/ai/run"],
    ["a different api path", "https://api.cloudflare.com/client/v4/accounts/acct/ai/v1"],
  ])("is not configured with a base url that is %s", (_n, url) => {
    notConfigured({ AI_IMAGE_API_BASE_URL: url });
  });

  it.each([
    ["missing key", { AI_IMAGE_API_KEY: undefined }],
    ["blank key", { AI_IMAGE_API_KEY: "  " }],
    ["missing model", { AI_IMAGE_MODEL: undefined }],
    ["blank model", { AI_IMAGE_MODEL: "  " }],
  ])("is not configured with a %s", (_n, patch) => {
    notConfigured(patch);
  });

  it.each([
    "/@cf/black-forest-labs/flux-1-schnell",
    "@cf//flux",
    "@cf/flux/",
    "@cf/../flux",
    "../flux",
    "./flux",
    "@cf/./flux",
    "@cf/flux?x=1",
    "@cf/flux#x",
    "@cf/fl%75x",
    "@cf\\flux",
    "@cf/fl ux",
    "https://x.test/flux",
    "@cf/flux\n/x",
  ])("is not configured with the unsafe model %j", (model) => {
    notConfigured({ AI_IMAGE_MODEL: model });
  });

  it.each(["production", " Production "])("is refused with NODE_ENV=%j when the production opt-in is missing", (NODE_ENV) => {
    notConfigured({ NODE_ENV });
  });

  it("stays ready in development and test, with or without the opt-in", () => {
    for (const NODE_ENV of ["development", "test"]) {
      expect(getImageConfig({ ...CF, NODE_ENV })).toEqual(READY_CF);
      expect(getImageConfig({ ...CF, NODE_ENV, AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME: "true" })).toEqual(READY_CF);
    }
  });

  describe("production opt-in AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME", () => {
    const PROD = { NODE_ENV: "production" };
    it.each(["true", " TRUE ", "True"])("is ready in production when the opt-in is %j", (optIn) => {
      expect(getImageConfig({ ...CF, ...PROD, AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME: optIn })).toEqual(READY_CF);
      expect(getImageConfig({ ...CF, NODE_ENV: " Production ", AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME: optIn })).toEqual(READY_CF);
    });

    it.each([undefined, "false", "", "  ", "1", "yes", "on", "truee"])("is refused in production when the opt-in is %j", (optIn) => {
      notConfigured({ ...PROD, AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME: optIn });
    });

    it.each([
      ["base url", { AI_IMAGE_API_BASE_URL: "https://img.example.test/client/v4/accounts/a/ai/run" }],
      ["missing base url", { AI_IMAGE_API_BASE_URL: undefined }],
      ["model", { AI_IMAGE_MODEL: "@cf/other/model" }],
      ["blank key", { AI_IMAGE_API_KEY: "  " }],
      ["key with whitespace", { AI_IMAGE_API_KEY: "tok en" }],
    ])("still validates the %s in production with the opt-in", (_n, patch) => {
      notConfigured({ ...PROD, AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME: "true", ...patch });
    });

    it("never opens the mock in production, even with the opt-in", () => {
      const env = { ...READY, NODE_ENV: "production", AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME: "true" };
      expect(getImageConfig(env)).toEqual({ status: "not_configured" });
      expect(getImageConfig({ ...env, AI_IMAGE_PROVIDER: " MOCK ", NODE_ENV: " Production " })).toEqual({ status: "not_configured" });
    });

    it("does not enable anything by itself", () => {
      expect(getImageConfig({ ...PROD, AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME: "true" })).toEqual({ status: "disabled" });
    });
  });

  describe("validCloudflareConfig", () => {
    const cfg = { provider: "cloudflare", baseUrl: BASE, apiKey: "cf-secret-token", model: "@cf/black-forest-labs/flux-1-schnell" };
    it("normalizes a valid config and rejects anything else, including other providers", () => {
      expect(validCloudflareConfig({ ...cfg, baseUrl: ` ${BASE}/ `, apiKey: " cf-secret-token " })).toEqual(cfg);
      expect(validCloudflareConfig({ ...cfg, provider: "mock" })).toBeNull();
      expect(validCloudflareConfig({ ...cfg, baseUrl: "https://evil.test/client/v4/accounts/a/ai/run" })).toBeNull();
      expect(validCloudflareConfig({ ...cfg, model: "@cf/m" })).toBeNull();
      expect(validCloudflareConfig({ ...cfg, apiKey: " " })).toBeNull();
    });
  });
});
