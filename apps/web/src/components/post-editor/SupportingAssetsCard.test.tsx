// @vitest-environment jsdom
// Supporting assets (Step 3): the exact copy, PNG/JPG up to 10 MB checked (a PDF is legacy: listed and openable, never uploaded) before anything is sent, uploads one after the other
// through /upload?keep=1, and no controls the spec does not show (delete, reorder, tags, folders, a file limit).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { SupportingAsset } from "@/lib/post-editor";

const h = vi.hoisted(() => ({ uploads: [] as string[], fail: new Set<string>(), gate: null as Promise<void> | null, next: 0 }));

vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (_path: string, init: { body: FormData }) => {
    const file = init.body.get("file") as File;
    h.uploads.push(file.name);
    if (h.gate) await h.gate;
    if (h.fail.has(file.name)) throw new Error("Storage is full.");
    return { url: `/uploads/u${++h.next}-${file.name}` };
  }),
  assetUrl: (u: string) => u,
}));

import { apiFetch } from "@/lib/api";
import { SupportingAssetsCard } from "./SupportingAssetsCard";

const onChange = vi.fn();
const onBusy = vi.fn();
const file = (name: string, type: string, size = 1000) => new File([new Uint8Array(size)], name, { type });
const choose = (...f: File[]) => userEvent.upload(screen.getByLabelText("Choose supporting files"), f, { applyAccept: false });
const card = (props: Partial<Parameters<typeof SupportingAssetsCard>[0]> = {}) => render(<SupportingAssetsCard assets={[]} onChange={onChange} onBusy={onBusy} locked={false} {...props} />);

/** The card with its files kept like the editor keeps them: what onChange reports is what it is given next. */
function Stateful({ start = [] }: { start?: SupportingAsset[] }) {
  const [assets, setAssets] = useState<SupportingAsset[]>(start);
  return <SupportingAssetsCard assets={assets} onChange={(a) => { setAssets(a); onChange(a); }} onBusy={onBusy} locked={false} />;
}

beforeEach(() => {
  h.uploads = [];
  h.fail = new Set();
  h.gate = null;
  h.next = 0;
  onChange.mockReset();
  onBusy.mockReset();
  vi.mocked(apiFetch).mockClear();
});
afterEach(cleanup);

