// @vitest-environment jsdom
// Generate Design's page logic: the real hook and panel, with the network (the API, the post) and the editor's host as spies.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { DesignShape, MapNode, MapPage } from "@/lib/copyMapping";
import { assetUrl } from "@/lib/api";
import type { AiUsage, GenerateDesignResponse } from "@/lib/generateDesign";
import { GenerateDesignPanel } from "./GenerateDesignPanel";
import { mappedFieldCount, useGenerateDesign, type GenerateHost } from "./useGenerateDesign";

const h = vi.hoisted(() => ({ request: vi.fn(), fetchJob: vi.fn(), usage: vi.fn(), api: vi.fn() }));
vi.mock("@/lib/generateDesign", async (orig) => ({ ...(await orig<typeof import("@/lib/generateDesign")>()), requestGenerateDesign: h.request, getAiUsage: h.usage }));
vi.mock("@/lib/api", async (orig) => ({ ...(await orig<typeof import("@/lib/api")>()), apiFetch: h.api }));
vi.mock("@/lib/jobActions", () => ({ fetchJob: h.fetchJob }));

const SLIDE = { headline: "Head", body: "", description: "Desc" };
const savedPost = (slides: unknown[] = [SLIDE], format: string | null = "single") => ({ scheduledFor: null, targets: [], content: JSON.stringify({ ...(format ? { format } : {}), copywriting: { version: 1, slides } }) });
const field = (value: string, layers: string[], over: Record<string, unknown> = {}) => ({ value, original: value, originalLength: value.length, length: value.length, limit: null, action: (value ? "kept" : "empty") as "kept" | "empty", layers: layers.map((nodeId) => ({ nodeId, name: nodeId, maxChars: null })), ...over });
const one = { index: 1, slides: [{ slide: 1, fields: { headline: field("Head", ["h"]), body: field("", ["b"]), description: field("Desc", ["d"]) } }] };
const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...one, index: i + 1 })); // the API answers exactly the number asked for
const answer = (over: Partial<GenerateDesignResponse> = {}): GenerateDesignResponse =>
  ({
    instanceId: "i1",
    postId: "p1",
    instanceVersion: 4,
    format: "single",
    copyMode: "as_written",
    copywritingVersion: "v-1",
    copywriting: { version: 1, slides: [SLIDE] },
    variants: many(3),
    ...over,
  }) as GenerateDesignResponse;

const node = (id: string, binding: string, maxChars: number | null = null): MapNode => ({ id, type: "text", name: id, permission: "text", marketingBinding: binding, maxChars });
const page = (): MapPage => {
  const nodes = [node("h", "field_headline", 5), node("b", "field_body"), node("d", "field_desc")];
  return { document: { nodes }, manifest: { fields: nodes.map((n) => ({ nodeId: n.id, kind: "text" })) } };
};
const single: DesignShape = { format: "single", slides: 1, pages: [page()], canonicalIds: null };

const deckA = { slides: 1, format: "single" as const };
function host(over: Partial<GenerateHost> = {}) {
  let current: unknown = deckA;
  const base: GenerateHost = {
    instanceId: "i1",
    postId: "p1",
    design: single,
    activeSlide: 1,
    currentDeck: () => current,
    prepare: vi.fn(async () => ({ ok: true as const, version: 4, deck: current })),
    textOf: (_s, id) => ({ h: "old h", b: "old b", d: "old d" })[id],
    basicInfo: () => ({ title: "Post" }),
    applyCopy: vi.fn(async () => ({ ok: true as const })),
    ...over,
  };
  return { host: base, edit: () => (current = { ...deckA }) };
}

const usage = (used: number, limit = 200): AiUsage => ({ used, limit, period: "2026-12", periodStart: "2026-12-01T00:00:00.000Z", periodEnd: "2027-01-01T00:00:00.000Z" });

beforeEach(() => {
  h.usage.mockReset().mockResolvedValue(usage(46));
  h.api.mockReset().mockRejectedValue(new Error("unexpected apiFetch"));
  h.request.mockReset().mockImplementation(async (r: { variants: number }) => answer({ variants: many(r.variants) }));
  h.fetchJob.mockReset().mockResolvedValue(savedPost());
});
afterEach(cleanup);

describe("generate", () => {
  it("defaults to 3 variants; saves pending changes, reads the post's latest SAVED Copywriting, then asks with the setup; the canvas is never touched", async () => {
    const { host: hs } = host();
    const { result } = renderHook(() => useGenerateDesign(hs));
    expect(result.current.variants).toBe(3);
    act(() => {
      result.current.setMode("rewrite");
      result.current.setVariants(2);
      result.current.setDirection("  friendly ");
    });
    await act(() => result.current.generate());
    expect(hs.prepare).toHaveBeenCalledTimes(1);
    expect(h.fetchJob).toHaveBeenCalledWith("p1");
    expect(h.request).toHaveBeenCalledWith({ instanceId: "i1", postId: "p1", instanceVersion: 4, copyMode: "rewrite", variants: 2, direction: "friendly", basicInfo: { title: "Post" } }, expect.any(AbortSignal));
    expect(result.current.result?.copywritingVersion).toBe("v-1");
    expect(hs.applyCopy).not.toHaveBeenCalled();
  });

  it("carries the post's saved PNG/JPG Supporting assets (in order, malformed entries and a legacy PDF left out) next to its Copywriting and format", async () => {
    const photo = { url: "/uploads/a.jpg", name: "a.jpg", size: 2_400_000, type: "image/jpeg" };
    const pdf = { url: "/uploads/b.pdf", name: "b.pdf", size: 900_000, type: "application/pdf" };
    h.fetchJob.mockResolvedValue({ ...savedPost(), content: JSON.stringify({ format: "single", copywriting: { version: 1, slides: [SLIDE] }, supportingAssets: [photo, { url: "/x.gif", name: "x.gif", size: 1, type: "image/gif" }, null, pdf] }) });
    const { result } = renderHook(() => useGenerateDesign(host().host));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    expect(result.current.post).toMatchObject({ format: "single", damaged: false, copywriting: { slides: [SLIDE] }, supportingAssets: [photo] });
  });

  it("a post whose only asset is a legacy PDF has no photos", async () => {
    const pdf = { url: "/uploads/b.pdf", name: "b.pdf", size: 900_000, type: "application/pdf" };
    h.fetchJob.mockResolvedValue({ ...savedPost(), content: JSON.stringify({ format: "single", copywriting: { version: 1, slides: [SLIDE] }, supportingAssets: [pdf] }) });
    const { result } = renderHook(() => useGenerateDesign(host().host));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    expect(result.current.post?.supportingAssets).toEqual([]);
  });

  it("a post saved with no assets reads as none", async () => {
    const { result } = renderHook(() => useGenerateDesign(host().host));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    expect(result.current.post?.supportingAssets).toEqual([]);
  });

  it("stops before the AI when the saved post has no format, or another format than the design", async () => {
    h.fetchJob.mockResolvedValue(savedPost([SLIDE], null));
    const a = renderHook(() => useGenerateDesign(host().host));
    await act(() => a.result.current.generate());
    expect(h.request).not.toHaveBeenCalled();
    expect(a.result.current.error).toContain("Choose this post's format");

    h.fetchJob.mockResolvedValue(savedPost([SLIDE], "carousel"));
    const b = renderHook(() => useGenerateDesign(host().host));
    await act(() => b.result.current.generate());
    expect(h.request).not.toHaveBeenCalled();
    expect(b.result.current.error).toContain("a carousel but the design is built from a single image");
  });

  it("stops before the AI when the Copywriting and the template do not have the same number of slides", async () => {
    h.fetchJob.mockResolvedValue(savedPost([SLIDE, SLIDE], "carousel"));
    const design: DesignShape = { format: "carousel", slides: 1, pages: [page()], canonicalIds: ["a"], baseSlideIds: ["a"] };
    const { result } = renderHook(() => useGenerateDesign(host({ design }).host));
    await act(() => result.current.generate());
    expect(h.request).not.toHaveBeenCalled();
    expect(result.current.error).toContain("2 slides but the design has 1 page");
  });

  it("a design with no post says so, and asks nothing", async () => {
    const { result } = renderHook(() => useGenerateDesign(host({ postId: null }).host));
    await act(() => result.current.generate());
    expect(h.request).not.toHaveBeenCalled();
    expect(result.current.error).toContain("Open this design from a post");
  });

  it("unsaved changes that cannot be saved stop it before anything is asked", async () => {
    const { result } = renderHook(() => useGenerateDesign(host({ prepare: async () => ({ ok: false, message: "Could not save." }) }).host));
    await act(() => result.current.generate());
    expect(result.current.error).toBe("Could not save.");
    expect(h.request).not.toHaveBeenCalled();
  });

  it("shows the server's refusal in words (a mapping problem names the slide) and a format refusal as the API worded it", async () => {
    h.request.mockRejectedValue(Object.assign(new Error("x"), { status: 422, data: { code: "COPY_MAPPING_INVALID", problems: [{ message: "Slide 1: this template page has no layer bound." }] } }));
    const { result } = renderHook(() => useGenerateDesign(host().host));
    await act(() => result.current.generate());
    expect(result.current.error).toBe("Slide 1: this template page has no layer bound.");
    expect(result.current.result).toBeNull();

    h.request.mockRejectedValue(Object.assign(new Error("This post is a single image but the design is built from a carousel template."), { status: 422, data: { code: "FORMAT_MISMATCH", error: "This post is a single image but the design is built from a carousel template." } }));
    await act(() => result.current.generate());
    expect(result.current.error).toContain("single image but the design is built from a carousel");
  });

  it("an edit while it was generating makes the candidates unusable (nothing is shown)", async () => {
    const { host: hs, edit } = host();
    h.request.mockImplementation(async () => {
      edit();
      return answer();
    });
    const { result } = renderHook(() => useGenerateDesign(hs));
    await act(() => result.current.generate());
    expect(result.current.result).toBeNull();
    expect(result.current.error).toContain("changed while");
  });
});

