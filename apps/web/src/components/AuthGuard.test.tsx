// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const h = vi.hoisted(() => ({
  pathname: "/jobs/abc",
  auth: { user: { id: "u1" } as { id: string } | null, loading: false },
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({ usePathname: () => h.pathname, useRouter: () => ({ replace: h.replace }) }));
vi.mock("../context/AuthContext", () => ({ useAuth: () => h.auth }));
vi.mock("./SessionWatcher", () => ({ SessionWatcher: () => null }));

import { AuthGuard } from "./AuthGuard";

beforeEach(() => {
  h.pathname = "/jobs/abc";
  h.auth = { user: { id: "u1" }, loading: false };
  h.replace.mockReset();
  window.history.replaceState(null, "", "/jobs/abc?open=1");
});
afterEach(cleanup);

describe("AuthGuard: where login comes back to", () => {
  it("a link opened while signed out (an e-mail link) comes back to its own page after login", () => {
    h.auth = { user: null, loading: false };
    render(<AuthGuard><p>app</p></AuthGuard>);
    expect(h.replace).toHaveBeenCalledWith("/login?returnTo=%2Fjobs%2Fabc%3Fopen%3D1");
  });

  it("someone who was signed in and logged out goes to a plain /login: the next login starts on the Dashboard", () => {
    const { rerender } = render(<AuthGuard><p>app</p></AuthGuard>);
    expect(h.replace).not.toHaveBeenCalled();
    h.auth = { user: null, loading: false };
    rerender(<AuthGuard><p>app</p></AuthGuard>);
    expect(h.replace).toHaveBeenCalledWith("/login");
    expect(h.replace).not.toHaveBeenCalledWith(expect.stringContaining("returnTo"));
  });
});
