// @vitest-environment jsdom
// AI Generate tab: what it shows, what it sends and how a suggestion reaches the design. Only the network call, the toast and
// the editor behind the panel are stand-ins; the panel itself and its session are real.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({
  generate: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));
vi.mock("@/lib/aiGenerate", async (orig) => ({ ...(await orig<typeof import("@/lib/aiGenerate")>()), generateText: h.generate }));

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

  it("shows Image as Soon and never sends a request for it", async () => {
    const { user } = setup();
    const image = screen.getByRole("button", { name: /Image/ }) as HTMLButtonElement;
    expect(image.disabled).toBe(true);
    expect(within(image).getByText("Soon")).toBeTruthy();
    await user.click(image);
    expect(h.generate).not.toHaveBeenCalled();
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
