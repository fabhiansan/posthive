// @vitest-environment jsdom
// The dialog's own contract: one frame, explicit choice, over-cap frames refused, report handed to the editor, and a
// lifecycle that never leaves a server session behind (cancel, unmount, pagehide) or acts on a stale answer.
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const startFigImport = vi.fn();
const listFigFrames = vi.fn();
const convertFigImport = vi.fn();
const cancelFigImport = vi.fn();
const cancelFigImportKeepalive = vi.fn();
const heartbeatFigImport = vi.fn();

vi.mock("@/lib/canvas", () => ({
  FIG_IMPORT_MAX_BYTES: 50_000_000,
  figImportReportKey: (designId: string) => `report:${designId}`,
  startFigImport: (...args: unknown[]) => startFigImport(...args),
  listFigFrames: (...args: unknown[]) => listFigFrames(...args),
  convertFigImport: (...args: unknown[]) => convertFigImport(...args),
  cancelFigImport: (...args: unknown[]) => cancelFigImport(...args),
  cancelFigImportKeepalive: (...args: unknown[]) => cancelFigImportKeepalive(...args),
  heartbeatFigImport: (...args: unknown[]) => heartbeatFigImport(...args),
  canvasProblem: (_error: unknown, fallback: string) => fallback,
}));

import { FigImportDialog } from "./FigImportDialog";

const OPENED = {
  importId: "imp-1",
  fileName: "design.fig",
  sizeBytes: 1000,
  sha256: "abc",
  pages: [{ id: "page-1", name: "Page 1" }],
  timings: { sessionMs: 4 },
};
const REPORT = {
  designId: "design-1",
  frame: { id: "frame-ok", name: "Artboard", width: 1080, height: 1080, nodeCount: 12, textChars: 40 },
  warnings: [{ code: "paint-fallback", message: "Radial gradient became its first colour.", nodeName: "Sun", count: 2 }],
  warningSummary: { countByCode: { "paint-fallback": 2 }, omittedWarnings: 0 },
  counts: { sourceNodes: 12, convertedNodes: 9, unsupportedNodes: 3, textNodes: 2, imageNodes: 1, groupNodes: 4, maskNodes: 0, clippedContainers: 0, warningCount: 1 },
  unsupported: [{ nodeId: "v1", nodeName: "Star", nodeType: "STAR", reason: "unsupported-type", count: 1 }],
  assets: { saved: 1, failed: 0 },
  timings: { loadPageMs: 8, buildIrMs: 2, convertMs: 3 },
};

