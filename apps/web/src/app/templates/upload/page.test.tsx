// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  startFigImport: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  search: "",
  role: "designer" as string,
  paintWrite: true,
  deckWrite: true,
  toast: { toast: vi.fn(), success: vi.fn(), error: vi.fn(), danger: vi.fn(), warning: vi.fn() },
  routes: {} as Record<string, (init?: { body?: string }) => unknown>,
}));

vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u, API_BASE: "", errorText: () => null }));
vi.mock("@/lib/canvas", async (orig) => ({ ...(await orig<typeof import("@/lib/canvas")>()), startFigImport: h.startFigImport }));
vi.mock("@/lib/capabilities", () => ({ useCapabilities: () => ({ paintWrite: h.paintWrite, deckWrite: h.deckWrite }) }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { name: "Dewi Kusuma", role: h.role } }) }));
vi.mock("@/context/WorkspaceContext", () => ({
  useWorkspace: () => ({ activeWorkspace: { id: "ws-1", name: "Workspace", role: h.role, approvalRequired: true }, loading: false }),
}));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));
vi.mock("@/components/TrialUrgentBanner", () => ({ TrialUrgentBanner: () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, replace: h.replace }),
  usePathname: () => "/templates/upload",
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock("@/lib/useNotifications", () => ({
  useNotifications: () => ({ unread: 0, items: null, loading: false, error: null, load: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn() }),
}));

// The Studio engine (Konva) is not loaded in jsdom; the engine preview has its own test. The stand-in shows which frames the page handed it.
vi.mock("@/components/templates/upload/FigImportPreview", () => ({
  FigImportPreview: ({ art, frameIds }: { art: unknown; frameIds?: string[] }) => (
    <div data-testid="engine-preview" data-art={art ? "yes" : "no"} data-ids={frameIds?.join(",") ?? ""} />
  ),
}));

import UploadTemplatePage from "./page";

const frame = (id: string, name: string, width = 1080, height = 1350, extra: Record<string, unknown> = {}) => ({
  id, name, kind: "FRAME", width, height, depth: 1, nodeCount: 10, textChars: 100, overCap: false, overTextCap: false, unsupportedEstimate: 0, ...extra,
});
const FRAMES = [frame("a", "Cover"), frame("b", "Slide two"), frame("c", "Slide three"), frame("w", "Wide", 1920, 1080), frame("s", "Group", 1080, 1350, { kind: "SECTION" })];
const OPENED = { importId: "imp", fileName: "deck.fig", sizeBytes: 3000, sha256: "x", pages: [{ id: "p1", name: "Page 1" }], timings: { sessionMs: 1 } };
const reportFor = (ids: string[]) => ({
  designId: "d1",
  frame: { id: ids[0], name: "Cover", width: 1080, height: 1350, nodeCount: 10, textChars: 100 },
  frames: ids.map((id, i) => ({ id, name: `Frame ${i + 1}`, width: 1080, height: 1350, nodeCount: 10, textNodes: 2, imageNodes: 1, warningCount: 0 })),
  slides: ids.length > 1 ? ids.map((_, i) => `slide-${i + 1}`) : [],
  warnings: [], warningSummary: {}, unsupported: [],
  counts: { convertedNodes: 30, unsupportedNodes: 0, textNodes: 6, imageNodes: 3, warningCount: 0 },
  assets: { saved: 3, failed: 0 },
  timings: {},
});
const doc = (permission: string) => ({ schemaVersion: 1, nodes: [{ id: "n1", type: "text", permission }] });
const design = (id: string, permission = "protected", template: unknown = null) => ({ design: { id, name: `Design ${id}`, version: 3, updatedAt: "2026-11-10T03:00:00.000Z", template, latestRevision: null, document: doc(permission) } });
const conflict = (code: string) => Object.assign(new Error(code), { status: 409, data: { code } });

const key = (path: string, init?: { method?: string }) => `${init?.method ?? "GET"} ${path}`;
const calls = () => h.apiFetch.mock.calls.map(([p, i]) => key(p, i));
const countOf = (k: string) => calls().filter((c) => c === k).length;
const bodyOf = (k: string) => JSON.parse(h.apiFetch.mock.calls.find(([p, i]) => key(p, i) === k)![1].body);

beforeEach(() => {
  vi.clearAllMocks();
  h.role = "designer";
  h.search = "";
  h.paintWrite = true;
  h.deckWrite = true;
  h.startFigImport.mockResolvedValue(OPENED);
  h.routes = {
    "GET /templates": () => ({ templates: [] }),
    "GET /canvas/designs": () => ({ designs: [] }),
    "GET /canvas/imports/imp/pages/p1/frames": () => ({ page: { id: "p1", name: "Page 1" }, frames: FRAMES, timings: {} }),
    "POST /canvas/imports/imp/convert": (init) => reportFor(JSON.parse(init!.body!).frameIds),
    "POST /canvas/imports/imp/preview": (init) => ({ art: { schemaVersion: 1 }, frameIds: JSON.parse(init!.body!).frameIds, warnings: [], counts: { convertedNodes: 30, unsupportedNodes: 0, textNodes: 6, imageNodes: 3, warningCount: 0 }, assets: { saved: 2, failed: 0 } }),
    "POST /templates": () => ({ template: { id: "t1" } }),
    "PUT /canvas/templates/t1/design": () => ({ designId: "free" }),
    "POST /canvas/templates/t1/design": () => ({ design: { id: "dz", name: "x", version: 1 } }),
    "PATCH /templates/t1/status": () => ({ template: { id: "t1" } }),
    "POST /canvas/designs/free/publish": () => ({ revision: { number: 1 } }),
    "GET /canvas/designs/free": () => design("free"),
  };
  h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    const route = h.routes[key(path, init)];
    if (!route) throw new Error(`unexpected ${key(path, init)}`);
    return route(init);
  });
});
afterEach(cleanup);

