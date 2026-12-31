import type { AiConfig } from "./config.js";

export type AiErrorKind = "timeout" | "rate_limited" | "unavailable" | "invalid_response" | "empty_result" | "cancelled" | "truncated";

/** A provider failure with a kind the route maps to a safe message. The message never holds the key or the provider's body. */
export class AiProviderError extends Error {
  constructor(public readonly kind: AiErrorKind) {
    super(`AI provider error: ${kind}`);
    this.name = "AiProviderError";
  }
}

/** One image sent next to the instruction (Generate Design photo selection): the bytes as base64, never a URL the model would fetch. */
export interface AiImageInput {
  mimeType: "image/png" | "image/jpeg";
  data: string;
  name?: string;
}

export interface AiTextProvider {
  /**
   * Sends one system + user instruction (and optional images) and returns the model's raw text. Throws AiProviderError.
   * `signal` cancels the upstream request ("cancelled"); `timeoutMs` overrides the default timeout for this call ("timeout"); `maxTokens` caps the answer
   * (an answer the provider cut off at that cap is "truncated", never returned as partial text).
   */
  complete(input: { system: string; user: string; images?: readonly AiImageInput[]; signal?: AbortSignal; timeoutMs?: number; maxTokens?: number }): Promise<string>;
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
    async complete({ system, user, images, signal, timeoutMs, maxTokens }) {
      const endpoint = chatCompletionsUrl(config.baseUrl);
      if (!endpoint) throw new AiProviderError("unavailable");
      if (signal?.aborted) throw new AiProviderError("cancelled");
      const doFetch = opts.fetchImpl ?? fetch;
      const ctrl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, timeoutMs ?? opts.timeoutMs ?? AI_REQUEST_TIMEOUT_MS);
      const onCancel = () => ctrl.abort();
      signal?.addEventListener("abort", onCancel, { once: true });
      // The timer wins a tie; otherwise an aborted internal signal is the caller's cancel.
      const aborted = () => (timedOut ? "timeout" : "cancelled") as AiErrorKind;
      const userContent = images?.length
        ? [{ type: "text", text: user }, ...images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mimeType};base64,${i.data}` } }))]
        : user;
      try {
        const res = await doFetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
          body: JSON.stringify({
            model: config.model,
            messages: [
              { role: "system", content: system },
              { role: "user", content: userContent },
            ],
            ...(maxTokens ? { max_tokens: maxTokens } : {}),
          }),
          signal: ctrl.signal,
        });
        if (res.status === 429) throw new AiProviderError("rate_limited");
        if (!res.ok) throw new AiProviderError("unavailable");
        let body: unknown;
        try {
          body = await res.json();
        } catch (err) {
          if (ctrl.signal.aborted) throw new AiProviderError(aborted());
          throw new AiProviderError("invalid_response");
        }
        const choice = (body as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }> } | null)?.choices?.[0];
        if (choice?.finish_reason === "length" || choice?.finish_reason === "max_tokens") throw new AiProviderError("truncated");
        const content = choice?.message?.content;
        if (typeof content !== "string") throw new AiProviderError("invalid_response");
        if (!content.trim()) throw new AiProviderError("empty_result");
        return content;
      } catch (err) {
        if (err instanceof AiProviderError) throw err;
        throw new AiProviderError(ctrl.signal.aborted || (err as Error)?.name === "AbortError" ? aborted() : "unavailable");
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onCancel);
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
