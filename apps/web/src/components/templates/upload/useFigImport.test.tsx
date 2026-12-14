// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

const h = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  startFigImport: vi.fn(),
}));

vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u, API_BASE: "", errorText: () => null }));
vi.mock("@/lib/canvas", async (orig) => ({ ...(await orig<typeof import("@/lib/canvas")>()), startFigImport: h.startFigImport }));

import { useFigImport } from "./useFigImport";

const OPENED = { importId: "imp", fileName: "deck.fig", sizeBytes: 3, sha256: "x", pages: [{ id: "p1", name: "Page 1" }], timings: { sessionMs: 1 } };
const FRAME = { id: "a", name: "Cover", kind: "FRAME", width: 1080, height: 1350, depth: 1, nodeCount: 1, textChars: 1, overCap: false, overTextCap: false, unsupportedEstimate: 0 };
const REPORT = { designId: "d1", version: 4, frame: { id: "a", name: "Cover", width: 1080, height: 1350, nodeCount: 1, textChars: 1 } };

const calls = () => h.apiFetch.mock.calls.map(([p, i]) => `${i?.method ?? "GET"} ${p}`);
const convertBody = () => JSON.parse(h.apiFetch.mock.calls.find(([p]) => p === "/canvas/imports/imp/convert")![1].body);

/** An uploaded file, one page, one frame picked. */
async function opened() {
  const hook = renderHook(() => useFigImport());
  act(() => hook.result.current.pickFile(new File(["x"], "deck.fig")));
  await act(async () => { await hook.result.current.open(); });
  act(() => hook.result.current.setPicked(["a"]));
  return hook;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.startFigImport.mockResolvedValue(OPENED);
  h.apiFetch.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (path === "/canvas/imports/imp/pages/p1/frames") return { page: { id: "p1", name: "Page 1" }, frames: [FRAME], timings: {} };
    if (path === "/canvas/imports/imp/convert") return REPORT;
    if (path === "/canvas/imports/imp" && init?.method === "DELETE") return undefined;
    throw new Error(`unexpected ${init?.method ?? "GET"} ${path}`);
  });
});
afterEach(cleanup);

describe("useFigImport.convert: keepSession is opt-in", () => {
  it("a convert without the flag is one-shot: no keepSession in the request, and the server owns the session (no DELETE after it)", async () => {
    const hook = await opened();
    await act(async () => { expect(await hook.result.current.convert()).not.toBeNull(); });
    expect(convertBody()).toEqual({ frameIds: ["a"] });
    hook.unmount();
    expect(calls()).not.toContain("DELETE /canvas/imports/imp");
  });

  it("an update target alone does not keep the session either", async () => {
    const hook = await opened();
    await act(async () => { await hook.result.current.convert({ designId: "d1", version: 3 }); });
    expect(convertBody()).toEqual({ frameIds: ["a"], designId: "d1", version: 3 });
  });

  it("with the flag the request keeps the session, and handOff keeps the unmount from deleting it", async () => {
    const hook = await opened();
    await act(async () => { await hook.result.current.convert({ designId: "d1", version: 3 }, true); });
    expect(convertBody()).toEqual({ frameIds: ["a"], designId: "d1", version: 3, keepSession: true });
    hook.result.current.handOff();
    hook.unmount();
    expect(calls()).not.toContain("DELETE /canvas/imports/imp");
  });

  const refuse = (code?: string) => Object.assign(new Error("failed"), code ? { data: { code } } : {});
  const failConvertOnce = (err: Error) => {
    const base = h.apiFetch.getMockImplementation()!;
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/canvas/imports/imp/convert") {
        h.apiFetch.mockImplementation(base);
        throw err;
      }
      return base(path, init);
    });
  };
  const target = { designId: "d1", version: 3 };

  it("a failed Review convert keeps the session and picks; the retry sends the same request and succeeds", async () => {
    const hook = await opened();
    failConvertOnce(refuse("IMPORT_IN_PROGRESS"));
    await act(async () => { expect(await hook.result.current.convert(target, true)).toBeNull(); });
    expect(hook.result.current.opened?.importId).toBe("imp");
    expect(hook.result.current.picked).toEqual(["a"]);
    expect(hook.result.current.lost).toBe(false);
    expect(hook.result.current.phase).toBe("idle");
    expect(hook.result.current.error).toMatch(/still being saved.*try again/i);
    expect(calls()).not.toContain("DELETE /canvas/imports/imp");

    await act(async () => { expect(await hook.result.current.convert(target, true)).toEqual(REPORT); });
    const bodies = h.apiFetch.mock.calls.filter(([p]) => p === "/canvas/imports/imp/convert").map(([, i]) => JSON.parse(i.body));
    expect(bodies).toEqual([{ frameIds: ["a"], ...target, keepSession: true }, { frameIds: ["a"], ...target, keepSession: true }]);
    expect(hook.result.current.report).toEqual(REPORT);
  });

  it("the kept session is still released on unmount after a failed Review convert", async () => {
    const hook = await opened();
    failConvertOnce(refuse());
    await act(async () => { await hook.result.current.convert(target, true); });
    hook.unmount();
    expect(calls()).toContain("DELETE /canvas/imports/imp");
  });

  it("a failed convert without keepSession still clears the session and sets lost", async () => {
    const hook = await opened();
    failConvertOnce(refuse());
    await act(async () => { await hook.result.current.convert(); });
    expect(hook.result.current.opened).toBeNull();
    expect(hook.result.current.picked).toEqual([]);
    expect(hook.result.current.lost).toBe(true);
  });

  it("FIG_NOT_FOUND on a Review convert means the session is gone: expired behavior", async () => {
    const hook = await opened();
    failConvertOnce(refuse("FIG_NOT_FOUND"));
    await act(async () => { await hook.result.current.convert(target, true); });
    expect(hook.result.current.opened).toBeNull();
    expect(hook.result.current.lost).toBe(true);
    expect(hook.result.current.error).toMatch(/expired/i);
  });

  it("a session that was never converted is still released on unmount", async () => {
    const hook = await opened();
    hook.unmount();
    expect(calls()).toContain("DELETE /canvas/imports/imp");
  });
});
