// @vitest-environment jsdom
// AI Generate tab: what it shows, what it sends and how a suggestion reaches the design. Only the network call, the toast and
// the editor behind the panel are stand-ins; the panel itself and its session are real.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({
  generate: vi.fn(),
  genImage: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));
vi.mock("@/lib/aiGenerate", async (orig) => ({ ...(await orig<typeof import("@/lib/aiGenerate")>()), generateText: h.generate, generateImage: h.genImage }));

import { AiGeneratePanel, type AiEditorBridge } from "./AiGeneratePanel";
import type { AiCapture } from "@/lib/aiGenerate";

const SUGGESTIONS = [{ id: "s1", text: "One" }, { id: "s2", text: "Two" }, { id: "s3", text: "Three" }];
const LAYER: AiCapture = {
  target: { mode: "layer", slideId: "sa", layerId: "t1", layerType: "text", layerName: "Title", layerText: "Old" },
  context: { selectedLayer: { id: "t1", type: "text", text: "Old" }, slide: { id: "sa", texts: [] } },
};
const NEW: AiCapture = { target: { mode: "new", slideId: "sa" }, context: { slide: { id: "sa", texts: ["Other"] } } };

function setup(first: AiCapture = NEW) {
  const state = { capture: first, valid: { valid: true } as { valid: boolean; reason?: string } };
  const bridge: AiEditorBridge & { onApplyToLayer: ReturnType<typeof vi.fn>; onAddTextLayer: ReturnType<typeof vi.fn> } = {
    capture: () => state.capture,
    checkTarget: () => state.valid,
    onApplyToLayer: vi.fn(() => ({ ok: true as const })),
    onAddTextLayer: vi.fn(() => ({ ok: true as const })),
  };
  const user = userEvent.setup();
  const view = render(<AiGeneratePanel bridge={bridge} />);
  return { state, bridge, user, view };
}
const prompt = () => screen.getByLabelText("What should it say?") as HTMLTextAreaElement;
const generateButton = () => screen.getByRole("button", { name: /generate text|generating/i });
async function generated(user: ReturnType<typeof userEvent.setup>, text = "Spring sale") {
  await user.type(prompt(), text);
  await user.click(generateButton());
  await screen.findByText("3 suggestions");
}
const card = (n: number) => screen.getByText(`Option ${n}`).closest("li")!;

beforeEach(() => {
  h.generate.mockReset().mockResolvedValue(SUGGESTIONS);
  h.genImage.mockReset();
  Object.values(h.toast).forEach((f) => f.mockReset());
});
afterEach(cleanup);

