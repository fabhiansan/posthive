import type { AiConfig } from "./config.js";

export type AiErrorKind = "timeout" | "rate_limited" | "unavailable" | "invalid_response" | "empty_result";

/** A provider failure with a kind the route maps to a safe message. The message never holds the key or the provider's body. */
export class AiProviderError extends Error {
  constructor(public readonly kind: AiErrorKind) {
    super(`AI provider error: ${kind}`);
    this.name = "AiProviderError";
  }
}

export interface AiTextProvider {
  /** Sends one system + user instruction and returns the model's raw text. Throws AiProviderError. */
  complete(input: { system: string; user: string }): Promise<string>;
}

export const AI_REQUEST_TIMEOUT_MS = 20_000;

/** DeepSeek chat completions; the endpoint, key and model come from config. */
export function createDeepseekProvider(config: AiConfig, opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}): AiTextProvider {
  return {
    async complete({ system, user }) {
      const doFetch = opts.fetchImpl ?? fetch;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? AI_REQUEST_TIMEOUT_MS);
      try {
        const res = await doFetch(config.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
          body: JSON.stringify({
            model: config.model,
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
          }),
          signal: ctrl.signal,
        });
        if (res.status === 429) throw new AiProviderError("rate_limited");
        if (!res.ok) throw new AiProviderError("unavailable");
        let body: unknown;
        try {
          body = await res.json();
        } catch (err) {
          if (ctrl.signal.aborted) throw new AiProviderError("timeout");
          throw new AiProviderError("invalid_response");
        }
        const content = (body as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message?.content;
        if (typeof content !== "string") throw new AiProviderError("invalid_response");
        if (!content.trim()) throw new AiProviderError("empty_result");
        return content;
      } catch (err) {
        if (err instanceof AiProviderError) throw err;
        throw new AiProviderError(ctrl.signal.aborted || (err as Error)?.name === "AbortError" ? "timeout" : "unavailable");
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
