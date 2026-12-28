// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AssistantSection } from "./AssistantSection";

const NAMES = ["AI Content Ideas", "Caption Assistant", "AI Images", "AI Marketing Planner"];

let observed: ((visible: boolean) => void) | null = null;

function stub(reduced = false) {
  observed = null;
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce") && reduced, addEventListener: () => {}, removeEventListener: () => {} }));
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

const items = () => NAMES.map((n) => screen.getByRole("button", { name: n }));
const current = () => items().findIndex((b) => b.getAttribute("aria-expanded") === "true");
const bar = () => document.querySelector<HTMLElement>("[data-assistant-progress]");
// jsdom has no AnimationEvent, so React listens for the prefixed name there.
const ANIMATION_END = typeof AnimationEvent === "undefined" ? "webkitAnimationEnd" : "animationend";
const finish = () => act(() => { bar()!.dispatchEvent(new Event(ANIMATION_END, { bubbles: true })); });
const onScreen = (v = true) => act(() => observed?.(v));
const pausedOffScreen = () => bar()!.classList.contains("[animation-play-state:paused]");

beforeEach(() => stub());

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AssistantSection", () => {
  it("opens on the ideas with its line, and shows the other three closed", () => {
    render(<AssistantSection />);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("An assistant that already knows your brand voice.");
    expect(current()).toBe(0);
    expect(screen.getByText("Fresh post ideas from your brand, key messages and content pillars.")).toBeTruthy();
    expect(screen.queryByText(/Write, rewrite or shorten/)).toBeNull();
  });

  it("moves to the next item each time the bar fills, and wraps after the last", () => {
    render(<AssistantSection />);
    onScreen();
    finish();
    expect(current()).toBe(1);
    expect(screen.getByText("Write, rewrite or shorten captions and hashtags in your brand’s tone.")).toBeTruthy();
    finish();
    finish();
    expect(current()).toBe(3);
    finish();
    expect(current()).toBe(0);
  });

  it("pauses outside the viewport and keeps the same bar when it comes back", () => {
    render(<AssistantSection />);
    const progress = bar();
    expect(pausedOffScreen()).toBe(true);
    onScreen();
    expect(pausedOffScreen()).toBe(false);
    onScreen(false);
    expect(pausedOffScreen()).toBe(true);
    onScreen();
    expect(pausedOffScreen()).toBe(false);
    expect(bar()).toBe(progress);
  });

  it("keeps the bar running and advances while the pointer stays over the section", () => {
    render(<AssistantSection />);
    onScreen();
    const region = screen.getByRole("region", { name: /assistant/i });
    const progress = bar();
    fireEvent.mouseEnter(region);
    expect(pausedOffScreen()).toBe(false);
    expect(bar()).toBe(progress);
    fireEvent.mouseLeave(region);
    expect(pausedOffScreen()).toBe(false);
    expect(bar()).toBe(progress);
    fireEvent.mouseEnter(region);
    finish();
    expect(current()).toBe(1);
    expect(pausedOffScreen()).toBe(false);
  });

  it("opens a clicked item with a fresh bar and keeps going from there", () => {
    render(<AssistantSection />);
    onScreen();
    const first = bar();
    fireEvent.click(items()[0]);
    expect(current()).toBe(0);
    expect(bar()).not.toBe(first);
    act(() => items()[2].focus());
    fireEvent.click(items()[2]);
    expect(current()).toBe(2);
    expect(pausedOffScreen()).toBe(false);
    finish();
    expect(current()).toBe(3);
  });

  it("has no bar and never moves on its own for a visitor who asks for reduced motion", () => {
    stub(true);
    render(<AssistantSection />);
    onScreen();
    expect(bar()).toBeNull();
    expect(current()).toBe(0);
  });

  it("only promises what the app does", () => {
    render(<AssistantSection />);
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/repurpos|trend|past winners|last month|bahasa|full week|full-week/i);
    expect(text).toContain("Ideas, captions, images and full-quarter plans");
    for (const name of NAMES) expect(text).toContain(name);
  });

  it("links out only where a page tells more", () => {
    render(<AssistantSection />);
    for (let i = 0; i < 4; i++) {
      fireEvent.click(items()[i]);
      const links = screen.queryAllByRole("link");
      expect(links.map((a) => a.getAttribute("href"))).toEqual(i === 1 ? ["/features/ai-caption-assist"] : []);
    }
  });

  it("keeps the pictures away from screen readers and the keyboard", () => {
    render(<AssistantSection />);
    const pictures = document.querySelectorAll("[data-assistant-picture]");
    expect(pictures).toHaveLength(4);
    pictures.forEach((p) => {
      expect(p.closest("[aria-hidden='true']")).toBeTruthy();
      expect(p.querySelectorAll("button, a, input, textarea, [tabindex]")).toHaveLength(0);
    });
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
    render(<AssistantSection />);
    const stage = document.querySelector<HTMLElement>("[data-assistant-stage]")!;
    act(() => resized?.(335));
    expect(Number(stage.style.getPropertyValue("--as"))).toBeCloseTo(335 / 580);
    act(() => resized?.(900));
    expect(stage.style.getPropertyValue("--as")).toBe("1");
  });
});
