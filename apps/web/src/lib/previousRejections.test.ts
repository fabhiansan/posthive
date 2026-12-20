import { describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ apiFetch: vi.fn(), assetUrl: (u: string) => u }));

import { previousRejectionRecord, priorRejections, recordTimes } from "./previousRejections";
import type { ReviewPage } from "./review";

const row = (id: string, number: number, status: string, reviewedAt: string | null = null, note: string | null = null) =>
  ({ id, number, status, note, submittedAt: "2026-03-04T03:12:00.000Z", reviewedAt }) as Parameters<typeof priorRejections>[0] extends readonly (infer R)[] | undefined ? R : never;

const review = (submission: Partial<ReviewPage["submission"]>, patch: Partial<ReviewPage> = {}) => ({
  submission: { id: "s", number: 1, status: "changes_requested", submittedAt: "2026-03-04T03:12:00.000Z", submitter: { name: "Rina Anggraini" }, isResubmission: false, revision: 0, ...submission },
  content: { title: "Old", text: "Old caption" }, targets: [], comments: [], ...patch,
}) as unknown as ReviewPage;

describe("priorRejections", () => {
  it("keeps only earlier changes_requested rows, oldest first (the pending one, later ones and publish_ready are left out)", () => {
    const rows = [row("s4", 4, "changes_requested"), row("s3", 3, "pending"), row("s2", 2, "changes_requested", "2026-03-10T00:00:00Z"), row("s1", 1, "changes_requested", "2026-03-05T00:00:00Z"), row("s0", 0, "publish_ready"), row("s9", 5, "approved")];
    expect(priorRejections(rows, 3).map((r) => r.id)).toEqual(["s1", "s2"]);
    expect(priorRejections(undefined, 3)).toEqual([]);
  });
});

describe("previousRejectionRecord", () => {
  it("maps categories, note, suggestions (original from its own snapshot, only fields suggested) and slide groups", () => {
    const targets = [{ id: "a", position: 1, kind: "image" }, { id: "b", position: 2, kind: "pdf_page" }];
    const comments = [
      { id: "c2", targetId: "b", position: 2, body: "Two", categories: [], authorName: "Adm", createdAt: "2026-03-05T00:00:02Z" },
      { id: "c1", targetId: "a", position: 1, body: "One", categories: [], authorName: "Adm", createdAt: "2026-03-05T00:00:01Z" },
      { id: "c3", targetId: "a", position: 1, body: "One more", categories: [], authorName: "Adm", createdAt: "2026-03-05T00:00:03Z" },
    ];
    const r = previousRejectionRecord(
      row("s1", 1, "changes_requested", "2026-03-05T02:14:00.000Z"),
      review({ revisionCategories: ["design", "text_data"], generalNote: " Hook ", textSuggestions: { title: "New" } }, { targets, comments } as unknown as Partial<ReviewPage>),
    );
    expect(r.categories).toEqual(["text_data", "design"]);
    expect(r.note).toBe("Hook");
    expect(r.suggestions).toEqual([{ key: "title", label: "Content title", original: "Old", proposed: "New" }]);
    expect(r.slides.map((s) => [s.label, s.comments.map((c) => c.body)])).toEqual([["Slide 1", ["One", "One more"]], ["Page 2", ["Two"]]]);
    expect(r.submitter).toBe("Rina A.");
    expect(recordTimes(r)).toBe("Rejected Thu, 05 Mar 2026, 09:14 · Sent Wed, 04 Mar 2026 · 10:12");
  });

  it("a legacy note stays; a structured rejection's legacy note is never a general note; no detail uses the row's note", () => {
    expect(previousRejectionRecord(row("s", 1, "changes_requested"), review({ note: "Redo it" })).note).toBe("Redo it");
    expect(previousRejectionRecord(row("s", 1, "changes_requested"), review({ note: "[Design] x", revisionCategories: ["design"], generalNote: null })).note).toBeNull();
    const none = previousRejectionRecord(row("s", 1, "changes_requested", null, " From list "), null);
    expect([none.note, none.detailed, none.categories, none.slides]).toEqual(["From list", false, [], []]);
  });
});
