import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "@/lib/api";
import { designFieldProblem, fieldErrorMessage, FIELD_ACTIONS, isQuickAction, requestDesignField, type DesignFieldRequest, type DesignFieldResponse } from "./designField";
import { isStaleError } from "./generateDesign";

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn() }));

const body: DesignFieldRequest = { instanceId: "i1", postId: "p1", instanceVersion: 4, slide: 2, nodeId: "t1", action: "shorten_fit", fromText: "Hello" };
const res = (patch: Partial<DesignFieldResponse> = {}): DesignFieldResponse => ({ action: "shorten_fit", slide: 2, nodeId: "t1", limit: 10, results: ["Hi"], ...patch });
const err = (status: number, code: string, extra: Record<string, unknown> = {}) => Object.assign(new Error("x"), { status, data: { code, ...extra } });

beforeEach(() => vi.mocked(apiFetch).mockReset());

describe("requestDesignField", () => {
  it("posts the exact body to /ai/design-field and passes the AbortSignal only when given", async () => {
    vi.mocked(apiFetch).mockResolvedValue({});
    const c = new AbortController();
    await requestDesignField({ ...body, action: "custom", instruction: "warmer" }, c.signal);
    expect(apiFetch).toHaveBeenLastCalledWith("/ai/design-field", { method: "POST", body: JSON.stringify({ ...body, action: "custom", instruction: "warmer" }), signal: c.signal });
    await requestDesignField(body);
    expect(apiFetch).toHaveBeenLastCalledWith("/ai/design-field", { method: "POST", body: JSON.stringify(body) });
  });
});

describe("the quick actions", () => {
  it("lists the five buttons in the mockup's order; only alternatives and custom wait for a Use", () => {
    expect(FIELD_ACTIONS.map((a) => a.label)).toEqual(["Shorten to fit", "More formal", "More casual", "Translate to Bahasa", "3 alternatives"]);
    expect(FIELD_ACTIONS.map((a) => isQuickAction(a.action))).toEqual([true, true, true, true, false]);
    expect(isQuickAction("custom")).toBe(false);
  });
});

describe("designFieldProblem", () => {
  it("accepts the answer for the field that was asked, with the count the action gives", () => {
    expect(designFieldProblem(res(), body)).toBeNull();
    expect(designFieldProblem(res({ action: "alternatives", results: ["a", "b", "c"] }), { ...body, action: "alternatives" })).toBeNull();
    for (const n of [1, 2, 3]) expect(designFieldProblem(res({ action: "custom", results: ["a", "b", "c"].slice(0, n) }), { ...body, action: "custom" })).toBeNull();
    expect(designFieldProblem(res({ limit: null, results: ["x".repeat(2000)] }), body)).toBeNull();
  });

  it("refuses another field or action, a wrong number of results, empty or non-string text, and text over the limit", () => {
    expect(designFieldProblem(res({ nodeId: "t2" }), body)).not.toBeNull();
    expect(designFieldProblem(res({ slide: 1 }), body)).not.toBeNull();
    expect(designFieldProblem(res({ action: "formal" }), body)).not.toBeNull();
    expect(designFieldProblem(res({ results: ["a", "b"] }), body)).not.toBeNull();
    expect(designFieldProblem(res({ action: "alternatives", results: ["a", "b"] }), { ...body, action: "alternatives" })).not.toBeNull();
    expect(designFieldProblem(res({ action: "custom", results: [] }), { ...body, action: "custom" })).not.toBeNull();
    expect(designFieldProblem(res({ results: ["  "] }), body)).not.toBeNull();
    expect(designFieldProblem(res({ results: [5 as unknown as string] }), body)).not.toBeNull();
    expect(designFieldProblem(res({ results: ["x".repeat(11)] }), body)).not.toBeNull();
    expect(designFieldProblem(res({ results: ["x".repeat(5001)], limit: null }), body)).not.toBeNull();
    expect(designFieldProblem(res({ limit: 0 }), body)).not.toBeNull();
    expect(designFieldProblem(null as unknown as DesignFieldResponse, body)).not.toBeNull();
  });
});

describe("fieldErrorMessage", () => {
  it("says what a stale target and an empty field mean, in the field's own words", () => {
    expect(fieldErrorMessage(err(422, "TARGET_STALE"))).toContain("changed");
    expect(fieldErrorMessage(err(422, "EMPTY_FIELD"))).toContain("empty");
    expect(isStaleError(err(422, "TARGET_STALE"))).toBe(true);
  });

  it("keeps the shared sentences for the quota, a version conflict, a disabled AI and anything else", () => {
    expect(fieldErrorMessage(err(429, "AI_QUOTA_EXCEEDED"))).toContain("used all its AI requests");
    expect(fieldErrorMessage(err(409, "VERSION_CONFLICT"))).toContain("changed somewhere else");
    expect(fieldErrorMessage(err(503, "AI_DISABLED"))).toContain("turned off");
    expect(fieldErrorMessage(err(503, "AI_NOT_CONFIGURED"))).toContain("not set up");
    expect(fieldErrorMessage(err(429, ""))).toContain("too fast");
    expect(fieldErrorMessage(new Error("boom"))).toBe("boom");
    expect(fieldErrorMessage("nope")).toBe("The AI could not change this field. Try again.");
  });
});