describe("Supporting assets card: what it shows", () => {
  it("says what the mockup says: heading, subtitle, Upload active, Google Drive disabled with Soon, the dropzone and the help text", () => {
    card();
    expect(screen.getByRole("heading", { name: "Supporting assets" })).toBeTruthy();
    expect(screen.getByText("Used by the AI and by the designer")).toBeTruthy();
    const upload = screen.getByRole("tab", { name: "Upload" });
    expect(upload.getAttribute("aria-selected")).toBe("true");
    const drive = screen.getByRole("tab", { name: /Google Drive/ }) as HTMLButtonElement;
    expect(drive.disabled).toBe(true);
    expect(within(drive).getByText("Soon")).toBeTruthy();
    expect(screen.getByText("Drag photos and files here")).toBeTruthy();
    expect(screen.getByText("PNG or JPG up to 10 MB each")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Browse files" })).toBeTruthy();
    expect(screen.getByText("Stored with this post. To import from a Google Drive folder, connect Drive in Setting & integration (coming later).")).toBeTruthy();
    const input = screen.getByLabelText("Choose supporting files") as HTMLInputElement;
    expect(input.getAttribute("accept")).toBe("image/png,image/jpeg");
    expect(input.multiple).toBe(true);
  });

  it("lists the files the post really has: name, size and Ready (a thumbnail for a picture, a PDF mark and an open link for a legacy PDF)", () => {
    card({ assets: [
      { url: "/uploads/a.jpg", name: "port_crane.jpg", size: 2_400_000, type: "image/jpeg" },
      { url: "/uploads/b.pdf", name: "brief.pdf", size: 800_000, type: "application/pdf" },
    ] });
    const rows = within(screen.getByRole("list", { name: "Uploaded supporting assets" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual(["port_crane.jpg2.4 MB · Ready", "brief.pdf800 KB · Ready"]);
    expect(rows[0].querySelector("img")?.getAttribute("src")).toBe("/uploads/a.jpg");
    expect(rows[1].querySelector("img")).toBeNull();
    expect(within(rows[1]).getByLabelText("PDF")).toBeTruthy();
    const link = within(rows[1]).getByRole("link", { name: "brief.pdf" });
    expect([link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")]).toEqual(["/uploads/b.pdf", "_blank", "noopener noreferrer"]);
    expect(within(rows[0]).queryByRole("link")).toBeNull();
  });

  it("has no delete, reorder, tag, folder or file-count control", () => {
    card({ assets: [{ url: "/uploads/a.jpg", name: "a.jpg", size: 5, type: "image/jpeg" }] });
    expect(screen.getAllByRole("button").map((b) => b.textContent?.trim())).toEqual(["Browse files"]); // the tabs are tabs, not buttons
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(/files? max|maximum of|at most/i)).toBeNull();
  });
});

describe("Supporting assets card: uploading", () => {
  it("Browse files opens the picker; the chosen files go up one after the other, in the order chosen, as they are (?keep=1)", async () => {
    render(<Stateful />);
    const click = vi.spyOn(screen.getByLabelText("Choose supporting files"), "click");
    await userEvent.click(screen.getByRole("button", { name: "Browse files" }));
    expect(click).toHaveBeenCalled();
    await choose(file("one.png", "image/png", 2_400_000), file("two.jpg", "image/jpeg"), file("three.png", "image/png"));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(h.uploads).toEqual(["one.png", "two.jpg", "three.png"]);
    expect(vi.mocked(apiFetch).mock.calls.map((c) => c[0])).toEqual(["/upload?keep=1", "/upload?keep=1", "/upload?keep=1"]);
    expect(onChange).toHaveBeenCalledWith([
      { url: "/uploads/u1-one.png", name: "one.png", size: 2_400_000, type: "image/png" },
      { url: "/uploads/u2-two.jpg", name: "two.jpg", size: 1000, type: "image/jpeg" },
      { url: "/uploads/u3-three.png", name: "three.png", size: 1000, type: "image/png" },
    ]);
    expect(screen.getAllByRole("listitem").map((r) => r.textContent)).toEqual(["one.png2.4 MB · Ready", "two.jpg1 KB · Ready", "three.png1 KB · Ready"]);
  });

  it("dropping files uploads them too, and new files are added after the ones the post already has", async () => {
    const before: SupportingAsset = { url: "/uploads/old.png", name: "old.png", size: 10, type: "image/png" };
    render(<Stateful start={[before]} />);
    const zone = screen.getByText("Drag photos and files here").closest(".dropzone")!;
    fireEvent.drop(zone, { dataTransfer: { files: [file("drop.jpg", "image/jpeg")] } });
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange.mock.calls[0][0].map((a: SupportingAsset) => a.name)).toEqual(["old.png", "drop.jpg"]);
  });

  it("tells the page it is busy while files go up, and not before or after", async () => {
    let release!: () => void;
    h.gate = new Promise<void>((r) => { release = r; });
    render(<Stateful />);
    expect(onBusy).not.toHaveBeenCalled();
    const picked = choose(file("a.png", "image/png"));
    await waitFor(() => expect(onBusy).toHaveBeenCalledWith(true));
    expect((screen.getByRole("button", { name: "Browse files" }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await picked;
    await waitFor(() => expect(onBusy).toHaveBeenLastCalledWith(false));
    expect(onBusy.mock.calls.map((c) => c[0])).toEqual([true, false]);
  });

  it("refuses a wrong type or a file over 10 MB before sending anything, with a visible alert; the good files still go", async () => {
    render(<Stateful />);
    await choose(file("pic.webp", "image/webp"), file("clip.mp4", "video/mp4"), file("big.pdf", "application/pdf", 10_000_001), file("edge.png", "image/png", 10_000_000), file("note.txt", "text/plain"));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(h.uploads).toEqual(["edge.png"]);
    const alert = screen.getByRole("alert");
    for (const bad of ["pic.webp is not a PNG or JPG file.", "clip.mp4 is not a PNG or JPG file.", "big.pdf is not a PNG or JPG file.", "note.txt is not a PNG or JPG file."]) expect(alert.textContent).toContain(bad);
    expect(alert.textContent).not.toContain("edge.png");
  });

  it("a new PDF is refused before anything is sent, even next to a legacy PDF the post already has; the legacy row stays", async () => {
    const legacy: SupportingAsset = { url: "/uploads/old.pdf", name: "old.pdf", size: 10, type: "application/pdf" };
    render(<Stateful start={[legacy]} />);
    await choose(file("new.pdf", "application/pdf"));
    expect(screen.getByRole("alert").textContent).toBe("new.pdf is not a PNG or JPG file. Choose a PNG or JPG.");
    expect(h.uploads).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "old.pdf" })).toBeTruthy();
  });

  it("a new photo is added after a legacy PDF, which is kept in the list sent on", async () => {
    const legacy: SupportingAsset = { url: "/uploads/old.pdf", name: "old.pdf", size: 10, type: "application/pdf" };
    render(<Stateful start={[legacy]} />);
    await choose(file("new.png", "image/png"));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange.mock.calls[0][0].map((a: SupportingAsset) => a.name)).toEqual(["old.pdf", "new.png"]);
  });

  it("only refused files: nothing is uploaded, nothing changes, the page is never told it is busy", async () => {
    card();
    await choose(file("a.gif", "image/gif"));
    expect(screen.getByRole("alert").textContent).toContain("a.gif is not a PNG or JPG file. Choose a PNG or JPG.");
    expect(h.uploads).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
    expect(onBusy).not.toHaveBeenCalled();
  });

  it("a failed upload says which file and why, keeps the ones that went up, and choosing the file again retries it", async () => {
    h.fail.add("bad.png");
    render(<Stateful />);
    await choose(file("bad.png", "image/png"), file("good.png", "image/png"));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("alert").textContent).toBe("bad.png: Storage is full. Try again.");
    expect(onChange.mock.calls[0][0].map((a: SupportingAsset) => a.name)).toEqual(["good.png"]);
    expect(onBusy.mock.calls.map((c) => c[0])).toEqual([true, false]); // the page is free again

    h.fail.clear();
    await choose(file("bad.png", "image/png"));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onChange.mock.calls[1][0].map((a: SupportingAsset) => a.name)).toEqual(["good.png", "bad.png"]);
  });
});

describe("Supporting assets card: read only", () => {
  it("shows the stored files but cannot add: Browse files and the picker are off, and a drop does nothing", () => {
    card({ locked: true, assets: [{ url: "/uploads/a.png", name: "a.png", size: 5000, type: "image/png" }] });
    expect(screen.getByText("a.png")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Browse files" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("Choose supporting files") as HTMLInputElement).disabled).toBe(true);
    fireEvent.drop(screen.getByText("Drag photos and files here").closest(".dropzone")!, { dataTransfer: { files: [file("x.png", "image/png")] } });
    expect(h.uploads).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
  });
});
