import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn() }));

import { apiFetch } from "@/lib/api";
import { boundedMessages, CHAT_HISTORY_MAX, chatErrorMessage, designChatProblem, requestDesignChat, responseUsage } from "./designChat";

const usage = { used: 3, limit: 200, period: "2026-12", periodStart: "", periodEnd: "" };
const s = (patch = {}) => ({ id: "s1", slide: 1, nodeId: "t1", field: "field_headline", before: "Hello", after: "Hi", limit: 20, ...patch });
const res = (suggestions: unknown[] = [s()], message = "ok") => ({ message, suggestions, usage }) as never;
const design = { kind: "design" } as const;

describe("designChatProblem", () => {
  it("accepts a good answer, with or without suggestions", () => {
    expect(designChatProblem(res(), design)).toBeNull();
    expect(designChatProblem(res([]), design)).toBeNull();
    expect(designChatProblem(res([s({ limit: null })]), design)).toBeNull();
  });
  it.each([
    ["no message", { suggestions: [] }],
    ["no list", { message: "x" }],
    ["empty after", res([s({ after: "  " })])],
    ["after unchanged", res([s({ after: "Hello" })])],
    ["after over its limit", res([s({ after: "x".repeat(21) })])],
    ["bad limit", res([s({ limit: 0 })])],
    ["bad slide", res([s({ slide: 0 })])],
    ["duplicate id", res([s(), s()])],
    ["no node", res([s({ nodeId: "" })])],
  ])("refuses %s", (_n, r) => {
    expect(designChatProblem(r as never, design)).not.toBeNull();
  });
  it("a narrowed question only takes suggestions for that field", () => {
    expect(designChatProblem(res(), { kind: "field", slide: 1, nodeId: "t1" })).toBeNull();
    expect(designChatProblem(res(), { kind: "field", slide: 1, nodeId: "t2" })).not.toBeNull();
    expect(designChatProblem(res(), { kind: "field", slide: 2, nodeId: "t1" })).not.toBeNull();
  });
});

describe("boundedMessages", () => {
  it("keeps the newest turns and starts with a person's message", () => {
    const many = Array.from({ length: CHAT_HISTORY_MAX + 3 }, (_, i) => ({ role: i % 2 === 0 ? ("user" as const) : ("assistant" as const), content: String(i) }));
    const out = boundedMessages(many);
    expect(out.length).toBeLessThanOrEqual(CHAT_HISTORY_MAX);
    expect(out[0].role).toBe("user");
    expect(out[out.length - 1].content).toBe(String(many.length - 1));
    expect(boundedMessages([{ role: "assistant", content: "x" }])).toEqual([]);
  });
});

describe("errors, usage and the request", () => {
  it("speaks the chat's codes and falls back for the rest", () => {
    expect(chatErrorMessage({ data: { code: "VERSION_CONFLICT" } })).toMatch(/changed somewhere else/);
    expect(chatErrorMessage({ data: { code: "TARGET_STALE" } })).toMatch(/Select it again/);
    expect(chatErrorMessage({ data: { code: "AI_QUOTA_EXCEEDED" } })).toMatch(/used all its AI requests/);
  });
  it("reads only a real usage", () => {
    expect(responseUsage({ usage })).toEqual(usage);
    expect(responseUsage({ usage: { used: "x" } })).toBeNull();
    expect(responseUsage(null)).toBeNull();
  });
  it("posts to /ai/design-chat with the signal", async () => {
    vi.mocked(apiFetch).mockResolvedValue(res());
    const signal = new AbortController().signal;
    const body = { instanceId: "i", postId: "p", instanceVersion: 1, scope: design, messages: [{ role: "user" as const, content: "hi" }] };
    await requestDesignChat(body, signal);
    expect(apiFetch).toHaveBeenCalledWith("/ai/design-chat", { method: "POST", body: JSON.stringify(body), signal });
  });
});
