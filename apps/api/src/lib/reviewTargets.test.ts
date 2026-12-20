import { describe, expect, it, vi } from "vitest";
import { buildSlideTargets, ensureReviewTargets, publicReviewTarget, reviewOriginOf, targetCreateInput, type ReviewOrigin } from "./reviewTargets.js";

const art = (patch: Record<string, unknown> = {}) => ({ platform: "instagram", format: "png", slides: 3, width: 1080, height: 1350, files: ["/uploads/s1.png", "/uploads/s2.png", "/uploads/s3.png"], ...patch });
const pdf = (pages = 3, url = "/uploads/li.pdf") => ({ platform: "linkedin", format: "pdf", slides: pages, width: 1080, height: 1350, files: [url] });
const canvas = (artifacts: unknown, extra: Record<string, unknown> = {}) => ({ content: { mediaUrls: ["/uploads/disposable-preview.png"], canvasExport: { files: [{ mediaUrl: "/uploads/live.png" }] } }, canvasInstanceId: "inst", instanceVersion: 4, artifacts, ...extra });
const plain = (content: unknown) => ({ content, canvasInstanceId: null, instanceVersion: null, artifacts: [] });
const run = (snap: Parameters<typeof buildSlideTargets>[0], origin: ReviewOrigin, canvasSlideIds?: { version: number; ids: string[] } | null) => buildSlideTargets(snap, { origin, canvasSlideIds });

