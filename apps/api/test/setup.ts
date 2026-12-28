// Runs before every API test file. A test must never read the developer's .env (src/instrument.ts imports dotenv/config) or reach
// a real AI gateway or any other host through fetch. A test that needs AI sets its own env and stubs fetch (vi.stubGlobal) or passes fetchImpl.
process.env.DOTENV_CONFIG_PATH = "does-not-exist.env";
process.env.AI_GENERATION_ENABLED = "false";
// A developer's shell must not flip the default-off production rule for Cloudflare image generation in any test.
delete process.env.AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME;

globalThis.fetch = (async (input: unknown) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as { url?: string })?.url;
  throw new TypeError(`Network calls are disabled in tests: ${url}`);
}) as typeof fetch;
