// @vitest-environment jsdom
// The approval switch is read once per login; a Marketing tab left open while an admin changes it must pick the change up
// when the person comes back to the tab (otherwise it keeps offering Schedule Post instead of Send for Approval).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ apiFetch: vi.fn(), user: { id: "u1" } as { id: string } | null }));
vi.mock("../lib/api", () => ({ apiFetch: h.apiFetch }));
vi.mock("./AuthContext", () => ({ useAuth: () => ({ user: h.user }) }));

import { WorkspaceProvider, useWorkspace } from "./WorkspaceContext";

const answer = (approvalRequired: boolean) => ({ workspaces: [{ id: "ws-1", name: "W", role: "member", isActive: true, approvalRequired }] });

function Probe() {
  const { activeWorkspace } = useWorkspace();
  return <p data-testid="flag">{String(activeWorkspace?.approvalRequired)}</p>;
}

const comeBack = () => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  h.apiFetch.mockReset();
  h.user = { id: "u1" };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("WorkspaceProvider", () => {
  it("asks again when the tab comes back after a minute, so a changed approval switch is seen without a reload", async () => {
    h.apiFetch.mockResolvedValueOnce(answer(false)).mockResolvedValueOnce(answer(true));
    render(<WorkspaceProvider><Probe /></WorkspaceProvider>);
    await waitFor(() => expect(screen.getByTestId("flag").textContent).toBe("false"));
    vi.setSystemTime(Date.now() + 61_000);
    await act(async () => comeBack());
    await waitFor(() => expect(screen.getByTestId("flag").textContent).toBe("true"));
    expect(h.apiFetch).toHaveBeenCalledTimes(2);
  });

  it("does not ask again within a minute (switching tabs back and forth is not a request each time)", async () => {
    h.apiFetch.mockResolvedValue(answer(false));
    render(<WorkspaceProvider><Probe /></WorkspaceProvider>);
    await waitFor(() => expect(screen.getByTestId("flag").textContent).toBe("false"));
    await act(async () => comeBack());
    expect(h.apiFetch).toHaveBeenCalledTimes(1);
  });

  it("a failed background refresh keeps what the person already has", async () => {
    h.apiFetch.mockResolvedValueOnce(answer(true)).mockRejectedValueOnce(new Error("offline"));
    render(<WorkspaceProvider><Probe /></WorkspaceProvider>);
    await waitFor(() => expect(screen.getByTestId("flag").textContent).toBe("true"));
    vi.setSystemTime(Date.now() + 61_000);
    await act(async () => comeBack());
    await waitFor(() => expect(h.apiFetch).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("flag").textContent).toBe("true");
  });
});
