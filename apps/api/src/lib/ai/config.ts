// AI text generation config, read from the environment on every call (so tests and restarts need no module state).
// Disabled unless AI_GENERATION_ENABLED is exactly "true" or "1"; enabled with a missing/invalid setting is "not_configured".
// The config names a wire PROTOCOL, a gateway and a model: no provider or model name is ever branched on.
// Nothing here is ever logged or returned to a client: the key stays in this object only.

/** Wire protocols the server can speak. A new one is added here and in `createAiProvider`. */
export const AI_PROTOCOLS = ["openai-compatible"] as const;
export type AiProtocol = (typeof AI_PROTOCOLS)[number];

/** Features that may override the model with AI_MODEL_<FEATURE>. */
export type AiFeature = "generate_text" | "caption" | "plan_quarter" | "one_post" | "generate_design" | "generate_design_vision";

export interface AiConfig {
  protocol: AiProtocol;
  /** The gateway's API base (http/https), as configured; the adapter derives its endpoint from it. */
  baseUrl: string;
  apiKey: string;
  model: string;
}

export type AiConfigState =
  | { status: "disabled" }
  | { status: "not_configured" }
  | { status: "ready"; config: AiConfig };

// "deepseek" is the legacy value of the old AI_PROVIDER switch, kept so an existing AI_PROTOCOL=deepseek keeps working.
const PROTOCOL_ALIASES = new Map<string, AiProtocol>(
  ["openai-compatible", "openai", "openai-chat-completions", "chat-completions", "deepseek"].map((a) => [a, "openai-compatible"] as const),
);

/** The env key of a feature's model override, e.g. generate_text -> AI_MODEL_GENERATE_TEXT. */
export function featureModelKey(feature: AiFeature): string {
  return `AI_MODEL_${feature.toUpperCase()}`;
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

export function getAiConfig(env: NodeJS.ProcessEnv = process.env, feature?: AiFeature): AiConfigState {
  const flag = env.AI_GENERATION_ENABLED?.trim().toLowerCase();
  if (flag !== "true" && flag !== "1") return { status: "disabled" };

  const rawProtocol = (env.AI_PROTOCOL ?? "").trim().toLowerCase();
  const protocol = rawProtocol ? PROTOCOL_ALIASES.get(rawProtocol) : "openai-compatible";
  const apiKey = env.AI_API_KEY?.trim();
  const model = (feature && env[featureModelKey(feature)]?.trim()) || env.AI_MODEL?.trim();
  const baseUrl = env.AI_API_BASE_URL?.trim();
  if (!protocol || !apiKey || !model || !baseUrl || !isHttpUrl(baseUrl)) return { status: "not_configured" };

  return { status: "ready", config: { protocol, baseUrl, apiKey, model } };
}

export type DesignVisionState =
  | { status: "unsupported" }
  | { status: "disabled" }
  | { status: "not_configured" }
  | { status: "ready"; config: AiConfig };

/**
 * The model that picks a Generate Design photo by LOOKING at it. Vision is declared by the operator (AI_VISION_INPUT_ENABLED, alias
 * AI_VISION_ENABLED, exactly "true" or "1"): no model or provider name is ever guessed at. The model is AI_MODEL_GENERATE_DESIGN_VISION,
 * else AI_MODEL_GENERATE_DESIGN, else AI_MODEL.
 */
export function getDesignVisionConfig(env: NodeJS.ProcessEnv = process.env): DesignVisionState {
  const base = getAiConfig(env, "generate_design");
  if (base.status !== "ready") return base;
  const flag = (env.AI_VISION_INPUT_ENABLED ?? env.AI_VISION_ENABLED)?.trim().toLowerCase();
  if (flag !== "true" && flag !== "1") return { status: "unsupported" };
  const model = env[featureModelKey("generate_design_vision")]?.trim() || base.config.model;
  return { status: "ready", config: { ...base.config, model } };
}