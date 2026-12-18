// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { DEFAULT_COLUMNS } from "./analytics-posts";
import { useColumnChoice } from "./useColumnChoice";

const KEY = (u: string, w: string) => `lilt.analytics.columns.${u}.${w}`;

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("the stored column choice", () => {
  it("is the design's default until someone saves", () => {
    const { result } = renderHook(() => useColumnChoice("u1", "w1"));
    expect(result.current.columns).toEqual(DEFAULT_COLUMNS);
  });

  it("a saved choice is kept in this browser and read back by the next visit", () => {
    const first = renderHook(() => useColumnChoice("u1", "w1"));
    act(() => first.result.current.save(["views", "rate", "designPic"]));
    expect(first.result.current.columns).toEqual(["designPic", "views", "rate"]); // the picker's order
    expect(JSON.parse(window.localStorage.getItem(KEY("u1", "w1"))!)).toEqual(["designPic", "views", "rate"]);
    first.unmount();
    expect(renderHook(() => useColumnChoice("u1", "w1")).result.current.columns).toEqual(["designPic", "views", "rate"]);
  });

  it("is per person and per workspace", () => {
    window.localStorage.setItem(KEY("u1", "w1"), JSON.stringify(["views"]));
    expect(renderHook(() => useColumnChoice("u1", "w1")).result.current.columns).toEqual(["views"]);
    expect(renderHook(() => useColumnChoice("u2", "w1")).result.current.columns).toEqual(DEFAULT_COLUMNS);
    expect(renderHook(() => useColumnChoice("u1", "w2")).result.current.columns).toEqual(DEFAULT_COLUMNS);
  });

  it("switching workspace on a mounted page shows that workspace's own choice at once", () => {
    window.localStorage.setItem(KEY("u1", "w2"), JSON.stringify(["reach"]));
    const { result, rerender } = renderHook(({ w }) => useColumnChoice("u1", w), { initialProps: { w: "w1" } });
    expect(result.current.columns).toEqual(DEFAULT_COLUMNS);
    rerender({ w: "w2" });
    expect(result.current.columns).toEqual(["reach"]);
  });

  it("garbage in storage is the default, not a crash", () => {
    window.localStorage.setItem(KEY("u1", "w1"), "{not json");
    expect(renderHook(() => useColumnChoice("u1", "w1")).result.current.columns).toEqual(DEFAULT_COLUMNS);
    window.localStorage.setItem(KEY("u1", "w1"), JSON.stringify(["pillar"])); // no metric
    expect(renderHook(() => useColumnChoice("u1", "w1")).result.current.columns).toEqual(DEFAULT_COLUMNS);
  });

  it("reset goes back to the default and forgets what was stored", () => {
    const { result } = renderHook(() => useColumnChoice("u1", "w1"));
    act(() => result.current.save(["views"]));
    act(() => result.current.reset());
    expect(result.current.columns).toEqual(DEFAULT_COLUMNS);
    expect(window.localStorage.getItem(KEY("u1", "w1"))).toBeNull();
  });

  it("a browser that refuses storage still lets the person choose for this visit", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const { result } = renderHook(() => useColumnChoice("u1", "w1"));
    expect(result.current.columns).toEqual(DEFAULT_COLUMNS);
    act(() => result.current.save(["likes"]));
    expect(result.current.columns).toEqual(["likes"]);
  });
});
