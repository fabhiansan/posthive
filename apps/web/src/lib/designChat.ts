import { apiFetch } from "@/lib/api";
import { errorCode, generateProblem, isAiUsage, type AiUsage } from "@/lib/generateDesign";

// Ask the Assistant (Studio, Step 9): the browser sends the conversation about ONE design and gets a reply with structured text suggestions
// (a field, its text now and the text proposed). The API re-derives each `before` from the design and drops anything it may not change; it
// never writes. The page applies a suggestion only when the person chooses Apply (or Apply all), through the editor's own undoable change.

export type ChatScope = { kind: "design" } | { kind: "field"; slide: number; nodeId: string };
export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}
export interface DesignChatRequest {
  instanceId: string;
  postId: string;
  instanceVersion: number;
  scope: ChatScope;
  messages: ChatMessage[];
}
/** One proposed change to ONE text field. `slide` is 1-based; `field` is the name the panel shows (field_headline, …). */
export interface DesignChatSuggestion {
  id: string;
  slide: number;
  nodeId: string;
  field: string;
  before: string;
  after: string;
  limit: number | null;
}
export interface DesignChatResponse {
  message: string;
  suggestions: DesignChatSuggestion[];
  usage?: AiUsage;
}

/** What one request carries at most (the conversation is cut to its newest turns) and how long one typed message may be. */
export const CHAT_HISTORY_MAX = 20;
export const CHAT_MESSAGE_MAX = 1000;
const TEXT_MAX = 5000;
const SUGGESTIONS_MAX = 20;

/** `signal` lets the page stop waiting; the server then stops what it can and does not count the request. */
export const requestDesignChat = (body: DesignChatRequest, signal?: AbortSignal) =>
  apiFetch<DesignChatResponse>("/ai/design-chat", { method: "POST", body: JSON.stringify(body), ...(signal ? { signal } : {}) });

/** The newest turns that fit one request; it always starts with a person's message (an answer cut from its question is dropped). */
export function boundedMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  const tail = messages.slice(-CHAT_HISTORY_MAX);
  const first = tail.findIndex((m) => m.role === "user");
  return first < 0 ? [] : tail.slice(first);
}

/**
 * Answers a malformed or hostile response before the page trusts it: a message, unique suggestions each with a slide, a layer, plain text
 * within its limit that really changes something and, for a narrowed question, only for that field. Null when fine.
 */
export function designChatProblem(res: DesignChatResponse, scope: ChatScope): string | null {
  const list = Array.isArray(res?.suggestions) ? res.suggestions : null;
  const ids = new Set<string>();
  const ok =
    res &&
    typeof res.message === "string" &&
    res.message.length <= TEXT_MAX &&
    list !== null &&
    list.length <= SUGGESTIONS_MAX &&
    list.every((s) => {
      const good =
        !!s &&
        typeof s.id === "string" &&
        s.id !== "" &&
        !ids.has(s.id) &&
        Number.isInteger(s.slide) &&
        s.slide >= 1 &&
        typeof s.nodeId === "string" &&
        s.nodeId !== "" &&
        typeof s.field === "string" &&
        s.field !== "" &&
        typeof s.before === "string" &&
        typeof s.after === "string" &&
        s.after.trim() !== "" &&
        s.after !== s.before &&
        s.after.length <= TEXT_MAX &&
        (s.limit === null || (typeof s.limit === "number" && Number.isFinite(s.limit) && s.limit >= 1 && s.after.length <= s.limit)) &&
        (scope.kind === "design" || (s.slide === scope.slide && s.nodeId === scope.nodeId));
      if (good) ids.add(s.id);
      return good;
    });
  return ok ? null : "The answer from the server was not what the page expected. Try again.";
}

const CHAT_WORDS: Record<string, string> = {
  TARGET_STALE: "The field you asked about changed. Select it again and try again.",
  VERSION_CONFLICT: "This design was changed somewhere else. Reload the latest version, then try again.",
  AI_DISABLED: "The assistant is turned off right now.",
  AI_NOT_CONFIGURED: "The assistant is not set up on this server yet.",
  REQUEST_CANCELLED: "The request was cancelled.",
  FORBIDDEN: "You can't ask the assistant about this design.",
};

/** What a refused or failed request says, in the chat's own words; any other code falls back to the shared sentences. */
export function chatErrorMessage(err: unknown, fallback = "The assistant could not answer. Try again."): string {
  return CHAT_WORDS[errorCode(err)] ?? generateProblem(err, fallback);
}

/** The usage of a response, or null when the server did not (or could not) say. */
export const responseUsage = (res: { usage?: unknown } | null | undefined): AiUsage | null => (isAiUsage(res?.usage) ? res.usage : null);