describe("reviewOriginOf: only persisted signals, never media; contradictions fail closed", () => {
  const o = (s: Partial<Parameters<typeof reviewOriginOf>[0]>) => reviewOriginOf({ hasDesignRequest: false, ...s });
  const designs = [{ submissionId: "s", mediaUrl: "/uploads/canvas-designs/s/p.png" }];

  it("exactly one exclusive origin wins: a Canvas link, a DesignRequest row, the explicit direct_upload marker; none is other", () => {
    expect(o({ canvasInstanceId: "i" })).toBe("canvas");
    expect(o({ hasDesignRequest: true })).toBe("path_b");
    expect(o({ designSource: "direct_upload" })).toBe("direct_upload");
    expect(o({})).toBe("other");
    expect(o({ canvasInstanceId: null, canvasTemplateId: null, designSource: null, canvasDesigns: [], requiresApprovedSubmission: false })).toBe("other");
    expect(o({ canvasInstanceId: "  ", canvasTemplateId: "" })).toBe("other");
  });

  it("the Studio pair (instance + template), designs and the Studio gate are all still canvas", () => {
    expect(o({ canvasInstanceId: "i", canvasTemplateId: "t" })).toBe("canvas");
    expect(o({ canvasInstanceId: "i", canvasTemplateId: "t", canvasDesigns: designs, requiresApprovedSubmission: true })).toBe("canvas");
  });

  it("more than one exclusive origin is a conflict, never a silent precedence", () => {
    expect(o({ canvasInstanceId: "i", designSource: "direct_upload" })).toBe("conflict");
    expect(o({ canvasInstanceId: "i", hasDesignRequest: true })).toBe("conflict");
    expect(o({ designSource: "direct_upload", hasDesignRequest: true })).toBe("conflict");
    expect(o({ canvasInstanceId: "i", designSource: "direct_upload", hasDesignRequest: true })).toBe("conflict");
  });

  it("a Path A marker next to direct_upload or Path B is a conflict (also the ambiguous template/designs-only ones)", () => {
    const markers: Array<Parameters<typeof reviewOriginOf>[0] extends infer T ? Partial<T> : never> = [{ requiresApprovedSubmission: true }, { canvasTemplateId: "t" }, { canvasDesigns: designs }];
    for (const m of markers) {
      expect(o({ ...m, designSource: "direct_upload" }), JSON.stringify(m)).toBe("conflict");
      expect(o({ ...m, hasDesignRequest: true }), JSON.stringify(m)).toBe("conflict");
    }
  });

  it("Path A markers with no Canvas link are path_a_unlinked: never direct_upload or path_b", () => {
    for (const m of [{ requiresApprovedSubmission: true }, { canvasTemplateId: "t" }, { canvasDesigns: designs }]) expect(o(m), JSON.stringify(m)).toBe("path_a_unlinked");
  });

  it("a blank Canvas link (empty, whitespace-only, not a string) is no link: a legacy value cannot make a Canvas or conflict origin", () => {
    for (const blank of ["", "  ", "\t", 5, null, undefined]) {
      expect(o({ canvasInstanceId: blank })).toBe("other");
      expect(o({ canvasInstanceId: blank, designSource: "direct_upload" })).toBe("direct_upload");
      expect(o({ canvasInstanceId: blank, hasDesignRequest: true })).toBe("path_b");
    }
    expect(o({ canvasInstanceId: " padded " })).toBe("canvas"); // kept as is: it will not match any design (STALE_INSTANCE)
  });

  it("a blank snapshot Canvas column is absent: direct_upload targets are built, a canvas origin gets none", () => {
    const content = { mediaUrls: ["/uploads/a.png", "/uploads/v.mp4"], videoPosters: { "/uploads/v.mp4": "/uploads/p.png" } };
    for (const col of ["  ", "", null]) {
      const snap = { content, canvasInstanceId: col, instanceVersion: null, artifacts: [] };
      expect(run(snap, "direct_upload").map((t) => [t.kind, t.mediaUrl])).toEqual([["image", "/uploads/a.png"], ["video", "/uploads/v.mp4"]]);
      expect(run({ ...canvas([art()]), canvasInstanceId: col }, "canvas")).toEqual([]);
    }
  });

  it("a conflict and an unlinked Path A post get no targets, however much media they carry", () => {
    const withMedia = plain({ mediaUrls: ["/uploads/a.png"] });
    for (const origin of ["conflict", "path_a_unlinked"] as const) expect(run(withMedia, origin)).toEqual([]);
    expect(run(canvas([art()]), "conflict")).toEqual([]);
  });
});
describe("Canvas targets", () => {
  it("one canonical image pack in file order, with size, from the artifacts only (never the preview or content.mediaUrls)", () => {
    const targets = run(canvas([art()]), "canvas");
    expect(targets).toEqual([1, 2, 3].map((n) => ({ position: n, kind: "image", mediaUrl: `/uploads/s${n}.png`, posterUrl: null, width: 1080, height: 1350, sourceKey: null })));
  });

  it("does not concatenate platforms: the first image set wins, even after a PDF", () => {
    const other = art({ platform: "facebook", files: ["/uploads/f1.png", "/uploads/f2.png", "/uploads/f3.png"] });
    const targets = run(canvas([pdf(), art(), other]), "canvas");
    expect(targets.map((t) => t.mediaUrl)).toEqual(["/uploads/s1.png", "/uploads/s2.png", "/uploads/s3.png"]);
  });

  it("a single image is one target", () => {
    const targets = run(canvas([art({ slides: 1, files: ["/uploads/one.jpg"], format: "jpeg" })]), "canvas");
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ position: 1, kind: "image", mediaUrl: "/uploads/one.jpg" });
  });

  it("a LinkedIn-only PDF carousel gives numbered pdf_page targets on the PDF, no size and no invented preview", () => {
    const targets = run(canvas([pdf(4)]), "canvas");
    expect(targets.map((t) => [t.position, t.kind, t.mediaUrl, t.posterUrl, t.width, t.height])).toEqual([1, 2, 3, 4].map((n) => [n, "pdf_page", "/uploads/li.pdf", null, null, null]));
  });

  it("an image pack beats the PDF: pdf_page is only the fallback", () => {
    expect(run(canvas([pdf(3), art()]), "canvas").every((t) => t.kind === "image")).toBe(true);
  });

  it("malformed or unusable artifacts give no targets (and no video/pdf target from content)", () => {
    const bad: unknown[] = [
      null, "x", {}, { ...art(), slides: 0 }, { ...art(), files: [] }, { ...art(), width: 0 }, { ...art(), format: "gif" },
      art({ files: ["/uploads/s1.png", "/uploads/s2.png"] }), // one image short of the slides
      art({ files: ["/uploads/s1.png", "/uploads/s1.png", "/uploads/s3.png"] }), // the same file twice
      { ...pdf(), files: ["/uploads/a.pdf", "/uploads/b.pdf"] }, // a PDF is one file
    ];
    for (const a of bad) expect(run(canvas([a]), "canvas"), JSON.stringify(a)).toEqual([]);
    for (const a of [null, undefined, "x", 3, {}]) expect(run(canvas(a), "canvas")).toEqual([]);
    expect(run(canvas([]), "canvas")).toEqual([]);
  });

  it("a malformed artifact is skipped, the next valid pack is used", () => {
    expect(run(canvas([{ nope: 1 }, art()]), "canvas")).toHaveLength(3);
  });

  describe("sourceKey (internal slide id)", () => {
    const ids = ["slide-a", "slide-b", "slide-c"];
    it("is captured only from the deck of the snapshot's exact version, one per slide", () => {
      const targets = run(canvas([art()]), "canvas", { version: 4, ids });
      expect(targets.map((t) => t.sourceKey)).toEqual(ids);
      expect(run(canvas([pdf(3)]), "canvas", { version: 4, ids }).map((t) => t.sourceKey)).toEqual(ids);
    });
    it("a different version, a length mismatch, blank or repeated ids, or no ids give no sourceKey at all", () => {
      for (const c of [{ version: 5, ids }, { version: 3, ids }, { version: 4, ids: ids.slice(0, 2) }, { version: 4, ids: [...ids, "d"] }, { version: 4, ids: ["a", "", "c"] }, { version: 4, ids: ["a", "a", "c"] }, null, undefined]) {
        expect(run(canvas([art()]), "canvas", c).map((t) => t.sourceKey), JSON.stringify(c)).toEqual([null, null, null]);
      }
      expect(run(canvas([art()], { instanceVersion: null }), "canvas", { version: 4, ids }).map((t) => t.sourceKey)).toEqual([null, null, null]);
    });
  });

  it("the origin and the snapshot must agree: no Canvas link or a non-canvas origin gives nothing", () => {
    expect(run(canvas([art()], { canvasInstanceId: null }), "canvas")).toEqual([]);
    for (const origin of ["direct_upload", "path_b", "other", "conflict", "path_a_unlinked"] as const) expect(run(canvas([art()]), origin)).toEqual([]);
  });
});

