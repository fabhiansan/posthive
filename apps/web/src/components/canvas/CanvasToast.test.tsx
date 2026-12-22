// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useCanvasToast } from "./CanvasToast";

let show!: (text: string) => void;
function Probe() {
  const t = useCanvasToast();
  show = t.show;
  return <>{t.toast}</>;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useCanvasToast", () => {
  it("announces the text politely, never takes pointer events and goes away after 4 seconds", () => {
    vi.useFakeTimers();
    render(<Probe />);
    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.className).toContain("pointer-events-none");
    expect(region.textContent).toBe("");
    act(() => show("Background updated"));
    expect(region.textContent).toContain("Background updated");
    act(() => { vi.advanceTimersByTime(3999); });
    expect(region.textContent).toContain("Background updated");
    act(() => { vi.advanceTimersByTime(1); });
    expect(region.textContent).toBe("");
  });

  it("a second show restarts the 4 seconds", () => {
    vi.useFakeTimers();
    render(<Probe />);
    act(() => show("Background updated"));
    act(() => { vi.advanceTimersByTime(3000); });
    act(() => show("Background updated"));
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.getByRole("status").textContent).toContain("Background updated");
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole("status").textContent).toBe("");
  });
});
