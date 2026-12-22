// AI image generation config, read from the environment on every call (no module state).
// Fully separate from the text AI config: none of the AI_* text variables are read here.
// Disabled unless AI_IMAGE_GENERATION_ENABLED is exactly "true" or "1"; enabled with a missing/unsupported provider is "not_configured".
// Nothing here is ever logged or returned to a client: the key stays in this object only.

/** Providers this build can talk to. Only the deterministic mock exists in this phase; it is never allowed in production. */
const SUPPORTED_PROVIDERS = new Set(["mock"]);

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

export function getImageConfig(env: NodeJS.ProcessEnv = process.env): ImageConfigState {
  const flag = env.AI_IMAGE_GENERATION_ENABLED?.trim().toLowerCase();
  if (flag !== "true" && flag !== "1") return { status: "disabled" };

  const provider = env.AI_IMAGE_PROVIDER?.trim().toLowerCase();
  if (!provider || !SUPPORTED_PROVIDERS.has(provider)) return { status: "not_configured" };
  if (provider === "mock" && env.NODE_ENV?.trim().toLowerCase() === "production") return { status: "not_configured" };

  // shortcut: only the mock exists, so base URL / key / model are passed through unvalidated; a real provider must validate them here.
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