describe("Direct Upload targets", () => {
  const poster = "/uploads/p1.webp";
  it("keeps the saved order of images and videos, with a video's stored still", () => {
    const content = { mediaUrls: ["/uploads/a.png", "/uploads/v1.mp4", "/uploads/b.jpg", "/uploads/v2.mp4"], videoPosters: { "/uploads/v1.mp4": poster } };
    const targets = run(plain(content), "direct_upload");
    expect(targets.map((t) => [t.position, t.kind, t.mediaUrl, t.posterUrl])).toEqual([
      [1, "image", "/uploads/a.png", null],
      [2, "video", "/uploads/v1.mp4", poster],
      [3, "image", "/uploads/b.jpg", null],
      [4, "video", "/uploads/v2.mp4", null], // no still: no invented one
    ]);
    expect(targets.every((t) => t.sourceKey === null && t.width === null && t.height === null)).toBe(true);
  });

  it("a poster that is not a picture is ignored", () => {
    const targets = run(plain({ mediaUrls: ["/uploads/v1.mp4"], videoPosters: { "/uploads/v1.mp4": "/uploads/other.mp4" } }), "direct_upload");
    expect(targets).toHaveLength(1);
    expect(targets[0].posterUrl).toBeNull();
  });

  it("the same address twice stays at two positions (never the flattened, de-duplicated list)", () => {
    const targets = run(plain({ mediaUrls: ["/uploads/a.png", "/uploads/b.png", "/uploads/a.png"] }), "direct_upload");
    expect(targets.map((t) => [t.position, t.mediaUrl])).toEqual([[1, "/uploads/a.png"], [2, "/uploads/b.png"], [3, "/uploads/a.png"]]);
  });

  it("a single image is one target; empty, text-only or broken content has none", () => {
    expect(run(plain({ mediaUrls: ["/uploads/a.png"] }), "direct_upload")).toHaveLength(1);
    for (const c of [{ mediaUrls: [] }, { text: "only text" }, {}, null, "x", [], { mediaUrls: "x" }, { mediaUrls: [3, null] }]) expect(run(plain(c), "direct_upload")).toEqual([]);
  });

  it("never converts to Canvas: the Studio's export and canvasDesigns are not read, and a snapshot with a Canvas link yields nothing", () => {
    const content = { mediaUrls: [], canvasExport: { files: [{ mediaUrl: "/uploads/x.png" }] } };
    expect(run(plain(content), "direct_upload")).toEqual([]);
    expect(run({ ...plain({ mediaUrls: ["/uploads/a.png"] }), canvasInstanceId: "inst" }, "direct_upload")).toEqual([]);
  });

  it("a private Canvas file is not a target", () => {
    expect(run(plain({ mediaUrls: ["/uploads/.canvas-private/x.png", "/canvas/assets/1/content"] }), "direct_upload")).toEqual([]);
  });
});

