// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ClosingCtaSection } from "./ClosingCtaSection";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const title = "Your calmest content week starts here.";

it("renders the exported copy and three decorative rings", () => {
  render(<ClosingCtaSection user={false} loading={false} />);

  const section = screen.getByRole("region", { name: title });
  expect(screen.getByRole("heading", { level: 2, name: title })).toBeTruthy();
  expect(screen.getByText("READY WHEN YOU ARE")).toBeTruthy();
  expect(screen.getByText("Plan the week once, let AI draft the posts and approve them together. LILT publishes each one right on time.")).toBeTruthy();
  expect(section.querySelectorAll('svg[aria-hidden="true"] ellipse')).toHaveLength(3);
});

it.each([
  [false, "Start free — it’s quick", "/register"],
  [true, "Go to scheduler", "/dashboard"],
] as const)("renders exactly one CTA when user is %s", (user, label, href) => {
  render(<ClosingCtaSection user={user} loading={false} />);

  const link = screen.getByRole("link", { name: label });
  expect(screen.getAllByRole("link")).toEqual([link]);
  expect(link.getAttribute("href")).toBe(href);
});

it("keeps the CTA inactive while the session loads", () => {
  render(<ClosingCtaSection user={false} loading />);
  expect(screen.queryByRole("link")).toBeNull();
});

it("pauses all rings when hidden and preserves a manual pause after re-entry", () => {
  let notify: (isIntersecting: boolean) => void;
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    observe = observe;
    disconnect = disconnect;
    constructor(callback: IntersectionObserverCallback) {
      notify = (isIntersecting) => callback(
        [{ isIntersecting } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
    }
  });

  const { container, unmount } = render(<ClosingCtaSection user={false} loading={false} />);
  const backdrop = container.querySelector("[data-running]");
  const setVisible = (isIntersecting: boolean) => act(() => notify(isIntersecting));

  expect(observe).toHaveBeenCalledOnce();
  expect(backdrop?.getAttribute("data-running")).toBe("false");
  setVisible(true);
  expect(backdrop?.getAttribute("data-running")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Pause animation" }));
  setVisible(false);
  setVisible(true);
  expect(backdrop?.getAttribute("data-running")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Resume animation" }));
  expect(backdrop?.getAttribute("data-running")).toBe("true");
  setVisible(false);
  expect(backdrop?.getAttribute("data-running")).toBe("false");
  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});
