// @vitest-environment jsdom
// The design team's Canvas home: publishing now starts Make Template, so the list has no Make template link of its own.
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

describe("CanvasHome: no Make template link", () => {
  it("renders none for a free design, an id with a slash, or a linked design", async () => {
    render(<CanvasHome />);
    await screen.findByText("Design free");
    expect(screen.queryAllByRole("link", { name: /Make template/ })).toHaveLength(0);
    expect(screen.queryByText("Make template")).toBeNull();
  });

  it("keeps the linked-template text and Delete", async () => {
    render(<CanvasHome />);
    expect(await screen.findByText(/Template: Case Study \(draft\)/)).toBeTruthy();
    expect(screen.getAllByText(/Not attached to a template/)).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Delete Design used" })).toBeTruthy();
  });

  it("Delete on a linked design still explains it cannot be deleted", async () => {
    render(<CanvasHome />);
    await userEvent.click(await screen.findByRole("button", { name: "Delete Design used" }));
    expect(within(await screen.findByRole("alertdialog")).getByText(/cannot be deleted/)).toBeTruthy();
  });
});
