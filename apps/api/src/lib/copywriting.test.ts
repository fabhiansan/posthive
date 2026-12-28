import { describe, expect, it } from "vitest";
import {
  COPYWRITING_FIELD_MAX,
  COPYWRITING_MAX_SLIDES,
  activeCopySlides,
  copywritingVersion,
  emptyCopywriting,
  isStorableText,
  normalizeCopywriting,
  parseStoredCopywriting,
  postCopywritingSchema,
  readPostFormat,
} from "./copywriting.js";
import { createJobBody } from "./createPostJob.js";

describe("post format helpers", () => {
  it("readPostFormat accepts only the two exact values and never defaults", () => {
    expect([readPostFormat("single"), readPostFormat("carousel")]).toEqual(["single", "carousel"]);
    for (const bad of [undefined, null, "", "Single", "reel", 1, {}]) expect(readPostFormat(bad)).toBeNull();
  });
  it("activeCopySlides: a single post uses only slide 1, a carousel all; the input is not changed", () => {
    const slides = [slide(), slide({ headline: "2" }), slide({ headline: "3" })];
    expect(activeCopySlides("single", slides)).toEqual([slides[0]]);
    expect(activeCopySlides("carousel", slides)).toEqual(slides);
    expect(slides).toHaveLength(3);
  });
  it("isStorableText refuses NUL and lone surrogates, keeps emoji and empty text", () => {
    expect([isStorableText("a\u0000"), isStorableText("\uD800"), isStorableText("\uDC00x"), isStorableText("")]).toEqual([false, false, false, true]);
    expect(isStorableText("ok 👋")).toBe(true);
  });
});

const slide = (over: Record<string, string> = {}) => ({ headline: "H", body: "B", description: "D", ...over });
const ok = (slides: unknown[]) => postCopywritingSchema.safeParse({ version: 1, slides }).success;

describe("postCopywritingSchema", () => {
  it("accepts 1..20 slides, empty fields, and keeps text exactly (no trim)", () => {
    expect(ok([slide()])).toBe(true);
    expect(ok([slide({ headline: "", body: "", description: "" })])).toBe(true);
    expect(postCopywritingSchema.parse({ version: 1, slides: [slide({ headline: "  spaced \n" })] }).slides[0].headline).toBe("  spaced \n");
    expect(ok(Array.from({ length: COPYWRITING_MAX_SLIDES }, () => slide()))).toBe(true);
  });

  it("refuses 0 or 21 slides, a long field, a missing field, an extra key and another version", () => {
    expect(ok([])).toBe(false);
    expect(ok(Array.from({ length: COPYWRITING_MAX_SLIDES + 1 }, () => slide()))).toBe(false);
    expect(ok([slide({ body: "x".repeat(COPYWRITING_FIELD_MAX) })])).toBe(true);
    expect(ok([slide({ body: "x".repeat(COPYWRITING_FIELD_MAX + 1) })])).toBe(false);
    expect(ok([{ headline: "H", body: "B" }])).toBe(false);
    expect(ok([{ ...slide(), extra: "x" }])).toBe(false);
    expect(ok([slide({ headline: "a\u0000b" })])).toBe(false);
    expect(postCopywritingSchema.safeParse({ version: 2, slides: [slide()] }).success).toBe(false);
    expect(postCopywritingSchema.safeParse({ version: 1, slides: [slide()], extra: 1 }).success).toBe(false);
  });
});

describe("reading what is stored", () => {
  it("absent reads as one empty slide; a damaged value is an error for the strict reader and an empty slide for the lenient one", () => {
    expect(parseStoredCopywriting(undefined)).toEqual({ ok: true, copywriting: emptyCopywriting() });
    expect(parseStoredCopywriting({ version: 1, slides: [] }).ok).toBe(false);
    expect(parseStoredCopywriting("https://docs.example/copy").ok).toBe(false);
    expect(normalizeCopywriting({ version: 1, slides: "nope" })).toEqual(emptyCopywriting());
    expect(normalizeCopywriting({ version: 1, slides: [slide()] }).slides).toEqual([slide()]);
  });
});

describe("copywritingVersion", () => {
  it("is a stable SHA-256 hex, independent of key order, and changes with any field", () => {
    const a = { version: 1 as const, slides: [slide()] };
    const reordered = JSON.parse('{"slides":[{"description":"D","body":"B","headline":"H"}],"version":1}');
    expect(copywritingVersion(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(copywritingVersion(reordered)).toBe(copywritingVersion(a));
    expect(copywritingVersion({ ...a, slides: [slide({ headline: "H2" })] })).not.toBe(copywritingVersion(a));
    expect(copywritingVersion({ ...a, slides: [slide(), slide()] })).not.toBe(copywritingVersion(a));
  });

  it("an absent value has one fixed default version", () => {
    expect(copywritingVersion(undefined)).toBe(copywritingVersion(null));
    expect(copywritingVersion(undefined)).toBe(copywritingVersion(emptyCopywriting()));
  });
});

describe("POST /jobs body", () => {
  const body = (content: object) => createJobBody.safeParse({ draft: true, content });

  it("accepts copywriting beside the legacy designCopy and keeps both", () => {
    const parsed = body({ designCopy: "https://docs.google.com/x", copywriting: { version: 1, slides: [slide()] } });
    expect(parsed.success && parsed.data.content.designCopy).toBe("https://docs.google.com/x");
    expect(parsed.success && parsed.data.content.copywriting?.slides).toHaveLength(1);
  });

  it("refuses a malformed copywriting", () => {
    expect(body({ copywriting: { version: 1, slides: [] } }).success).toBe(false);
    expect(body({ copywriting: { version: 1, slides: [{ headline: 1 }] } }).success).toBe(false);
  });
});
