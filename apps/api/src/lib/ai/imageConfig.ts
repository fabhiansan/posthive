// AI image generation config, read from the environment on every call (no module state).
// Fully separate from the text AI config: none of the AI_* text variables are read here.
// Disabled unless AI_IMAGE_GENERATION_ENABLED is exactly "true" or "1"; enabled with a missing/unsupported provider is "not_configured".
// Nothing here is ever logged or returned to a client: the key stays in this object only.

/** Providers this build can talk to. The mock (deterministic test output) is never allowed in production. Cloudflare (a temporary local/testing provider)
 * is refused in production unless AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME is exactly "true" (local Docker only). */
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

export function isProductionNodeEnv(nodeEnv: string | undefined): boolean {
  return nodeEnv?.trim().toLowerCase() === "production";
}

/** Only the explicit string "true" opts Cloudflare in under NODE_ENV=production (local Docker runs the API image in production mode). Never "1"/"yes". */
export function allowsCloudflareInProduction(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AI_IMAGE_ALLOW_CLOUDFLARE_PRODUCTION_RUNTIME?.trim().toLowerCase() === "true";
}

/** The one Cloudflare field check, shared by the env reader and the provider factory. Returns the normalized config, or null. */
export function validCloudflareConfig(config: ImageConfig): ImageConfig | null {
  if (config.provider !== "cloudflare") return null;
  const baseUrl = config.baseUrl?.trim() ?? "";
  const apiKey = config.apiKey?.trim() ?? "";
  const model = config.model?.trim() ?? "";
  if (!CLOUDFLARE_BASE_URL.test(baseUrl) || !apiKey || UNSAFE_KEY_CHARS.test(apiKey)) return null;
  if (model !== CLOUDFLARE_MODEL) return null;
  return { provider: "cloudflare", baseUrl: baseUrl.replace(/\/$/, ""), apiKey, model };
}

function cloudflareConfig(env: NodeJS.ProcessEnv): ImageConfigState {
  const config = validCloudflareConfig({
    provider: "cloudflare",
    baseUrl: env.AI_IMAGE_API_BASE_URL ?? "",
    apiKey: env.AI_IMAGE_API_KEY ?? "",
    model: env.AI_IMAGE_MODEL ?? "",
  });
  return config ? { status: "ready", config } : { status: "not_configured" };
}

export function getImageConfig(env: NodeJS.ProcessEnv = process.env): ImageConfigState {
  const flag = env.AI_IMAGE_GENERATION_ENABLED?.trim().toLowerCase();
  if (flag !== "true" && flag !== "1") return { status: "disabled" };

  const provider = env.AI_IMAGE_PROVIDER?.trim().toLowerCase();
  if (!provider || !SUPPORTED_PROVIDERS.has(provider)) return { status: "not_configured" };
  const production = isProductionNodeEnv(env.NODE_ENV);
  if (provider === "cloudflare") return production && !allowsCloudflareInProduction(env) ? { status: "not_configured" } : cloudflareConfig(env);
  if (production) return { status: "not_configured" }; // the mock is never allowed in production, opt-in or not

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
