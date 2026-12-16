// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({
  pathname: "/jobs/abc/edit",
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => h.pathname,
  useRouter: () => ({ replace: h.replace }),
}));

import { SessionWatcher } from "./SessionWatcher";
import { notifySessionExpired, resetDirtyForTests, setDirty } from "../lib/session";

beforeEach(() => {
  h.pathname = "/jobs/abc/edit";
  h.replace.mockReset();
  localStorage.setItem("ph_last_page", JSON.stringify({ userId: "u1", path: "/templates" })); // left by an older build: never used
  window.history.replaceState(null, "", "/jobs/abc/edit");
});

afterEach(() => {
  cleanup();
  resetDirtyForTests();
});

describe("SessionWatcher: when the server ends the session", () => {
  it("goes straight to /login (the next login starts on the Dashboard), and says nothing about expiry", () => {
    render(<SessionWatcher />);
    act(() => notifySessionExpired());
    expect(h.replace).toHaveBeenCalledWith("/login");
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
    expect(h.replace).toHaveBeenCalledWith("/login");
  });
});
