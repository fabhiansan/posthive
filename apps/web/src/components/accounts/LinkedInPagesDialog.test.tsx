// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  search: new URLSearchParams(),
}));

vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch }));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ success: h.success, error: h.error }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => h.search }));

import { LinkedInPagesDialog, useLinkedInPick } from "./LinkedInPagesDialog";

const pages = [
  { id: "1", name: "Braga Technology", logoUrl: null },
  { id: "2", name: "Side Page", logoUrl: null },
];

beforeEach(() => {
  h.apiFetch.mockReset();
  h.success.mockReset();
  h.error.mockReset();
  h.search = new URLSearchParams();
});
afterEach(cleanup);

describe("LinkedInPagesDialog", () => {
  it("lists the Pages with nothing ticked, and Connect waits for a choice", () => {
    render(<LinkedInPagesDialog pick="li-pages-x" pages={pages} onClose={vi.fn()} onConnected={vi.fn()} />);
    expect(screen.getByText("Braga Technology")).toBeTruthy();
    expect(screen.getByText("Side Page")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Connect selected" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("connects only the ticked Pages, once, then closes", async () => {
    h.apiFetch.mockResolvedValue({ connected: 1 });
    const onClose = vi.fn();
    const onConnected = vi.fn();
    render(<LinkedInPagesDialog pick="li-pages-x" pages={pages} onClose={onClose} onConnected={onConnected} />);
    await userEvent.click(screen.getByLabelText("Braga Technology"));
    await userEvent.click(screen.getByRole("button", { name: "Connect selected (1)" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(h.apiFetch).toHaveBeenCalledWith("/auth/linkedin/org/pages", { method: "POST", body: JSON.stringify({ pick: "li-pages-x", pageIds: ["1"] }) });
    expect(onConnected).toHaveBeenCalled();
    expect(h.success).toHaveBeenCalledWith("1 LinkedIn Page connected.");
  });

  it("says why when the choice ran out, and stays open", async () => {
    h.apiFetch.mockRejectedValue(new Error("This choice of LinkedIn Pages ran out. Connect LinkedIn again."));
    const onClose = vi.fn();
    render(<LinkedInPagesDialog pick="li-pages-x" pages={pages} onClose={onClose} onConnected={vi.fn()} />);
    await userEvent.click(screen.getByLabelText("Side Page"));
    await userEvent.click(screen.getByRole("button", { name: "Connect selected (1)" }));
    expect((await screen.findByRole("alert")).textContent).toContain("ran out");
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("useLinkedInPick", () => {
  function Probe() {
    const { linkedinPick } = useLinkedInPick("/settings?tab=platform");
    return <p>{linkedinPick ? linkedinPick.pages.map((p) => p.name).join(", ") : "none"}</p>;
  }

  it("loads the Pages of the pick in the address and cleans the address", async () => {
    h.search = new URLSearchParams({ linkedin_pick: "li-pages-abc" });
    h.apiFetch.mockResolvedValue({ pages });
    const replace = vi.spyOn(window.history, "replaceState");
    render(<Probe />);
    expect(await screen.findByText("Braga Technology, Side Page")).toBeTruthy();
    expect(h.apiFetch).toHaveBeenCalledWith("/auth/linkedin/org/pages?pick=li-pages-abc");
    expect(replace).toHaveBeenCalledWith({}, "", "/settings?tab=platform");
  });

  it("does nothing without a pick", () => {
    render(<Probe />);
    expect(screen.getByText("none")).toBeTruthy();
    expect(h.apiFetch).not.toHaveBeenCalled();
  });
});
