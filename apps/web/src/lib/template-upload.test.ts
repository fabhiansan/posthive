import { describe, expect, it } from "vitest";
import type { FigFrameSummary } from "./canvas";
import { canSave, disabledReason, figProblem, firstMismatch, frameCounter, hasEditableLayer, moveId, selectAllIds, stepsOf, targetSize } from "./template-upload";

describe("figProblem", () => {
  it("answers a retry sentence while the same import is still being saved", () => {
    expect(figProblem({ data: { code: "IMPORT_IN_PROGRESS" } }, "fallback")).toBe("This import is still being saved. Wait a few seconds and try again.");
  });
});

const f = (id: string, width: number, height: number, extra: Partial<FigFrameSummary> = {}): FigFrameSummary =>
  ({ id, name: id, kind: "FRAME", width, height, depth: 1, nodeCount: 1, textChars: 1, overCap: false, overTextCap: false, unsupportedEstimate: 0, ...extra });

describe("steps", () => {
  it("lists only the steps that apply to an entry", () => {
    expect(stepsOf("fig")).toEqual(["start", "upload", "review"]);
    expect(stepsOf("blank")).toEqual(["start", "details"]);
    expect(stepsOf("choose")).toEqual(["start"]);
  });
});

describe("frames", () => {
  const frames = [f("a", 100.4, 200), f("b", 100, 200.2), f("c", 300, 300), f("d", 300, 300), f("e", 300, 300), f("s", 100, 200, { kind: "SECTION" })];

  it("with nothing chosen there is no size and every importable frame is open", () => {
    expect(targetSize(frames, [])).toBeNull();
    for (const x of frames.slice(0, 5)) expect(disabledReason(x, frames, [])).toBeNull();
  });

  it("the first chosen frame sets the size; others are disabled with a reason naming both sizes", () => {
    expect(targetSize(frames, ["a"])).toBe("100x200");
    expect(targetSize(frames, ["c", "a"])).toBe("300x300");
    expect(disabledReason(frames[2], frames, ["a"])).toBe("Different size (300 × 300). The selected frames are 100 × 200.");
    expect(disabledReason(frames[1], frames, ["a"])).toBeNull();
    expect(disabledReason(frames[5], frames, [])).toMatch(/section/i);
    expect(disabledReason(f("x", 1, 1, { kind: "COMPONENT_SET" }), frames, [])).toMatch(/component set/i);
    expect(disabledReason(f("y", 1, 1, { overCap: true, nodeCount: 900 }), frames, [])).toMatch(/900/);
  });

  it("when carousels are off, one chosen frame blocks the others with its own reason", () => {
    expect(disabledReason(frames[1], frames, ["a"], false)).toBe("Only one frame can be imported here.");
    expect(disabledReason(frames[1], frames, [], false)).toBeNull();
  });

  it("unchoosing every frame lifts the size again", () => {
    expect(targetSize(frames, [])).toBeNull();
    expect(disabledReason(frames[2], frames, [])).toBeNull();
  });

  it("Select all with nothing chosen takes the first importable frame's size", () => {
    expect(selectAllIds(frames, [])).toEqual(["a", "b"]);
    expect(selectAllIds([f("s", 5, 5, { kind: "SECTION" }), ...frames.slice(2, 5)], [])).toEqual(["c", "d", "e"]);
    expect(selectAllIds([], [])).toEqual([]);
  });

  it("Select all with a choice stays inside its size and keeps the chosen order", () => {
    expect(selectAllIds(frames, ["c"])).toEqual(["c", "d", "e"]);
    expect(selectAllIds(frames, ["b"])).toEqual(["b", "a"]);
  });

  it("names the first chosen frame that is not slide 1's size", () => {
    expect(firstMismatch(frames, ["a", "b"])).toBeNull();
    expect(firstMismatch(frames, ["a", "c", "d"])?.id).toBe("c");
  });

  it("counts: single design, one carousel, too many", () => {
    expect(frameCounter(1, 8)).toBe("1 of 8 frames · single design");
    expect(frameCounter(5, 8)).toBe("5 of 8 frames · one carousel");
    expect(frameCounter(21, 25)).toBe("21 of 25 frames · too many for one carousel");
  });

  it("moves a slide up or down and stays put at the ends", () => {
    expect(moveId(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(moveId(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(moveId(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
  });
});

describe("canSave", () => {
  const ok = { category: "Case Study" as string | null, format: "", slides: "", linkError: null, deckSlides: null, cover: null };
  it("needs a category and a valid link", () => {
    expect(canSave(ok)).toBe(true);
    expect(canSave({ ...ok, category: null })).toBe(false);
    expect(canSave({ ...ok, linkError: "bad" })).toBe(false);
  });
  it("a typed carousel count is 2 to 20; a deck's own count is not typed", () => {
    expect(canSave({ ...ok, format: "carousel", slides: "1" })).toBe(false);
    expect(canSave({ ...ok, format: "carousel", slides: "21" })).toBe(false);
    expect(canSave({ ...ok, format: "carousel", slides: "6" })).toBe(true);
    expect(canSave({ ...ok, format: "carousel", slides: "", deckSlides: 7 })).toBe(true);
  });
  it("a cover over 10 MB or of another type blocks saving", () => {
    expect(canSave({ ...ok, cover: new File(["x"], "a.png", { type: "image/png" }) })).toBe(true);
    expect(canSave({ ...ok, cover: new File(["x"], "a.pdf", { type: "application/pdf" }) })).toBe(false);
  });
});

describe("hasEditableLayer", () => {
  const node = (permission: string) => ({ type: "text", permission });
  it("finds a text or image layer in a single design or in any slide of a deck", () => {
    expect(hasEditableLayer({ nodes: [node("protected")] })).toBe(false);
    expect(hasEditableLayer({ nodes: [node("protected"), node("text")] })).toBe(true);
    expect(hasEditableLayer({ slides: [{ nodes: [node("protected")] }, { nodes: [node("image")] }] })).toBe(true);
    expect(hasEditableLayer(null)).toBe(false);
  });
});
