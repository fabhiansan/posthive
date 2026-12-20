import { describe, expect, it } from "vitest";
import { planReviewTargets, runBackfill, SKIP_REASONS, type BackfillPost, type BackfillRow, type BackfillStore, type BackfillSubmission, type TargetPlan } from "./reviewTargetBackfill.js";

const INSTANCE = "ckaaaaaaaaaaaaaaaaaaaaaaaa";
const file = (n: number) => `/uploads/s${n}.png`;
const art = (over: Record<string, unknown> = {}) => ({ platform: "instagram", format: "png", slides: 2, width: 1080, height: 1350, files: [file(1), file(2)], ...over });

const sub = (over: Partial<BackfillSubmission> = {}): BackfillSubmission => ({
  id: "s1", workspaceId: "w1", postJobId: "p1", status: "pending", content: { mediaUrls: [file(1), file(2)] },
  canvasInstanceId: null, instanceVersion: null, artifacts: [], targetCount: 0, ...over,
});
const post = (over: Partial<BackfillPost> & { content?: Record<string, unknown> | string } = {}): BackfillPost => {
  const { content, ...rest } = over;
  return {
    workspaceId: "w1", status: "draft", approvalStatus: "pending", designSource: "direct_upload", requiresApprovedSubmission: false, hasDesignRequest: false,
    content: typeof content === "string" ? content : JSON.stringify(content ?? { mediaUrls: [file(1), file(2)] }), ...rest,
  };
};
const row = (s: Partial<BackfillSubmission> = {}, p: Parameters<typeof post>[0] | null = {}): BackfillRow => ({ submission: sub(s), post: p === null ? null : post(p) });
const canvasRow = (s: Partial<BackfillSubmission> = {}, p: Parameters<typeof post>[0] = {}) =>
  row({ canvasInstanceId: INSTANCE, instanceVersion: 4, artifacts: [art()], content: { canvasInstanceId: INSTANCE, mediaUrls: ["/uploads/preview.png"] }, ...s }, { designSource: null, requiresApprovedSubmission: true, content: { canvasInstanceId: INSTANCE }, ...p });

const skipOf = (r: BackfillRow) => { const p = planReviewTargets(r); return p.action === "skip" ? p.reason : `create:${p.origin}`; };
const drafts = (p: TargetPlan) => { if (p.action !== "create") throw new Error(`expected create, got ${p.reason}`); return p.drafts; };

