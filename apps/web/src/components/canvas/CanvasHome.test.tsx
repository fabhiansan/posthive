// @vitest-environment jsdom
// The design team's Canvas home: the "Make template" action of a design that is not attached to a template yet.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({
  listDesigns: vi.fn(),
  deleteDesign: vi.fn(),
  toast: { toast: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/lib/canvas", async (orig) => ({ ...(await orig<typeof import("@/lib/canvas")>()), listDesigns: h.listDesigns, deleteDesign: h.deleteDesign }));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));
vi.mock("@/lib/capabilities", () => ({ useCapabilities: () => ({ paintWrite: false }) }));
vi.mock("./CanvasBoot", () => ({ useBootNone: () => {} }));
vi.mock("./ReviewIndicator", () => ({ ReviewIndicator: () => null }));
vi.mock("./FigImportDialog", () => ({ FigImportDialog: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

import { CanvasHome } from "./CanvasHome";

const row = (id: string, template: unknown = null) => ({
  id,
  name: `Design ${id}`,
  version: 1,
  updatedAt: "2026-11-18T11:00:00.000Z",
  template,
  latestRevision: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.listDesigns.mockResolvedValue({
    designs: [row("free"), row("odd/id"), row("used", { id: "t1", category: "Case Study", published: false, format: null, slides: null })],
  });
});
afterEach(cleanup);

describe("CanvasHome: Make template", () => {
  it("a design with no template has a Make template link to /templates/upload?design=<id>", async () => {
    render(<CanvasHome />);
    const link = await screen.findByRole("link", { name: "Make template from Design free" });
    expect(link.getAttribute("href")).toBe("/templates/upload?design=free");
    expect(link.textContent).toContain("Make template");
  });

  it("says in its tooltip that the result is Canvas-backed and needs a valid Figma link for the public API and MCP", async () => {
    render(<CanvasHome />);
    const title = (await screen.findByRole("link", { name: "Make template from Design free" })).getAttribute("title")!;
    expect(title).toContain("Canvas-backed template");
    expect(title).toContain("public API and MCP return it only once you add a valid Figma link");
  });

  it("the id is encoded in the address", async () => {
    render(<CanvasHome />);
    expect((await screen.findByRole("link", { name: "Make template from Design odd/id" })).getAttribute("href")).toBe("/templates/upload?design=odd%2Fid");
  });

  it("a design already attached to a template has none, and keeps its linked-template text and Delete", async () => {
    render(<CanvasHome />);
    await screen.findByRole("link", { name: "Make template from Design free" });
    expect(screen.queryByRole("link", { name: "Make template from Design used" })).toBeNull();
    expect(screen.getAllByRole("link", { name: /^Make template/ })).toHaveLength(2);
    expect(screen.getByText(/Template: Case Study \(draft\)/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete Design used" })).toBeTruthy();
  });

  it("Delete on a linked design still explains it cannot be deleted", async () => {
    render(<CanvasHome />);
    await userEvent.click(await screen.findByRole("button", { name: "Delete Design used" }));
    expect(within(await screen.findByRole("alertdialog")).getByText(/cannot be deleted/)).toBeTruthy();
  });
});