const go = (name: string) => userEvent.click(screen.getByRole("button", { name }));
const stepper = () => screen.queryByRole("navigation", { name: "Upload template progress" });
const toUpload = async () => {
  render(<UploadTemplatePage />);
  await screen.findByRole("heading", { name: "How would you like to start?" });
  await go("Continue with upload");
  await userEvent.upload(await screen.findByLabelText("Figma file"), new File(["x"], "deck.fig"));
  await screen.findByText(/1 file uploaded/);
};
const toFrames = async () => {
  await toUpload();
  await go("Preview import");
  await screen.findByRole("checkbox", { name: /Cover/ });
};
// The shared (engine) preview received the document of exactly these frames.
const engineShows = (ids: string) => waitFor(() => {
  const p = screen.getByTestId("engine-preview");
  expect(p.getAttribute("data-art")).toBe("yes");
  expect(p.getAttribute("data-ids")).toBe(ids);
});
const toReview = async () => {
  await toFrames();
  await go("Select all");
  await engineShows("a,b,c");
};
const box = (name: RegExp) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const previews = () => h.apiFetch.mock.calls.filter(([p]) => p === "/canvas/imports/imp/preview");
const importBtn = () => screen.getByRole("button", { name: "Import & Open Studio" }) as HTMLButtonElement;
const pickCategory = () => userEvent.selectOptions(screen.getByLabelText("Content category"), "Case Study");
const toDetails = async (permission = "text") => {
  h.routes["GET /canvas/designs/free"] = () => design("free", permission);
  h.search = "design=free";
  render(<UploadTemplatePage />);
  await screen.findByRole("heading", { name: "Template Information" });
};