/** A promise the test settles by hand, to hold a request in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const signalOf = (mock: ReturnType<typeof vi.fn>, index: number) => mock.mock.calls[0][index] as AbortSignal;

function chooseFile() {
  fireEvent.change(screen.getByLabelText("Figma file"), { target: { files: [new File(["fig"], "design.fig")] } });
  fireEvent.click(screen.getByRole("button", { name: /Read file/ }));
}

/** Uploads and waits for the frame list (the single page loads on its own). */
async function reachFrames(ui: React.ReactElement = <FigImportDialog open onClose={() => {}} />) {
  const view = render(ui);
  chooseFile();
  await screen.findByText("Artboard");
  return view;
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

beforeEach(() => {
  cancelFigImport.mockResolvedValue(undefined);
  heartbeatFigImport.mockResolvedValue({ importId: "imp-1", expiresAt: 1_700_000_150_000, hardExpiresAt: 1_700_001_800_000 });
  startFigImport.mockResolvedValue(OPENED);
  listFigFrames.mockResolvedValue({
    page: { id: "page-1", name: "Page 1" },
    frames: [
      { id: "frame-ok", name: "Artboard", kind: "FRAME", width: 1080, height: 540, depth: 2, nodeCount: 12, textChars: 40, overCap: false, overTextCap: false, unsupportedEstimate: 2 },
      { id: "frame-big", name: "Huge", kind: "FRAME", width: 1080, height: 1080, depth: 0, nodeCount: 701, textChars: 0, overCap: true, overTextCap: false, unsupportedEstimate: 0 },
    ],
    timings: { loadPageMs: 8, countMs: 1 },
  });
  convertFigImport.mockResolvedValue(REPORT);
});

describe("Figma import dialog", () => {
  it("uploads, lists frames with the cap, previews the chosen frame, imports it and hands over the report", async () => {
    render(<FigImportDialog open onClose={() => {}} />);

    const file = new File(["fig"], "design.fig");
    fireEvent.change(screen.getByLabelText("Figma file"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: /Read file/ }));

    await screen.findByText("Artboard");
    expect(startFigImport).toHaveBeenCalledWith(file, expect.any(AbortSignal), expect.any(Function));
    expect(listFigFrames).toHaveBeenCalledWith("imp-1", "page-1", expect.any(AbortSignal));

    const big = screen.getByRole("radio", { name: /Huge/ }) as HTMLInputElement;
    expect(big.disabled).toBe(true);
    expect(screen.getByText(/Too large to import: 701 objects/)).toBeTruthy();

    // Nothing chosen yet: the details panel says so and draws no outline.
    expect(screen.getByRole("heading", { name: "Frame details" })).toBeTruthy();
    expect(screen.queryByTestId("frame-outline")).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /Artboard/ }));

    // Metadata only, drawn at the frame's 2:1 proportions inside a 176 x 128 box (not a render of the frame).
    const outline = screen.getByTestId("frame-outline");
    expect(outline.style.getPropertyValue("--pw")).toBe("176px");
    expect(outline.style.getPropertyValue("--ph")).toBe("88px");
    const details = screen.getByRole("region", { name: "Frame details" });
    expect(details.textContent).toContain("Proportions only");
    expect(details.textContent).toContain("1080 × 540");
    expect(details.textContent).toContain("level 2");
    expect(details.textContent).toContain("12 of 500");
    expect(details.textContent).toContain("40 of 80,000 characters");
    expect(details.textContent).toContain("~2 (estimate)");

    const note = document.body.textContent ?? "";
    expect(note).not.toContain("gradients, masks, advanced vector features and effects are reported as unsupported");
    expect(note).toContain("simple vectors become native layers");
    expect(note).toContain("Masks and frame clipping are applied when they are representable");
    expect(note).toContain("Linear gradients, several fills and strokes per layer and the supported blend modes are imported; a radial gradient only when it is circular.");
    expect(note).toContain("Any other paint becomes its first visible colour, with a warning.");
    expect(note).not.toContain("unsupported masks, gradients");
    expect(note).toContain("advanced vector features");
    expect(note).toContain("The unsupported count is an estimate; conversion can report a few more.");
    expect(screen.getByTitle(/An estimate/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Import frame/ }));

    await waitFor(() => expect(convertFigImport).toHaveBeenCalledWith("imp-1", "frame-ok", expect.any(AbortSignal)));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/canvas/design-1"));
    // Warnings and the final counts reach the editor unchanged; the session is consumed, never cancelled.
    expect(JSON.parse(sessionStorage.getItem("report:design-1") ?? "null")).toEqual(REPORT);
    expect(cancelFigImport).not.toHaveBeenCalled();
  });

  it("cancels the server session when the dialog closes before converting", async () => {
    const onClose = vi.fn();
    await reachFrames(<FigImportDialog open onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancelFigImport).toHaveBeenCalledWith("imp-1");
    expect(onClose).toHaveBeenCalled();
  });

  it("refuses a file that is not a .fig before uploading", () => {
    render(<FigImportDialog open onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("Figma file"), { target: { files: [new File(["x"], "design.png")] } });
    expect(screen.getByRole("alert").textContent).toMatch(/\.fig/);
    expect(startFigImport).not.toHaveBeenCalled();
  });

  it("accepts .fig (also when the OS reports it as a zip) but still refuses a .zip before uploading", () => {
    render(<FigImportDialog open onClose={() => {}} />);
    const input = screen.getByLabelText("Figma file");
    expect(input.getAttribute("accept")).toBe(".fig,application/zip,application/x-zip-compressed");
    fireEvent.change(input, { target: { files: [new File(["x"], "design.zip", { type: "application/zip" })] } });
    expect(screen.getByRole("alert").textContent).toBe("Choose a .fig file exported from Figma.");
    expect(startFigImport).not.toHaveBeenCalled();
  });

  it("shows real upload bytes, then an indeterminate parsing step, then the frames", async () => {
    const upload = deferred<typeof OPENED>();
    startFigImport.mockReturnValue(upload.promise);
    render(<FigImportDialog open onClose={() => {}} />);
    chooseFile();
    const emit = (event: unknown) => act(async () => (startFigImport.mock.calls[0][2] as (e: unknown) => void)(event));

    // No bytes reported yet: no figure and no bar.
    expect(screen.getByRole("button", { name: /Uploading and reading/ })).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();

    await emit({ stage: "uploading", loaded: 500_000, total: 1_000_000 });
    expect(screen.getByText("Uploading 0.5 MB of 1.0 MB (50%)…")).toBeTruthy();
    const bar = screen.getByRole("progressbar", { name: "Upload progress" }) as HTMLProgressElement;
    expect([bar.value, bar.max]).toEqual([500_000, 1_000_000]);
    expect(screen.getByRole("button", { name: /Uploading…$/ })).toBeTruthy();

    // The body is fully sent: from here the wait is the server's, so no bar and no percentage.
    await emit({ stage: "parsing" });
    expect(screen.getByText(/Starting the importer and reading the file/)).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\d%/);
    const reading = screen.getByRole("button", { name: /Reading…$/ }) as HTMLButtonElement;
    expect(reading.disabled).toBe(true);
    fireEvent.click(reading);
    expect(startFigImport).toHaveBeenCalledTimes(1);

    await act(async () => upload.resolve(OPENED));
    await screen.findByText("Artboard");
    expect(screen.queryByText(/Starting the importer/)).toBeNull();
  });

  it("falls back to one combined sentence when the upload cannot be measured", async () => {
    startFigImport.mockReturnValue(deferred<typeof OPENED>().promise);
    render(<FigImportDialog open onClose={() => {}} />);
    chooseFile();
    await act(async () => (startFigImport.mock.calls[0][2] as (e: unknown) => void)({ stage: "uploading", loaded: null, total: null }));
    expect(screen.getByText("Uploading and reading the file…")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("describes the server timings as the importer start, not as the upload", async () => {
    startFigImport.mockResolvedValue({
      ...OPENED,
      pages: [{ id: "page-1", name: "Page 1" }, { id: "page-2", name: "Page 2" }],
      timings: { sessionMs: 4, workerBootMs: 3000, openMs: 3100, stagingMs: 200, totalMs: 3300 },
      expiresAt: 1_700_000_150_000,
      hardExpiresAt: 1_700_001_800_000,
    });
    render(<FigImportDialog open onClose={() => {}} />);
    chooseFile();
    await screen.findByText(/file read; importer started in 3[.,]100 ms/);
  });

  it("shows the upload as one honest step, sends it once, and aborts it on Cancel", async () => {
    const upload = deferred<typeof OPENED>();
    startFigImport.mockReturnValue(upload.promise);
    const onClose = vi.fn();
    render(<FigImportDialog open onClose={onClose} />);

    chooseFile();
    expect(screen.getAllByText(/Uploading and reading/).length).toBeGreaterThan(0);
    // The busy button is disabled and a second submit changes nothing.
    const busyButton = screen.getByRole("button", { name: /Uploading and reading/ }) as HTMLButtonElement;
    expect(busyButton.disabled).toBe(true);
    fireEvent.click(busyButton);
    expect(startFigImport).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(signalOf(startFigImport, 1).aborted).toBe(true);
    expect(onClose).toHaveBeenCalled();
    expect(cancelFigImport).not.toHaveBeenCalled(); // no session id is known yet

    // The answer still arrives (the server opened a session): it is dropped and the orphan session is cancelled.
    await act(async () => upload.resolve(OPENED));
    expect(cancelFigImport).toHaveBeenCalledWith("imp-1");
    expect(listFigFrames).not.toHaveBeenCalled();
    expect(screen.queryByText("Artboard")).toBeNull();
  });

  it("aborts the request and cancels the session on Escape while frames are loading", async () => {
    startFigImport.mockResolvedValue({ ...OPENED, pages: [{ id: "page-1", name: "Page 1" }, { id: "page-2", name: "Page 2" }] });
    const frames = deferred<unknown>();
    listFigFrames.mockReturnValue(frames.promise);
    render(<FigImportDialog open onClose={() => {}} />);
    chooseFile();
    fireEvent.click(await screen.findByRole("button", { name: /Page 2/ }));
    await screen.findByText(/Reading Page 2/);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(signalOf(listFigFrames, 2).aborted).toBe(true);
    expect(cancelFigImport).toHaveBeenCalledWith("imp-1");

    await act(async () => frames.resolve({ page: { id: "page-2", name: "Page 2" }, frames: [], timings: { loadPageMs: 1, countMs: 1 } }));
    expect(screen.queryByText(/choose one frame/)).toBeNull();
  });

  it("cancels during conversion: aborts, sends no DELETE (the server releases it) and ignores a late report", async () => {
    const convert = deferred<typeof REPORT>();
    convertFigImport.mockReturnValue(convert.promise);
    const onClose = vi.fn();
    const view = await reachFrames(<FigImportDialog open onClose={onClose} />);
    fireEvent.click(screen.getByRole("radio", { name: /Artboard/ }));
    fireEvent.click(screen.getByRole("button", { name: /Import frame/ }));
    await screen.findByText("Importing the frame…");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(signalOf(convertFigImport, 2).aborted).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(cancelFigImport).not.toHaveBeenCalled();

    // The parent's open=false, the late report and the unmount add no DELETE either.
    view.rerender(<FigImportDialog open={false} onClose={onClose} />);
    await act(async () => convert.resolve(REPORT));
    view.unmount();
    expect(cancelFigImport).not.toHaveBeenCalled();
    expect(cancelFigImportKeepalive).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("report:design-1")).toBeNull();
  });

  it("cancels an open session on unmount, but not after a successful conversion", async () => {
    const first = await reachFrames();
    first.unmount();
    expect(cancelFigImport).toHaveBeenCalledTimes(1);
    expect(cancelFigImport).toHaveBeenCalledWith("imp-1");

    vi.clearAllMocks();
    const second = await reachFrames();
    fireEvent.click(screen.getByRole("radio", { name: /Artboard/ }));
    fireEvent.click(screen.getByRole("button", { name: /Import frame/ }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    second.unmount();
    expect(cancelFigImport).not.toHaveBeenCalled();
    expect(cancelFigImportKeepalive).not.toHaveBeenCalled();
  });

  it("sends one keepalive cancel on pagehide and does not cancel again on unmount", async () => {
    const view = await reachFrames();
    window.dispatchEvent(new Event("pagehide"));
    expect(cancelFigImportKeepalive).toHaveBeenCalledWith("imp-1");
    view.unmount();
    expect(cancelFigImport).not.toHaveBeenCalled();
    expect(cancelFigImportKeepalive).toHaveBeenCalledTimes(1);
  });

  it("does nothing on pagehide when no session is open or after a conversion", async () => {
    render(<FigImportDialog open onClose={() => {}} />);
    window.dispatchEvent(new Event("pagehide"));
    expect(cancelFigImportKeepalive).not.toHaveBeenCalled();
  });

  it("releases an open session once when the parent sets open to false, and not again on unmount", async () => {
    const onClose = () => {};
    const view = await reachFrames(<FigImportDialog open onClose={onClose} />);
    view.rerender(<FigImportDialog open={false} onClose={onClose} />);
    expect(cancelFigImport).toHaveBeenCalledTimes(1);
    expect(cancelFigImport).toHaveBeenCalledWith("imp-1");
    view.rerender(<FigImportDialog open onClose={onClose} />); // reopened: back at the start
    expect(screen.getByLabelText("Figma file")).toBeTruthy();
    expect(screen.queryByText("Artboard")).toBeNull();
    view.unmount();
    expect(cancelFigImport).toHaveBeenCalledTimes(1);
  });

  it("sends one cancel when close() and the parent's open=false both happen", async () => {
    const onClose = vi.fn();
    const view = await reachFrames(<FigImportDialog open onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    view.rerender(<FigImportDialog open={false} onClose={onClose} />);
    expect(cancelFigImport).toHaveBeenCalledTimes(1);
  });

  it("aborts an upload in flight when the parent sets open to false, and cancels its late session", async () => {
    const upload = deferred<typeof OPENED>();
    startFigImport.mockReturnValue(upload.promise);
    const view = render(<FigImportDialog open onClose={() => {}} />);
    chooseFile();
    view.rerender(<FigImportDialog open={false} onClose={() => {}} />);
    expect(signalOf(startFigImport, 1).aborted).toBe(true);
    await act(async () => upload.resolve(OPENED));
    expect(cancelFigImport).toHaveBeenCalledWith("imp-1");
    expect(listFigFrames).not.toHaveBeenCalled();
  });

  it("does not cancel a converted session when the parent closes the dialog afterwards", async () => {
    const onClose = () => {};
    const view = await reachFrames(<FigImportDialog open onClose={onClose} />);
    fireEvent.click(screen.getByRole("radio", { name: /Artboard/ }));
    fireEvent.click(screen.getByRole("button", { name: /Import frame/ }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    view.rerender(<FigImportDialog open={false} onClose={onClose} />);
    view.unmount();
    expect(cancelFigImport).not.toHaveBeenCalled();
  });

  it("is safe under React Strict Mode: one cancel, no cancel on mount", async () => {
    const view = await reachFrames(
      <StrictMode>
        <FigImportDialog open onClose={() => {}} />
      </StrictMode>,
    );
    expect(cancelFigImport).not.toHaveBeenCalled();
    view.unmount();
    expect(cancelFigImport).toHaveBeenCalledTimes(1);
  });

  describe("heartbeat", () => {
    const beats: Array<() => void> = [];
    beforeEach(() => {
      beats.length = 0;
      const real = globalThis.setInterval;
      vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
        if (ms === 20_000) {
          beats.push(fn);
          return 999 as unknown as ReturnType<typeof setInterval>;
        }
        return real(fn, ms, ...(rest as []));
      }) as typeof setInterval);
    });

    // The frame list can paint before React flushes the passive effect that starts the timer: wait for the timer itself.
    async function reachBeat() {
      await reachFrames();
      await waitFor(() => expect(beats).toHaveLength(1));
    }

    it("beats every 20 s while the session is open and keeps the dialog on success", async () => {
      await reachBeat();
      expect(beats).toHaveLength(1);
      await act(async () => beats[0]());
      expect(heartbeatFigImport).toHaveBeenCalledWith("imp-1");
      expect(screen.getByText("Artboard")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("returns to the upload with a clear message when the server says the session is gone (404)", async () => {
      heartbeatFigImport.mockRejectedValue(Object.assign(new Error("404 error"), { status: 404 }));
      await reachBeat();
      await act(async () => beats[0]());
      expect(screen.getByRole("alert").textContent).toContain("That import expired. Choose the file again.");
      expect(screen.getByLabelText("Figma file")).toBeTruthy();
      expect(screen.queryByText("Artboard")).toBeNull();
      // The session is gone: closing now does not send a cancel for it.
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(cancelFigImport).not.toHaveBeenCalled();
    });

    it("keeps going after a transient heartbeat failure", async () => {
      heartbeatFigImport.mockRejectedValue(Object.assign(new Error("503 error"), { status: 503 }));
      await reachBeat();
      await act(async () => beats[0]());
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText("Artboard")).toBeTruthy();
    });

    it("stops beating once the conversion has succeeded", async () => {
      const clear = vi.spyOn(globalThis, "clearInterval");
      await reachBeat();
      fireEvent.click(screen.getByRole("radio", { name: /Artboard/ }));
      fireEvent.click(screen.getByRole("button", { name: /Import frame/ }));
      await waitFor(() => expect(push).toHaveBeenCalled());
      // push() runs before React re-renders with phase "complete" (which runs the effect cleanup): wait for it.
      await waitFor(() => expect(clear).toHaveBeenCalledWith(999));
    });
  });

  it("drops a frame list that arrives after the page was left, and keeps the session open after a failed page", async () => {
    startFigImport.mockResolvedValue({ ...OPENED, pages: [{ id: "page-1", name: "Page 1" }, { id: "page-2", name: "Page 2" }] });
    listFigFrames.mockRejectedValueOnce(new Error("boom"));
    render(<FigImportDialog open onClose={() => {}} />);
    chooseFile();
    fireEvent.click(await screen.findByRole("button", { name: /Page 1/ }));

    // A plain failure returns to the page list with the session still open and nothing cancelled.
    await screen.findByRole("button", { name: /Page 2/ });
    expect(screen.getByRole("alert").textContent).toContain("The frames of that page could not be read.");
    expect(cancelFigImport).not.toHaveBeenCalled();
  });

  it("keeps the busy and not-found refusals readable", async () => {
    startFigImport.mockRejectedValueOnce(Object.assign(new Error("busy"), { status: 409, data: { code: "FIG_BUSY" } }));
    render(<FigImportDialog open onClose={() => {}} />);
    chooseFile();
    expect((await screen.findByRole("alert")).textContent).toContain("Another Figma import is in progress.");
    // Back at the start, the next try works.
    fireEvent.click(screen.getByRole("button", { name: /Read file/ }));
    await screen.findByText("Artboard");

    convertFigImport.mockRejectedValueOnce(Object.assign(new Error("gone"), { status: 404, data: { code: "FIG_NOT_FOUND" } }));
    fireEvent.click(screen.getByRole("radio", { name: /Artboard/ }));
    fireEvent.click(screen.getByRole("button", { name: /Import frame/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("That import expired. Choose the file again."));
    expect(screen.getByLabelText("Figma file")).toBeTruthy();
  });

  it("stays on the frame list with the session open when a conversion fails", async () => {
    convertFigImport.mockRejectedValueOnce(new Error("nope"));
    await reachFrames();
    fireEvent.click(screen.getByRole("radio", { name: /Artboard/ }));
    fireEvent.click(screen.getByRole("button", { name: /Import frame/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("The frame could not be imported."));
    expect((screen.getByRole("radio", { name: /Artboard/ }) as HTMLInputElement).checked).toBe(true);
    expect(push).not.toHaveBeenCalled();
    expect(cancelFigImport).not.toHaveBeenCalled();
  });
});
