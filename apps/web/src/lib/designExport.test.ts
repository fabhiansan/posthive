import { describe, expect, it } from "vitest";
import { designExportOf, formatFromMime, previewPlan, slideHash } from "./designExport";

describe("formatFromMime", () => {
  it("maps the type the upload stored to the format the draft claims", () => {
    expect(formatFromMime("image/png")).toBe("png");
    expect(formatFromMime("image/jpeg")).toBe("jpeg");
    expect(formatFromMime("image/jpg")).toBe("jpeg");
    expect(formatFromMime("application/pdf")).toBe("pdf");
    expect(formatFromMime("IMAGE/PNG; charset=binary")).toBe("png");
    expect(formatFromMime("image/webp")).toBeNull();
  });
});

describe("designExportOf", () => {
  const good = { instanceId: "i1", version: 3, format: "carousel", slides: 2, files: [{ format: "pdf", mediaUrl: "/uploads/a.pdf" }, { format: "png", mediaUrl: "/uploads/s1.png", slide: 1 }, { format: "png", mediaUrl: "/uploads/s2.png", slide: 2 }] };

  it("reads the shape the server writes", () => {
    expect(designExportOf(good)).toEqual(good);
  });

  it("reads an export from before carousels as one single image", () => {
    expect(designExportOf({ instanceId: "i1", version: 2, files: [{ format: "jpeg", mediaUrl: "/uploads/a.jpg" }] })).toMatchObject({ format: "single", slides: 1 });
  });

  it("refuses anything that is not exactly that shape, so a stale or hand-written value is never shown", () => {
    expect(designExportOf(null)).toBeNull();
    expect(designExportOf({})).toBeNull();
    expect(designExportOf({ ...good, version: 0 })).toBeNull();
    expect(designExportOf({ ...good, files: [] })).toBeNull();
    expect(designExportOf({ ...good, files: [{ format: "gif", mediaUrl: "/uploads/a.gif" }] })).toBeNull();
    expect(designExportOf({ ...good, files: [{ format: "png", mediaUrl: 4 }] })).toBeNull();
  });

  it("keeps the preview identity, content hash and compare-and-swap version", () => {
    const saved = { ...good, exportVersion: 4, files: [{ format: "png", mediaUrl: "/uploads/s1.png", slide: 1, slideId: "slide-a", hash: "0123456789abcdef" }] };
    expect(designExportOf(saved)).toEqual(saved);
    expect(designExportOf({ ...saved, exportVersion: -1 })!.exportVersion).toBeUndefined();
    expect(designExportOf({ ...saved, files: [{ ...saved.files[0], slideId: "not a valid id" }] })).toMatchObject({ files: [{ mediaUrl: "/uploads/s1.png" }] });
  });
});

describe("slideHash", () => {
  it("is stable across key order and changes with any drawn input", () => {
    expect(slideHash({ width: 1, nodes: [{ x: 1, y: 2 }] })).toBe(slideHash({ nodes: [{ y: 2, x: 1 }], width: 1 }));
    expect(slideHash({ width: 1 })).not.toBe(slideHash({ width: 2 }));
    expect(slideHash({ width: 1 })).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("previewPlan", () => {
  const h = (n: number) => n.toString(16).padStart(16, "0");
  const attached = (slides: Array<[string, string, number]>) => ({
    instanceId: "i1",
    version: 3,
    format: "carousel" as const,
    slides: slides.length,
    exportVersion: 1,
    files: slides.map(([slideId, hash, slide]) => ({ format: "png" as const, mediaUrl: `/uploads/${slideId}.png`, slide, slideId, hash })),
  });
  const slides = (...pairs: Array<[string, string]>) => pairs.map(([slideId, hash]) => ({ slideId, hash }));

  it("draws every slide on the first save", () => {
    expect(previewPlan(null, slides(["a", h(1)], ["b", h(2)])).render).toEqual([0, 1]);
  });

  it("draws every slide again after Detach Preview: no attached set is the only signal", () => {
    expect(previewPlan(null, slides(["a", h(1)], ["b", h(2)], ["c", h(3)])).render).toEqual([0, 1, 2]);
  });

  it("draws nothing when the same slides are attached with the same content", () => {
    const previous = attached([["a", h(1), 1], ["b", h(2), 2]]);
    const plan = previewPlan(previous, slides(["a", h(1)], ["b", h(2)]));
    expect(plan.render).toEqual([]);
    expect(plan.reusable.get("a")).toBe(previous.files[0]);
  });

  it("draws only the slide whose content changed", () => {
    const previous = attached([["a", h(1), 1], ["b", h(2), 2], ["c", h(3), 3]]);
    expect(previewPlan(previous, slides(["a", h(1)], ["b", h(99)], ["c", h(3)])).render).toEqual([1]);
  });

  it("draws a slide whose preview is missing, even when its hash is unchanged", () => {
    const previous = attached([["a", h(1), 1]]);
    expect(previewPlan(previous, slides(["a", h(1)], ["b", h(2)])).render).toEqual([1]);
  });

  it("draws only the changed slide and the one whose preview was removed", () => {
    const previous = attached([["a", h(1), 1], ["b", h(2), 2]]);
    expect(previewPlan(previous, slides(["a", h(9)], ["b", h(2)], ["c", h(3)])).render).toEqual([0, 2]);
  });

  it("draws nothing on a reorder: the same identities and hashes move position", () => {
    const previous = attached([["a", h(1), 1], ["b", h(2), 2]]);
    expect(previewPlan(previous, slides(["b", h(2)], ["a", h(1)])).render).toEqual([]);
  });

  it("keeps two slides cloned from the same base independent", () => {
    const previous = attached([["copy-1", h(1), 1], ["copy-2", h(2), 2]]);
    expect(previewPlan(previous, slides(["copy-1", h(1)], ["copy-2", h(7)])).render).toEqual([1]);
  });

  it("draws a new slide only", () => {
    const previous = attached([["a", h(1), 1]]);
    expect(previewPlan(previous, slides(["a", h(1)], ["new", h(2)])).render).toEqual([1]);
  });

  it("draws a legacy file with no identity again", () => {
    const previous = { ...attached([["a", h(1), 1]]), files: [{ format: "jpeg" as const, mediaUrl: "/uploads/a.jpg", slide: 1 }] };
    expect(previewPlan(previous, slides(["a", h(1)])).render).toEqual([0]);
  });
});
