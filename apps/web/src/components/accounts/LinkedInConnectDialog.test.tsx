// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ caps: { paintWrite: true, deckWrite: true, linkedinPersonal: true, linkedinPages: true } }));

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn(), API_BASE: "https://api.test" }));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/capabilities", () => ({ useCapabilities: () => h.caps }));

import { LinkedInConnectDialog, oauthErrorText } from "./ConnectDialogs";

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

describe("oauthErrorText for LinkedIn Pages errors", () => {
  it("maps each actionable code to a friendly sentence, not the raw code", () => {
    const codes = [
      "linkedin_pages_scope_unauthorized",
      "linkedin_pages_product_access",
      "linkedin_pages_admin_role",
      "linkedin_pages_tier_restricted",
      "linkedin_pages_rate_limited",
      "linkedin_pages_reconnect",
      "linkedin_pages_failed",
    ];
    for (const code of codes) {
      const text = oauthErrorText(code);
      expect(text).not.toBe(code);
      expect(text).not.toContain("linkedin_pages_");
    }
    expect(oauthErrorText("linkedin_pages_scope_unauthorized")).toMatch(/Community Management API|permissions/);
    expect(oauthErrorText("linkedin_pages_product_access")).toMatch(/Community Management API product/);
    expect(oauthErrorText("linkedin_pages_admin_role")).toMatch(/ADMINISTRATOR/);
    expect(oauthErrorText("linkedin_pages_tier_restricted")).toMatch(/Development Tier/);
    expect(oauthErrorText("linkedin_pages_rate_limited")).toMatch(/limit/i);
    expect(oauthErrorText("linkedin_pages_reconnect")).toMatch(/expired|permissions/i);
  });

  it("no_linkedin_pages no longer suggests the Content admin role", () => {
    const text = oauthErrorText("no_linkedin_pages");
    expect(text).toMatch(/ADMINISTRATOR/);
    expect(text).not.toMatch(/Content admin/i);
  });
});
