// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PricingSection } from "./PricingSection";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function detectTimeZone(timeZone: string) {
  const defaults = Intl.DateTimeFormat().resolvedOptions();
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...defaults, timeZone });
}

const cards = () => screen.getAllByRole("article");

describe("PricingSection", () => {
  it("shows monthly USD prices and the actual trial and plan limits", () => {
    detectTimeZone("Asia/Jakarta");
    render(<PricingSection user={null} loading={false} />);

    expect(screen.getByRole("region", { name: "Simple pricing that grows with you." }).id).toBe("pricing");
    expect(cards().map((card) => within(card).getByRole("heading").textContent)).toEqual(["Creator", "Pro", "Team"]);
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Monthly" }).checked).toBe(true);
    for (const [i, [price, accounts, seats, posts]] of [
      ["$9", "5 social accounts", "2 workspace members", "400 posts per month"],
      ["$29", "15 social accounts", "3 workspace members", "Unlimited posts"],
      ["$49", "50 social accounts", "4 workspace members", "Unlimited posts"],
    ].entries()) {
      for (const text of [price, accounts, seats, posts, "per workspace / month"]) {
        expect(within(cards()[i]).getByText(text)).toBeTruthy();
      }
    }
    expect(screen.getByText("14-day free trial. No credit card required.")).toBeTruthy();
  });

  it.each(["Asia/Kolkata", "Asia/Calcutta"])("keeps USD in %s and switches all three cards together", (zone) => {
    detectTimeZone(zone);
    render(<PricingSection user={null} loading={false} />);

    const monthly = screen.getByRole<HTMLInputElement>("radio", { name: "Monthly" });
    const yearly = screen.getByRole<HTMLInputElement>("radio", { name: /Yearly/ });
    expect(screen.getByText("Save 20%")).toBeTruthy();
    expect(screen.queryByText(/₹/)).toBeNull();
    for (let i = 0; i < 2; i++) {
      expect(monthly.checked).toBe(true);
      for (const price of ["$9", "$29", "$49"]) expect(screen.getByText(price)).toBeTruthy();
      fireEvent.click(yearly);
      expect(yearly.checked).toBe(true);
      expect(screen.getByText("Yearly billing is coming soon. Monthly billing is available.")).toBeTruthy();
      for (const [index, [price, total]] of [
        ["$7.20", "$86.40 / year"],
        ["$23.20", "$278.40 / year"],
        ["$39.20", "$470.40 / year"],
      ].entries()) {
        expect(within(cards()[index]).getByText(price)).toBeTruthy();
        expect(within(cards()[index]).getByText(total)).toBeTruthy();
      }
      expect(screen.getByText("400 posts per month")).toBeTruthy();
      expect(screen.getByRole("link", { name: "Start free trial" }).getAttribute("href")).toBe("/register");
      fireEvent.click(monthly);
      expect(screen.queryByText("$278.40 / year")).toBeNull();
    }
  });

  it("offers registration to visitors and puts the trial CTA on Pro", () => {
    render(<PricingSection user={null} loading={false} />);

    expect(cards().map((card) => {
      const link = within(card).getByRole("link");
      return [link.textContent?.trim(), link.getAttribute("href")];
    })).toEqual([
      ["Get started", "/register"],
      ["Start free trial", "/register"],
      ["Get started", "/register"],
    ]);
  });

  it.each([
    ["owner", "Manage plan", "/billing"],
    ["admin", "Go to scheduler", "/dashboard"],
    ["member", "Go to scheduler", "/dashboard"],
    ["designer", "Go to scheduler", "/dashboard"],
  ] as const)("shows the correct action for the %s role", (role, label, href) => {
    render(<PricingSection user={{ role }} loading={false} />);

    expect(screen.getAllByRole("link", { name: label }).map((link) => link.getAttribute("href"))).toEqual([href, href, href]);
  });

  it("does not show registration links while the session is loading", () => {
    render(<PricingSection user={null} loading />);
    expect(screen.queryByRole("link")).toBeNull();
  });
});
