// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Hero } from "./Hero";

function stubReducedMotion(matches: boolean) {
  vi.stubGlobal("matchMedia", () => ({
    matches,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

const tabs = () => screen.getAllByRole("tab");
const selected = () => tabs().findIndex((t) => t.getAttribute("aria-selected") === "true");
// A hidden panel has no accessible name in jsdom, so find it through its tab.
const panel = (name: string) =>
  document.getElementById(screen.getByRole("tab", { name }).getAttribute("aria-controls") ?? "") as HTMLElement;
const visiblePanels = () =>
  screen.getAllByRole("tabpanel", { hidden: true }).filter((p) => p.getAttribute("aria-hidden") === "false");

beforeEach(() => {
  vi.useFakeTimers();
  stubReducedMotion(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Hero", () => {
  it("shows the headline and sends a visitor to sign up", () => {
    render(<Hero user={false} loading={false} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("All your content, planned in one calm place.");
    expect(screen.getByText(/Lilt gets the busywork done/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start free — it’s quick" }).getAttribute("href")).toBe("/register");
    expect(screen.getByRole("link", { name: "Sign up with email" }).getAttribute("href")).toBe("/register");
    expect(screen.getByText(/No credit card required/)).toBeTruthy();
  });

  it("sends a signed-in person to the scheduler and drops the sign-up line", () => {
    render(<Hero user loading={false} />);
    expect(screen.getByRole("link", { name: "Go to scheduler" }).getAttribute("href")).toBe("/dashboard");
    expect(screen.queryByRole("link", { name: "Start free — it’s quick" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Sign up with email" })).toBeNull();
    expect(screen.queryByText(/No credit card required/)).toBeNull();
  });

  it("shows no call to action while the session is still loading", () => {
    render(<Hero user={false} loading />);
    expect(screen.queryByRole("link", { name: "Start free — it’s quick" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Go to scheduler" })).toBeNull();
  });

  it("hides the demo button until there is a video link", () => {
    render(<Hero user={false} loading={false} />);
    expect(screen.queryByText(/Watch 2-min demo/)).toBeNull();
    cleanup();
    render(<Hero user={false} loading={false} demoUrl="https://example.com/demo" />);
    expect(screen.getByRole("link", { name: /Watch 2-min demo/ }).getAttribute("href")).toBe("https://example.com/demo");
  });

  it("has one tab per step, Import first", () => {
    render(<Hero user={false} loading={false} />);
    expect(tabs().map((t) => t.getAttribute("aria-label"))).toEqual(["Import", "Create", "Approve", "Publish"]);
    expect(selected()).toBe(0);
    expect(visiblePanels()).toEqual([panel("Import")]);
    expect(within(panel("Import")).getByRole("heading", { name: "Bring your content plan in seconds" })).toBeTruthy();
  });

  it("opens the step whose tab is clicked", () => {
    render(<Hero user={false} loading={false} />);
    fireEvent.click(screen.getByRole("tab", { name: "Approve" }));
    expect(selected()).toBe(2);
    expect(visiblePanels()).toEqual([panel("Approve")]);
  });

  it("wraps around with the arrows", () => {
    render(<Hero user={false} loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
    expect(selected()).toBe(3);
    fireEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(selected()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(selected()).toBe(1);
  });

  it("moves between tabs with the arrow keys and keeps focus on the picked tab", () => {
    render(<Hero user={false} loading={false} />);
    tabs()[0].focus();
    fireEvent.keyDown(tabs()[0], { key: "ArrowLeft" });
    expect(selected()).toBe(3);
    expect(document.activeElement).toBe(tabs()[3]);
    fireEvent.keyDown(tabs()[3], { key: "ArrowRight" });
    expect(selected()).toBe(0);
    expect(document.activeElement).toBe(tabs()[0]);
  });

  it("advances every 6 seconds and wraps around", () => {
    render(<Hero user={false} loading={false} />);
    act(() => { vi.advanceTimersByTime(5999); });
    expect(selected()).toBe(0);
    act(() => { vi.advanceTimersByTime(1); });
    expect(selected()).toBe(1);
    act(() => { vi.advanceTimersByTime(6000); });
    act(() => { vi.advanceTimersByTime(6000); });
    expect(selected()).toBe(3);
    act(() => { vi.advanceTimersByTime(6000); });
    expect(selected()).toBe(0);
  });

  it("stops advancing while the pointer is on the showcase", () => {
    render(<Hero user={false} loading={false} />);
    const showcase = screen.getByRole("region", { name: "How Lilt works" });
    fireEvent.mouseEnter(showcase);
    act(() => { vi.advanceTimersByTime(12000); });
    expect(selected()).toBe(0);
    fireEvent.mouseLeave(showcase);
    act(() => { vi.advanceTimersByTime(6000); });
    expect(selected()).toBe(1);
  });

  it("stops advancing for good once the visitor picks a step", () => {
    render(<Hero user={false} loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(selected()).toBe(1);
    act(() => { vi.advanceTimersByTime(6000); });
    act(() => { vi.advanceTimersByTime(6000); });
    expect(selected()).toBe(1);
  });

  it("stops advancing after a tab click or an arrow key too", () => {
    render(<Hero user={false} loading={false} />);
    fireEvent.click(screen.getByRole("tab", { name: "Approve" }));
    act(() => { vi.advanceTimersByTime(12000); });
    expect(selected()).toBe(2);
    cleanup();
    render(<Hero user={false} loading={false} />);
    tabs()[0].focus();
    fireEvent.keyDown(tabs()[0], { key: "ArrowRight" });
    act(() => { (document.activeElement as HTMLElement).blur(); });
    act(() => { vi.advanceTimersByTime(12000); });
    expect(selected()).toBe(1);
    cleanup();
    render(<Hero user={false} loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
    act(() => { vi.advanceTimersByTime(12000); });
    expect(selected()).toBe(3);
  });

  it("never advances when the visitor asks for reduced motion", () => {
    stubReducedMotion(true);
    render(<Hero user={false} loading={false} />);
    act(() => { vi.advanceTimersByTime(30000); });
    expect(selected()).toBe(0);
  });

  it("links Learn more to each step's page and leaves Approve without one", () => {
    render(<Hero user={false} loading={false} />);
    const learnMore = (name: string) => within(panel(name)).queryByRole("link", { name: /Learn more/, hidden: true });
    expect(learnMore("Import")?.getAttribute("href")).toBe("/features/bulk-csv-scheduling");
    expect(learnMore("Create")?.getAttribute("href")).toBe("/features/ai-caption-assist");
    expect(learnMore("Publish")?.getAttribute("href")).toBe("/features/multi-platform-posting");
    expect(learnMore("Approve")).toBeNull();
  });

  it("promises only what the product does", () => {
    render(<Hero user={false} loading={false} />);
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/best time|best slot|AI automated|LILT/);
    expect(within(panel("Publish")).getByRole("heading", { name: "Publish on time, automatically", hidden: true })).toBeTruthy();
    expect(within(panel("Import")).getByText(/2 channels/, { exact: false })).toBeTruthy();
  });
});
