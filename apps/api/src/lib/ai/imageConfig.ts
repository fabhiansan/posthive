// AI image generation config, read from the environment on every call (no module state).
// Fully separate from the text AI config: none of the AI_* text variables are read here.
// Disabled unless AI_IMAGE_GENERATION_ENABLED is exactly "true" or "1"; enabled with a missing/unsupported provider is "not_configured".
// Nothing here is ever logged or returned to a client: the key stays in this object only.

/** Providers this build can talk to. Neither is allowed in production: the mock is deterministic test output, Cloudflare is a temporary local/testing provider. */
const SUPPORTED_PROVIDERS = new Set(["mock", "cloudflare"]);

export interface ImageConfig {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export type ImageConfigState =
  | { status: "disabled" }
  | { status: "not_configured" }
  | { status: "ready"; config: ImageConfig };

// Exactly https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/run, one optional trailing slash. A single anchored pattern
// rejects any other host, scheme, credentials, port, query, fragment, extra/missing segment, dot segment or percent-encoding.
const CLOUDFLARE_BASE_URL = /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/([A-Za-z0-9_-]+)\/ai\/run\/?$/;
// The adapter's request body and response envelope are specific to this model, so no other model is accepted.
const CLOUDFLARE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
// A key with whitespace or control characters can never be a valid Authorization header value.
const UNSAFE_KEY_CHARS = /[\s\x00-\x1f\x7f]/;

function cloudflareConfig(env: NodeJS.ProcessEnv): ImageConfigState {
  const baseUrl = env.AI_IMAGE_API_BASE_URL?.trim() ?? "";
  const apiKey = env.AI_IMAGE_API_KEY?.trim() ?? "";
  const model = env.AI_IMAGE_MODEL?.trim() ?? "";
  if (!CLOUDFLARE_BASE_URL.test(baseUrl) || !apiKey || UNSAFE_KEY_CHARS.test(apiKey)) return { status: "not_configured" };
  if (model !== CLOUDFLARE_MODEL) return { status: "not_configured" };
  return { status: "ready", config: { provider: "cloudflare", baseUrl: baseUrl.replace(/\/$/, ""), apiKey, model } };
}

export function getImageConfig(env: NodeJS.ProcessEnv = process.env): ImageConfigState {
  const flag = env.AI_IMAGE_GENERATION_ENABLED?.trim().toLowerCase();
  if (flag !== "true" && flag !== "1") return { status: "disabled" };

  const provider = env.AI_IMAGE_PROVIDER?.trim().toLowerCase();
  if (!provider || !SUPPORTED_PROVIDERS.has(provider)) return { status: "not_configured" };
  if (env.NODE_ENV?.trim().toLowerCase() === "production") return { status: "not_configured" };
  if (provider === "cloudflare") return cloudflareConfig(env);

  // shortcut: the mock needs no base URL / key / model, so they are passed through unvalidated; it never uses them.
  return {
    status: "ready",
    config: {
      provider,
      baseUrl: env.AI_IMAGE_API_BASE_URL?.trim() ?? "",
      apiKey: env.AI_IMAGE_API_KEY?.trim() ?? "",
      model: env.AI_IMAGE_MODEL?.trim() ?? "",
    },
  };
}