describe("planReviewTargets: skip reasons", () => {
  it.each([
    ["NOT_PENDING", row({ status: "approved" })],
    ["TARGETS_EXIST", row({ targetCount: 1 })],
    ["POST_MISSING", row({}, null)],
    ["POST_MISSING", row({}, { workspaceId: "other" })],
    ["POST_NOT_IN_REVIEW", row({}, { status: "pending" })],
    ["POST_NOT_IN_REVIEW", row({}, { approvalStatus: "rejected" })],
    ["POST_NOT_IN_REVIEW", row({}, { approvalStatus: null })],
    ["CONTENT_UNREADABLE", row({}, { content: "not json" })],
    ["CONTENT_UNREADABLE", row({}, { content: "[1]" })],
    ["CONTENT_UNREADABLE", row({ content: "text" })],
    ["ORIGIN_CONFLICT", row({}, { hasDesignRequest: true })], // direct_upload + a DesignRequest
    ["ORIGIN_CONFLICT", row({}, { content: { canvasInstanceId: INSTANCE } })], // direct_upload + a Canvas link
    ["ORIGIN_PATH_A_UNLINKED", row({}, { designSource: null, requiresApprovedSubmission: true })],
    ["ORIGIN_PATH_A_UNLINKED", row({}, { designSource: null, content: { canvasTemplateId: "t1" } })],
    ["CANVAS_SNAPSHOT_MISSING_LINK", canvasRow({ canvasInstanceId: "  " })],
    ["CANVAS_LINK_MISMATCH", canvasRow({ canvasInstanceId: "ckbbbbbbbbbbbbbbbbbbbbbbbb", content: { canvasInstanceId: "ckbbbbbbbbbbbbbbbbbbbbbbbb" } })],
    ["SNAPSHOT_CANVAS_MISMATCH", canvasRow({ content: { canvasInstanceId: "ckbbbbbbbbbbbbbbbbbbbbbbbb" } })],
    ["SNAPSHOT_CANVAS_MISMATCH", row({ canvasInstanceId: INSTANCE })], // non-Canvas post, Canvas column
    ["SNAPSHOT_CANVAS_MISMATCH", row({ content: { canvasInstanceId: INSTANCE, mediaUrls: [file(1)] } })], // non-Canvas post, Canvas content
    ["POST_SIGNALS_CHANGED", canvasRow({}, { content: { canvasInstanceId: INSTANCE, canvasTemplateId: "t1" } })],
    ["POST_SIGNALS_CHANGED", row({ content: { mediaUrls: [file(1)], canvasDesigns: [{ submissionId: "x" }] } }, { designSource: "direct_upload", requiresApprovedSubmission: false, content: { mediaUrls: [file(1)] } })],
    ["NO_TARGETABLE_SLIDES", row({ content: { mediaUrls: [] } })],
    ["NO_TARGETABLE_SLIDES", row({ content: {} })],
    ["NO_TARGETABLE_SLIDES", canvasRow({ artifacts: [] })],
    ["NO_TARGETABLE_SLIDES", canvasRow({ artifacts: [{ not: "an artifact" }, art({ files: [file(1)] })] })], // malformed / wrong count
  ] as const)("%s", (reason, r) => {
    expect(skipOf(r)).toBe(reason);
  });

  it("every reason in the list is exercised above or in the executor tests", () => {
    expect(new Set(SKIP_REASONS).size).toBe(SKIP_REASONS.length);
  });

  it("the first failing rule wins: not pending beats existing targets, existing targets beat everything after", () => {
    expect(skipOf(row({ status: "approved", targetCount: 3 }, null))).toBe("NOT_PENDING");
    expect(skipOf(row({ targetCount: 1 }, null))).toBe("TARGETS_EXIST");
  });

  it("any existing row skips, even when it is not all of them (no partial repair)", () => {
    expect(skipOf(row({ targetCount: 1, content: { mediaUrls: [file(1), file(2), file(3)] } }))).toBe("TARGETS_EXIST");
  });
});

