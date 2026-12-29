import { describe, expect, it, vi } from "vitest";
import { apiFetch } from "@/lib/api";
import { buildCopyApply, copyEntry, generateProblem, getAiUsage, isAbortError, isAiUsage, isStaleError, quotaUsage, requestGenerateDesign, responseProblem, type GenerateDesignResponse } from "./generateDesign";

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn() }));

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

  describe("photos (Step 7)", () => {
    const photo = (over: Record<string, unknown> = {}) => ({ slide: 1, nodeId: "bg", supportingUrl: "/u/a.jpg", assetId: "new", name: "a.jpg", focalPoint: { x: 0.2, y: 0.4 }, fit: "cover", ...over });
    const withPhoto = (p: unknown, version: string | null = "f".repeat(64)) => {
      const r = response();
      r.variants[0].slides[0] = { ...r.variants[0].slides[0], photo: p } as never;
      (r as { supportingAssetsVersion?: string }).supportingAssetsVersion = version ?? undefined;
      return r;
    };
    const imageOf = (_s: number, id: string) => (id === "bg" ? "old" : undefined);

    it("sends the photo with the asset the layer shows now and the photos' version; a text-only candidate carries neither", () => {
      const a = buildCopyApply(withPhoto(photo()), 0, textOf, imageOf)!;
      expect(a.photos).toEqual([{ slide: 1, nodeId: "bg", fromAssetId: "old", toAssetId: "new", focalPoint: { x: 0.2, y: 0.4 }, fit: "cover" }]);
      expect(a.supportingAssetsVersion).toBe("f".repeat(64));
      const text = buildCopyApply(withPhoto(null), 0, textOf, imageOf)!;
      expect(text).not.toHaveProperty("photos");
      expect(text).not.toHaveProperty("supportingAssetsVersion");
    });

    it("no reliable focal point means contain with a null focal point (never invented)", () => {
      expect(buildCopyApply(withPhoto(photo({ focalPoint: null })), 0, textOf, imageOf)!.photos).toEqual([expect.objectContaining({ fit: "contain", focalPoint: null })]);
      expect(buildCopyApply(withPhoto(photo({ fit: "contain" })), 0, textOf, imageOf)!.photos).toEqual([expect.objectContaining({ fit: "contain", focalPoint: null })]);
    });

    it("is null when the layer's current asset or the photos' version is unknown", () => {
      expect(buildCopyApply(withPhoto(photo()), 0, textOf)).toBeNull();
      expect(buildCopyApply(withPhoto(photo({ nodeId: "gone" })), 0, textOf, imageOf)).toBeNull();
      expect(buildCopyApply(withPhoto(photo(), null), 0, textOf, imageOf)).toBeNull();
    });

    it("a refused photo Keep is stale wherever the code is (HTTP 422 body or problems), with its own words", () => {
      const body = Object.assign(new Error("x"), { status: 422, data: { code: "SUPPORTING_ASSETS_CHANGED" } });
      const listed = Object.assign(new Error("x"), { status: 422, data: { problems: [{ code: "SUPPORTING_ASSETS_CHANGED" }] } });
      for (const e of [body, listed, Object.assign(new Error("x"), { status: 422, data: { code: "TARGET_STALE" } })]) expect(isStaleError(e)).toBe(true);
      expect(generateProblem(body, "fallback")).toContain("photos");
      expect(generateProblem(listed, "fallback")).toContain("photos");
      expect(isStaleError(Object.assign(new Error("x"), { status: 422, data: { code: "OTHER" } }))).toBe(false);
    });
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

describe("photo-aware answers (Step 6)", () => {
  const photo = (over: Record<string, unknown> = {}) => ({ slide: 1, nodeId: "p1", supportingUrl: "/uploads/a.jpg", assetId: "asset-1", name: "a.jpg", focalPoint: { x: 0.5, y: 0.4 }, fit: "cover", ...over });
  const withPhoto = (p: unknown, slide = 0) => {
    const r = response();
    r.variants[0].slides[slide] = { ...r.variants[0].slides[slide], photo: p as never };
    return r;
  };

  it("accepts a photo result, a null one (no bound photo layer), an absent one (older server) and the supporting assets version", () => {
    expect(responseProblem(withPhoto(photo()))).toBeNull();
    expect(responseProblem(withPhoto(photo({ focalPoint: null, fit: "contain" })))).toBeNull();
    expect(responseProblem(withPhoto(photo({ focalPoint: { x: 0, y: 1 } })))).toBeNull();
    expect(responseProblem(withPhoto(null))).toBeNull();
    expect(responseProblem(response())).toBeNull();
    expect(responseProblem({ ...response(), supportingAssetsVersion: "a".repeat(64) })).toBeNull();
    expect(responseProblem(withPhoto(photo({ slide: 2 }), 1))).toBeNull();
  });

  it("refuses a malformed photo or version: missing ids, a photo for another slide, a focal point outside 0..1, an unknown fit", () => {
    const bad = [
      photo({ nodeId: "" }),
      photo({ supportingUrl: undefined }),
      photo({ assetId: 3 }),
      photo({ name: "" }),
      photo({ slide: 2 }), // on slide 1
      photo({ fit: "stretch" }),
      photo({ fit: undefined }),
      photo({ focalPoint: { x: 1.2, y: 0.5 } }),
      photo({ focalPoint: { x: 0.5, y: -0.1 } }),
      photo({ focalPoint: { x: NaN, y: 0.5 } }),
      photo({ focalPoint: { x: "0.5", y: 0.5 } }),
      photo({ focalPoint: undefined }),
      "photo",
    ];
    for (const p of bad) expect(responseProblem(withPhoto(p)), JSON.stringify(p)).toContain("not what the page expected");
    expect(responseProblem({ ...response(), supportingAssetsVersion: 4 as never })).not.toBeNull();
  });

  it("words for the photo refusals; the quota still wins over the plain 429", () => {
    const err = (status: number, code: string, message = "x") => Object.assign(new Error(message), { status, data: { code } });
    expect(generateProblem(err(503, "AI_VISION_UNSUPPORTED"), "f")).toBe("The configured AI model cannot read images. Configure a vision-capable model to select photos.");
    expect(generateProblem(err(422, "NO_ELIGIBLE_PHOTOS"), "f")).toContain("no usable photo");
    expect(generateProblem(err(501, "CANVAS_STORAGE_UNSUPPORTED"), "f")).toContain("file storage");
    expect(generateProblem(err(499, "REQUEST_CANCELLED"), "f")).toBe("The request was cancelled.");
    expect(generateProblem(err(429, "AI_QUOTA_EXCEEDED"), "f")).toContain("used all its AI requests");
    for (const code of ["AI_VISION_UNSUPPORTED", "NO_ELIGIBLE_PHOTOS", "CANVAS_STORAGE_UNSUPPORTED"]) expect(isStaleError(err(422, code))).toBe(false);
  });
});

describe("requestGenerateDesign", () => {
  const body = { instanceId: "i1", postId: "p1", instanceVersion: 3, copyMode: "as_written" as const, variants: 2 };
  it("posts the body and passes the AbortSignal through apiFetch; without one the call is the old one", async () => {
    vi.mocked(apiFetch).mockResolvedValue({});
    const controller = new AbortController();
    await requestGenerateDesign(body, controller.signal);
    expect(apiFetch).toHaveBeenLastCalledWith("/ai/generate-design", { method: "POST", body: JSON.stringify(body), signal: controller.signal });
    await requestGenerateDesign(body);
    expect(apiFetch).toHaveBeenLastCalledWith("/ai/generate-design", { method: "POST", body: JSON.stringify(body) });
  });

  it("isAbortError tells a cancelled wait from a failure", () => {
    expect(isAbortError(Object.assign(new Error("a"), { name: "AbortError" }))).toBe(true);
    expect(isAbortError(new Error("a"))).toBe(false);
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

  it("a 429 with AI_QUOTA_EXCEEDED is the monthly limit (not the too-fast wait); a plain 429 is unchanged", () => {
    const quota = generateProblem(err(429, { code: "AI_QUOTA_EXCEEDED", error: "x", usage: { used: 200, limit: 200 } }), "f");
    expect(quota).toContain("used all its AI requests for this month");
    expect(quota).toContain("fill the fields manually");
    expect(quota).not.toContain("too fast");
    expect(generateProblem(err(429, { code: "SOMETHING_ELSE" }), "f")).toContain("too fast");
  });
});

describe("AI usage", () => {
  const u = { used: 46, limit: 200, period: "2026-12", periodStart: "2026-12-01T00:00:00.000Z", periodEnd: "2027-01-01T00:00:00.000Z" };
  const err = (status: number, data: unknown) => Object.assign(new Error("x"), { status, data });

  it("getAiUsage reads GET /ai/usage and answers the usage; an answer without real numbers throws instead of showing a guess", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ usage: u });
    await expect(getAiUsage()).resolves.toEqual(u);
    expect(apiFetch).toHaveBeenLastCalledWith("/ai/usage");
    for (const bad of [{}, { usage: null }, { usage: { used: "4", limit: 2 } }, { usage: { used: -1, limit: 2 } }, { usage: { used: 1 } }]) {
      vi.mocked(apiFetch).mockResolvedValueOnce(bad);
      await expect(getAiUsage()).rejects.toThrow();
    }
  });

  it("isAiUsage wants finite, non-negative used and limit", () => {
    expect(isAiUsage(u)).toBe(true);
    expect(isAiUsage({ used: 0, limit: 0 })).toBe(true);
    expect(isAiUsage({ used: NaN, limit: 1 })).toBe(false);
    expect(isAiUsage(null)).toBe(false);
  });

  it("quotaUsage takes the usage from a quota refusal only", () => {
    expect(quotaUsage(err(429, { code: "AI_QUOTA_EXCEEDED", usage: u }))).toEqual(u);
    expect(quotaUsage(err(429, { code: "AI_QUOTA_EXCEEDED" }))).toBeNull();
    expect(quotaUsage(err(429, { usage: u }))).toBeNull();
    expect(quotaUsage(new Error("x"))).toBeNull();
  });

  it("a Generate answer carrying usage is still a valid answer", () => {
    expect(responseProblem({ ...response(), usage: u })).toBeNull();
  });
});
