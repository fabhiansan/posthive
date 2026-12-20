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

export interface AiProviderOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export const AI_REQUEST_TIMEOUT_MS = 20_000;

/** The base URL as the OpenAI-compatible chat completions endpoint (appended unless it is already there). */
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

/** Any gateway that speaks OpenAI chat completions; base URL, key and model all come from config. */
export function createOpenAiCompatibleProvider(
  config: Pick<AiConfig, "baseUrl" | "apiKey" | "model">,
  opts: AiProviderOptions = {},
): AiTextProvider {
  return {
    async complete({ system, user }) {
      const endpoint = chatCompletionsUrl(config.baseUrl);
      if (!endpoint) throw new AiProviderError("unavailable");
      const doFetch = opts.fetchImpl ?? fetch;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? AI_REQUEST_TIMEOUT_MS);
      try {
        const res = await doFetch(endpoint, {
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

/** The adapter for the config's protocol; a new protocol is one more case, features never change. */
export function createAiProvider(config: AiConfig, opts: AiProviderOptions = {}): AiTextProvider {
  switch (config.protocol) {
    case "openai-compatible":
      return createOpenAiCompatibleProvider(config, opts);
  }
}