describe("Upload Template: access", () => {
  it("a designer sees the wizard; Marketing sees the lock and a way back, and no wizard", async () => {
    render(<UploadTemplatePage />);
    expect(await screen.findByRole("heading", { name: "How would you like to start?" })).toBeTruthy();
    cleanup();
    h.role = "member";
    render(<UploadTemplatePage />);
    expect(await screen.findByText("Uploading templates is for the design team")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to library" }).getAttribute("href")).toBe("/templates");
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("with `template=` and `design=` in the address a reload goes to the template's own page", async () => {
    h.search = "template=t1&design=free";
    render(<UploadTemplatePage />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/templates/t1?design=free"));
  });
});

describe("Upload Template: the entry", () => {
  it("offers exactly three starts in order, the .fig first and chosen, and no stepper yet", async () => {
    render(<UploadTemplatePage />);
    const radios = await screen.findAllByRole("radio");
    expect(radios.map((r) => r.closest("label")!.textContent)).toEqual([
      expect.stringContaining("Upload a Figma file (.fig)"),
      expect.stringContaining("Choose an existing template"),
      expect.stringContaining("Start from a blank canvas"),
    ]);
    expect((radios[0] as HTMLInputElement).checked).toBe(true);
    expect(stepper()).toBeNull();
    expect(screen.getByText("Create once. Keep every campaign on brand.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Your next master template" })).toBeTruthy();
    expect(screen.getByText("New master · Designer workspace")).toBeTruthy();
    // the empty outline is capped so every row of the card stays above the footer
    expect(screen.getByText(/The first frame appears here/).parentElement!.className).toContain("max-h-72");
    expect(await screen.findByText("No templates yet. The ones you create appear here.")).toBeTruthy();
  });

  it("shows the Figma requirements for the .fig choice only, and the primary button follows the choice", async () => {
    render(<UploadTemplatePage />);
    expect(await screen.findByRole("heading", { name: "Figma file requirements" })).toBeTruthy();
    expect(within(screen.getByRole("heading", { name: "Figma file requirements" }).closest("section")!).getAllByRole("listitem")).toHaveLength(4);
    await userEvent.click(screen.getByRole("radio", { name: /blank canvas/ }));
    expect(screen.queryByRole("heading", { name: "Figma file requirements" })).toBeNull();
    expect(screen.getByRole("button", { name: "Start blank" })).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: /existing template/ }));
    expect((screen.getByRole("button", { name: "Choose a template" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lists the templates changed last, newest first, each linking to its page", async () => {
    const t = (id: string, name: string, updatedAt: string) => ({ id, name, category: "Quote", pillar: null, published: true, format: "single", slides: null, platforms: [], previewUrl: null, linkUrl: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt });
    h.routes["GET /templates"] = () => ({ templates: [t("t1", "Old", "2026-02-01T00:00:00.000Z"), t("t2", "New", "2026-03-01T00:00:00.000Z")] });
    render(<UploadTemplatePage />);
    const links = within(await screen.findByRole("region", { name: "Recently updated" })).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/templates/t2", "/templates/t1"]);
  });

  it("disables the .fig start while the import is unavailable", async () => {
    h.paintWrite = false;
    render(<UploadTemplatePage />);
    const radios = await screen.findAllByRole("radio");
    expect((radios[0] as HTMLInputElement).disabled).toBe(true);
    expect((radios[2] as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("Figma import is not available in this environment yet.")).toBeTruthy();
  });

  it("enables the .fig start, without the unavailable hint, when the import is available", async () => {
    h.paintWrite = true;
    render(<UploadTemplatePage />);
    const radios = await screen.findAllByRole("radio");
    expect((radios[0] as HTMLInputElement).disabled).toBe(false);
    expect((radios[0] as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText("Figma import is not available in this environment yet.")).toBeNull();
  });

  it("choosing an existing template only opens it; nothing is created", async () => {
    h.routes["GET /templates"] = () => ({ templates: [{ id: "t9", category: "Case Study", name: "Case", published: false, platforms: [], createdAt: "2026-01-01T00:00:00.000Z" }] });
    render(<UploadTemplatePage />);
    await userEvent.click(await screen.findByRole("radio", { name: /existing template/ }));
    await userEvent.click(await screen.findByRole("radio", { name: /Case/ }));
    await go("Choose a template");
    expect(h.push).toHaveBeenCalledWith("/templates/t9");
    expect(calls().filter((c) => c.startsWith("POST /"))).toEqual([]);
  });
});

describe("Upload Template: upload and review", () => {
  it("shows the 3-step stepper once a .fig is on its way, with the real file facts and a status line", async () => {
    await toUpload();
    expect(within(stepper()!).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getAllByText("deck.fig").length).toBeGreaterThan(0);
    expect(screen.getByText(/1 file uploaded · /)).toBeTruthy();
    expect(screen.getByText("Uploaded")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(h.startFigImport).toHaveBeenCalledTimes(1);
  });

  it("rejects a file that is not a .fig", async () => {
    render(<UploadTemplatePage />);
    await go("Continue with upload");
    await userEvent.upload(await screen.findByLabelText("Figma file"), new File(["x"], "deck.png"), { applyAccept: false });
    expect(screen.getByText("Choose a .fig file exported from Figma.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Preview import" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Back and forward keep the file and the live session: nothing is uploaded or read again", async () => {
    await toReview();
    await go("Back");
    await userEvent.click(await screen.findByRole("button", { name: "Preview import" }));
    await engineShows("a,b,c");
    expect(h.startFigImport).toHaveBeenCalledTimes(1);
    expect(countOf("GET /canvas/imports/imp/pages/p1/frames")).toBe(1);
  });

  it("draws the imported document from the preview endpoint with the shared preview, with the counts of that conversion", async () => {
    await toReview();
    expect(bodyOf("POST /canvas/imports/imp/preview")).toEqual({ frameIds: ["a", "b", "c"] });
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("3 / 5 selected")).toBeTruthy();
    expect(screen.getByText("30 elements")).toBeTruthy();
    expect(screen.getByText(/No warnings/)).toBeTruthy();
  });

  it("groups import warnings by code with a count and examples, never one card per occurrence", async () => {
    const warn = (code: string, i: number) => ({ code, message: `${code} message ${i}`, nodeId: `n${code}${i}` });
    const list = [...Array.from({ length: 9 }, (_, i) => warn("FONT_FALLBACK", i)), ...Array.from({ length: 8 }, (_, i) => warn("CONTAINER_PAINT_DROPPED", i))];
    const base = h.routes["POST /canvas/imports/imp/preview"];
    h.routes["POST /canvas/imports/imp/preview"] = (init) => ({ ...(base(init) as object), warnings: list });
    await toReview();
    const box = screen.getByRole("heading", { name: "Import warnings" }).closest("section")!;
    const cards = within(box).getAllByRole("listitem");
    expect(cards).toHaveLength(2);
    expect(within(box).getByText("Font fallback · 9 notices")).toBeTruthy();
    expect(within(box).getByText("Container paint dropped · 8 notices")).toBeTruthy();
    expect(within(cards[0]).getByText("FONT_FALLBACK message 0")).toBeTruthy();
    expect(within(cards[0]).queryByText("FONT_FALLBACK message 2")).toBeNull();
    expect(within(cards[0]).getByText("and 7 more")).toBeTruthy();
    expect(within(box).getByText("17 notices")).toBeTruthy();
  });

  it("starts with nothing selected, every importable frame enabled, no preview asked and Import off", async () => {
    await toFrames();
    for (const n of [/Cover/, /Slide two/, /Slide three/, /Wide/]) {
      expect(box(n).checked).toBe(false);
      expect(box(n).disabled).toBe(false);
    }
    expect(box(/Group/).disabled).toBe(true); // a section is never importable
    expect(screen.getAllByText("0 of 5 frames selected").length).toBeGreaterThan(0);
    expect(importBtn().disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Clear" }) as HTMLButtonElement).disabled).toBe(true);
    expect(previews()).toHaveLength(0);
  });

  it("one chosen frame is a valid single design: Import is on and sends just that frame", async () => {
    await toFrames();
    await userEvent.click(box(/Slide two/));
    await engineShows("b");
    expect(importBtn().disabled).toBe(false);
    await go("Import & Open Studio");
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/canvas/d1"));
    expect(bodyOf("POST /canvas/imports/imp/convert")).toEqual({ frameIds: ["b"] });
  });

  it("several frames of one size are chosen and imported together, in the order chosen", async () => {
    await toFrames();
    await userEvent.click(box(/Slide three/));
    await userEvent.click(box(/Cover/));
    await engineShows("c,a");
    await go("Import & Open Studio");
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/canvas/d1"));
    expect(bodyOf("POST /canvas/imports/imp/convert")).toEqual({ frameIds: ["c", "a"] });
  });

  it("the first chosen frame sets the size: other sizes stay visible but disabled, with a reason naming both", async () => {
    await toFrames();
    await userEvent.click(box(/Wide/));
    expect(box(/Cover/).disabled).toBe(true);
    expect(box(/Slide two/).disabled).toBe(true);
    expect(screen.getAllByText("Different size (1080 × 1350). The selected frames are 1920 × 1080.")).toHaveLength(3);
    expect(box(/Wide/).disabled).toBe(false);
    expect(importBtn().disabled).toBe(false);
  });

  it("Clear empties the choice, lifts the size constraint and turns Import off", async () => {
    await toFrames();
    await userEvent.click(box(/Wide/));
    expect(box(/Cover/).disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(box(/Wide/).checked).toBe(false);
    for (const n of [/Cover/, /Slide two/, /Slide three/, /Wide/]) expect(box(n).disabled).toBe(false);
    expect(importBtn().disabled).toBe(true);
  });

  it("unchoosing the last frame lifts the size constraint too", async () => {
    await toFrames();
    await userEvent.click(box(/Wide/));
    await userEvent.click(box(/Wide/));
    expect(box(/Cover/).disabled).toBe(false);
  });

  it("Select all with nothing chosen takes the size of the first importable frame", async () => {
    h.routes["GET /canvas/imports/imp/pages/p1/frames"] = () => ({ page: { id: "p1", name: "Page 1" }, frames: [frame("s", "Group", 1080, 1350, { kind: "SECTION" }), FRAMES[3], FRAMES[0], FRAMES[1]], timings: {} });
    await toFrames();
    await go("Select all");
    expect(box(/Wide/).checked).toBe(true);
    expect(box(/Cover/).checked).toBe(false);
    expect(box(/Slide two/).checked).toBe(false);
    await engineShows("w");
  });

  it("Select all with a choice stays inside that size", async () => {
    await toFrames();
    await userEvent.click(box(/Slide three/));
    await go("Select all");
    expect([/Cover/, /Slide two/, /Slide three/].map((n) => box(n).checked)).toEqual([true, true, true]);
    expect(box(/Wide/).checked).toBe(false);
    await waitFor(() => expect(previews().at(-1)![1].body).toBe(JSON.stringify({ frameIds: ["c", "a", "b"] })));
  });

  it("asks for a new preview when the selection changes", async () => {
    await toReview();
    await userEvent.click(screen.getByRole("checkbox", { name: /Slide three/ }));
    await waitFor(() => expect(h.apiFetch.mock.calls.filter(([p]) => p === "/canvas/imports/imp/preview")).toHaveLength(2));
    expect(JSON.parse(h.apiFetch.mock.calls.filter(([p]) => p === "/canvas/imports/imp/preview")[1][1].body)).toEqual({ frameIds: ["a", "b"] });
  });

  it("imports the chosen frames in one request behind a saving modal that cannot be dismissed, then opens Studio", async () => {
    let finish: (v: unknown) => void = () => undefined;
    h.routes["POST /canvas/imports/imp/convert"] = (init) => new Promise((resolve) => { finish = () => resolve(reportFor(JSON.parse(init!.body!).frameIds)); });
    await toReview();
    await go("Import & Open Studio");
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Saving…", { selector: "h2" })).toBeTruthy();
    expect(within(dialog).getByText("Keep this window open until saving is complete.")).toBeTruthy();
    expect(dialog.className).toContain("bg-white");
    const wait = within(dialog).getByRole("button", { name: "Saving…" }) as HTMLButtonElement;
    expect(wait.disabled).toBe(true);
    expect(wait.className).toContain("h-14");
    await userEvent.keyboard("{Escape}");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(document.body);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    finish(null);
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/canvas/d1"));
    expect(bodyOf("POST /canvas/imports/imp/convert")).toEqual({ frameIds: ["a", "b", "c"] });
    expect(countOf("POST /templates")).toBe(0);
  });

  it("a failed import closes the modal and says why", async () => {
    h.routes["POST /canvas/imports/imp/convert"] = () => { throw Object.assign(new Error("Every slide must be the same size as slide 1."), { status: 422, data: { code: "FRAME_SIZE_MISMATCH" } }); };
    await toReview();
    await go("Import & Open Studio");
    expect((await screen.findAllByRole("alert"))[0].textContent).toContain("Every slide must be the same size as slide 1");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.push).not.toHaveBeenCalled();
  });
});

describe("Upload Template: template information", () => {
  it("`?design=` lands on the details step with no stepper; Back to editor goes to that design", async () => {
    await toDetails();
    expect(stepper()).toBeNull();
    expect(screen.getByText("Template: Draft")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "D · Marketing preview" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "A · Template information", hidden: true })).toBeTruthy();
    expect(screen.queryByText("Choose a publishing platform to preview it.")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: /Instagram/ }));
    expect(screen.getByRole("tab", { name: "Instagram" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("link", { name: "Back to editor" }).getAttribute("href")).toBe("/canvas/free");
  });

  it("an unusable `?design=` falls back to the entry", async () => {
    h.routes["GET /canvas/designs/free"] = () => { throw Object.assign(new Error("nope"), { status: 404 }); };
    h.search = "design=free";
    render(<UploadTemplatePage />);
    expect(await screen.findByRole("heading", { name: "How would you like to start?" })).toBeTruthy();
    cleanup();
    h.search = "design=../x";
    render(<UploadTemplatePage />);
    expect(await screen.findByRole("heading", { name: "How would you like to start?" })).toBeTruthy();
  });

  it("Review template saves a DRAFT (template, attach), never publishes, and goes to the publish page", async () => {
    await toDetails();
    expect((screen.getByRole("button", { name: "Review template" }) as HTMLButtonElement).disabled).toBe(true);
    await pickCategory();
    await go("Review template");
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/t1/publish"));
    expect(calls().filter((c) => /^(POST|PUT|PATCH) /.test(c))).toEqual(["POST /templates", "PUT /canvas/templates/t1/design"]);
    expect(bodyOf("POST /templates")).toMatchObject({ category: "Case Study" });
  });

  it("a failed attach keeps the template: Open draft is offered and Try again never posts it twice", async () => {
    let puts = 0;
    h.routes["PUT /canvas/templates/t1/design"] = () => {
      if (puts++ === 0) throw Object.assign(new Error("boom"), { status: 500 });
      return { designId: "free" };
    };
    await toDetails();
    await pickCategory();
    await go("Review template");
    await screen.findByRole("link", { name: "Open draft" });
    await go("Try again");
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/t1/publish"));
    expect(countOf("POST /templates")).toBe(1);
    expect(countOf("PUT /canvas/templates/t1/design")).toBe(2);
  });

  it("a blank start creates the template, then its design, and opens Studio", async () => {
    render(<UploadTemplatePage />);
    await userEvent.click(await screen.findByRole("radio", { name: /blank canvas/ }));
    await go("Start blank");
    await pickCategory();
    await go("Create and open Studio");
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/canvas/dz?returnTo=/templates/t1"));
    expect(calls().filter((c) => c.startsWith("POST /"))).toEqual(["POST /templates", "POST /canvas/templates/t1/design"]);
  });
});