describe("Path B targets", () => {
  it("keeps the saved order of the images only: never a video, a pdf_page or a Canvas conversion", () => {
    const content = { mediaUrls: ["/uploads/a.png", "/uploads/v.mp4", "/uploads/b.png"], videoPosters: { "/uploads/v.mp4": "/uploads/p.webp" } };
    const targets = run(plain(content), "path_b");
    expect(targets.map((t) => [t.position, t.kind, t.mediaUrl, t.posterUrl])).toEqual([[1, "image", "/uploads/a.png", null], [2, "image", "/uploads/b.png", null]]);
  });
  it("a single image is one target; a post with only a video has none; a PDF address is not an image", () => {
    expect(run(plain({ mediaUrls: ["/uploads/a.png"] }), "path_b")).toHaveLength(1);
    expect(run(plain({ mediaUrls: ["/uploads/v.mp4"] }), "path_b")).toEqual([]);
    expect(run(plain({ mediaUrls: ["/uploads/doc.pdf"] }), "path_b").every((t) => t.kind === "image")).toBe(true);
  });
  it("is never inferred from missing metadata: the same snapshot as 'other' or 'direct_upload' keeps its video", () => {
    const content = { mediaUrls: ["/uploads/a.png", "/uploads/v.mp4"] };
    expect(run(plain(content), "other").map((t) => t.kind)).toEqual(["image", "video"]);
    expect(run(plain(content), "direct_upload").map((t) => t.kind)).toEqual(["image", "video"]);
    expect(run(plain(content), "path_b").map((t) => t.kind)).toEqual(["image"]);
  });
});

describe("generic (other) targets", () => {
  it("a single image is one target, an image/video carousel one per ordered item, nothing targetable none", () => {
    expect(run(plain({ mediaUrls: ["/uploads/a.png"] }), "other")).toHaveLength(1);
    expect(run(plain({ mediaUrls: ["/uploads/v.mp4", "/uploads/a.png"], videoPosters: { "/uploads/v.mp4": "/uploads/p.png" } }), "other").map((t) => [t.kind, t.posterUrl])).toEqual([["video", "/uploads/p.png"], ["image", null]]);
    expect(run(plain({ text: "t" }), "other")).toEqual([]);
  });
});

describe("determinism and the public shape", () => {
  it("the same snapshot always yields the same list and does not mutate its input", () => {
    const snap = canvas([art()]);
    const before = JSON.stringify(snap);
    expect(run(snap, "canvas", { version: 4, ids: ["a", "b", "c"] })).toEqual(run(snap, "canvas", { version: 4, ids: ["a", "b", "c"] }));
    expect(JSON.stringify(snap)).toBe(before);
  });

  it("publicReviewTarget carries the web descriptor plus slideId (the verified Canvas slide id): no sourceKey name, workspace, post or submission id", () => {
    const row = { id: "t1", workspaceId: "w", postJobId: "p", submissionId: "s", position: 1, sourceKey: "slide-a", kind: "image", mediaUrl: "/uploads/a.png", posterUrl: null, width: 10, height: 20, createdAt: new Date() };
    expect(publicReviewTarget(row)).toEqual({ id: "t1", position: 1, kind: "image", mediaUrl: "/uploads/a.png", posterUrl: null, width: 10, height: 20, slideId: "slide-a" });
    expect(JSON.stringify(publicReviewTarget(row))).not.toMatch(/sourceKey|workspaceId|submissionId|postJobId/);
  });

  it("publicReviewTarget: a legacy, backfilled or unverified target (null or no sourceKey) has slideId null", () => {
    const base = { id: "t1", position: 1, kind: "image", mediaUrl: "/uploads/a.png", posterUrl: null, width: null, height: null };
    expect(publicReviewTarget({ ...base, sourceKey: null }).slideId).toBeNull();
    expect(publicReviewTarget(base).slideId).toBeNull();
  });

  it("every target address is one of the snapshot's own files (so lib/mediaDelete's reference counting already protects it)", async () => {
    const { artifactUrls } = await import("./contentSubmission.js");
    const { contentMediaUrls } = await import("./mediaUrl.js");
    const content = { mediaUrls: ["/uploads/a.png", "/uploads/v.mp4"], videoPosters: { "/uploads/v.mp4": "/uploads/p.webp" } };
    const owned = new Set(contentMediaUrls(JSON.stringify(content)));
    for (const t of run(plain(content), "direct_upload")) expect(owned.has(t.mediaUrl) && (!t.posterUrl || owned.has(t.posterUrl))).toBe(true);
    const artifacts = [pdf(), art()];
    const ownedArtifacts = new Set(artifactUrls(artifacts as never));
    for (const t of run(canvas(artifacts), "canvas")) expect(ownedArtifacts.has(t.mediaUrl)).toBe(true);
  });

  it("targetCreateInput stamps the submission's own workspace and post", () => {
    const [row] = targetCreateInput(run(plain({ mediaUrls: ["/uploads/a.png"] }), "other"), { workspaceId: "w", postJobId: "p" });
    expect(row).toMatchObject({ workspaceId: "w", postJobId: "p", position: 1, kind: "image" });
  });
});