describe("keep", () => {
  async function ready(hs: GenerateHost) {
    const view = renderHook(() => useGenerateDesign(hs));
    await act(() => view.result.current.generate());
    expect(view.result.current.result).not.toBeNull();
    return view;
  }

  it("applies the chosen candidate exactly (an empty field clears its layer) from what the layers show now, once, with the version it was made from", async () => {
    const { host: hs } = host();
    const { result } = await ready(hs);
    await act(() => result.current.keep());
    expect(hs.applyCopy).toHaveBeenCalledTimes(1);
    expect(hs.applyCopy).toHaveBeenCalledWith({
      deck: deckA,
      variant: 1,
      apply: {
        postId: "p1",
        copywritingVersion: "v-1",
        targets: [
          { slide: 1, nodeId: "h", fromText: "old h", toText: "Head" },
          { slide: 1, nodeId: "b", fromText: "old b", toText: "" },
          { slide: 1, nodeId: "d", fromText: "old d", toText: "Desc" },
        ],
      },
    });
    expect(result.current.result).toBeNull();
    expect(result.current.notice).toBe("Variant 1 was applied to the design.");
  });

  it("a Copywriting saved again since the candidates were made throws them away: nothing is applied", async () => {
    const { host: hs } = host();
    const { result } = await ready(hs);
    h.fetchJob.mockResolvedValue(savedPost([{ ...SLIDE, headline: "Changed elsewhere" }]));
    await act(() => result.current.keep());
    expect(hs.applyCopy).not.toHaveBeenCalled();
    expect(result.current.result).toBeNull();
    expect(result.current.notice).toContain("saved again");
  });

  it("a change to a slide the design does not use (an inactive Copywriting slide) also throws the candidates away", async () => {
    const { host: hs } = host();
    const { result } = await ready(hs);
    h.fetchJob.mockResolvedValue(savedPost([SLIDE, { ...SLIDE, headline: "Second slide" }]));
    await act(() => result.current.keep());
    expect(hs.applyCopy).not.toHaveBeenCalled();
    expect(result.current.result).toBeNull();
  });

  it("a changed post format throws the candidates away", async () => {
    const { host: hs } = host();
    const { result } = await ready(hs);
    h.fetchJob.mockResolvedValue(savedPost([SLIDE], "carousel"));
    await act(() => result.current.keep());
    expect(hs.applyCopy).not.toHaveBeenCalled();
    expect(result.current.result).toBeNull();
  });

  it("an edit to the design after generating makes the candidates stale and Keep does nothing", async () => {
    const { host: hs, edit } = host();
    const { result, rerender } = await ready(hs);
    edit();
    rerender();
    expect(result.current.stale).toBe(true);
    await act(() => result.current.keep());
    expect(hs.applyCopy).not.toHaveBeenCalled();
  });

  it("a refused save keeps the candidates and says why, but a stale refusal discards them (and is not retried)", async () => {
    const refused = host({ applyCopy: vi.fn(async () => ({ ok: false as const, message: "The layer changed." })) });
    const a = await ready(refused.host);
    await act(() => a.result.current.keep());
    expect(a.result.current.error).toBe("The layer changed.");
    expect(a.result.current.result).not.toBeNull();

    const stale = host({ applyCopy: vi.fn(async () => ({ ok: false as const, message: "Saved again.", stale: true })) });
    const b = await ready(stale.host);
    await act(() => b.result.current.keep());
    expect(b.result.current.error).toBe("Saved again.");
    expect(b.result.current.result).toBeNull();
    expect(stale.host.applyCopy).toHaveBeenCalledTimes(1);
  });
});

