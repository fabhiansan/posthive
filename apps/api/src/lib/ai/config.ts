// AI text generation config, read from the environment on every call (so tests and restarts need no module state).
// Disabled unless AI_GENERATION_ENABLED is exactly "true" or "1"; enabled with a missing/invalid setting is "not_configured".
// Nothing here is ever logged or returned to a client: the key stays in this object only.

export interface AiConfig {
  provider: "deepseek";
  /** The full chat completions URL. */
  endpoint: string;
  apiKey: string;
  model: string;
}

export type AiConfigState =
  | { status: "disabled" }
  | { status: "not_configured" }
  | { status: "ready"; config: AiConfig };

const DEFAULT_BASE_URL = "https://api.deepseek.com";

/** The base URL as the chat completions endpoint (appended unless it is already there). */
export function chatCompletionsUrl(base: string): string | null {
  let url: URL;
  try {
    url = new URL(base.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith("/chat/completions") ? path : `${path}/chat/completions`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function getAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfigState {
  const flag = env.AI_GENERATION_ENABLED?.trim().toLowerCase();
  if (flag !== "true" && flag !== "1") return { status: "disabled" };

  const apiKey = env.AI_API_KEY?.trim();
  const model = env.AI_MODEL?.trim();
  const endpoint = chatCompletionsUrl(env.AI_API_BASE_URL?.trim() || DEFAULT_BASE_URL);
  if (env.AI_PROVIDER?.trim().toLowerCase() !== "deepseek" || !apiKey || !model || !endpoint) return { status: "not_configured" };

  return { status: "ready", config: { provider: "deepseek", endpoint, apiKey, model } };
}