describe("ensureReviewTargets (a submission made before the feature)", () => {
  const sub = (patch: Record<string, unknown> = {}) => ({ id: "s1", workspaceId: "w", postJobId: "p", status: "pending", content: { mediaUrls: ["/uploads/a.png", "/uploads/b.png", "/uploads/a.png"] }, canvasInstanceId: null, instanceVersion: null, artifacts: [], ...patch });
  const store = (existing = 0) => {
    const reviewSlideTarget = { count: vi.fn(async () => existing), createMany: vi.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })) };
    return { tx: { reviewSlideTarget } as never, reviewSlideTarget };
  };

  it("creates the rows once from the snapshot's own ordered media, with skipDuplicates, and returns how many it wrote", async () => {
    const { tx, reviewSlideTarget } = store();
    expect(await ensureReviewTargets(tx, sub(), "other")).toBe(3);
    const arg = reviewSlideTarget.createMany.mock.calls[0][0] as unknown as { data: Record<string, unknown>[]; skipDuplicates: boolean };
    expect(arg.skipDuplicates).toBe(true);
    expect(arg.data.map((d) => [d.position, d.mediaUrl, d.submissionId, d.workspaceId, d.postJobId])).toEqual([[1, "/uploads/a.png", "s1", "w", "p"], [2, "/uploads/b.png", "s1", "w", "p"], [3, "/uploads/a.png", "s1", "w", "p"]]);
  });

  it("never rebuilds: any existing row, a decided or superseded or publish_ready submission, or nothing targetable writes nothing", async () => {
    const existing = store(1);
    expect(await ensureReviewTargets(existing.tx, sub(), "other")).toBe(0);
    expect(existing.reviewSlideTarget.createMany).not.toHaveBeenCalled();
    for (const status of ["approved", "changes_requested", "superseded", "publish_ready"]) {
      const s = store();
      expect(await ensureReviewTargets(s.tx, sub({ status }), "other")).toBe(0);
      expect(s.reviewSlideTarget.count).not.toHaveBeenCalled();
      expect(s.reviewSlideTarget.createMany).not.toHaveBeenCalled();
    }
    const empty = store();
    expect(await ensureReviewTargets(empty.tx, sub({ content: { text: "t" } }), "other")).toBe(0);
    expect(empty.reviewSlideTarget.createMany).not.toHaveBeenCalled();
  });

  it("a conflicting or unlinked Path A origin writes nothing, even for a pending submission with media", async () => {
    for (const origin of ["conflict", "path_a_unlinked"] as const) {
      const s = store();
      expect(await ensureReviewTargets(s.tx, sub(), origin)).toBe(0);
      expect(s.reviewSlideTarget.createMany).not.toHaveBeenCalled();
    }
  });

  it("uses the explicit origin: a Path B submission never gets a video, and a legacy Canvas submission gets no sourceKey", async () => {
    const b = store();
    await ensureReviewTargets(b.tx, sub({ content: { mediaUrls: ["/uploads/a.png", "/uploads/v.mp4"] } }), "path_b");
    expect((b.reviewSlideTarget.createMany.mock.calls[0][0] as unknown as { data: { kind: string }[] }).data.map((d) => d.kind)).toEqual(["image"]);
    const c = store();
    await ensureReviewTargets(c.tx, sub({ canvasInstanceId: "inst", instanceVersion: 2, artifacts: [art()] }), "canvas");
    expect((c.reviewSlideTarget.createMany.mock.calls[0][0] as unknown as { data: { sourceKey: unknown }[] }).data.map((d) => d.sourceKey)).toEqual([null, null, null]);
  });
});
