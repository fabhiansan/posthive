// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { CanvasDocument } from "posthive-canvas";

const h = vi.hoisted(() => ({ autosave: null as null | { value: unknown; save: (id: string, v: number, s: { doc: unknown; name: string }) => Promise<unknown> }, saveDesign: vi.fn() }));

vi.mock("@/components/Toast", () => ({ useToast: () => ({ warning: () => {}, error: () => {}, success: () => {} }) }));
vi.mock("@/lib/capabilities", () => ({ useCapabilities: () => ({}) }));
vi.mock("@/lib/canvas", async (orig) => ({ ...(await orig<typeof import("@/lib/canvas")>()), saveDesign: h.saveDesign, editorFonts: () => ({}), getDesign: vi.fn() }));
vi.mock("./useAutosave", () => ({
  useAutosave: (args: NonNullable<typeof h.autosave>) => {
    h.autosave = args;
    return { info: { state: "saved", dirty: false }, retry: () => {}, reload: () => {}, flush: async () => true, version: 1, currentVersion: () => 1 };
  },
}));
// Everything around the stage is out of scope here; the shell only passes its children through.
vi.mock("./CanvasShell", () => ({ CanvasShell: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("./ExportMenu", () => ({ ExportMenu: () => null }));
vi.mock("./Inspector", () => ({ Inspector: () => null }));
vi.mock("./LayersPanel", () => ({ LayersPanel: () => null }));
vi.mock("./PublishAction", () => ({ PublishAction: () => null }));
vi.mock("./ReviewIndicator", () => ({ ReviewIndicator: () => null }));
vi.mock("./FigImportReport", () => ({ FigImportReport: () => null }));
vi.mock("./SaveStatus", () => ({ needsBanner: () => false, SaveBanner: () => null, SaveStatus: () => null }));
vi.mock("./Toolbar", () => ({ Toolbar: () => null }));
vi.mock("@/components/ConfirmDialog", () => ({ ConfirmDialog: () => null }));

import { CanvasEditor } from "./CanvasEditor";
import type { CanvasEngine, LoadedDesign } from "./useCanvasBootstrap";

beforeEach(() => {
  h.autosave = null;
  h.saveDesign.mockReset().mockResolvedValue({ version: 2 });
});
afterEach(cleanup);

const doc = (width: number): CanvasDocument => ({ schemaVersion: 1, width, height: 100, background: { color: "#fff" }, nodes: [] });
const engine = {
  CanvasStage: ({ doc: d }: { doc: CanvasDocument }) => <span data-testid="stage" data-width={d.width} />,
  createHistory: (present: unknown) => ({ present }),
  canUndo: () => false,
  canRedo: () => false,
  nodeById: () => undefined,
  LIMITS: { designName: { max: 80 }, nodeName: { max: 80 } },
} as unknown as CanvasEngine;

const loaded = (document: LoadedDesign["document"], template: LoadedDesign["template"] = null): LoadedDesign => ({
  id: "d1",
  version: 1,
  name: "Imported",
  document,
  template,
  latestRevision: null,
  images: new Map(),
  missing: [],
  badApiBase: false,
});

describe("CanvasEditor, carousel by document", () => {
  it("a deck with no template (a .fig import) shows the slide navigator and saves the whole deck", async () => {
    const deck = { schemaVersion: 2 as const, format: "carousel" as const, slides: [doc(100), doc(200), doc(300)], slideIds: ["a", "b", "c"] };
    render(<CanvasEditor engine={engine} design={loaded(deck)} />);
    expect(screen.getByText((_, el) => el?.tagName === "P" && el.textContent === "Slide 1 / 3")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Slide \d$/ })).toHaveLength(3);

    await h.autosave!.save("d1", 1, { doc: h.autosave!.value, name: "Imported" });
    const sent = h.saveDesign.mock.calls[0][1].document;
    expect(sent.slideIds).toEqual(["a", "b", "c"]);
    expect(sent.slides).toHaveLength(3);
  });

  it("a single-slide design with no template stays single: no navigator, a v1 document is saved", async () => {
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} />);
    expect(screen.queryByText(/^Slide \d+ \/ \d+$/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Add slide/ })).toBeNull();

    await h.autosave!.save("d1", 1, { doc: h.autosave!.value, name: "Imported" });
    expect(h.saveDesign.mock.calls[0][1].document).toEqual(doc(100));
  });
});