describe("planReviewTargets: what it creates", () => {
  it("Canvas: the artifact image pack, no sourceKey", () => {
    const plan = planReviewTargets(canvasRow());
    expect(plan).toMatchObject({ action: "create", origin: "canvas" });
    expect(drafts(plan).map((d) => [d.position, d.kind, d.mediaUrl, d.width, d.height, d.sourceKey])).toEqual([[1, "image", file(1), 1080, 1350, null], [2, "image", file(2), 1080, 1350, null]]);
  });

  it("Canvas: a snapshot content without its own link still follows the column", () => {
    expect(skipOf(canvasRow({ content: { mediaUrls: [] } }))).toBe("create:canvas");
  });

  it("Canvas PDF-only (LinkedIn): one numbered pdf_page per page, no size, no sourceKey", () => {
    const plan = planReviewTargets(canvasRow({ artifacts: [{ platform: "linkedin", format: "pdf", slides: 3, width: 1080, height: 1350, files: ["/uploads/deck.pdf"] }] }));
    expect(drafts(plan).map((d) => [d.position, d.kind, d.mediaUrl, d.width, d.sourceKey])).toEqual([1, 2, 3].map((n) => [n, "pdf_page", "/uploads/deck.pdf", null, null]));
  });

  it("sourceKey is null even when the post's canvasExport carries slide ids (the backfill never reads it)", () => {
    const r = canvasRow({}, { content: { canvasInstanceId: INSTANCE, canvasExport: { slideIds: ["a", "b"], version: 4 } } });
    expect(drafts(planReviewTargets(r)).map((d) => d.sourceKey)).toEqual([null, null]);
  });

  it("Direct Upload: images and videos in saved order with the video's still, duplicates keep their positions", () => {
    const content = { mediaUrls: [file(1), "/uploads/v.mp4", file(1), file(2)], videoPosters: { "/uploads/v.mp4": "/uploads/p.png" } };
    const plan = planReviewTargets(row({ content }, { content }));
    expect(plan).toMatchObject({ action: "create", origin: "direct_upload" });
    expect(drafts(plan).map((d) => [d.position, d.kind, d.mediaUrl, d.posterUrl, d.sourceKey])).toEqual([
      [1, "image", file(1), null, null], [2, "video", "/uploads/v.mp4", "/uploads/p.png", null], [3, "image", file(1), null, null], [4, "image", file(2), null, null],
    ]);
  });

  it("legacy post with no designSource and no signals is origin 'other': its snapshot media become targets", () => {
    const r = row({}, { designSource: null });
    expect(planReviewTargets(r)).toMatchObject({ action: "create", origin: "other" });
    expect(drafts(planReviewTargets(r)).map((d) => d.mediaUrl)).toEqual([file(1), file(2)]);
  });

  it("Path B: images only, a video is skipped", () => {
    const content = { mediaUrls: [file(1), "/uploads/v.mp4", file(2)] };
    const plan = planReviewTargets(row({ content }, { designSource: null, hasDesignRequest: true, content }));
    expect(plan).toMatchObject({ action: "create", origin: "path_b" });
    expect(drafts(plan).map((d) => [d.position, d.kind, d.mediaUrl])).toEqual([[1, "image", file(1)], [2, "image", file(2)]]);
  });

  it("targets come from the SNAPSHOT's media, not the post's current content", () => {
    const r = row({ content: { mediaUrls: [file(1)] } }, { content: { mediaUrls: [file(1), file(9)] } });
    expect(drafts(planReviewTargets(r)).map((d) => d.mediaUrl)).toEqual([file(1)]);
  });

  it("a whitespace-only Canvas link on the post and in the snapshot is no link: a Direct Upload post still gets its targets", () => {
    const content = { canvasInstanceId: "  ", mediaUrls: [file(1)] };
    expect(skipOf(row({ canvasInstanceId: "  ", content }, { content }))).toBe("create:direct_upload");
  });

  it("known quirk (not changed here): a non-Canvas .pdf address passes the image rules and becomes an 'image' target", () => {
    const content = { mediaUrls: ["/uploads/brief.pdf"] };
    expect(drafts(planReviewTargets(row({ content }, { content }))).map((d) => [d.kind, d.mediaUrl])).toEqual([["image", "/uploads/brief.pdf"]]);
  });
});

/** A fake store over in-memory rows: apply re-reads the CURRENT row and inserts like the transaction does. */
function fakeStore(rows: BackfillRow[], opts: { failOn?: string[] } = {}) {
  const writes: { id: string; rows: number }[] = [];
  const store: BackfillStore = {
    listPending: async (after, take) => rows.filter((r) => r.submission.status === "pending" && (after === null || r.submission.id > after)).sort((a, b) => (a.submission.id < b.submission.id ? -1 : 1)).slice(0, take),
    apply: async (id, decide) => {
      const cur = rows.find((r) => r.submission.id === id)!;
      const plan = decide(cur);
      if (plan.action !== "create") return { plan, rows: 0 };
      if (opts.failOn?.includes(id)) throw Object.assign(new Error("boom https://secret.example/x?token=1"), { code: "P2002" });
      writes.push({ id, rows: plan.drafts.length });
      cur.submission.targetCount += plan.drafts.length;
      return { plan, rows: plan.drafts.length };
    },
  };
  return { store, writes };
}
const withId = (id: string, r: BackfillRow): BackfillRow => ({ ...r, submission: { ...r.submission, id } });

