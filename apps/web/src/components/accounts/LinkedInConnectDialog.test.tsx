// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ caps: { paintWrite: true, deckWrite: true, linkedinPersonal: true, linkedinPages: true } }));

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn(), API_BASE: "https://api.test" }));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/capabilities", () => ({ useCapabilities: () => h.caps }));

import { LinkedInConnectDialog } from "./ConnectDialogs";

afterEach(() => {
  cleanup();
  h.caps = { paintWrite: true, deckWrite: true, linkedinPersonal: true, linkedinPages: true };
});

describe("LinkedInConnectDialog", () => {
  it("offers a profile and a Company Page, each to its own address", () => {
    render(<LinkedInConnectDialog onClose={() => {}} />);
    expect(screen.getByRole("link", { name: /Personal profile/ }).getAttribute("href")).toMatch(/\/auth\/linkedin$/);
    expect(screen.getByRole("link", { name: /Company Page/ }).getAttribute("href")).toMatch(/\/auth\/linkedin\/org$/);
  });

  it("carries from=onboarding to both addresses", () => {
    render(<LinkedInConnectDialog from="onboarding" onClose={() => {}} />);
    expect(screen.getByRole("link", { name: /Personal profile/ }).getAttribute("href")).toMatch(/\/auth\/linkedin\?from=onboarding$/);
    expect(screen.getByRole("link", { name: /Company Page/ }).getAttribute("href")).toMatch(/\/auth\/linkedin\/org\?from=onboarding$/);
  });

  it("shows an option the server has not set up as disabled, not as a link", () => {
    h.caps = { ...h.caps, linkedinPages: false };
    render(<LinkedInConnectDialog onClose={() => {}} />);
    expect(screen.queryByRole("link", { name: /Company Page/ })).toBeNull();
    expect(screen.getByText("Not set up on this server yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Personal profile/ })).toBeTruthy();
  });
});
