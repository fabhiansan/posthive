// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({
  pathname: "/jobs/abc/edit",
  user: { id: "u1" } as { id: string } | null,
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => h.pathname,
  useRouter: () => ({ replace: h.replace }),
}));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ user: h.user }) }));

import { SessionWatcher } from "./SessionWatcher";
import { lastPageOf, notifySessionExpired, resetDirtyForTests, setDirty } from "../lib/session";

beforeEach(() => {
  h.pathname = "/jobs/abc/edit";
  h.user = { id: "u1" };
  h.replace.mockReset();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs/abc/edit");
});

afterEach(() => {
  cleanup();
  resetDirtyForTests();
});

describe("SessionWatcher: the page a person was on", () => {
  it("remembers the page for the signed-in account", () => {
    render(<SessionWatcher />);
    expect(lastPageOf("u1")).toBe("/jobs/abc/edit");
  });

  it("keeps the query of the address with it", () => {
    window.history.replaceState(null, "", "/jobs/abc/edit?tab=design");
    render(<SessionWatcher />);
    expect(lastPageOf("u1")).toBe("/jobs/abc/edit?tab=design");
  });

  it("writes nothing while nobody is signed in", () => {
    h.user = null;
    render(<SessionWatcher />);
    expect(lastPageOf("u1")).toBeNull();
  });

  it("does not remember the one-time connector approval page", () => {
    h.pathname = "/mcp-connect";
    window.history.replaceState(null, "", "/mcp-connect?client_id=1");
    render(<SessionWatcher />);
    expect(lastPageOf("u1")).toBeNull();
  });
});

describe("SessionWatcher: when the server ends the session", () => {
  it("goes straight to /login with the page to come back to, and says nothing about expiry", () => {
    render(<SessionWatcher />);
    act(() => notifySessionExpired());
    expect(h.replace).toHaveBeenCalledWith("/login?returnTo=%2Fjobs%2Fabc%2Fedit");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("with unsaved changes it asks first instead of leaving", async () => {
    setDirty("post-editor", true);
    render(<SessionWatcher />);
    act(() => notifySessionExpired());
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("You were signed out");
    expect(dialog.textContent).not.toMatch(/expired/i);
    expect(h.replace).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Log in now" }));
    expect(h.replace).toHaveBeenCalledWith("/login?returnTo=%2Fjobs%2Fabc%2Fedit");
  });
});
