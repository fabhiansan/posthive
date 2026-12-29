// @vitest-environment jsdom
// The Canvas shell's small-screen behavior (Phase 7). jsdom cannot evaluate a media query, so these prove the RIGHT ELEMENTS exist with
// the classes that hide or show them; whether they really fit at 375px is for the QA checklist (a person on a real screen).
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock("./AiChatPanel", () => ({ AiChatPanel: () => <div>assistant</div> }));

import { CanvasShell } from "./CanvasShell";
import { ExportMenu } from "./ExportMenu";

afterEach(cleanup);

const shell = (props: Partial<React.ComponentProps<typeof CanvasShell>> = {}) =>
  render(
    <CanvasShell title="Spring sale" toolbar={<span>tools</span>} actions={<span>actions</span>} layers={<span>layers</span>} properties={<span>properties</span>} {...props}>
      <div>stage</div>
    </CanvasShell>,
  );

describe("below the sm breakpoint", () => {
  it("shows a bar with the design's name and the larger-screen note, and hides it from sm up", () => {
    shell({ onRename: () => {} });
    const bar = screen.getByTestId("small-screen-bar");
    expect(bar.className).toContain("sm:hidden"); // only on a small screen
    expect(within(bar).getByText(/Canvas works best on a larger screen/)).toBeTruthy();
    expect(within(bar).getByText(/You can still edit here/)).toBeTruthy(); // the editor stays usable, the note only says what to expect
    expect((within(bar).getByLabelText("Design name") as HTMLInputElement).value).toBe("Spring sale");
  });

  it("the name there can be renamed (the top bar's own field is hidden below sm)", () => {
    const onRename = vi.fn();
    shell({ onRename });
    const field = within(screen.getByTestId("small-screen-bar")).getByLabelText("Design name") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "Summer sale" } });
    fireEvent.blur(field);
    expect(onRename).toHaveBeenCalledWith("Summer sale");
    // Escape cancels, like the top bar's field
    field.focus(); // jsdom only blurs a focused element, so without this the cancel could be removed and nothing would notice
    fireEvent.change(field, { target: { value: "Nope" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(document.activeElement).not.toBe(field);
    expect(onRename).toHaveBeenCalledTimes(1);
    expect((field as HTMLInputElement).value).toBe("Spring sale"); // the draft is dropped: the field shows the title again
  });

  it("a design that cannot be renamed (a Marketing design's title is fixed) shows the name as text, not a field", () => {
    shell();
    const bar = screen.getByTestId("small-screen-bar");
    expect(within(bar).queryByLabelText("Design name")).toBeNull();
    expect(within(bar).getByText("Spring sale")).toBeTruthy();
  });

  it("the top bar's own name field still exists for sm and up (hidden below)", () => {
    shell({ onRename: () => {} });
    const fields = screen.getAllByLabelText("Design name", { selector: "input" });
    expect(fields).toHaveLength(2); // one per breakpoint; CSS shows exactly one
    const top = fields.find((f) => !screen.getByTestId("small-screen-bar").contains(f))!;
    expect(top.closest("div")!.className).toContain("hidden"); // the wrapper is `hidden ... sm:flex`
    expect(top.closest("div")!.className).toContain("sm:flex");
  });
});

describe("actions give way to their icon below sm, with the words kept for screen readers", () => {
  it("Export keeps its accessible name, and its words are screen-reader-only on a small screen", () => {
    render(<ExportMenu width={1080} height={1080} busy={false} onExport={() => {}} />);
    const button = screen.getByRole("button", { name: "Export" }); // still found by its name
    const words = within(button).getByText("Export");
    expect(words.className).toContain("max-sm:sr-only");
  });
});

