import { describe, expect, it } from "vitest";
import { buildCopyApply, copyEntry, generateProblem, isStaleError, responseProblem, type GenerateDesignResponse } from "./generateDesign";

const layer = (nodeId: string) => ({ nodeId, name: nodeId, maxChars: null });
const field = (value: string, layers: string[]) => ({ value, original: value, originalLength: value.length, length: value.length, limit: null, action: value ? ("kept" as const) : ("empty" as const), layers: layers.map(layer) });
const response = (over: Partial<GenerateDesignResponse> = {}): GenerateDesignResponse => ({
  instanceId: "i1",
  postId: "p1",
  instanceVersion: 3,
  format: "carousel",
  copyMode: "as_written",
  copywritingVersion: "v1",
  copywriting: { version: 1, slides: [{ headline: "H1", body: "", description: "D1" }, { headline: "H2", body: "B2", description: "" }] },
  variants: [
    {
      index: 1,
      slides: [
        { slide: 1, fields: { headline: field("H1", ["h1"]), body: field("", ["b1"]), description: field("D1", ["d1", "d1b"]) } },
        { slide: 2, fields: { headline: field("H2", ["h2"]), body: field("B2", ["b2"]), description: field("", []) } },
      ],
    },
  ],
  ...over,
});

describe("format refusals", () => {
  const err = (code: string, message: string) => Object.assign(new Error(message), { status: 422, data: { code, error: message } });
  it("shows the API's own sentence for a format refusal and treats them (and a changed Copywriting) as out of date", () => {
    const sentence = "This post is a single image but the design is built from a carousel template. Change the post's format or start a design from a matching template.";
    expect(generateProblem(err("FORMAT_MISMATCH", sentence), "f")).toBe(sentence);
    expect(generateProblem(err("POST_FORMAT_INVALID", ""), "f")).toContain("Choose this post's format");
    for (const code of ["FORMAT_MISMATCH", "POST_FORMAT_INVALID", "COPYWRITING_CHANGED", "COPY_MAPPING_INVALID", "VERSION_CONFLICT"]) expect(isStaleError(err(code, "x"))).toBe(true);
    expect(isStaleError(err("AI_DISABLED", "x"))).toBe(false);
  });
});

describe("buildCopyApply", () => {
  const texts: Record<string, string> = { "1:h1": "old h1", "1:b1": "old body", "1:d1": "old d", "1:d1b": "old d2", "2:h2": "old h2", "2:b2": "old b2" };
  const textOf = (slide: number, id: string) => texts[`${slide}:${id}`];

  it("one target per bound layer, the exact value (an empty field clears its layer), from what the layer shows now", () => {
    expect(buildCopyApply(response(), 0, textOf)).toEqual({
      postId: "p1",
      copywritingVersion: "v1",
      targets: [
        { slide: 1, nodeId: "h1", fromText: "old h1", toText: "H1" },
        { slide: 1, nodeId: "b1", fromText: "old body", toText: "" },
        { slide: 1, nodeId: "d1", fromText: "old d", toText: "D1" },
        { slide: 1, nodeId: "d1b", fromText: "old d2", toText: "D1" },
        { slide: 2, nodeId: "h2", fromText: "old h2", toText: "H2" },
        { slide: 2, nodeId: "b2", fromText: "old b2", toText: "B2" },
      ],
    });
  });

  it("is null when a layer is gone or the candidate does not exist", () => {
    expect(buildCopyApply(response(), 0, (s, id) => (id === "h2" ? undefined : textOf(s, id)))).toBeNull();
    expect(buildCopyApply(response(), 5, textOf)).toBeNull();
  });
});

describe("responseProblem", () => {
  it("accepts a complete answer and refuses a broken one", () => {
    expect(responseProblem(response())).toBeNull();
    expect(responseProblem(response({ variants: [] }))).not.toBeNull();
    expect(responseProblem({ ...response(), variants: [{ index: 1, slides: [{ slide: 1, fields: {} }] }] } as unknown as GenerateDesignResponse)).not.toBeNull();
  });

  it("checks the variant count against the request and 1..3, and every variant's slides against the ACTIVE Copywriting slides", () => {
    const v = response().variants[0];
    const three = [v, { ...v, index: 2 }, { ...v, index: 3 }];
    expect(responseProblem(response({ variants: three }), 3)).toBeNull();
    expect(responseProblem(response({ variants: three }), 2)).not.toBeNull(); // asked for 2, got 3
    expect(responseProblem(response(), 3)).not.toBeNull(); // asked for 3, got 1
    expect(responseProblem(response({ variants: [...three, { ...v, index: 4 }] }))).not.toBeNull(); // more than 3
    expect(responseProblem(response({ variants: [{ ...v, index: 2 }] }))).not.toBeNull(); // not numbered 1..n
  });

  it("a single image has one active slide even when more are saved; a carousel needs one entry per saved slide, in order", () => {
    const v = response().variants[0];
    expect(responseProblem(response({ format: "single" }))).not.toBeNull(); // the answer carries 2 slides, only 1 is active
    expect(responseProblem(response({ format: "single", variants: [{ ...v, slides: [v.slides[0]] }] }))).toBeNull();
    expect(responseProblem(response({ variants: [{ ...v, slides: [v.slides[0]] }] }))).not.toBeNull();
    expect(responseProblem(response({ variants: [{ ...v, slides: [v.slides[1], v.slides[0]] }] }))).not.toBeNull();
    expect(responseProblem(response({ format: "reel" as never }))).not.toBeNull();
  });

  it("a malformed answer is a plain refusal, never a throw", () => {
    for (const bad of [null, {}, { ...response(), variants: [null] }, { ...response(), variants: [{ index: 1, slides: [null, null] }] }, { ...response(), copywriting: null }]) {
      expect(responseProblem(bad as unknown as GenerateDesignResponse)).toContain("not what the page expected");
    }
  });
});

describe("copyEntry builds the override like the server does", () => {
  it("a plain text entry, or the whole layer the person already replaced with only its text changed", () => {
    expect(copyEntry(undefined, "n", "x")).toEqual({ nodeId: "n", text: "x" });
    expect(copyEntry({ nodeId: "n", text: "old" }, "n", "")).toEqual({ nodeId: "n", text: "" });
    const node = { id: "n", type: "text", text: "old", fontSize: 40 } as never;
    expect(copyEntry({ nodeId: "n", node }, "n", "new")).toEqual({ nodeId: "n", node: { id: "n", type: "text", text: "new", fontSize: 40 } });
  });
});

describe("generateProblem", () => {
  const err = (status: number, data: unknown, message = "x") => Object.assign(new Error(message), { status, data });
  it("lists the mapping problems, else words for the code, else the server's sentence", () => {
    expect(generateProblem(err(422, { code: "COPY_MAPPING_INVALID", problems: [{ message: "Slide 1: nope." }, { message: "Slide 2: nope." }] }), "f")).toBe("Slide 1: nope. Slide 2: nope.");
    expect(generateProblem(err(409, { code: "COPYWRITING_CHANGED" }), "f")).toContain("Generate again");
    expect(generateProblem(err(503, { code: "AI_NOT_CONFIGURED" }), "f")).toContain("not set up");
    expect(generateProblem(err(502, { code: "AI_INVALID_RESPONSE" }, "The AI did not keep Slide 1 Headline within 20 characters."), "f")).toContain("Slide 1 Headline");
    expect(generateProblem(err(429, {}), "f")).toContain("too fast");
    expect(generateProblem(new Error("400 error"), "fallback")).toBe("fallback");
  });
});
