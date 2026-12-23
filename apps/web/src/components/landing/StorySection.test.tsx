// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StoryIntro, StorySection } from "./StorySection";

let observed: ((visible: boolean) => void) | null = null;

function stubObserver() {
  observed = null;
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

function stubReducedMotion(matches: boolean) {
  vi.stubGlobal("matchMedia", () => ({ matches, addEventListener: () => {}, removeEventListener: () => {} }));
}

const dots = () => screen.getAllByRole("button", { name: /^Step \d/ });
const current = () => dots().findIndex((d) => d.getAttribute("aria-current") === "step");
const visibleTitle = () =>
  screen.getAllByRole("heading", { level: 2, hidden: true }).find((h) => !h.closest("[aria-hidden='true']"))?.textContent;
const tick = (ms = 6000) => act(() => { vi.advanceTimersByTime(ms); });
const scrollIntoView = () => act(() => observed?.(true));

beforeEach(() => {
  vi.useFakeTimers();
  stubReducedMotion(false);
  stubObserver();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("StoryIntro", () => {
  it("lists the four verbs", () => {
    render(<StoryIntro />);
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Import", "Create", "Approve", "Publish"]);
  });
});

describe("StorySection", () => {
  it("opens on Import with its headline and one dot per step", () => {
    render(<StorySection user={false} loading={false} />);
    expect(dots().map((d) => d.getAttribute("aria-label"))).toEqual([
      "Step 1: Import", "Step 2: Create", "Step 3: Approve", "Step 4: Publish", "Step 5: Done",
    ]);
    expect(current()).toBe(0);
    expect(visibleTitle()).toBe("Your whole quarter, in one upload.");
    expect(screen.getByText(/Lilt checks every row first/)).toBeTruthy();
  });

  it("waits until the section is on screen before it starts moving", () => {
    render(<StorySection user={false} loading={false} />);
    tick(30000);
    expect(current()).toBe(0);
    scrollIntoView();
    tick(5999);
    expect(current()).toBe(0);
    tick(1);
    expect(current()).toBe(1);
    expect(visibleTitle()).toBe("A canvas that writes with you.");
  });

  it("plays through once and stops on Done", () => {
    render(<StorySection user={false} loading={false} />);
    scrollIntoView();
    for (let i = 0; i < 4; i++) tick();
    expect(current()).toBe(4);
    expect(visibleTitle()).toBe("From messy sheet to published post.");
    tick(30000);
    expect(current()).toBe(4);
  });

  it("pauses when the section leaves the screen", () => {
    render(<StorySection user={false} loading={false} />);
    scrollIntoView();
    tick();
    act(() => observed?.(false));
    tick(30000);
    expect(current()).toBe(1);
  });

  it("holds still while the pointer is on it", () => {
    render(<StorySection user={false} loading={false} />);
    scrollIntoView();
    const region = screen.getByRole("region", { name: "Lilt in five steps" });
    fireEvent.mouseEnter(region);
    tick(30000);
    expect(current()).toBe(0);
    fireEvent.mouseLeave(region);
    tick();
    expect(current()).toBe(1);
  });

  it("never moves on its own for a visitor who asks for reduced motion", () => {
    stubReducedMotion(true);
    render(<StorySection user={false} loading={false} />);
    scrollIntoView();
    tick(30000);
    expect(current()).toBe(0);
  });

  it("jumps to a picked step and stops playing", () => {
    render(<StorySection user={false} loading={false} />);
    scrollIntoView();
    fireEvent.click(screen.getByRole("button", { name: "Step 3: Approve" }));
    expect(current()).toBe(2);
    expect(visibleTitle()).toBe("Sign-off without the chat chaos.");
    tick(30000);
    expect(current()).toBe(2);
  });

  it("offers Restart only on Done, which goes back to Import and plays again", () => {
    render(<StorySection user={false} loading={false} />);
    scrollIntoView();
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Step 5: Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(current()).toBe(0);
    // The button is gone, so a keyboard user lands on step 01 instead of nowhere...
    expect(document.activeElement).toBe(dots()[0]);
    // ...and, like any focus inside, that holds the play until they move on.
    tick();
    expect(current()).toBe(0);
    act(() => dots()[0].blur());
    tick();
    expect(current()).toBe(1);
  });

  it("asks a visitor to start on every step, with the real trial terms", () => {
    render(<StorySection user={false} loading={false} />);
    for (const i of [0, 2, 4]) {
      fireEvent.click(dots()[i]);
      expect(screen.getByRole("link", { name: /Start for free/ }).getAttribute("href")).toBe("/register");
    }
    expect(screen.getByText("14-day free trial · No credit card required")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Free forever/i);
  });

  it("sends a signed-in person to the scheduler and drops the trial line", () => {
    render(<StorySection user loading={false} />);
    expect(screen.getByRole("link", { name: /Go to scheduler/ }).getAttribute("href")).toBe("/dashboard");
    expect(screen.queryByText(/14-day free trial/)).toBeNull();
  });

  it("keeps the app pictures away from screen readers and the keyboard", () => {
    render(<StorySection user={false} loading={false} />);
    const frames = document.querySelectorAll("[data-story-mockup]");
    expect(frames.length).toBeGreaterThan(0);
    frames.forEach((f) => {
      expect(f.getAttribute("aria-hidden")).toBe("true");
      expect(f.querySelectorAll("button, a, input, textarea, [tabindex]")).toHaveLength(0);
    });
  });

  it("draws a real app screen on every step: review, calendar, and the calendar again on Done", () => {
    render(<StorySection user={false} loading={false} />);
    const frames = [...document.querySelectorAll("[data-story-mockup]")].map((f) => f.textContent ?? "");
    expect(frames).toHaveLength(5);
    expect(frames[0]).toContain("Review rows");
    expect(frames[1]).toContain("Untitled design");
    expect(frames[2]).toContain("Only Admin can approve or reject");
    expect(frames[2]).toContain("When Environmental Data Leads to Enforcement");
    for (const i of [3, 4]) {
      expect(frames[i]).toContain("March 2026");
      expect(frames[i]).toContain("Satellite imagery 101");
    }
  });

  it("frames Done with its two side words, as decoration", () => {
    render(<StorySection user={false} loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Step 5: Done" }));
    for (const word of ["Simple", "calm & clear"]) {
      const el = screen.getByText(word);
      expect(el.closest("[aria-hidden='true']")).toBeTruthy();
    }
  });

  it("shrinks the app picture to the width it gets", () => {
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
    render(<StorySection user={false} loading={false} />);
    const stage = document.querySelector<HTMLElement>("[data-story-stage]")!;
    act(() => resized?.(390));
    expect(Number(stage.style.getPropertyValue("--s"))).toBeCloseTo(350 / 920);
    expect(Number(stage.style.getPropertyValue("--sw"))).toBeCloseTo(390 / 1380);
    act(() => resized?.(1600));
    expect(stage.style.getPropertyValue("--s")).toBe("1");
    expect(stage.style.getPropertyValue("--sw")).toBe("1");
  });
});