describe("the footer", () => {
  it("renders after the body, and not at all when omitted", () => {
    const { container } = shell({ footer: <span>bar</span> });
    const foot = container.querySelector("footer")!;
    expect(within(foot).getByText("bar")).toBeTruthy();
    expect(foot.classList.contains("px-3") && foot.classList.contains("pb-3") && foot.classList.contains("md:px-4") && foot.classList.contains("md:pb-4")).toBe(true);
    expect(screen.getByText("stage").compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
    expect(shell().container.querySelector("footer")).toBeNull();
  });
});

describe("the back link", () => {
  it("returns to the page that opened the editor", () => {
    shell({ backHref: "/templates/t1", backLabel: "Back to template" });
    expect(screen.getByRole("link", { name: "Back to template" }).getAttribute("href")).toBe("/templates/t1");
  });

  it("defaults to the Canvas list for a direct visit", () => {
    shell({});
    expect(screen.getByRole("link", { name: "Back to canvas" }).getAttribute("href")).toBe("/canvas");
  });
});

describe("the Comments tab", () => {
  it("sits beside Assistant in the right panel and in the narrow-screen sheet, and Assistant is unchanged", async () => {
    shell({ comments: <p>admin feedback</p> });
    const desktop = screen.getAllByRole("tab").map((t) => t.textContent?.trim());
    expect(desktop).toEqual(["Properties", "Assistant", "AI Generate", "Comments"]);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Comments" }), { button: 0 });
    expect(screen.getByText("admin feedback")).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Assistant" }), { button: 0 });
    expect(screen.getByText("assistant")).toBeTruthy();
    expect(screen.queryByText("admin feedback")).toBeNull();
    // the sheet renders the same panel when it opens
    await userEvent.click(screen.getByRole("button", { name: "Properties, assistant, AI Generate and comments" }));
    expect(within(screen.getByRole("dialog", { name: "Properties, assistant, AI Generate and comments" })).getByRole("tab", { name: "Comments" })).toBeTruthy();
  });

  it("keeps the trigger and sheet title unchanged when there are no comments, and includes comments when present", () => {
    shell();
    expect(screen.getByRole("button", { name: "Properties, assistant and AI Generate" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Properties, assistant, AI Generate and comments" })).toBeNull();
    cleanup();
    shell({ comments: <p>admin feedback</p> });
    const trigger = screen.getByRole("button", { name: "Properties, assistant, AI Generate and comments" });
    expect(trigger.getAttribute("title")).toBe("Properties, assistant, AI Generate and comments");
  });

  it("scrolls the active Comments tab into view when the panel changes (pin selection), not only on focus", () => {
    const props = { title: "Spring sale", toolbar: <span>tools</span>, actions: <span>actions</span>, layers: <span>layers</span>, properties: <span>properties</span>, comments: <p>admin feedback</p>, children: <div>stage</div> };
    const { rerender } = render(<CanvasShell {...props} panel="properties" />);
    const row = screen.getByTestId("right-panel-tabs");
    let left = 0;
    Object.defineProperty(row, "scrollLeft", { configurable: true, get: () => left, set: (v: number) => (left = Math.max(0, v)) });
    const rect = (l: number, r: number) => ({ left: l, right: r, top: 0, bottom: 0, width: r - l, height: 0, x: l, y: 0, toJSON: () => ({}) }) as DOMRect;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(rect(0, 319));
    const commentsTab = screen.getByRole("tab", { name: "Comments" });
    const propertiesTab = screen.getByRole("tab", { name: "Properties" });
    vi.spyOn(commentsTab, "getBoundingClientRect").mockReturnValue(rect(242, 361));
    vi.spyOn(propertiesTab, "getBoundingClientRect").mockReturnValue(rect(0, 70));
    rerender(<CanvasShell {...props} panel="comments" />);
    expect(left).toBe(361 - 319 + 8);
    vi.restoreAllMocks();
  });

  it("opens the narrow right sheet from a signal only when matchMedia reports a narrow viewport", () => {
    const props = { title: "Spring sale", toolbar: <span>tools</span>, actions: <span>actions</span>, layers: <span>layers</span>, properties: <span>properties</span>, comments: <p>admin feedback</p>, panel: "comments", children: <div>stage</div> };
    const media = vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: false, media: "(max-width: 1023px)", onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    } as MediaQueryList);
    try {
      const { rerender } = render(<CanvasShell {...props} openRightPanelSignal={1} />);
      expect(screen.queryByRole("dialog")).toBeNull(); // desktop: no portal sheet
      rerender(<CanvasShell {...props} openRightPanelSignal={2} />);
      expect(screen.queryByRole("dialog")).toBeNull();
      media.mockReturnValue({
        matches: true, media: "(max-width: 1023px)", onchange: null,
        addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
      } as MediaQueryList);
      rerender(<CanvasShell {...props} openRightPanelSignal={3} />);
      const dialog = screen.getByRole("dialog", { name: "Properties, assistant, AI Generate and comments" });
      expect(within(dialog).getByRole("tab", { name: "Comments" }).getAttribute("aria-selected")).toBe("true");
    } finally {
      media.mockRestore();
    }
  });

  it("reports a signaled open to onRightSheetReady once the narrow sheet's content is mounted (also when already open), never on desktop", () => {
    const mq = (matches: boolean) => ({ matches, media: "(max-width: 1023px)", onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }) as MediaQueryList;
    const media = vi.spyOn(window, "matchMedia").mockReturnValue(mq(false));
    const ready = vi.fn(() => expect(screen.getByRole("dialog")).toBeTruthy()); // the content is there when it is called
    const props = { title: "Spring sale", toolbar: <span>tools</span>, actions: <span>actions</span>, layers: <span>layers</span>, properties: <span>properties</span>, onRightSheetReady: ready, children: <div>stage</div> };
    try {
      const { rerender } = render(<CanvasShell {...props} openRightPanelSignal={1} />);
      expect(ready).not.toHaveBeenCalled(); // desktop
      media.mockReturnValue(mq(true));
      rerender(<CanvasShell {...props} openRightPanelSignal={2} />); // closed -> open
      expect(ready.mock.calls).toEqual([[2]]);
      rerender(<CanvasShell {...props} openRightPanelSignal={2} />);
      expect(ready).toHaveBeenCalledTimes(1); // no new signal, no new report
      rerender(<CanvasShell {...props} openRightPanelSignal={3} />); // already open
      expect(ready.mock.calls).toEqual([[2], [3]]);
    } finally {
      media.mockRestore();
    }
  });

  it("does not report when the person opens the sheet with its button", async () => {
    const ready = vi.fn();
    shell({ onRightSheetReady: ready });
    await userEvent.click(screen.getByRole("button", { name: "Properties, assistant and AI Generate" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(ready).not.toHaveBeenCalled();
  });

  it("only the tab row scrolls sideways: the sidebar clips, and the Comments panel scrolls vertically", () => {
    const { container } = shell({ comments: <p>admin feedback</p> });
    const row = screen.getByTestId("right-panel-tabs");
    expect(row.className).toContain("overflow-x-auto");
    expect(row.className).toContain("min-w-0");
    expect(row.className).toContain("overflow-y-hidden");
    expect(row.className).toContain("[scrollbar-width:none]"); // the scrollbar is hidden on the tab row only
    expect(row.className).toContain("[&::-webkit-scrollbar]:hidden");
    expect(container.querySelector("[role=tabpanel]")!.className).not.toContain("scrollbar");
    expect(screen.getAllByRole("tablist")[0].className).toContain("w-max"); // wider than the sidebar when the tabs do not fit
    for (const tab of screen.getAllByRole("tab")) expect(tab.className).toContain("shrink-0"); // none is squeezed or wrapped
    const aside = container.querySelector("aside.w-80")!;
    expect(aside.className).toContain("overflow-hidden"); // the sidebar itself never scrolls sideways
    expect(aside.className).not.toMatch(/overflow-x-(auto|scroll)/);
    expect(container.querySelector("[data-slot=tabs]")!.className).toContain("overflow-hidden");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Comments" }), { button: 0 });
    const panel = screen.getByText("admin feedback").closest("[role=tabpanel]")!;
    expect(panel.className).toContain("overflow-y-auto");
    expect(panel.className).toContain("overflow-x-hidden");
    expect(panel.className).toContain("min-h-0");
  });

  it("a focused tab scrolls the hidden-scrollbar tab row just enough to show itself, never clipped at the edge", () => {
    shell({ comments: <p>admin feedback</p> });
    const row = screen.getByTestId("right-panel-tabs");
    let left = 0; // jsdom has no layout: the row's scroll position is a plain number here
    Object.defineProperty(row, "scrollLeft", { configurable: true, get: () => left, set: (v: number) => (left = Math.max(0, v)) });
    const rect = (l: number, r: number) => ({ left: l, right: r, top: 0, bottom: 0, width: r - l, height: 0, x: l, y: 0, toJSON: () => ({}) }) as DOMRect;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(rect(0, 319)); // the strip is 319px wide
    const comments = screen.getByRole("tab", { name: "Comments" });
    const properties = screen.getByRole("tab", { name: "Properties" });
    vi.spyOn(comments, "getBoundingClientRect").mockReturnValue(rect(242, 361)); // 42px past the edge
    vi.spyOn(properties, "getBoundingClientRect").mockReturnValue(rect(-50, 70)); // scrolled out on the left

    act(() => comments.focus());
    expect(left).toBe(361 - 319 + 8); // revealed, with 8px of padding
    act(() => properties.focus());
    expect(left).toBe(0); // back to the start (clamped)
    left = 20;
    vi.spyOn(properties, "getBoundingClientRect").mockReturnValue(rect(20, 140)); // already visible: no jump
    act(() => properties.blur());
    act(() => properties.focus());
    expect(left).toBe(20);
    vi.restoreAllMocks();
  });

  it("has no tab when there is nothing to show", () => {
    shell();
    expect(screen.getAllByRole("tab").map((t) => t.textContent?.trim())).toEqual(["Properties", "Assistant", "AI Generate"]);
  });
});

describe("the AI Generate tab", () => {
  it("opens on Properties, and its panel keeps what was typed when the tab is left and the narrow sheet opens", async () => {
    shell();
    expect(screen.getByRole("tab", { name: "Properties" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "AI Generate" }), { button: 0 });
    const field = screen.getByLabelText("What should it say?") as HTMLTextAreaElement;
    await userEvent.type(field, "Spring sale");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Properties" }), { button: 0 });
    fireEvent.mouseDown(screen.getByRole("tab", { name: "AI Generate" }), { button: 0 });
    expect((screen.getByLabelText("What should it say?") as HTMLTextAreaElement).value).toBe("Spring sale");
    // the sheet renders the panel a second time from the same session
    await userEvent.click(screen.getByRole("button", { name: "Properties, assistant and AI Generate" }));
    const dialog = screen.getByRole("dialog", { name: "Properties, assistant and AI Generate" });
    expect(within(dialog).getByRole("tab", { name: "AI Generate" })).toBeTruthy();
    expect((within(dialog).getByLabelText("What should it say?") as HTMLTextAreaElement).value).toBe("Spring sale");
  });

  it("with no editor behind it, can write a prompt but has nothing to apply to", () => {
    shell();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "AI Generate" }), { button: 0 });
    expect((screen.getByRole("button", { name: /Generate text/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the save banner (the conflict's Reload latest) above the work area, and nothing when there is none", () => {
    const { unmount } = shell({ banner: <button>Reload latest</button> });
    expect(screen.getByRole("button", { name: "Reload latest" })).toBeTruthy();
    unmount();
    shell();
    expect(screen.queryByRole("button", { name: "Reload latest" })).toBeNull();
  });
});