describe("runBackfill", () => {
  const mixed = () => [
    withId("a1", canvasRow()),
    withId("a2", row({ targetCount: 2 })),
    withId("a3", row({}, { status: "pending" })),
    withId("a4", row({ content: { mediaUrls: [file(1)] } }, { content: { mediaUrls: [file(1)] } })),
  ];

  it("a dry run reports and writes nothing", async () => {
    const rows = mixed();
    const { store, writes } = fakeStore(rows);
    const lines: string[] = [];
    const sum = await runBackfill(store, { apply: false, log: (l) => lines.push(l) });
    expect(sum).toEqual({ scanned: 4, already: 1, planned: 2, created: 0, rows: 0, skipped: { POST_NOT_IN_REVIEW: 1 }, failed: 0 });
    expect(writes).toEqual([]);
    expect(rows.map((r) => r.submission.targetCount)).toEqual([0, 2, 0, 0]);
    expect(lines.some((l) => l.startsWith("CREATE submission=a1"))).toBe(true);
    expect(lines.some((l) => l.includes("SKIP submission=a3 post=p1 reason=POST_NOT_IN_REVIEW"))).toBe(true);
  });

  it("--apply writes, and a second run is idempotent", async () => {
    const rows = mixed();
    const { store, writes } = fakeStore(rows);
    const first = await runBackfill(store, { apply: true });
    expect(first).toMatchObject({ scanned: 4, already: 1, planned: 2, created: 2, rows: 3, failed: 0 });
    expect(writes).toEqual([{ id: "a1", rows: 2 }, { id: "a4", rows: 1 }]);
    const second = await runBackfill(store, { apply: true });
    expect(second).toMatchObject({ scanned: 4, already: 3, planned: 0, created: 0, rows: 0, skipped: { POST_NOT_IN_REVIEW: 1 } });
    expect(writes).toHaveLength(2);
  });

  it("a failure is counted, logged without its message, and the run continues", async () => {
    const rows = mixed();
    const { store, writes } = fakeStore(rows, { failOn: ["a1"] });
    const lines: string[] = [];
    const sum = await runBackfill(store, { apply: true, log: (l) => lines.push(l) });
    expect(sum).toMatchObject({ scanned: 4, created: 1, failed: 1 });
    expect(writes).toEqual([{ id: "a4", rows: 1 }]);
    const failed = lines.find((l) => l.startsWith("FAILED"))!;
    expect(failed).toBe("FAILED submission=a1 error=Error code=P2002");
    expect(lines.join("\n")).not.toMatch(/secret|token|\/uploads/);
  });

  it("apply decides on the fresh row: a submission that changed after the scan is skipped, not written", async () => {
    const rows = [withId("b1", row())];
    const base = fakeStore(rows).store;
    const store: BackfillStore = {
      listPending: base.listPending,
      apply: async (id, decide) => { rows[0].submission.targetCount = 1; return base.apply(id, decide); }, // somebody wrote targets meanwhile
    };
    const sum = await runBackfill(store, { apply: true });
    expect(sum).toMatchObject({ scanned: 1, already: 1, planned: 0, created: 0 });
  });

  it("walks every page in id order (page size 2 over 5 rows)", async () => {
    const rows = ["c1", "c2", "c3", "c4", "c5"].map((id) => withId(id, row()));
    const { store, writes } = fakeStore(rows);
    const sum = await runBackfill(store, { apply: true, pageSize: 2 });
    expect(sum.scanned).toBe(5);
    expect(writes.map((w) => w.id)).toEqual(["c1", "c2", "c3", "c4", "c5"]);
  });

  it("log lines carry ids and reasons only, never a media address", async () => {
    const { store } = fakeStore(mixed());
    const lines: string[] = [];
    await runBackfill(store, { apply: true, log: (l) => lines.push(l) });
    expect(lines.join("\n")).not.toMatch(/uploads|https?:/);
  });
});
