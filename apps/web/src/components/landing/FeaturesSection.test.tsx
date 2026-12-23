// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FeaturesSection } from "./FeaturesSection";

const LABELS = ["Content Calendar", "Content Creation", "Social Media Management", "Campaign Planning", "Team Collaboration", "Marketing Analytics"];

let observed: ((visible: boolean) => void) | null = null;

function stub(reduced = false, wide = true) {
  observed = null;
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q.includes("reduce") ? reduced : q === "(min-width: 1280px)" && wide,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
        observed = (visible) => cb([{ isIntersecting: visible }]);
      }
      observe() {}
      disconnect() {}
    },
  );
}

const tabs = () => screen.getAllByRole("tab");
const current = () => tabs().findIndex((t) => t.getAttribute("aria-selected") === "true");
const shownTitle = () =>
  screen.getAllByRole("heading", { level: 3, hidden: true }).find((h) => !h.closest("[aria-hidden='true']"))?.textContent;
const tick = (ms = 6000) => act(() => { vi.advanceTimersByTime(ms); });
const onScreen = (v = true) => act(() => observed?.(v));

beforeEach(() => {
  vi.useFakeTimers();
  stub();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("FeaturesSection", () => {
  it("is the page's features anchor, with six tabs in order and the calendar first", () => {
    render(<FeaturesSection />);
    expect(document.getElementById("features")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Everything content teams need. Nothing they don’t.");
    expect(tabs().map((t) => t.getAttribute("aria-label"))).toEqual(LABELS);
    expect(current()).toBe(0);
    expect(shownTitle()).toBe("Every post, every channel, one calendar");
    const panels = screen.getAllByRole("tabpanel", { hidden: true });
    expect(panels.map((p) => p.hasAttribute("inert"))).toEqual([false, true, true, true, true, true]);
  });

  it("moves on every 6 s only while on screen, and wraps around after the last tab", () => {
    render(<FeaturesSection />);
    tick(30000);
    expect(current()).toBe(0);
    onScreen();
    tick(5999);
    expect(current()).toBe(0);
    tick(1);
    expect(current()).toBe(1);
    expect(shownTitle()).toBe("Write, design and approve in one place");
    for (let i = 0; i < 5; i++) tick();
    expect(current()).toBe(0);
    onScreen(false);
    tick(30000);
    expect(current()).toBe(0);
  });

  it("holds still under the pointer and for a visitor who asks for reduced motion", () => {
    const { unmount } = render(<FeaturesSection />);
    onScreen();
    const region = document.getElementById("features")!;
    fireEvent.mouseEnter(region);
    tick(30000);
    expect(current()).toBe(0);
    fireEvent.mouseLeave(region);
    tick();
    expect(current()).toBe(1);
    unmount();

    stub(true);
    render(<FeaturesSection />);
    onScreen();
    tick(30000);
    expect(current()).toBe(0);
  });

  it("never moves on its own where the card's height follows the tab, so the page below does not jump", () => {
    stub(false, false);
    render(<FeaturesSection />);
    onScreen();
    tick(30000);
    expect(current()).toBe(0);
    fireEvent.click(tabs()[2]);
    expect(current()).toBe(2);
  });

  it("stops for good once a tab is picked, by click or by the arrow keys", () => {
    render(<FeaturesSection />);
    onScreen();
    fireEvent.click(tabs()[3]);
    expect(current()).toBe(3);
    expect(shownTitle()).toBe("Plan campaigns from brief to launch");
    fireEvent.keyDown(tabs()[3], { key: "ArrowRight" });
    expect(current()).toBe(4);
    expect(document.activeElement).toBe(tabs()[4]);
    fireEvent.keyDown(tabs()[4], { key: "End" });
    expect(current()).toBe(5);
    fireEvent.keyDown(tabs()[5], { key: "ArrowRight" });
    expect(current()).toBe(0);
    fireEvent.keyDown(tabs()[0], { key: "ArrowLeft" });
    expect(current()).toBe(5);
    expect(document.activeElement).toBe(tabs()[5]);
    fireEvent.keyDown(tabs()[5], { key: "Home" });
    expect(current()).toBe(0);
    act(() => (document.activeElement as HTMLElement).blur());
    tick(30000);
    expect(current()).toBe(0);
  });

  it("links Learn more only where a page tells more", () => {
    render(<FeaturesSection />);
    const links = screen.getAllByRole("link", { name: /Learn more/, hidden: true }).map((a) => [a.closest("[role='tabpanel']")?.id, a.getAttribute("href")]);
    expect(links.map(([, href]) => href)).toEqual(["/features/ai-caption-assist", "/features/multi-platform-posting", "/features/bulk-csv-scheduling"]);
    expect(new Set(links.map(([id]) => id)).size).toBe(3);
  });

  it("only promises what the app does", () => {
    render(<FeaturesSection />);
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/drag|brand kit|inbox|real time|Puteri|Moved to/i);
    expect(text).toContain("Filter by platform");
    expect(text).toContain("channels and content pillars");
    expect(text).toContain("Everyone on the same page");
  });

  it("draws an app picture for every tab", () => {
    render(<FeaturesSection />);
    const text = [...document.querySelectorAll("[data-feature-mockup]")].map((p) => p.textContent ?? "");
    expect(text[0]).toContain("March 2026");
    expect(text[1]).toContain("Send for review");
    expect(text[2]).toContain("Published to 2 channels");
    expect(text[3]).toContain("Posts ready");
    expect(text[4]).toContain("Request changes");
    expect(text[5]).toContain("Total reach");
  });

  it("shrinks the picture to the width it gets", () => {
    let resized: ((width: number) => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: (e: { contentRect: { width: number } }[]) => void) {
          resized = (width) => cb([{ contentRect: { width } }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    render(<FeaturesSection />);
    const stage = document.querySelector<HTMLElement>("[data-feature-stage]")!;
    act(() => resized?.(310));
    expect(Number(stage.style.getPropertyValue("--fs"))).toBeCloseTo(310 / 496);
    act(() => resized?.(700));
    expect(stage.style.getPropertyValue("--fs")).toBe("1");
  });

  it("keeps the app pictures away from screen readers and the keyboard", () => {
    render(<FeaturesSection />);
    const pictures = document.querySelectorAll("[data-feature-mockup]");
    expect(pictures).toHaveLength(6);
    pictures.forEach((p) => {
      expect(p.getAttribute("aria-hidden")).toBe("true");
      expect(p.querySelectorAll("button, a, input, textarea, [tabindex]")).toHaveLength(0);
    });
  });
});