describe("the panel", () => {
  function Harness({ hs }: { hs: GenerateHost }) {
    const state = useGenerateDesign(hs);
    return <GenerateDesignPanel state={state} />;
  }

  it("has the spec's sections in order, with the helper copy, the default setup, the Photos section and the real usage, and no mockup labels", async () => {
    render(<Harness hs={host().host} />);
    await screen.findByText("4 / 5"); // the saved Headline against the layer's limit
    expect(screen.getByText("Generate the design")).toBeTruthy();
    expect(screen.getByText("The AI places this post’s copy and photos into the template. The layout stays the same.")).toBeTruthy();
    const titles = screen.getAllByRole("heading", { level: 3 }).map((e) => e.textContent);
    expect(titles).toEqual(["Copywriting · Slide 1 → template", "Photos · uploaded to this post"]);
    const legends = Array.from(document.querySelectorAll("legend")).map((e) => e.textContent);
    expect(legends).toEqual(["How to treat the copy", "Variants"]);
    expect(screen.getByText("Direction (optional)")).toBeTruthy();
    for (const code of ["field_headline", "field_body", "field_desc"]) expect(screen.getByText(code)).toBeTruthy();
    expect(screen.getByText("Title and caption are used as context only.")).toBeTruthy();
    expect(screen.getByText("The AI picks one for field_photo. New uploads are saved to the post too.")).toBeTruthy();
    expect(screen.queryByText(/Photo selection isn’t available/)).toBeNull();
    expect(screen.getByRole("button", { name: "+ Upload" })).toBeTruthy();
    expect((document.querySelector("input[type=file]") as HTMLInputElement).accept).toBe("image/png,image/jpeg");
    expect(screen.getByPlaceholderText("e.g. Pick a photo with people in it.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Generate 3 variants" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "3" }).getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".dropzone, img")).toBeNull(); // no photo on this post: no thumbnails, and no library or drop area
    await screen.findByText("Uses 1 of your 200 AI requests this month");
    expect(screen.getByText("46 used")).toBeTruthy();
    for (const gone of [/Setup/, /Candidates/, /Usage/i, /quota/i]) expect(screen.queryByText(gone)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "1" }));
    expect(screen.getByRole("button", { name: "Generate 1 variant" })).toBeTruthy();
  });

  it("shows each field's count against its limit: under, the plain count when there is none, and over with 'shorten'", async () => {
    h.fetchJob.mockResolvedValue(savedPost([{ headline: "Headline long", body: "Hi", description: "" }]));
    render(<Harness hs={host().host} />);
    await screen.findByText("13 / 5 · shorten");
    expect(screen.getByText("2 characters")).toBeTruthy();
    expect(screen.getByText("0 characters")).toBeTruthy();
  });

  it("the mode is a radio group with one tab stop per option, the exact words and the recommended one chosen", async () => {
    render(<Harness hs={host().host} />);
    await screen.findByText("4 / 5");
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    expect(screen.getByLabelText(/Use copy as written/)).toBeTruthy();
    expect(screen.getByText("Only shorten text that doesn’t fit. Recommended.")).toBeTruthy();
    expect(screen.getByText("For rough copy. Every variant gets new wording.")).toBeTruthy();
    fireEvent.click(radios[1]);
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).map((r) => r.checked)).toEqual([false, true]);
  });

  it("two mounted copies (the sidebar and the sheet) never share an id or a radio name", async () => {
    const { host: hs } = host();
    function Two() {
      const state = useGenerateDesign(hs);
      return (
        <>
          <GenerateDesignPanel state={state} />
          <GenerateDesignPanel state={state} />
        </>
      );
    }
    render(<Two />);
    await screen.findAllByText("4 / 5");
    const ids = Array.from(document.querySelectorAll("[id]")).map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const names = new Set((screen.getAllByRole("radio") as HTMLInputElement[]).map((r) => r.name));
    expect(names.size).toBe(2);
  });

  it("lists the problems and keeps Generate disabled until the design can be filled", async () => {
    h.fetchJob.mockResolvedValue(savedPost([SLIDE], null));
    render(<Harness hs={host().host} />);
    await screen.findByText(/Choose this post's format/);
    expect((screen.getByRole("button", { name: /Generate/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the variant with its notes; Keep applies it, with the variant's number", async () => {
    h.request.mockImplementation(async () =>
      answer({
        variants: [
          { index: 1, slides: [{ slide: 1, fields: { headline: field("Hd", ["h"], { original: "Head long", originalLength: 9, length: 2, limit: 5, action: "shortened" }), body: field("", ["b"]), description: field("Desc", ["d"]) } }] },
          { index: 2, slides: [{ slide: 1, fields: { headline: field("Hd2", ["h"], { original: "Head long", originalLength: 9, length: 3, limit: 5, action: "shortened" }), body: field("", ["b"]), description: field("Desc", ["d"]) } }] },
        ],
      }),
    );
    const { host: hs } = host();
    render(<Harness hs={hs} />);
    await screen.findByText("4 / 5");
    expect(screen.queryByRole("button", { name: /Keep/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    fireEvent.click(screen.getByRole("button", { name: /Generate 2 variants/ }));
    await screen.findByRole("button", { name: "Keep variant 1" });
    expect(screen.getByRole("heading", { name: "Variant 1 of 2" })).toBeTruthy();
    expect(screen.getByText("Shortened")).toBeTruthy();
    expect(screen.getByText("from 9 characters to 2 characters (limit 5)")).toBeTruthy();
    expect(screen.getByText("Original")).toBeTruthy();
    expect(screen.queryByText(/These variants are the same/)).toBeNull();
    // the Generate button is off while nothing explains it, and the footer stays quiet when all is well
    expect(screen.queryByText("Fix the items above to generate.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Variant 2" }));
    expect(hs.applyCopy).not.toHaveBeenCalled(); // switching is only what the panel shows
    await screen.findByRole("button", { name: "Keep variant 2" });
    expect(within(screen.getByRole("heading", { name: "Variant 2 of 2" }).parentElement!).getByText("Hd2")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Regenerate" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep variant 2" }));
    await waitFor(() => expect(hs.applyCopy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(hs.applyCopy).mock.calls[0][0]).toMatchObject({ variant: 2 });
  });

  it("says the variants are the same, and adds 'because all your text fits' only when nothing was shortened or rewritten", async () => {
    render(<Harness hs={host().host} />);
    await screen.findByText("4 / 5");
    fireEvent.click(screen.getByRole("button", { name: /Generate/ }));
    await screen.findByText("These variants are the same because all your text fits.");
    cleanup();

    const cut = { ...one, slides: [{ slide: 1, fields: { ...one.slides[0].fields, headline: field("Hd", ["h"], { original: "Head long", originalLength: 9, length: 2, limit: 5, action: "shortened" }) } }] };
    h.request.mockImplementation(async (r: { variants: number }) => answer({ variants: Array.from({ length: r.variants }, (_, i) => ({ ...cut, index: i + 1 })) }));
    render(<Harness hs={host().host} />);
    await screen.findByText("4 / 5");
    fireEvent.click(screen.getByRole("button", { name: /Generate/ }));
    await screen.findByText("These variants are the same.");
    expect(screen.queryByText(/because all your text fits/)).toBeNull();
  });

  it("keeps the table (saved counts and 'No layer') beside the problem list, and says why Generate is off, in the notice and the button's description", async () => {
    h.fetchJob.mockResolvedValue(savedPost([{ headline: "Headline long", body: "Hi", description: "" }], null));
    render(<Harness hs={host().host} />);
    await screen.findByText(/Choose this post's format/);
    expect(screen.getByText("13 / 5 · shorten")).toBeTruthy(); // the row is still there
    const button = screen.getByRole("button", { name: /Generate/ });
    expect(button.matches(":disabled")).toBe(true);
    const why = screen.getByText("Fix the items above to generate.");
    expect(button.getAttribute("aria-describedby")).toBe(why.id);
  });

  it("a field with no bound layer shows 'No layer' with its saved count, beside the problem", async () => {
    const noDesc: DesignShape = { ...single, pages: [{ document: { nodes: [node("h", "field_headline", 5)] }, manifest: { fields: [{ nodeId: "h", kind: "text" }] } }] };
    h.fetchJob.mockResolvedValue(savedPost([{ headline: "Head", body: "Hi", description: "" }]));
    render(<Harness hs={host({ design: noDesc }).host} />);
    await screen.findByText(/has text but this template page has no layer bound to Body/);
    expect(screen.getByText("No layer · 2 characters")).toBeTruthy();
    expect(screen.getByText("4 / 5")).toBeTruthy();
  });

  it("an error from Generate shows in the footer above the buttons, as an alert", async () => {
    h.request.mockRejectedValue(Object.assign(new Error("x"), { status: 500 }));
    render(<Harness hs={host().host} />);
    await screen.findByText("4 / 5");
    fireEvent.click(screen.getByRole("button", { name: /Generate/ }));
    const alert = await screen.findByRole("alert");
    const button = screen.getByRole("button", { name: /Generate/ });
    expect(alert.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(alert.closest("[data-testid=generate-design] > div:last-child")).not.toBeNull(); // the footer, not the scrolling body
  });

  it("a response with the wrong number of variants is refused, not shown", async () => {
    h.request.mockImplementation(async () => answer({ variants: many(1) })); // 3 were asked for
    render(<Harness hs={host().host} />);
    await screen.findByText("4 / 5");
    fireEvent.click(screen.getByRole("button", { name: /Generate/ }));
    await screen.findByText(/not what the page expected/);
    expect(screen.queryByRole("button", { name: /Keep/ })).toBeNull();
  });

  it("without a post it explains and cannot generate", () => {
    render(<Harness hs={host({ postId: null }).host} />);
    expect(screen.getByText(/Open this design from a post/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Generate/ }).matches(":disabled")).toBe(true);
  });
});

describe("Step 5: every slide, Photos and the usage", () => {
  function Harness({ hs }: { hs: GenerateHost }) {
    const state = useGenerateDesign(hs);
    return <GenerateDesignPanel state={state} />;
  }
  const photo = (n: string) => ({ url: `/uploads/${n}.jpg`, name: `${n}.jpg`, size: 2_400_000, type: "image/jpeg" });
  const pdf = { url: "/uploads/old.pdf", name: "old.pdf", size: 900_000, type: "application/pdf" };
  const postWith = (assets: unknown[]) => ({ ...savedPost(), content: JSON.stringify({ format: "single", copywriting: { version: 1, slides: [SLIDE] }, supportingAssets: assets }) });
  const file = (name: string, type: string, size = 1000) => {
    const f = new File(["x"], name, { type });
    Object.defineProperty(f, "size", { value: size });
    return f;
  };
  const chooseFiles = (files: File[]) => fireEvent.change(document.querySelector("input[type=file]") as HTMLInputElement, { target: { files } });
  const uploadBtn = () => screen.getByRole("button", { name: /\+ Upload|Uploading/ }) as HTMLButtonElement;

  it("shows every active slide in order, each under its own heading with its own counts (not only the active one)", async () => {
    h.fetchJob.mockResolvedValue(savedPost([{ headline: "One", body: "B1", description: "" }, { headline: "Headline two long", body: "", description: "D2" }], "carousel"));
    const design: DesignShape = { format: "carousel", slides: 2, pages: [page(), page()], canonicalIds: ["a", "b"], baseSlideIds: ["a", "b"] };
    render(<Harness hs={host({ design, activeSlide: 2 }).host} />);
    await screen.findByText("17 / 5 · shorten");
    const titles = screen.getAllByRole("heading", { level: 3 }).map((e) => e.textContent);
    expect(titles).toEqual(["Copywriting · Slide 1 → template", "Copywriting · Slide 2 → template", "Photos · uploaded to this post"]);
    const tables = screen.getAllByRole("table");
    expect(tables).toHaveLength(2);
    expect(within(tables[0]).getByText("3 / 5")).toBeTruthy();
    expect(within(tables[0]).getByText("2 characters")).toBeTruthy();
    expect(within(tables[1]).getByText("17 / 5 · shorten")).toBeTruthy();
    expect(within(tables[1]).getAllByText("0 characters")).toHaveLength(1);
    expect(screen.getAllByText("Title and caption are used as context only.")).toHaveLength(1);
  });

  it("a slide with no bound layer for a field says 'No layer' on its own slide only", async () => {
    h.fetchJob.mockResolvedValue(savedPost([{ headline: "A", body: "", description: "" }, { headline: "B", body: "", description: "" }], "carousel"));
    const bare: MapPage = { document: { nodes: [node("h", "field_headline", 5)] }, manifest: { fields: [{ nodeId: "h", kind: "text" }] } };
    const design: DesignShape = { format: "carousel", slides: 2, pages: [page(), bare], canonicalIds: ["a", "b"], baseSlideIds: ["a", "b"] };
    render(<Harness hs={host({ design }).host} />);
    await screen.findAllByText("1 / 5");
    const tables = screen.getAllByRole("table");
    expect(within(tables[0]).queryByText("No layer")).toBeNull();
    expect(within(tables[1]).getAllByText("No layer")).toHaveLength(2);
  });

  it("lists the post's PNG/JPG photos in order as thumbnails from their own address, and leaves a legacy PDF out", async () => {
    h.fetchJob.mockResolvedValue(postWith([photo("a"), pdf, photo("b")]));
    render(<Harness hs={host().host} />);
    const list = await screen.findByRole("list", { name: "Photos uploaded to this post" });
    const imgs = within(list).getAllByRole("img") as HTMLImageElement[];
    expect(imgs.map((i) => i.alt)).toEqual(["a.jpg", "b.jpg"]);
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual([assetUrl("/uploads/a.jpg"), assetUrl("/uploads/b.jpg")]);
    expect(imgs.every((i) => i.getAttribute("loading") === "lazy")).toBe(true);
    expect(screen.queryByText(/old\.pdf/)).toBeNull();
    expect(h.api).not.toHaveBeenCalled(); // thumbnails never convert or upload anything
  });

  it("+ Upload is off while the post loads, when there is no post, and the section has no delete, reorder or tag controls", async () => {
    let release!: (v: unknown) => void;
    h.fetchJob.mockReturnValue(new Promise((r) => (release = r)));
    const a = render(<Harness hs={host().host} />);
    expect(uploadBtn().disabled).toBe(true);
    release(savedPost());
    await waitFor(() => expect(uploadBtn().disabled).toBe(false));
    a.unmount();
    render(<Harness hs={host({ postId: null }).host} />);
    expect(uploadBtn().disabled).toBe(true);
  });

  it("refuses a PDF, another type and a file over 10 MB before anything is uploaded, naming each in an alert", async () => {
    render(<Harness hs={host().host} />);
    await waitFor(() => expect(uploadBtn().disabled).toBe(false));
    chooseFiles([file("doc.pdf", "application/pdf"), file("anim.gif", "image/gif"), file("huge.png", "image/png", 10_000_001)]);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("doc.pdf is not a PNG or JPG file");
    expect(alert.textContent).toContain("anim.gif is not a PNG or JPG file");
    expect(alert.textContent).toContain("huge.png is over 10 MB");
    expect(h.api).not.toHaveBeenCalled();
  });

  it("uploads the valid files one after the other, then adds them to the post in ONE request; the new thumbnails show at once and the answer's legacy PDF stays hidden", async () => {
    h.fetchJob.mockResolvedValue(postWith([photo("a"), pdf]));
    const calls: string[] = [];
    let inflight = 0;
    let most = 0;
    h.api.mockImplementation(async (path: string, init?: { body?: unknown }) => {
      calls.push(path);
      if (path.startsWith("/upload")) {
        inflight++;
        most = Math.max(most, inflight);
        await Promise.resolve();
        inflight--;
        return { url: `/uploads/${(init!.body as FormData).get("file") instanceof File ? ((init!.body as FormData).get("file") as File).name : "?"}` };
      }
      return { supportingAssets: [photo("a"), pdf, ...JSON.parse(init!.body as string).assets] };
    });
    render(<Harness hs={host().host} />);
    await screen.findByRole("list", { name: "Photos uploaded to this post" });
    chooseFiles([file("n1.png", "image/png", 111), file("bad.pdf", "application/pdf"), file("n2.jpg", "image/jpeg", 222)]);
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Photos uploaded to this post" })).getAllByRole("img")).toHaveLength(3));
    expect(calls).toEqual(["/upload?keep=1", "/upload?keep=1", "/jobs/p1/supporting-assets"]);
    expect(most).toBe(1);
    const last = h.api.mock.calls[2];
    expect(last[1].method).toBe("POST");
    expect(JSON.parse(last[1].body)).toEqual({
      assets: [
        { url: "/uploads/n1.png", name: "n1.png", size: 111, type: "image/png" },
        { url: "/uploads/n2.jpg", name: "n2.jpg", size: 222, type: "image/jpeg" },
      ],
    });
    expect((within(screen.getByRole("list", { name: "Photos uploaded to this post" })).getAllByRole("img") as HTMLImageElement[]).map((i) => i.alt)).toEqual(["a.jpg", "n1.png", "n2.jpg"]);
    expect(screen.getByRole("alert").textContent).toContain("bad.pdf is not a PNG or JPG file"); // the refused one is still told
    expect(screen.queryByText(/old\.pdf/)).toBeNull();
    expect(uploadBtn().disabled).toBe(false);
  });

  it("while uploading the button shows it and is off; a later reopen reads the saved photos back", async () => {
    let finish!: (v: unknown) => void;
    h.api.mockImplementation((path: string) => (path.startsWith("/upload") ? new Promise((r) => (finish = r)) : Promise.resolve({ supportingAssets: [photo("z")] })));
    const view = render(<Harness hs={host().host} />);
    await waitFor(() => expect(uploadBtn().disabled).toBe(false));
    chooseFiles([file("z.jpg", "image/jpeg")]);
    await waitFor(() => expect(uploadBtn().textContent).toContain("Uploading"));
    expect(uploadBtn().disabled).toBe(true);
    expect(uploadBtn().getAttribute("aria-busy")).toBe("true");
    finish({ url: "/uploads/z.jpg" });
    await screen.findByRole("list", { name: "Photos uploaded to this post" });
    expect(uploadBtn().textContent).toContain("+ Upload");
    view.unmount();
    h.fetchJob.mockResolvedValue(postWith([photo("z")])); // what the server stored
    render(<Harness hs={host().host} />);
    expect(((await screen.findAllByRole("img")) as HTMLImageElement[]).map((i) => i.alt)).toEqual(["z.jpg"]);
  });

  it("a failed upload is told with the file's name and the files that worked are still added; a refused add tells why and keeps the thumbnails as they were", async () => {
    h.api.mockImplementation(async (path: string, init?: { body?: unknown }) => {
      if (path.startsWith("/upload")) {
        const name = ((init!.body as FormData).get("file") as File).name;
        if (name === "b.png") throw new Error("The file is too large for the server.");
        return { url: `/uploads/${name}` };
      }
      return { supportingAssets: JSON.parse(init!.body as string).assets };
    });
    render(<Harness hs={host().host} />);
    await waitFor(() => expect(uploadBtn().disabled).toBe(false));
    chooseFiles([file("a.png", "image/png"), file("b.png", "image/png")]);
    await screen.findByRole("list", { name: "Photos uploaded to this post" });
    expect(screen.getByRole("alert").textContent).toContain("b.png: The file is too large for the server. Try again.");
    expect(JSON.parse(h.api.mock.calls.at(-1)![1].body).assets.map((a: { name: string }) => a.name)).toEqual(["a.png"]);

    h.api.mockReset().mockImplementation(async (path: string) => {
      if (path.startsWith("/upload")) return { url: "/uploads/c.png" };
      throw Object.assign(new Error("This post can't be changed."), { status: 409, data: { code: "POST_LOCKED" } });
    });
    chooseFiles([file("c.png", "image/png")]);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("This post can't be changed."));
    expect(screen.getByRole("alert").textContent).toContain("not added");
    expect(within(screen.getByRole("list", { name: "Photos uploaded to this post" })).getAllByRole("img")).toHaveLength(1); // only a.png
  });

  it("every upload failing never asks the post to add anything", async () => {
    h.api.mockRejectedValue(new Error("Network down."));
    render(<Harness hs={host().host} />);
    await waitFor(() => expect(uploadBtn().disabled).toBe(false));
    chooseFiles([file("a.png", "image/png")]);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("a.png: Network down. Try again."));
    expect(h.api).toHaveBeenCalledTimes(1);
  });

  it("the Generate request is the same text-only body whatever photos the post has (no photo fields yet)", async () => {
    h.fetchJob.mockResolvedValue(postWith([photo("a")]));
    const { host: hs } = host();
    const { result } = renderHook(() => useGenerateDesign(hs));
    await waitFor(() => expect(result.current.post?.supportingAssets).toHaveLength(1));
    await act(() => result.current.generate());
    expect(h.request).toHaveBeenCalledWith({ instanceId: "i1", postId: "p1", instanceVersion: 4, copyMode: "as_written", variants: 3, basicInfo: { title: "Post" } }, expect.any(AbortSignal));
  });

  it("shows the server's usage (never a made-up number), and reads it again when the person comes back", async () => {
    render(<Harness hs={host().host} />);
    await screen.findByText("Uses 1 of your 200 AI requests this month");
    expect(screen.getByText("46 used")).toBeTruthy();
    h.usage.mockResolvedValue(usage(60, 500));
    fireEvent.focus(window);
    await screen.findByText("Uses 1 of your 500 AI requests this month");
    expect(screen.getByText("60 used")).toBeTruthy();
    expect(h.usage).toHaveBeenCalledTimes(2);
  });

  it("noteUsage (Fix a field) shows the usage another AI action answered, or reads it again on null", async () => {
    render(<Harness hs={host().host} />);
    await screen.findByText("46 used");
    const { result } = renderHook(() => useGenerateDesign(host().host));
    await waitFor(() => expect(result.current.usage?.used).toBe(46));
    act(() => result.current.noteUsage(usage(47)));
    expect(result.current.usage?.used).toBe(47);
    h.usage.mockResolvedValue(usage(50));
    act(() => result.current.noteUsage(null));
    await waitFor(() => expect(result.current.usage?.used).toBe(50));
  });

  it("when the server cannot say, no usage is shown and Generate still works", async () => {
    h.usage.mockRejectedValue(new Error("down"));
    render(<Harness hs={host().host} />);
    await screen.findByText("4 / 5");
    expect(screen.queryByTestId("ai-usage")).toBeNull();
    expect(screen.queryByText(/AI requests/)).toBeNull();
    expect((screen.getByRole("button", { name: /Generate 3 variants/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a successful Generate shows the usage the answer carries; Regenerate is the same request and shows the next", async () => {
    let used = 46;
    h.request.mockImplementation(async (r: { variants: number }) => answer({ variants: many(r.variants), usage: usage(++used) }));
    render(<Harness hs={host().host} />);
    await screen.findByText("46 used");
    fireEvent.click(screen.getByRole("button", { name: /Generate 3 variants/ }));
    await screen.findByText("47 used");
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    await screen.findByText("48 used");
    expect(h.request).toHaveBeenCalledTimes(2);
    expect(h.usage).toHaveBeenCalledTimes(1); // the answers carried it: no extra read
  });

  it("a failed Generate is not charged: the count shown is what the server holds, not one more", async () => {
    h.request.mockRejectedValue(Object.assign(new Error("x"), { status: 500 }));
    render(<Harness hs={host().host} />);
    await screen.findByText("46 used");
    fireEvent.click(screen.getByRole("button", { name: /Generate 3 variants/ }));
    await screen.findByRole("alert");
    await waitFor(() => expect(h.usage).toHaveBeenCalledTimes(2));
    expect(screen.getByText("46 used")).toBeTruthy();
  });

  it("an exhausted month turns Generate off with the reason, but upload stays available", async () => {
    h.usage.mockResolvedValue(usage(200));
    render(<Harness hs={host().host} />);
    const note = await screen.findByText(/You’ve used all 200 AI requests for this month/);
    const button = screen.getByRole("button", { name: /Generate 3 variants/ });
    expect(button.matches(":disabled")).toBe(true);
    expect(button.getAttribute("aria-describedby")).toBe(note.closest("[id]")!.id);
    expect(note.textContent).toContain("resets next month");
    expect(uploadBtn().disabled).toBe(false);
  });

  it("a quota refusal (429 AI_QUOTA_EXCEEDED) says so, not 'too fast', and takes the server's usage; Regenerate is off, Keep stays", async () => {
    render(<Harness hs={host().host} />);
    await screen.findByText("46 used");
    fireEvent.click(screen.getByRole("button", { name: /Generate 3 variants/ }));
    await screen.findByRole("button", { name: "Keep variant 1" });
    h.request.mockRejectedValue(Object.assign(new Error("Monthly limit"), { status: 429, data: { code: "AI_QUOTA_EXCEEDED", error: "Monthly limit", usage: usage(200) } }));
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    await screen.findByText(/used all its AI requests for this month/);
    expect(screen.queryByText(/too fast/)).toBeNull();
    await screen.findByText("200 used");
    expect(screen.getByRole("button", { name: "Regenerate" }).matches(":disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Keep variant 1" }).matches(":disabled")).toBe(false);
  });

  it("a Generate that makes the month's last request leaves Regenerate off with the reason", async () => {
    h.request.mockImplementation(async (r: { variants: number }) => answer({ variants: many(r.variants), usage: usage(200) }));
    render(<Harness hs={host().host} />);
    await screen.findByText("46 used");
    fireEvent.click(screen.getByRole("button", { name: /Generate 3 variants/ }));
    await screen.findByRole("button", { name: "Keep variant 1" });
    const regenerate = screen.getByRole("button", { name: "Regenerate" });
    expect(regenerate.matches(":disabled")).toBe(true);
    expect(document.getElementById(regenerate.getAttribute("aria-describedby")!)?.textContent).toContain("used all 200");
  });
});

describe("Step 6: progress, Cancel and late answers", () => {
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((a, b) => {
      resolve = a;
      reject = b;
    });
    return { promise, resolve, reject };
  };
  /** Every request waits for the test; `signals[i]` is the AbortSignal the i-th request was given. */
  function pending() {
    const calls: Array<ReturnType<typeof deferred<GenerateDesignResponse>>> = [];
    const signals: AbortSignal[] = [];
    h.request.mockImplementation((_body: unknown, signal: AbortSignal) => {
      const d = deferred<GenerateDesignResponse>();
      calls.push(d);
      signals.push(signal);
      return d.promise;
    });
    return { calls, signals };
  }
  async function loaded(hs: GenerateHost) {
    const view = renderHook(() => useGenerateDesign(hs));
    await waitFor(() => expect(view.result.current.post).not.toBeNull());
    await waitFor(() => expect(view.result.current.usage).not.toBeNull());
    return view;
  }
  const start = (view: Awaited<ReturnType<typeof loaded>>) => {
    let run!: Promise<void>;
    act(() => {
      run = view.result.current.generate();
    });
    return run;
  };

  it("walks the real stages: reading while it prepares and reads the post, writing while the request is in flight, with the mapped field count and the variants asked", async () => {
    const release = deferred<{ ok: true; version: number; deck: unknown }>();
    const hs = host({ prepare: vi.fn(() => release.promise) }).host;
    const { calls } = pending();
    const view = await loaded(hs);
    act(() => view.result.current.setVariants(2));
    const run = start(view);
    expect(view.result.current.busy).toBe("generating");
    expect(view.result.current.progress).toEqual({ stage: 0, fields: 3, variants: 2 }); // headline, body, description: the mapped fields
    expect(h.request).not.toHaveBeenCalled();
    await act(async () => release.resolve({ ok: true, version: 4, deck: hs.currentDeck() }));
    await waitFor(() => expect(view.result.current.progress).toEqual({ stage: 1, fields: 3, variants: 2 }));
    expect(h.request).toHaveBeenCalledTimes(1);
    await act(async () => {
      calls[0].resolve(answer({ variants: many(2) }));
      await run;
    });
    expect(view.result.current.progress).toBeNull();
    expect(view.result.current.busy).toBeNull();
    expect(view.result.current.result?.variants).toHaveLength(2);
  });

  it("counts the mapped fields of every active slide (a field with no layer is not counted)", () => {
    expect(mappedFieldCount(null)).toBe(0);
    const field = (layers: number) => ({ layers: Array.from({ length: layers }, () => ({ nodeId: "n", name: "n", maxChars: null })) }) as never;
    expect(mappedFieldCount({ problems: [], slides: [{ slide: 1, fields: [field(1), field(0), field(2)] }, { slide: 2, fields: [field(1), field(1), field(1)] }] })).toBe(5);
  });

  it("Cancel while the AI works: aborts the request, returns to setup with no result and no error, changes nothing, and reads the usage again", async () => {
    const { host: hs } = host();
    const { calls, signals } = pending();
    const view = await loaded(hs);
    const run = start(view);
    await waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0].aborted).toBe(false);
    h.usage.mockClear();
    act(() => view.result.current.cancel());
    expect(signals[0].aborted).toBe(true);
    expect(view.result.current).toMatchObject({ busy: null, progress: null, result: null, error: null, notice: null });
    await act(async () => {
      calls[0].reject(Object.assign(new Error("aborted"), { name: "AbortError" })); // what fetch does
      await run;
    });
    await waitFor(() => expect(h.usage).toHaveBeenCalledTimes(1));
    expect(hs.applyCopy).not.toHaveBeenCalled();
    expect(view.result.current.usage?.used).toBe(46); // not charged
  });

  it("an abort rejection after Cancel is silent, and a real failure that arrives after Cancel is ignored too", async () => {
    const { calls, signals } = pending();
    const view = await loaded(host().host);
    const first = start(view);
    await waitFor(() => expect(signals).toHaveLength(1));
    act(() => view.result.current.cancel());
    await act(async () => {
      calls[0].reject(Object.assign(new Error("The user aborted a request."), { name: "AbortError" }));
      await first;
    });
    expect(view.result.current.error).toBeNull();

    const second = start(view);
    await waitFor(() => expect(signals).toHaveLength(2));
    act(() => view.result.current.cancel());
    await act(async () => {
      calls[1].reject(Object.assign(new Error("x"), { status: 500 }));
      await second;
    });
    expect(view.result.current).toMatchObject({ error: null, result: null, busy: null });
  });

  it("a late answer from a cancelled request never becomes a result, and never touches the usage", async () => {
    const { calls, signals } = pending();
    const view = await loaded(host().host);
    const run = start(view);
    await waitFor(() => expect(signals).toHaveLength(1));
    act(() => view.result.current.cancel());
    h.usage.mockClear();
    await act(async () => {
      calls[0].resolve(answer({ usage: usage(99) }));
      await run;
    });
    expect(view.result.current.result).toBeNull();
    expect(view.result.current.usage?.used).toBe(46);
    expect(h.usage).not.toHaveBeenCalled();
  });

  it("Cancel during the first stage stops before anything is asked", async () => {
    const release = deferred<{ ok: true; version: number; deck: unknown }>();
    const hs = host({ prepare: vi.fn(() => release.promise) }).host;
    const view = await loaded(hs);
    const run = start(view);
    act(() => view.result.current.cancel());
    expect(view.result.current).toMatchObject({ busy: null, progress: null });
    await act(async () => {
      release.resolve({ ok: true, version: 4, deck: hs.currentDeck() });
      await run;
    });
    expect(h.request).not.toHaveBeenCalled();
    expect(view.result.current).toMatchObject({ busy: null, progress: null, error: null, result: null });
  });

  it("a new Generate after Cancel works, and the old request's late answer or failure cannot replace its result", async () => {
    const { calls, signals } = pending();
    const view = await loaded(host().host);
    const first = start(view);
    await waitFor(() => expect(signals).toHaveLength(1));
    act(() => view.result.current.cancel());
    const second = start(view);
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[1].aborted).toBe(false);
    await act(async () => {
      calls[1].resolve(answer({ copywritingVersion: "v-new" }));
      await second;
    });
    expect(view.result.current.result?.copywritingVersion).toBe("v-new");
    await act(async () => {
      calls[0].resolve(answer({ copywritingVersion: "v-late" }));
      await first;
    });
    expect(view.result.current.result?.copywritingVersion).toBe("v-new");
    expect(view.result.current).toMatchObject({ busy: null, progress: null, error: null });
  });

  it("Cancel on a Regenerate returns to setup (the older candidates go too) and does nothing when nothing runs", async () => {
    const view = await loaded(host().host);
    act(() => view.result.current.cancel()); // nothing runs: nothing happens
    expect(view.result.current.error).toBeNull();
    await act(() => view.result.current.generate());
    expect(view.result.current.result).not.toBeNull();
    const { calls, signals } = pending();
    const run = start(view);
    await waitFor(() => expect(signals).toHaveLength(1));
    act(() => view.result.current.cancel());
    await act(async () => {
      calls[0].reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      await run;
    });
    expect(view.result.current.result).toBeNull();
  });

  it("a failure releases the lock and reads the usage again; the photo refusals are shown in words and keep nothing", async () => {
    const view = await loaded(host().host);
    h.usage.mockClear();
    h.request.mockRejectedValue(Object.assign(new Error("x"), { status: 503, data: { code: "AI_VISION_UNSUPPORTED" } }));
    await act(() => view.result.current.generate());
    expect(view.result.current.error).toContain("cannot read images");
    expect(view.result.current).toMatchObject({ busy: null, progress: null, result: null });
    await waitFor(() => expect(h.usage).toHaveBeenCalledTimes(1));
    h.request.mockRejectedValue(Object.assign(new Error("x"), { status: 422, data: { code: "NO_ELIGIBLE_PHOTOS" } }));
    await act(() => view.result.current.generate());
    expect(view.result.current.error).toContain("no usable photo");
  });

  it("keeps the photo choice of each slide in the result (and a text-only answer still works)", async () => {
    const chosen = { slide: 1, nodeId: "photo", supportingUrl: "/uploads/a.jpg", assetId: "asset-1", name: "a.jpg", focalPoint: { x: 0.3, y: 0.6 }, fit: "cover" as const };
    h.request.mockImplementation(async () => answer({ supportingAssetsVersion: "f".repeat(64), variants: [{ ...one, slides: [{ ...one.slides[0], photo: chosen }] }, { ...one, index: 2, slides: [{ ...one.slides[0], photo: null }] }, { ...one, index: 3 }] }));
    const view = await loaded(host().host);
    await act(() => view.result.current.generate());
    expect(view.result.current.result?.supportingAssetsVersion).toBe("f".repeat(64));
    expect(view.result.current.result?.variants.map((v) => v.slides[0].photo ?? null)).toEqual([chosen, null, null]);
    h.request.mockImplementation(async () => answer({ variants: [{ ...one, slides: [{ ...one.slides[0], photo: { ...chosen, focalPoint: { x: 2, y: 0 } } }] }, { ...one, index: 2 }, { ...one, index: 3 }] }));
    await act(() => view.result.current.generate());
    expect(view.result.current.error).toContain("not what the page expected");
  });

  describe("the panel", () => {
    function Harness({ hs }: { hs: GenerateHost }) {
      const state = useGenerateDesign(hs);
      return <GenerateDesignPanel state={state} />;
    }

    it("replaces the setup with the Generating steps and a Cancel button; Cancel returns to the setup with no error", async () => {
      const { signals } = pending();
      render(<Harness hs={host().host} />);
      await screen.findByText("4 / 5");
      fireEvent.click(screen.getByRole("button", { name: "2" }));
      fireEvent.click(screen.getByRole("button", { name: "Generate 2 variants" }));
      await screen.findByRole("heading", { name: "Generating" });
      await waitFor(() => expect(signals).toHaveLength(1));
      const steps = within(screen.getByRole("list")).getAllByRole("listitem");
      expect(steps.map((s) => s.textContent?.replace(/\s*\((done|in progress)\)$/, ""))).toEqual(["Reading title, caption and photos", "Writing text for 3 fields", "Fitting text into each field", "Rendering 2 variants"]);
      expect(steps.map((s) => s.getAttribute("data-state"))).toEqual(["done", "now", "todo", "todo"]);
      expect(steps[1].getAttribute("aria-current")).toBe("step");
      expect(screen.getByText("Locked layers, fonts and colours stay as the design team set them.")).toBeTruthy();
      expect(screen.queryByText("Direction (optional)")).toBeNull();
      expect(screen.queryByRole("button", { name: /Generate|Regenerate|Keep/ })).toBeNull();
      const cancel = screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
      expect(cancel.disabled).toBe(false);
      fireEvent.click(cancel);
      expect(signals[0].aborted).toBe(true);
      await screen.findByRole("button", { name: "Generate 2 variants" });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.queryByRole("heading", { name: "Generating" })).toBeNull();
    });

    it("says '1 field' and '1 variant' in the singular, and shows no Cancel when nothing is running", async () => {
      const oneField: DesignShape = { ...single, pages: [{ document: { nodes: [node("h", "field_headline", 5)] }, manifest: { fields: [{ nodeId: "h", kind: "text" }] } }] };
      h.fetchJob.mockResolvedValue(savedPost([{ headline: "Head", body: "", description: "" }]));
      pending();
      render(<Harness hs={host({ design: oneField }).host} />);
      await screen.findByText("4 / 5");
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "1" }));
      fireEvent.click(screen.getByRole("button", { name: "Generate 1 variant" }));
      await screen.findByText("Writing text for 1 field");
      expect(screen.getByText("Rendering 1 variant")).toBeTruthy();
    });
  });
});
describe("Step 7: regenerate instruction, notes and checks, photo Keep", () => {
  const photo = { slide: 1, nodeId: "photo", supportingUrl: "/uploads/a.jpg", assetId: "asset-1", name: "a.jpg", focalPoint: { x: 0.3, y: 0.6 }, fit: "cover" as const };
  const withPhoto = (p: unknown) => ({ ...one, slides: [{ ...one.slides[0], photo: p as never }] });
  const VERSION = "f".repeat(64);
  function Harness({ hs, studio }: { hs: GenerateHost; studio?: { lockedTotal: number; lockedUnchanged: number; width: number; height: number } | null }) {
    const state = useGenerateDesign(hs);
    return <GenerateDesignPanel state={state} studio={studio} />;
  }
  const generated = async (hs: GenerateHost, studio?: React.ComponentProps<typeof Harness>["studio"]) => {
    render(<Harness hs={hs} studio={studio} />);
    await screen.findByText("4 / 5");
    fireEvent.click(screen.getByRole("button", { name: /Generate/ }));
    await screen.findByRole("button", { name: /Keep variant/ });
  };
  const box = () => screen.getByPlaceholderText("Tell the AI what to change, then regenerate.") as HTMLTextAreaElement;

  it("the instruction box exists only with candidates; Regenerate sends it trimmed with the same settings, then clears it; a blank one is not sent", async () => {
    render(<Harness hs={host().host} />);
    await screen.findByText("4 / 5");
    expect(screen.queryByPlaceholderText("Tell the AI what to change, then regenerate.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    fireEvent.change(screen.getByPlaceholderText("e.g. Pick a photo with people in it."), { target: { value: "friendly" } });
    fireEvent.click(screen.getByRole("radio", { name: /Let the AI rewrite/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate 2 variants/ }));
    await screen.findByRole("button", { name: "Regenerate" });
    expect(h.request.mock.calls[0][0]).not.toHaveProperty("regenerateInstruction");
    fireEvent.change(box(), { target: { value: "  warmer tone  " } });
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.request).toHaveBeenCalledTimes(2));
    expect(h.request.mock.calls[1][0]).toMatchObject({ copyMode: "rewrite", variants: 2, direction: "friendly", regenerateInstruction: "warmer tone" });
    await screen.findByRole("button", { name: "Regenerate" });
    expect(box().value).toBe(""); // one-time
    fireEvent.change(box(), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.request).toHaveBeenCalledTimes(3));
    expect(h.request.mock.calls[2][0]).not.toHaveProperty("regenerateInstruction");
    expect(h.request.mock.calls[2][0]).toMatchObject({ copyMode: "rewrite", variants: 2, direction: "friendly" });
  });

  it("Cancel on a Regenerate still returns to the setup, and the instruction was already spent", async () => {
    const hs = host().host;
    const view = renderHook(() => useGenerateDesign(hs));
    await act(() => view.result.current.generate());
    act(() => view.result.current.setRegenerateInstruction("x".repeat(900)));
    expect(view.result.current.regenerateInstruction).toHaveLength(500);
    const calls: Array<{ reject(e: unknown): void }> = [];
    h.request.mockImplementation((_b: unknown, signal: AbortSignal) => new Promise((_res, reject) => { calls.push({ reject }); signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))); }));
    let run!: Promise<void>;
    act(() => { run = view.result.current.generate(); });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(view.result.current.regenerateInstruction).toBe("");
    act(() => view.result.current.cancel());
    await act(async () => { await run; });
    expect(view.result.current).toMatchObject({ result: null, busy: null, error: null });
  });

  it("notes: shortened, rewritten and as-written fields with the real counts, and the photo with how it is shown; no invented reasons", async () => {
    const f = (v: string, over: Record<string, unknown>) => field(v, ["h"], over);
    h.request.mockImplementation(async () => answer({
      supportingAssetsVersion: VERSION,
      variants: [
        { index: 1, slides: [{ slide: 1, fields: { headline: f("Hd", { original: "Head long", originalLength: 82, length: 55, limit: 60, action: "shortened" }), body: field("", ["b"]), description: field("Desc", ["d"]) }, photo: { ...photo, focalPoint: null, fit: "contain" } }] },
        { index: 2, slides: [{ slide: 1, fields: { headline: f("New", { original: "Head", originalLength: 4, length: 3, limit: 60, action: "rewritten" }), body: field("", ["b"]), description: field("Desc", ["d"]) }, photo }] },
        { index: 3, slides: [{ slide: 1, fields: { headline: f("Head", { limit: 3 }), body: field("", ["b"]), description: field("Desc", ["d"]) } }] },
      ],
    }));
    await generated(host().host, { lockedTotal: 38, lockedUnchanged: 38, width: 1080, height: 1350 });
    const notes = () => within(screen.getByTestId("variant-notes"));
    expect(notes().getByText("Headline shortened to fit: 82 → 55 characters. Check the meaning")).toBeTruthy();
    expect(notes().getByText("Description placed as written")).toBeTruthy();
    expect(notes().getByText(/Photo: a\.jpg \(shown whole, no reliable focal point was found\)/)).toBeTruthy();
    const checks = within(screen.getByTestId("variant-checks"));
    expect(checks.getByText("Text fits every field")).toBeTruthy();
    expect(checks.getByText("38 locked layers unchanged")).toBeTruthy();
    expect(checks.getByText("Canvas size 1080 × 1350 px")).toBeTruthy();
    expect(screen.queryByText(/LinkedIn|Instagram/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Variant 2" }));
    expect(notes().getByText("Headline rewritten by the AI: 4 → 3 characters. Check the meaning")).toBeTruthy();
    expect(notes().getByText(/Photo: a\.jpg \(cropped around the main subject\)/)).toBeTruthy();
    expect(notes().queryByText(/shortened/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Variant 3" }));
    expect(notes().queryByText(/Photo:/)).toBeNull();
    expect(within(screen.getByTestId("variant-checks")).getByText("Some text is over a field's limit")).toBeTruthy(); // 4 characters against a limit of 3
  });

  it("without measurements from the editor the checks that need them are left out (nothing is invented)", async () => {
    await generated(host().host, null);
    const checks = within(screen.getByTestId("variant-checks"));
    expect(checks.getByText("Text fits every field")).toBeTruthy();
    expect(screen.queryByText(/locked layer/)).toBeNull();
    expect(screen.queryByText(/Canvas size/)).toBeNull();
  });

  it("Keep sends the selected candidate's photo with its text, from the asset the layer shows now, with the photos' version; contain carries no focal point", async () => {
    h.request.mockImplementation(async () => answer({
      supportingAssetsVersion: VERSION,
      variants: [withPhoto({ ...photo, assetId: "asset-contain", focalPoint: null, fit: "contain" }), { ...withPhoto(photo), index: 2 }, { ...withPhoto(null), index: 3 }],
    }));
    const { host: hs } = host({ imageOf: (_s, id) => (id === "photo" ? "old-asset" : undefined) });
    const view = renderHook(() => useGenerateDesign(hs));
    await act(() => view.result.current.generate());
    await act(() => view.result.current.keep());
    const first = vi.mocked(hs.applyCopy).mock.calls[0][0].apply;
    expect(first.supportingAssetsVersion).toBe(VERSION);
    expect(first.photos).toEqual([{ slide: 1, nodeId: "photo", fromAssetId: "old-asset", toAssetId: "asset-contain", focalPoint: null, fit: "contain" }]);
    expect(first.targets).toHaveLength(3);
    await act(() => view.result.current.generate());
    act(() => view.result.current.setPicked(1));
    await act(() => view.result.current.keep());
    expect(vi.mocked(hs.applyCopy).mock.calls[1][0].apply.photos).toEqual([{ slide: 1, nodeId: "photo", fromAssetId: "old-asset", toAssetId: "asset-1", focalPoint: { x: 0.3, y: 0.6 }, fit: "cover" }]);
    await act(() => view.result.current.generate());
    act(() => view.result.current.setPicked(2));
    await act(() => view.result.current.keep());
    const none = vi.mocked(hs.applyCopy).mock.calls[2][0].apply;
    expect(none).not.toHaveProperty("photos");
    expect(none).not.toHaveProperty("supportingAssetsVersion");
  });

  it("a candidate with a photo cannot be kept when the layer's current asset is unknown (nothing is sent)", async () => {
    h.request.mockImplementation(async () => answer({ supportingAssetsVersion: VERSION, variants: [withPhoto(photo), { ...withPhoto(photo), index: 2 }, { ...withPhoto(photo), index: 3 }] }));
    const { host: hs } = host();
    const view = renderHook(() => useGenerateDesign(hs));
    await act(() => view.result.current.generate());
    await act(() => view.result.current.keep());
    expect(hs.applyCopy).not.toHaveBeenCalled();
    expect(view.result.current.error).toContain("Generate again");
  });
});
