// @vitest-environment jsdom
// The designer's Publish: an unlinked design hands over to Make Template, a linked one publishes a revision.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CanvasDeck, RevisionInfo } from "@/lib/canvas";

const h = vi.hoisted(() => ({
  push: vi.fn(),
  publishDesign: vi.fn(),
  uploadDesignPreview: vi.fn(),
  exportPreviews: vi.fn(),
  toast: { toast: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/lib/canvas", async (orig) => ({ ...(await orig<typeof import("@/lib/canvas")>()), publishDesign: h.publishDesign, uploadDesignPreview: h.uploadDesignPreview }));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));

import { PublishAction } from "./PublishAction";

const deck: CanvasDeck = { schemaVersion: 2, format: "carousel", slides: [], slideIds: [] };
const linked = { id: "t1", category: "Case Study", published: false, format: null, slides: null };
const next: RevisionInfo = { number: 2, designVersion: 7, createdAt: "2026-12-11T00:00:00.000Z" };

function setup(template: typeof linked | null, over: { flush?: () => Promise<boolean>; currentVersion?: () => number | null } = {}, extra: Partial<React.ComponentProps<typeof PublishAction>> = {}) {
  const props = {
    designId: "odd/id",
    template,
    revision: null,
    version: 7,
    dirty: false,
    deck,
    analyse: () => ({ fields: [], hidden: [] }),
    flush: vi.fn(over.flush ?? (async () => true)),
    currentVersion: vi.fn(over.currentVersion ?? (() => 7)),
    exportPreviews: h.exportPreviews,
    onPublished: vi.fn(),
    onBackTemplate: vi.fn(),
  };
  render(<PublishAction {...props} {...extra} />);
  return props;
}

const SAVING = "Please wait while we save your design and changes.";

function deferred() {
  let resolve!: (v: boolean) => void;
  const promise = new Promise<boolean>((r) => (resolve = r));
  return { promise, resolve };
}

const openDialog = () => userEvent.click(screen.getByRole("button", { name: "Publish" }));

const blobs = [new Blob(["a"]), new Blob(["b"])];
const urls = ["/canvas-previews/odd/id/0.png", "/canvas-previews/odd/id/1.png"];

beforeEach(() => {
  vi.clearAllMocks();
  h.exportPreviews.mockResolvedValue(blobs);
  h.uploadDesignPreview.mockImplementation(async (_id: string, blob: Blob) => urls[blobs.indexOf(blob)]);
});
afterEach(cleanup);

describe("PublishAction, footer form", () => {
  it("a custom label still opens the same dialog, and hideRevision drops the revision readout", async () => {
    const withRevision = { number: 3, designVersion: 7, createdAt: "2026-12-11T00:00:00.000Z" };
    setup(linked, {}, { label: "Next Step", variant: "default", icon: false, hideRevision: true, revision: withRevision });
    expect(screen.queryByText(/Revision 3/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Next Step" }));
    expect(await screen.findByRole("button", { name: "Stay in Studio" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Publish revision 4" })).toBeTruthy();
  });

  it("shows the revision readout by default", () => {
    setup(linked, {}, { revision: { number: 3, designVersion: 7, createdAt: "2026-12-11T00:00:00.000Z" } });
    expect(screen.getByText(/Revision 3/)).toBeTruthy();
  });
});

describe("PublishAction", () => {
  it("unlinked: Stay in Studio sends Back to the library and publishes nothing", async () => {
    const p = setup(null);
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Stay in Studio" }));
    expect(p.onBackTemplate).toHaveBeenCalledWith("/templates");
    expect(h.publishDesign).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("unlinked: confirm saves and publishes the revision, then opens Make Template without changing Back", async () => {
    h.publishDesign.mockResolvedValue({ revision: next });
    const p = setup(null);
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/upload?design=odd%2Fid"));
    expect(p.flush).toHaveBeenCalledTimes(1);
    expect(h.publishDesign).toHaveBeenCalledTimes(1);
    expect(h.publishDesign).toHaveBeenCalledWith("odd/id", 7, urls);
    expect(p.onBackTemplate).not.toHaveBeenCalled();
  });

  it("unlinked: exports, then uploads each preview in order, then publishes with those URLs", async () => {
    const order: string[] = [];
    h.exportPreviews.mockImplementation(async () => (order.push("export"), blobs));
    h.uploadDesignPreview.mockImplementation(async (id: string, blob: Blob) => (order.push(`upload${blobs.indexOf(blob)}`), urls[blobs.indexOf(blob)]));
    h.publishDesign.mockImplementation(async () => (order.push("publish"), { revision: next }));
    setup(null);
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));
    await waitFor(() => expect(h.push).toHaveBeenCalled());
    expect(order).toEqual(["export", "upload0", "upload1", "publish"]);
    expect(h.uploadDesignPreview).toHaveBeenNthCalledWith(1, "odd/id", blobs[0]);
    expect(h.uploadDesignPreview).toHaveBeenNthCalledWith(2, "odd/id", blobs[1]);
  });

  it("keeps Saving visible through the export and every upload", async () => {
    let finishExport!: (b: Blob[]) => void;
    let finishUpload!: (u: string) => void;
    h.exportPreviews.mockReturnValue(new Promise<Blob[]>((r) => (finishExport = r)));
    h.uploadDesignPreview.mockReturnValue(new Promise<string>((r) => (finishUpload = r)));
    h.publishDesign.mockResolvedValue({ revision: next });
    setup(linked);
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));
    await waitFor(() => expect(h.exportPreviews).toHaveBeenCalledTimes(1));
    expect(screen.getByText(SAVING)).toBeTruthy();
    finishExport([blobs[0]]);
    await waitFor(() => expect(h.uploadDesignPreview).toHaveBeenCalledTimes(1));
    expect(screen.getByText(SAVING)).toBeTruthy();
    expect(h.publishDesign).not.toHaveBeenCalled();
    finishUpload("/u0");
    await waitFor(() => expect(h.publishDesign).toHaveBeenCalledWith("odd/id", 7, ["/u0"]));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/t1"));
  });

  it.each([
    ["the export fails", () => h.exportPreviews.mockRejectedValue(new Error("draw failed")), "draw failed"],
    ["the export is empty", () => h.exportPreviews.mockResolvedValue([]), "The design preview could not be generated. Try again."],
    ["an upload fails", () => h.uploadDesignPreview.mockRejectedValue(new Error("upload failed")), "upload failed"],
    ["the publish fails", () => h.publishDesign.mockRejectedValue(new Error("publish failed")), "publish failed"],
  ])("linked: when %s, it toasts, keeps the dialog, closes Saving and never navigates", async (_n, arrange, message) => {
    arrange();
    const p = setup(linked);
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(message));
    expect(await screen.findByRole("button", { name: "Stay in Studio" })).toBeTruthy();
    expect(screen.queryByText(SAVING)).toBeNull();
    expect(h.push).not.toHaveBeenCalled();
    expect(p.onPublished).not.toHaveBeenCalled();
    expect(p.onBackTemplate).not.toHaveBeenCalled();
  });

  it("a revision already at the saved version skips export, upload and publish but still navigates", async () => {
    const p = setup(linked, {}, { revision: { number: 3, designVersion: 7, createdAt: "2026-12-11T00:00:00.000Z" } });
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 4" }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/t1"));
    expect(h.exportPreviews).not.toHaveBeenCalled();
    expect(h.uploadDesignPreview).not.toHaveBeenCalled();
    expect(h.publishDesign).not.toHaveBeenCalled();
    expect(p.onPublished).not.toHaveBeenCalled();
  });

  it("unlinked: a version already published (no-op) still opens Make Template", async () => {
    setup(null, {}, { revision: { number: 3, designVersion: 7, createdAt: "2026-12-11T00:00:00.000Z" } });
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 4" }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/upload?design=odd%2Fid"));
    expect(h.exportPreviews).not.toHaveBeenCalled();
    expect(h.publishDesign).not.toHaveBeenCalled();
  });

  it("unlinked: a failed save keeps the dialog open and goes nowhere", async () => {
    const p = setup(null, { flush: async () => false });
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(h.push).not.toHaveBeenCalled();
    expect(p.onBackTemplate).not.toHaveBeenCalled();
  });

  it("unlinked: shows Saving through save and revision publishing, then hands over and the modal goes", async () => {
    const f = deferred();
    const p = setup(null, { flush: () => f.promise });
    let resolvePublish!: (v: { revision: RevisionInfo }) => void;
    h.publishDesign.mockReturnValue(new Promise<{ revision: RevisionInfo }>((r) => (resolvePublish = r)));
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));

    expect(await screen.findByText(SAVING)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stay in Studio" })).toBeNull();
    expect(p.flush).toHaveBeenCalledTimes(1);
    expect(h.publishDesign).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();

    f.resolve(true);
    await waitFor(() => expect(h.publishDesign).toHaveBeenCalledWith("odd/id", 7, urls));
    expect(screen.getByText(SAVING)).toBeTruthy();
    expect(h.push).not.toHaveBeenCalled();

    resolvePublish({ revision: next });
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/upload?design=odd%2Fid"));
    await waitFor(() => expect(screen.queryByText(SAVING)).toBeNull());
  });

  it("unlinked: a version already published still opens Make Template instead of blocking", async () => {
    setup(null);
    h.publishDesign.mockRejectedValue(Object.assign(new Error("no changes"), { data: { code: "NO_CHANGES" } }));
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/upload?design=odd%2Fid"));
    expect(h.toast.error).not.toHaveBeenCalled();
  });

  it("unlinked: a failed revision publish closes Saving, toasts and stays in Studio", async () => {
    const p = setup(null);
    h.publishDesign.mockRejectedValue(new Error("boom"));
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(SAVING)).toBeNull());
    expect(h.push).not.toHaveBeenCalled();
    expect(p.onBackTemplate).not.toHaveBeenCalled();
  });

  it("unlinked: a failed save closes the Saving modal, toasts, keeps the dialog open and goes nowhere", async () => {
    const f = deferred();
    setup(null, { flush: () => f.promise });
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));
    expect(await screen.findByText(SAVING)).toBeTruthy();

    f.resolve(false);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(SAVING)).toBeNull());
    expect(await screen.findByRole("button", { name: "Stay in Studio" })).toBeTruthy();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("a second confirm while the first is pending starts nothing", async () => {
    const f = deferred();
    const p = setup(linked, { flush: () => f.promise });
    await openDialog();
    const confirm = await screen.findByRole("button", { name: "Publish revision 1" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByText(SAVING);
    expect(p.flush).toHaveBeenCalledTimes(1);

    h.publishDesign.mockResolvedValue({ revision: next });
    f.resolve(true);
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/t1"));
    expect(p.flush).toHaveBeenCalledTimes(1);
    expect(h.publishDesign).toHaveBeenCalledTimes(1);
    expect(h.exportPreviews).toHaveBeenCalledTimes(1);
    expect(h.push).toHaveBeenCalledTimes(1);
  });

  it("linked: Stay in Studio sends Back to the template and publishes nothing", async () => {
    const p = setup(linked);
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Stay in Studio" }));
    expect(p.onBackTemplate).toHaveBeenCalledWith("/templates/t1");
    expect(h.publishDesign).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("linked: publishes the saved version, shows Saving while it runs, then opens the template", async () => {
    let resolve!: (v: { revision: RevisionInfo }) => void;
    h.publishDesign.mockReturnValue(new Promise((r) => (resolve = r)));
    const f = deferred();
    const p = setup(linked, { flush: () => f.promise });
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));

    // visible while the save is still pending, before publishDesign is called
    expect(await screen.findByText(SAVING)).toBeTruthy();
    expect(h.publishDesign).not.toHaveBeenCalled();
    f.resolve(true);

    await waitFor(() => expect(h.publishDesign).toHaveBeenCalledWith("odd/id", 7, urls));
    expect(screen.getByText(SAVING)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stay in Studio" })).toBeNull(); // not stacked with the confirm dialog
    expect(h.push).not.toHaveBeenCalled();

    resolve({ revision: next });
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/t1"));
    expect(p.onPublished).toHaveBeenCalledWith(next);
    expect(h.toast.success).toHaveBeenCalled();
    expect(p.onBackTemplate).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("Please wait while we save your design and changes.")).toBeNull());
  });

  it("linked: a rejected publish toasts, stays on the confirm dialog and does not navigate", async () => {
    h.publishDesign.mockRejectedValue(new Error("boom"));
    const p = setup(linked);
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(await screen.findByRole("button", { name: "Stay in Studio" })).toBeTruthy();
    expect(screen.queryByText("Please wait while we save your design and changes.")).toBeNull();
    expect(h.push).not.toHaveBeenCalled();
    expect(p.onPublished).not.toHaveBeenCalled();
    expect(p.onBackTemplate).not.toHaveBeenCalled();
  });
});

describe("PublishAction: Figma workflow", () => {
  it("linked: a successful publish moves to Template Information without touching the import session", async () => {
    h.publishDesign.mockResolvedValue({ revision: next });
    const key = "posthive:fig-import-session:d1";
    sessionStorage.setItem(key, JSON.stringify({ designId: "d1", importId: "imp-1", picked: [] }));
    setup(linked);
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Publish revision 1" }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/t1"));
    expect(sessionStorage.getItem(key)).not.toBeNull(); // the workflow continues on Template Information
    sessionStorage.removeItem(key);
  });
});
