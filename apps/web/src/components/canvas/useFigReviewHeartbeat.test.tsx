// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { FigImportOpened } from "@/lib/canvas";

const heartbeat = vi.hoisted(() => vi.fn());
vi.mock("@/lib/canvas", () => ({ heartbeatFigImport: (...a: unknown[]) => heartbeat(...a) }));

import { figRestore } from "@/lib/figRestore";
import { useFigReviewHeartbeat } from "./useFigReviewHeartbeat";

const bundle = (importId: string | null) => ({ designId: "d1", importId, opened: {} as FigImportOpened, pageId: "p1", picked: ["f1"], version: 3 });
const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  heartbeat.mockReset().mockResolvedValue({});
  figRestore.write(bundle("imp-1"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useFigReviewHeartbeat", () => {
  it("beats at once, every 20 seconds, and when the tab becomes visible", async () => {
    renderHook(() => useFigReviewHeartbeat("d1", true));
    await flush();
    expect(heartbeat).toHaveBeenCalledTimes(1);
    expect(heartbeat).toHaveBeenCalledWith("imp-1");

    await act(async () => { vi.advanceTimersByTime(20_000); });
    expect(heartbeat).toHaveBeenCalledTimes(2);

    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(heartbeat).toHaveBeenCalledTimes(3);
  });

  it("does not beat when disabled (a linked design) or with no import id, and stops on unmount", async () => {
    renderHook(() => useFigReviewHeartbeat("d1", false));
    figRestore.write(bundle(null));
    const none = renderHook(() => useFigReviewHeartbeat("d1", true));
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(heartbeat).not.toHaveBeenCalled();
    none.unmount();

    figRestore.write(bundle("imp-1"));
    const on = renderHook(() => useFigReviewHeartbeat("d1", true));
    await flush();
    on.unmount();
    heartbeat.mockClear();
    await act(async () => { vi.advanceTimersByTime(60_000); document.dispatchEvent(new Event("visibilitychange")); });
    expect(heartbeat).not.toHaveBeenCalled();
  });

  it("a 404 clears importId, keeps the design, picks and version, and stops beating", async () => {
    heartbeat.mockRejectedValue(Object.assign(new Error("gone"), { status: 404 }));
    renderHook(() => useFigReviewHeartbeat("d1", true));
    await flush();
    await flush();
    const kept = figRestore.read("d1");
    expect(kept).toMatchObject({ designId: "d1", importId: null, picked: ["f1"], version: 3 });

    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(heartbeat).toHaveBeenCalledTimes(1);
  });

  it("a failed beat is silent and the next one still goes out", async () => {
    heartbeat.mockRejectedValueOnce(Object.assign(new Error("down"), { status: 503 }));
    renderHook(() => useFigReviewHeartbeat("d1", true));
    await flush();
    await flush();
    expect(figRestore.read("d1")?.importId).toBe("imp-1");
    await act(async () => { vi.advanceTimersByTime(20_000); });
    expect(heartbeat).toHaveBeenCalledTimes(2);
  });
});
