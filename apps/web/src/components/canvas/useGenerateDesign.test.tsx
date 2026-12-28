// @vitest-environment jsdom
// Generate Design's page logic: the real hook and panel, with the network (the API, the post) and the editor's host as spies.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { DesignShape, MapNode, MapPage } from "@/lib/copyMapping";
import type { GenerateDesignResponse } from "@/lib/generateDesign";
import { GenerateDesignPanel } from "./GenerateDesignPanel";
import { useGenerateDesign, type GenerateHost } from "./useGenerateDesign";

const h = vi.hoisted(() => ({ request: vi.fn(), fetchJob: vi.fn() }));
vi.mock("@/lib/generateDesign", async (orig) => ({ ...(await orig<typeof import("@/lib/generateDesign")>()), requestGenerateDesign: h.request }));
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

beforeEach(() => {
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
    expect(h.request).toHaveBeenCalledWith({ instanceId: "i1", postId: "p1", instanceVersion: 4, copyMode: "rewrite", variants: 2, direction: "friendly", basicInfo: { title: "Post" } });
    expect(result.current.result?.copywritingVersion).toBe("v-1");
    expect(hs.applyCopy).not.toHaveBeenCalled();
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

  it("has the spec's sections in order, with the helper copy, the default setup and no photo controls, usage or mockup labels", async () => {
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
    expect(screen.getByText("Photo selection isn’t available yet. Pictures stay as they are in the design.")).toBeTruthy();
    expect(screen.getByPlaceholderText("e.g. Pick a photo with people in it.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Generate 3 variants" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "3" }).getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".dropzone, input[type=file], img")).toBeNull();
    for (const gone of [/Setup/, /Candidates/, /Usage/i, /quota/i, /field_photo/]) expect(screen.queryByText(gone)).toBeNull();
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