describe("the form", () => {
  it("opens with the copy, the defaults and the footer", () => {
    setup();
    expect(screen.getByText("What should it say?")).toBeTruthy();
    expect(screen.getByText("0 / 300")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Text" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Headline" }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByLabelText("Tone") as HTMLSelectElement).value).toBe("professional");
    expect((screen.getByLabelText("Length") as HTMLSelectElement).value).toBe("short");
    expect(screen.getByText("AI-generated copy can contain mistakes. Review before publishing.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/credit|billing/i);
    expect((generateButton() as HTMLButtonElement).disabled).toBe(true); // nothing to say yet
  });

  it("has an Image mode that is available (no Soon badge) and sends no text request when opened", async () => {
    const { user } = setup();
    const image = screen.getByRole("button", { name: "Image" }) as HTMLButtonElement;
    expect(image.disabled).toBe(false);
    expect(document.body.textContent).not.toContain("Soon");
    await user.click(image);
    expect(h.generate).not.toHaveBeenCalled();
    expect(h.genImage).not.toHaveBeenCalled();
  });

  it("stops the prompt at 300 characters and counts them", async () => {
    const { user } = setup();
    expect(prompt().maxLength).toBe(300);
    await user.click(prompt());
    await user.paste("x".repeat(400));
    expect(prompt().value).toHaveLength(300);
    expect(screen.getByText("300 / 300")).toBeTruthy();
  });

  it("sends the prompt, the chosen settings and the focused context", async () => {
    const { user } = setup(LAYER);
    await user.type(prompt(), "  Spring sale ");
    await user.click(screen.getByRole("button", { name: "CTA" }));
    await user.selectOptions(screen.getByLabelText("Tone"), "persuasive");
    await user.selectOptions(screen.getByLabelText("Length"), "long");
    await user.click(generateButton());
    await screen.findByText("3 suggestions");
    expect(h.generate).toHaveBeenCalledTimes(1);
    expect(h.generate).toHaveBeenCalledWith({ prompt: "Spring sale", type: "cta", tone: "persuasive", length: "long", context: LAYER.context });
  });

  it("ignores a second click while a request runs, shows it is busy and keeps the inputs", async () => {
    let done!: (v: unknown) => void;
    h.generate.mockReturnValue(new Promise((r) => { done = r; }));
    const { user } = setup();
    await user.type(prompt(), "Spring");
    await user.click(generateButton());
    const busy = generateButton() as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status", { name: "Generating" })).toBeTruthy();
    await user.click(busy);
    expect(h.generate).toHaveBeenCalledTimes(1);
    expect(prompt().value).toBe("Spring");
    done(SUGGESTIONS);
    await screen.findByText("3 suggestions");
    expect((generateButton() as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("suggestions", () => {
  it("shows exactly three cards and copies only the text", async () => {
    const { user } = setup();
    await generated(user);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(within(card(2)).getByText("Two")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Copy option 2" }));
    expect(await navigator.clipboard.readText()).toBe("Two");
  });

  it("names the apply button after the selection at generation time", async () => {
    const a = setup(LAYER);
    await generated(a.user);
    expect(screen.getAllByRole("button", { name: "Apply to layer" })).toHaveLength(3);
    cleanup();
    const b = setup(NEW);
    await generated(b.user);
    expect(screen.getAllByRole("button", { name: "Add as text layer" })).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Apply to layer" })).toBeNull();
    cleanup();
    const c = setup({ target: { mode: "new", slideId: "sa", layerId: "r", layerType: "rect" }, context: {} }); // a shape was selected
    await generated(c.user);
    expect(screen.getAllByRole("button", { name: "Add as text layer" })).toHaveLength(3);
  });

  it("keeps the suggestions on the layer they were written for when the selection moves on", async () => {
    const { user, state, bridge } = setup(LAYER);
    await generated(user);
    state.capture = { target: { mode: "layer", slideId: "sb", layerId: "t9", layerType: "text", layerName: "Other", layerText: "" }, context: {} };
    await user.click(within(card(1)).getByRole("button", { name: "Apply to layer" }));
    expect(bridge.onApplyToLayer).toHaveBeenCalledWith(LAYER.target, "One");
    expect(bridge.onAddTextLayer).not.toHaveBeenCalled();
  });

  it("marks the applied card, keeps the others usable and confirms with a toast", async () => {
    const { user, bridge } = setup(LAYER);
    await generated(user);
    await user.click(within(card(1)).getByRole("button", { name: "Apply to layer" }));
    expect(h.toast.success).toHaveBeenCalledWith("Title updated");
    const applied = within(card(1)).getByRole("button", { name: "Applied" }) as HTMLButtonElement;
    expect(applied.disabled).toBe(true);
    expect(card(1).dataset.applied).toBe("true");
    expect((within(card(2)).getByRole("button", { name: "Apply to layer" }) as HTMLButtonElement).disabled).toBe(false);
    await user.click(within(card(2)).getByRole("button", { name: "Apply to layer" }));
    expect(bridge.onApplyToLayer).toHaveBeenLastCalledWith(LAYER.target, "Two");
    expect(card(1).dataset.applied).toBeUndefined();
  });

  it("says Text layer added for a new layer, and a plain fallback name for a nameless layer", async () => {
    const a = setup(NEW);
    await generated(a.user);
    await a.user.click(within(card(3)).getByRole("button", { name: "Add as text layer" }));
    expect(a.bridge.onAddTextLayer).toHaveBeenCalledWith(NEW.target, "Three");
    expect(h.toast.success).toHaveBeenLastCalledWith("Text layer added");
    cleanup();
    const b = setup({ target: { mode: "layer", slideId: "sa", layerId: "t1", layerType: "text" }, context: {} });
    await generated(b.user);
    await b.user.click(within(card(1)).getByRole("button", { name: "Apply to layer" }));
    expect(h.toast.success).toHaveBeenLastCalledWith("Text layer updated");
  });

  it("does not mark a card applied when the editor refuses", async () => {
    const { user, bridge } = setup(NEW);
    bridge.onAddTextLayer.mockReturnValue({ ok: false, message: "This design has reached its text limit." });
    await generated(user);
    await user.click(within(card(1)).getByRole("button", { name: "Add as text layer" }));
    expect(h.toast.error).toHaveBeenCalledWith("This design has reached its text limit.");
    expect(within(card(1)).queryByRole("button", { name: "Applied" })).toBeNull();
  });

  it("disables Apply to layer for a stale layer, says why, and still offers Add as text layer", async () => {
    const { user, state, bridge } = setup(LAYER);
    await generated(user);
    state.valid = { valid: false, reason: '"Title" was deleted, so there is nothing to replace.' };
    // the panel re-reads the layer on its next render
    await user.type(prompt(), "!");
    expect(screen.getByText(/was deleted, so there is nothing to replace/)).toBeTruthy();
    for (const b of screen.getAllByRole("button", { name: "Apply to layer" })) expect((b as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(card(2)).getByRole("button", { name: "Add as text layer" }));
    expect(bridge.onAddTextLayer).toHaveBeenCalledWith(LAYER.target, "Two");
    expect(bridge.onApplyToLayer).not.toHaveBeenCalled();
    expect(within(card(2)).getByRole("button", { name: "Applied" })).toBeTruthy();
  });

  it("Regenerate asks again with the same settings and a fresh capture, and replaces the cards", async () => {
    const { user, state } = setup(NEW);
    await generated(user);
    h.generate.mockResolvedValue([{ id: "n1", text: "Fresh 1" }, { id: "n2", text: "Fresh 2" }, { id: "n3", text: "Fresh 3" }]);
    state.capture = LAYER;
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await screen.findByText("Fresh 1");
    expect(h.generate).toHaveBeenCalledTimes(2);
    expect(h.generate).toHaveBeenLastCalledWith({ prompt: "Spring sale", type: "headline", tone: "professional", length: "short", context: LAYER.context });
    expect(screen.queryByText("One")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Apply to layer" })).toHaveLength(3); // bound to the new capture
  });
});

describe("errors", () => {
  const fail = (code: string | null, status = 500) =>
    h.generate.mockRejectedValue(code === null ? new TypeError("Failed to fetch") : Object.assign(new Error("raw"), { status, data: { code, error: "raw provider words" } }));

  it.each([
    ["AI_DISABLED", 503, /switched off/],
    ["AI_NOT_CONFIGURED", 503, /isn't set up/],
    ["AI_TIMEOUT", 504, /in time/],
    ["AI_RATE_LIMITED", 429, /lot of requests/],
    ["AI_PROVIDER_UNAVAILABLE", 503, /isn't available/],
    ["AI_INVALID_RESPONSE", 502, /couldn't use/],
    ["AI_EMPTY_RESULT", 502, /didn't return any text/],
    ["INVALID_REQUEST", 400, /wasn't valid/],
    ["WORKSPACE_FORBIDDEN", 403, /don't have access/],
    ["AI_GENERATION_FAILED", 500, /Something went wrong/],
  ] as const)("shows a safe message for %s", async (code, status, message) => {
    fail(code, status);
    const { user } = setup();
    await user.type(prompt(), "Spring");
    await user.click(generateButton());
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Couldn't generate text")).toBeTruthy();
    expect(alert.textContent).toMatch(message);
    expect(alert.textContent).not.toContain("raw");
  });

  it("covers a lost session and a network failure", async () => {
    h.generate.mockRejectedValue(Object.assign(new Error("401 error"), { status: 401, data: {} }));
    const a = setup();
    await a.user.type(prompt(), "Spring");
    await a.user.click(generateButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(/Sign in again/);
    cleanup();
    fail(null);
    const b = setup();
    await b.user.type(prompt(), "Spring");
    await b.user.click(generateButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(/connection/);
  });

  it("keeps the prompt, the settings and the earlier suggestions, and Try again retries", async () => {
    const { user } = setup();
    await user.type(prompt(), "Spring");
    await user.click(screen.getByRole("button", { name: "Caption" }));
    await user.selectOptions(screen.getByLabelText("Tone"), "casual");
    await user.click(generateButton());
    await screen.findByText("3 suggestions");
    fail("AI_TIMEOUT", 504);
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await screen.findByRole("alert");
    expect(prompt().value).toBe("Spring");
    expect(screen.getByRole("button", { name: "Caption" }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByLabelText("Tone") as HTMLSelectElement).value).toBe("casual");
    expect(screen.getByText("One")).toBeTruthy(); // the earlier valid suggestions stay

    h.generate.mockResolvedValue([{ id: "n1", text: "Again 1" }, { id: "n2", text: "Again 2" }, { id: "n3", text: "Again 3" }]);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Again 1");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(h.generate).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: "Spring", type: "caption", tone: "casual", length: "short" }));
  });

  it("puts the error where the suggestions would be when there are none, and Edit prompt focuses the prompt", async () => {
    fail("AI_EMPTY_RESULT", 502);
    const { user } = setup();
    await user.type(prompt(), "Spring");
    await user.click(generateButton());
    await screen.findByRole("alert");
    expect(screen.queryByText(/suggestions$/)).toBeNull();
    (document.activeElement as HTMLElement).blur();
    await user.click(screen.getByRole("button", { name: "Edit prompt" }));
    await waitFor(() => expect(document.activeElement).toBe(prompt()));
    expect(prompt().value).toBe("Spring");
  });
});


// -- Image mode ----------------------------------------------------------------------------------------------
import { useAiGenerateSession } from "./AiGeneratePanel";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const previews = () => [0, 1, 2, 3].map(() => ({ dataUrl: PNG, width: 1024, height: 1024, mimeType: "image/png" as const, bytes: 8 }));
const reject = (code: string, status: number) => Object.assign(new Error("raw provider words"), { status, data: { code, error: "raw provider words" } });

describe("Image mode", () => {
  let n = 0;
  let created: string[];
  let revoked: string[];
  beforeEach(() => {
    n = 0;
    created = [];
    revoked = [];
    URL.createObjectURL = vi.fn(() => { const u = `blob:preview-${++n}`; created.push(u); return u; });
    URL.revokeObjectURL = vi.fn((u: string) => { revoked.push(u); });
    h.genImage.mockResolvedValue(previews());
  });

  const imageBridge = (over: Partial<AiEditorBridge> = {}): AiEditorBridge => ({
    capture: () => NEW,
    checkTarget: () => ({ valid: true }),
    onApplyToLayer: () => ({ ok: true }),
    onAddTextLayer: () => ({ ok: true }),
    checkImageBackground: () => ({ valid: true }),
    onApplyImageBackground: vi.fn(async () => ({ ok: true as const })),
    ...over,
  });
  function openImage(bridge: AiEditorBridge = imageBridge()) {
    const user = userEvent.setup();
    const view = render(<AiGeneratePanel bridge={bridge} />);
    return { user, view, bridge };
  }
  const imgPrompt = () => screen.getByLabelText("Describe the image") as HTMLTextAreaElement;
  const makeButton = () => screen.getByRole("button", { name: /generate images|generating images/i }) as HTMLButtonElement;
  const tiles = () => screen.getAllByRole("button", { name: /^Variation \d$/ });
  async function start(user: ReturnType<typeof userEvent.setup>, text = "A calm lake at dawn") {
    await user.click(screen.getByRole("button", { name: "Image" }));
    await user.type(imgPrompt(), text);
    await user.click(makeButton());
  }

  it("opens empty: label, no placeholder, counter, Photo and 1:1 chosen, Generate disabled until there is a prompt", async () => {
    const { user } = openImage();
    await user.click(screen.getByRole("button", { name: "Image" }));
    expect(screen.getByRole("button", { name: "Image" }).getAttribute("aria-pressed")).toBe("true");
    expect(imgPrompt().placeholder).toBe("");
    expect(imgPrompt().maxLength).toBe(300);
    expect(screen.getByText("0 / 300")).toBeTruthy();
    for (const [name, on] of [["Photo", "true"], ["Illustration", "false"], ["3D", "false"], ["Minimal", "false"], ["1:1", "true"], ["4:5", "false"], ["9:16", "false"], ["16:9", "false"]]) {
      expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe(on);
    }
    expect(makeButton().disabled).toBe(true);
    await user.type(imgPrompt(), "   ");
    expect(makeButton().disabled).toBe(true); // blanks are not a prompt
    expect(screen.queryByText(/variations/)).toBeNull();
  });

  it("sends the trimmed prompt, style and ratio, shows the generating state, then four selectable variations (first chosen)", async () => {
    let done!: (v: unknown) => void;
    h.genImage.mockReturnValue(new Promise((r) => { done = r; }));
    const { user } = openImage();
    await user.click(screen.getByRole("button", { name: "Image" }));
    await user.type(imgPrompt(), "  A calm lake ");
    await user.click(screen.getByRole("button", { name: "Illustration" }));
    await user.click(screen.getByRole("button", { name: "16:9" }));
    await user.click(makeButton());
    expect(h.genImage).toHaveBeenCalledWith({ prompt: "A calm lake", style: "Illustration", aspectRatio: "16:9" }, expect.any(AbortSignal));
    expect(makeButton().disabled).toBe(true);
    expect(makeButton().textContent).toContain("Generating images…");
    expect(screen.getByText("Creating 4 variations…")).toBeTruthy();
    expect(screen.getAllByTestId("image-skeleton")).toHaveLength(4);
    expect(imgPrompt().disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Photo" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Text" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Use as background/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("progressbar")).toBeTruthy();
    done(previews());
    await screen.findByText("4 variations");
    expect(tiles()).toHaveLength(4);
    expect(created).toHaveLength(4);
    expect(tiles().map((t) => t.getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false"]);
    await user.click(tiles()[2]);
    expect(tiles().map((t) => t.getAttribute("aria-pressed"))).toEqual(["false", "false", "true", "false"]);
    expect(h.genImage).toHaveBeenCalledTimes(1); // selecting is local
  });

  it("Cancel aborts, returns to the editable form with the prompt and settings kept, and a late answer is ignored", async () => {
    let done!: (v: unknown) => void;
    let signal!: AbortSignal;
    h.genImage.mockImplementation((_req: unknown, s: AbortSignal) => { signal = s; return new Promise((r) => { done = r; }); });
    const { user } = openImage();
    await start(user);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(signal.aborted).toBe(true);
    expect(imgPrompt().disabled).toBe(false);
    expect(imgPrompt().value).toBe("A calm lake at dawn");
    expect(screen.queryByText(/variations/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    done(previews()); // arrives after the cancel
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByText("4 variations")).toBeNull();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(h.toast.error).not.toHaveBeenCalled();
    h.genImage.mockImplementation((_req: unknown, s: AbortSignal) => new Promise((_r, rej) => s.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))));
    await user.click(makeButton());
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await Promise.resolve();
    expect(screen.queryByRole("alert")).toBeNull(); // an abort is a cancellation, not an error
  });

  it("Regenerate revokes the old previews first and a superseded response never lands", async () => {
    const { user } = openImage();
    await start(user);
    await screen.findByText("4 variations");
    const first = [...created];
    let late!: (v: unknown) => void;
    h.genImage.mockReturnValueOnce(new Promise((r) => { late = r; }));
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(revoked).toEqual(first);
    expect(screen.getByText("Creating 4 variations…")).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: /^Variation \d$/ })).toHaveLength(0);
    late(previews());
    await screen.findByText("4 variations");
    expect(created).toHaveLength(8);
    expect(h.genImage).toHaveBeenCalledTimes(2);
  });

  it("an older request answered after a newer one began is dropped without creating URLs", async () => {
    const resolvers: Array<(v: unknown) => void> = [];
    h.genImage.mockImplementation(() => new Promise((r) => { resolvers.push(r); }));
    const { user } = openImage();
    await start(user);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(makeButton()); // request 2
    resolvers[0](previews()); // request 1 answers late
    await Promise.resolve();
    await Promise.resolve();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    resolvers[1](previews());
    await screen.findByText("4 variations");
    expect(created).toHaveLength(4);
  });

  it("revokes every preview and aborts on unmount", async () => {
    let signal!: AbortSignal;
    const { user, view } = openImage();
    await start(user);
    await screen.findByText("4 variations");
    const urls = [...created];
    view.unmount();
    expect(revoked).toEqual(expect.arrayContaining(urls));
    cleanup();
    h.genImage.mockImplementation((_req: unknown, s: AbortSignal) => { signal = s; return new Promise(() => {}); });
    const again = openImage();
    await start(again.user);
    again.view.unmount();
    expect(signal.aborted).toBe(true);
  });

  it("a rejected prompt shows its own card with the exact copy and no grid, actions or toast; inputs stay editable", async () => {
    h.genImage.mockRejectedValue(reject("AI_PROMPT_REJECTED", 422));
    const { user } = openImage();
    await start(user);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("This prompt can't be used")).toBeTruthy();
    expect(within(alert).getByText("We couldn't create images from this description. Try rewording it.")).toBeTruthy();
    expect(within(alert).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Describe the scene, not a person or brand",
      "Avoid logos or copyrighted characters",
      "Keep it under 300 characters",
    ]);
    expect(alert.textContent).not.toContain("raw");
    expect(screen.queryByText(/variations/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Use as background/ })).toBeNull();
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(imgPrompt().disabled).toBe(false);
    expect(imgPrompt().value).toBe("A calm lake at dawn");
    expect(document.body.textContent).not.toMatch(/credit/i);
  });

  it("Try again re-requests with the same settings and clears the error", async () => {
    h.genImage.mockRejectedValueOnce(reject("AI_PROMPT_REJECTED", 422));
    const { user } = openImage();
    await start(user);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByText("4 variations");
    expect(h.genImage).toHaveBeenCalledTimes(2);
    expect(h.genImage).toHaveBeenLastCalledWith({ prompt: "A calm lake at dawn", style: "Photo", aspectRatio: "1:1" }, expect.any(AbortSignal));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Edit prompt clears the error card (no results, no toast), focuses the prompt and keeps prompt and settings", async () => {
    h.genImage.mockRejectedValueOnce(reject("AI_PROMPT_REJECTED", 422));
    const { user } = openImage();
    await user.click(screen.getByRole("button", { name: "Image" }));
    await user.type(imgPrompt(), "A calm lake");
    await user.click(screen.getByRole("button", { name: "3D" }));
    await user.click(screen.getByRole("button", { name: "9:16" }));
    await user.click(makeButton());
    await user.click(await screen.findByRole("button", { name: "Edit prompt" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/variations/)).toBeNull();
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(h.genImage).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(imgPrompt());
    expect(imgPrompt().value).toBe("A calm lake");
    expect(screen.getByRole("button", { name: "3D" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "9:16" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("while generating the prompt, counter and chips are dimmed as well as disabled", async () => {
    h.genImage.mockReturnValue(new Promise(() => {}));
    const { user } = openImage();
    await start(user);
    expect(imgPrompt().className).toContain("opacity-50");
    expect(screen.getByText("19 / 300").className).toContain("opacity-50");
    for (const name of ["Photo", "Illustration", "1:1", "16:9"]) {
      const chip = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(chip.disabled).toBe(true);
      expect(chip.className).toContain("opacity-50");
    }
  });

  it("the square icon beside Use as background is the inert rotate glyph, not a control", async () => {
    const { user } = openImage();
    await start(user);
    await screen.findByText("4 variations");
    const use = screen.getByRole("button", { name: /Use as background/ });
    const square = use.nextElementSibling as HTMLElement;
    expect(square.tagName).toBe("SPAN");
    expect(square.getAttribute("aria-hidden")).toBe("true");
    expect(square.querySelector("svg")?.getAttribute("class")).toContain("lucide-rotate-cw");
    expect(use.querySelector("svg")?.getAttribute("class")).toContain("lucide-image");
    expect(within(square).queryByRole("button")).toBeNull();
    expect(square.getAttribute("tabindex")).toBeNull();
  });

  it("any other failure reuses the card with a safe message and never shows the raw answer", async () => {
    h.genImage.mockRejectedValue(reject("AI_TIMEOUT", 504));
    const { user } = openImage();
    await start(user);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Couldn't generate images")).toBeTruthy();
    expect(alert.textContent).toMatch(/in time/);
    expect(alert.textContent).not.toContain("raw");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(within(alert).getByRole("button", { name: "Edit prompt" })).toBeTruthy();
  });

  it("an undecodable preview shows an error and leaks no object URL", async () => {
    h.genImage.mockResolvedValue(previews().map((p, i) => (i === 2 ? { ...p, dataUrl: "data:image/png;base64,@@@" } : p)));
    const { user } = openImage();
    await start(user);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/couldn't use/);
    expect(revoked.sort()).toEqual([...created].sort());
    expect(screen.queryByText("4 variations")).toBeNull();
  });

  it("Use as background hands the SELECTED PNG to the editor and confirms only after it resolves", async () => {
    let finish!: (v: { ok: true }) => void;
    const apply = vi.fn(() => new Promise<{ ok: true }>((r) => { finish = r; }));
    const { user } = openImage(imageBridge({ onApplyImageBackground: apply }));
    await start(user);
    await screen.findByText("4 variations");
    await user.click(tiles()[1]);
    await user.click(screen.getByRole("button", { name: /Use as background/ }));
    expect(apply).toHaveBeenCalledTimes(1);
    expect((apply.mock.calls[0] as unknown as [Blob])[0]).toBeInstanceOf(Blob);
    expect(h.toast.success).not.toHaveBeenCalled(); // still working
    const busy = screen.getByRole("button", { name: /Use as background/ }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.textContent).toContain("Use as background");
    expect(busy.textContent).not.toContain("Updating…");
    finish({ ok: true });
    await waitFor(() => expect((screen.getByRole("button", { name: /Use as background/ }) as HTMLButtonElement).disabled).toBe(false));
    expect(h.toast.success).not.toHaveBeenCalled(); // the success pill belongs to the editor, over the canvas
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(tiles()).toHaveLength(4);
  });

  it("a failed apply shows a safe error, keeps the previews and the selection, and can be retried", async () => {
    const apply = vi.fn(async () => ({ ok: false as const, message: "Couldn't save the background. Try again." }));
    const { user } = openImage(imageBridge({ onApplyImageBackground: apply }));
    await start(user);
    await screen.findByText("4 variations");
    await user.click(tiles()[3]);
    await user.click(screen.getByRole("button", { name: /Use as background/ }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Couldn't save the background. Try again."));
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(tiles()[3].getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByRole("button", { name: /Use as background/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a bridge that throws is a safe error too", async () => {
    const apply = vi.fn(async () => { throw new Error("secret internals"); });
    const { user } = openImage(imageBridge({ onApplyImageBackground: apply }));
    await start(user);
    await screen.findByText("4 variations");
    await user.click(screen.getByRole("button", { name: /Use as background/ }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Couldn't update the background. Try again."));
  });

  it("when the design has no eligible background the button is disabled and the reason is announced with it", async () => {
    const { user } = openImage(imageBridge({ checkImageBackground: () => ({ valid: false, reason: "This template has no replaceable background image layer." }) }));
    await start(user);
    await screen.findByText("4 variations");
    const button = screen.getByRole("button", { name: /Use as background/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const reason = screen.getByText("This template has no replaceable background image layer.");
    expect(button.getAttribute("aria-describedby")).toBe(reason.id);
  });

  it("an editor without background support says so instead of failing silently", async () => {
    const { user } = openImage({ capture: () => NEW, checkTarget: () => ({ valid: true }), onApplyToLayer: () => ({ ok: true }), onAddTextLayer: () => ({ ok: true }) });
    await start(user);
    await screen.findByText("4 variations");
    expect((screen.getByRole("button", { name: /Use as background/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/isn't available here/)).toBeTruthy();
  });

  it("one session feeds two mounted panels (desktop aside and mobile sheet) and survives a remount", async () => {
    function Both() {
      const session = useAiGenerateSession();
      return (<><div data-testid="a"><AiGeneratePanel session={session} bridge={imageBridge()} /></div><div data-testid="b"><AiGeneratePanel session={session} bridge={imageBridge()} /></div></>);
    }
    const user = userEvent.setup();
    render(<Both />);
    await user.click(within(screen.getByTestId("a")).getByRole("button", { name: "Image" }));
    expect(within(screen.getByTestId("b")).getByRole("button", { name: "Image" }).getAttribute("aria-pressed")).toBe("true");
    await user.type(within(screen.getByTestId("a")).getByLabelText("Describe the image"), "Lake");
    expect((within(screen.getByTestId("b")).getByLabelText("Describe the image") as HTMLTextAreaElement).value).toBe("Lake");
    await user.click(within(screen.getByTestId("b")).getByRole("button", { name: /Generate images/ }));
    await waitFor(() => expect(within(screen.getByTestId("a")).getByText("4 variations")).toBeTruthy());
    expect(h.genImage).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(4); // one set of previews, not one per panel
  });

  it("leaves Text mode exactly as it was: switching modes keeps both sides, and Text still sends only text requests", async () => {
    const { user } = setup();
    await generated(user, "Headline please");
    await user.click(screen.getByRole("button", { name: "Image" }));
    await user.click(screen.getByRole("button", { name: "Text" }));
    expect(prompt().value).toBe("Headline please");
    expect(screen.getByText("3 suggestions")).toBeTruthy();
    expect(h.genImage).not.toHaveBeenCalled();
  });
});