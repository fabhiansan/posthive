import { describe, expect, it } from "vitest";
import { COPYWRITING_FIELD_MAX, COPYWRITING_MAX_SLIDES, EMPTY_COPYWRITING, activeCopySlides, readCopywriting, readCopywritingFromContent, sameCopywriting, withAddedSlide, withCopyField } from "./copywriting";

const slide = (headline = "", body = "", description = "") => ({ headline, body, description });

describe("readCopywriting: what the post stores", () => {
  it("absent is one empty slide and is not damaged", () => {
    expect(readCopywriting(undefined)).toEqual({ copywriting: EMPTY_COPYWRITING, damaged: false });
    expect(readCopywritingFromContent({})).toEqual(EMPTY_COPYWRITING);
  });

  it("a valid value is read exactly: nothing is trimmed", () => {
    const raw = { version: 1, slides: [slide("  Head  ", "line\n\nbreak ", "")] };
    expect(readCopywriting(raw)).toEqual({ copywriting: raw, damaged: false });
  });

  it("damaged values read as one empty slide and say so", () => {
    for (const bad of ["x", { version: 2, slides: [slide()] }, { version: 1, slides: [] }, { version: 1, slides: [{ headline: 1, body: "", description: "" }] }, { version: 1, slides: [slide("x".repeat(COPYWRITING_FIELD_MAX + 1))] }, { version: 1, slides: Array.from({ length: COPYWRITING_MAX_SLIDES + 1 }, () => slide()) }]) {
      expect(readCopywriting(bad)).toEqual({ copywriting: EMPTY_COPYWRITING, damaged: true });
    }
  });
});

describe("copywriting edits", () => {
  it("changes one field of one slide and nothing else", () => {
    const a = { version: 1 as const, slides: [slide("a"), slide("b")] };
    const b = withCopyField(a, 1, "body", "new");
    expect(b.slides[0]).toBe(a.slides[0]);
    expect(b.slides[1]).toEqual(slide("b", "new"));
    expect(sameCopywriting(a, b)).toBe(false);
    expect(sameCopywriting(a, { version: 1, slides: [slide("a"), slide("b")] })).toBe(true);
  });

  it("adds an empty slide up to 20, then stops", () => {
    let c = EMPTY_COPYWRITING;
    for (let i = 0; i < 30; i++) c = withAddedSlide(c);
    expect(c.slides).toHaveLength(COPYWRITING_MAX_SLIDES);
    expect(c.slides[19]).toEqual(slide());
    expect(EMPTY_COPYWRITING.slides).toHaveLength(1); // the shared empty value is never mutated
  });

  it("a single image uses the first slide, a carousel all of them", () => {
    const c = { version: 1 as const, slides: [slide("a"), slide("b")] };
    expect(activeCopySlides("single", c)).toEqual([slide("a")]);
    expect(activeCopySlides("carousel", c)).toHaveLength(2);
  });
});
