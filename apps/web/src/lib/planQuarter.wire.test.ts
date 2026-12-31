import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyRevision, conflictsFromError, confirmPlan, createDrafts, createPlan, errorCode, generatePlan, planQuarterErrorMessage, rejectRevision, settingsOf,
} from "./planQuarter";

// The real apiFetch with only the network stubbed: what actually goes over the wire (no live call).
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const stub = (...answers: Response[]) => {
  const fetchMock = vi.fn();
  for (const a of answers) fetchMock.mockResolvedValueOnce(a);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};
const sent = (fetchMock: ReturnType<typeof vi.fn>) => {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit & { headers: Record<string, string> }];
  return { url, method: init.method, body: init.body, contentType: init.headers["Content-Type"] };
};

afterEach(() => vi.unstubAllGlobals());

describe("plan-quarter requests over the real apiFetch", () => {
  it("sends no body and no JSON content type when there is nothing to send (Fastify refuses an empty JSON body)", async () => {
    const fetchMock = stub(
      answer(201, { plan: { id: "p1" } }),
      answer(200, { plan: { id: "p1" } }),
      answer(200, { plan: { id: "p1" }, revision: null }),
    );
    await createPlan();
    expect(sent(fetchMock)).toMatchObject({ url: expect.stringContaining("/plan-quarter/plans"), method: "POST", body: undefined, contentType: undefined });
    await generatePlan("p1");
    expect(sent(fetchMock)).toMatchObject({ url: expect.stringContaining("/plan-quarter/plans/p1/generate"), method: "POST", body: undefined, contentType: undefined });
    await rejectRevision("p1", "r1");
    expect(sent(fetchMock)).toMatchObject({ url: expect.stringContaining("/plan-quarter/plans/p1/revisions/r1/reject"), method: "POST", body: undefined, contentType: undefined });
  });

  it("confirms with the exact settings of the card as JSON, suggested values included", async () => {
    const draft = {
      quarter: "2027-Q1", platforms: ["linkedin"], accountsByPlatform: { linkedin: ["a1"] }, postsPerWeek: 3, frequencyScope: "per_platform" as const,
      objective: "Grow", contentLanguage: "id" as const, brandContext: { brandDescription: "B", targetAudience: "A", tone: "T", keyMessages: "K" }, suggestedFields: ["platforms", "postsPerWeek", "objective"],
    };
    const fetchMock = stub(answer(200, { plan: { id: "p1" } }));
    await confirmPlan("p1", settingsOf(draft));
    const s = sent(fetchMock);
    expect(s).toMatchObject({ method: "POST", contentType: "application/json" });
    // suggestedFields is the server's own marker: never sent back
    expect(JSON.parse(String(s.body))).toEqual({
      settings: { quarter: "2027-Q1", platforms: ["linkedin"], accountsByPlatform: { linkedin: ["a1"] }, postsPerWeek: 3, frequencyScope: "per_platform", objective: "Grow", contentLanguage: "id", brandContext: draft.brandContext },
    });
  });

  it("a 409 REVISION_CONFLICTS carries the fresh conflicts at the top level of the body", async () => {
    const conflicts = [{ key: "i1:title", itemId: "i1", itemTitle: "T", field: "title", kind: "field", currentValue: "a", proposedValue: "b", reason: "manual_edit" }];
    stub(answer(409, { error: "The plan changed since this proposal was made.", code: "REVISION_CONFLICTS", conflicts }));
    const err = await applyRevision("p1", "r1", []).catch((e) => e);
    expect(errorCode(err)).toBe("REVISION_CONFLICTS");
    expect(conflictsFromError(err)).toEqual(conflicts);
  });

  it("turns the server's refusals into safe sentences", async () => {
    stub(answer(403, { error: "Planning is not available for your role.", code: "FORBIDDEN" }), answer(409, { error: "This proposal was already applied or discarded.", code: "REVISION_ALREADY_DECIDED" }), answer(504, { error: "x", code: "AI_TIMEOUT" }));
    const forbidden = await createPlan().catch((e) => e);
    expect(planQuarterErrorMessage(forbidden)).toMatch(/only Marketing can change it/);
    const decided = await rejectRevision("p1", "r1").catch((e) => e);
    expect(errorCode(decided)).toBe("REVISION_ALREADY_DECIDED");
    expect(planQuarterErrorMessage(decided)).toBe("This proposal was already applied or discarded.");
    const timeout = await generatePlan("p1").catch((e) => e);
    expect(planQuarterErrorMessage(timeout)).toMatch(/didn't respond in time/);
  });

  it("reads the new envelope codes off the wire into actionable sentences", async () => {
    stub(
      answer(502, { error: "raw provider body sk-secret", code: "AI_RESPONSE_TRUNCATED" }),
      answer(400, { error: "too many", code: "PLAN_TOO_LARGE" }),
      answer(502, { error: "bad", code: "AI_INVALID_RESPONSE" }),
    );
    const truncated = await generatePlan("p1").catch((e) => e);
    expect(errorCode(truncated)).toBe("AI_RESPONSE_TRUNCATED");
    expect(planQuarterErrorMessage(truncated)).toMatch(/cut off because the plan was too long/);
    expect(planQuarterErrorMessage(truncated)).not.toMatch(/sk-secret/);
    const large = await confirmPlan("p1").catch((e) => e);
    expect(errorCode(large)).toBe("PLAN_TOO_LARGE");
    expect(planQuarterErrorMessage(large)).toMatch(/too many posts to generate at once/);
    const invalid = await generatePlan("p1").catch((e) => e);
    expect(planQuarterErrorMessage(invalid)).toMatch(/incomplete or unusable plan answer/);
  });

  it("sends the draft ids exactly as given (the 50-item chunking is the screen's job)", async () => {
    const fetchMock = stub(answer(200, { plan: { id: "p1" }, results: [] }));
    await createDrafts("p1", ["i1", "i2"]);
    expect(sent(fetchMock)).toMatchObject({ url: expect.stringContaining("/plan-quarter/plans/p1/drafts"), method: "POST" });
    expect(JSON.parse(String(sent(fetchMock).body))).toEqual({ itemIds: ["i1", "i2"] });
  });
});
