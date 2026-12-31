// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PricingPage from "./page";
import BillingPage from "../billing/page";

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  useAuth: vi.fn(),
  search: new URLSearchParams(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("../../lib/api", () => ({ apiFetch: mocks.apiFetch }));
vi.mock("../../context/AuthContext", () => ({ useAuth: mocks.useAuth }));
vi.mock("../../components/Toast", () => ({ useToast: () => mocks.toast }));
vi.mock("../../components/LandingNav", () => ({ NavBar: () => null }));
vi.mock("next/navigation", () => ({ useSearchParams: () => mocks.search }));

beforeEach(() => {
  mocks.search.delete("period");
  mocks.useAuth.mockReturnValue({ user: null, loading: false });
  mocks.apiFetch.mockResolvedValue({
    plan: "pro", planStatus: "active", planName: "Pro", maxSeats: 3,
    maxAccounts: 15, maxPostsPerMonth: null, accountsUsed: 2, postsThisMonth: 1,
    trialDaysLeft: 0, trialExpired: false, trialEndsAt: null, hasDodoSub: false,
    workspaceId: "workspace-test", workspaceName: "Test workspace",
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each(["Asia/Kolkata", "Asia/Calcutta"])("shows USD and compares billing periods on /pricing in %s", (timeZone) => {
  const options = Intl.DateTimeFormat().resolvedOptions();
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...options, timeZone });
  render(<PricingPage />);

  const row = screen.getByRole("row", { name: "Workspace members (including owner) 1 2 3 4" });
  expect(within(row).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["1", "2", "3", "4"]);
  const monthly = screen.getByRole<HTMLInputElement>("radio", { name: "Monthly" });
  expect(monthly.checked).toBe(true);
  expect(screen.queryByText(/₹/)).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: /Yearly/ }));
  for (const price of ["$7.20", "$23.20", "$39.20", "$86.40 / year", "$278.40 / year", "$470.40 / year"]) {
    expect(screen.getByText(price)).toBeTruthy();
  }
  expect(screen.getByText("Yearly billing is coming soon. Monthly billing is available.")).toBeTruthy();
  expect(mocks.apiFetch).not.toHaveBeenCalled();
  fireEvent.click(monthly);
  for (const price of ["$9", "$29", "$49"]) expect(screen.getByText(price)).toBeTruthy();
  expect(screen.getAllByText("per workspace / month")).toHaveLength(3);
  expect(screen.getAllByRole("link", { name: "Get started" }).every((link) => link.getAttribute("href") === "/register")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "What platforms are supported?" }));
  expect(screen.getByText(/Threads, TikTok and YouTube are planned/)).toBeTruthy();
});

it.each([
  ["owner", "Manage plan", "/billing"],
  ["admin", "Go to scheduler", "/dashboard"],
  ["member", "Go to scheduler", "/dashboard"],
  ["designer", "Go to scheduler", "/dashboard"],
])("sends a signed-in %s to the appropriate page from the public plan cards", async (role, label, href) => {
  mocks.useAuth.mockReturnValue({ user: { role }, loading: false });
  render(<PricingPage />);
  await screen.findByText("Current plan");

  const matchingLinks = screen.getAllByRole("link", { name: label });
  expect(matchingLinks.length).toBeGreaterThanOrEqual(3);
  expect(matchingLinks.every((link) => link.getAttribute("href") === href)).toBe(true);
  expect(screen.queryByRole("link", { name: "Start free trial" })).toBeNull();

  fireEvent.click(screen.getByRole("radio", { name: /Yearly/ }));
  if (role === "owner") {
    expect(screen.queryByText("Current plan")).toBeNull();
    expect(screen.getAllByRole("link", { name: "Manage monthly plan" }).map((link) => link.getAttribute("href"))).toEqual([
      "/billing", "/billing", "/billing",
    ]);
  }
  expect(mocks.apiFetch.mock.calls.map(([endpoint]) => endpoint)).toEqual(["/billing/status"]);
});

it("shows monthly USD plans in Billing for an India profile and sends the chosen plan ID", async () => {
  vi.stubEnv("NEXT_PUBLIC_ENABLE_BILLING", "true");
  mocks.useAuth.mockReturnValue({ user: { role: "owner", timezone: "Asia/Calcutta" } });
  render(<BillingPage />);

  const upgrade = await screen.findByRole("button", { name: "Upgrade to Team" });
  for (const price of ["$9", "$29", "$49"]) expect(screen.getByText(price)).toBeTruthy();
  expect(screen.queryByText(/₹/)).toBeNull();
  expect(screen.queryByRole("group", { name: "Display currency" })).toBeNull();
  expect(screen.queryByRole("radio", { name: /Yearly/ })).toBeNull();
  for (const seats of ["2 workspace members", "3 workspace members", "4 workspace members"]) {
    expect(screen.getByText(seats)).toBeTruthy();
  }
  fireEvent.click(upgrade);
  expect(mocks.apiFetch).toHaveBeenCalledWith("/billing/change-plan", {
    method: "POST", body: JSON.stringify({ planId: "team" }),
  });
  await screen.findByRole("button", { name: "Upgrade to Team" });
});

it("does not enable subscription changes for an admin in Billing", async () => {
  vi.stubEnv("NEXT_PUBLIC_ENABLE_BILLING", "true");
  mocks.useAuth.mockReturnValue({ user: { role: "admin", timezone: "Asia/Jakarta" } });
  render(<BillingPage />);

  const upgrade = await screen.findByRole<HTMLButtonElement>("button", { name: "Upgrade to Team" });
  expect(upgrade.disabled).toBe(true);
  fireEvent.click(upgrade);
  expect(mocks.apiFetch.mock.calls.map(([endpoint]) => endpoint)).toEqual(["/billing/status"]);
});

it("opens the yearly selection from the Billing URL and confirms Dodo's quote before a plan switch", async () => {
  vi.stubEnv("NEXT_PUBLIC_ENABLE_BILLING", "true");
  mocks.search.set("period", "yearly");
  mocks.useAuth.mockReturnValue({ user: { role: "owner" } });
  mocks.apiFetch.mockResolvedValueOnce({
    plan: "pro", planStatus: "active", planName: "Pro", hasDodoSub: true,
    billingPeriod: "monthly", yearlyBillingAvailable: true,
  });
  mocks.apiFetch.mockResolvedValueOnce({ dueNow: 24940, renewalAmount: 27840 });
  mocks.apiFetch.mockResolvedValueOnce({ pending: true });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  render(<BillingPage />);

  fireEvent.click(await screen.findByRole("button", { name: "Switch Pro to yearly" }));
  expect(screen.getByText("$278.40 / year")).toBeTruthy();
  await screen.findByRole("button", { name: "Switch Pro to yearly" });
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Due now: $249.40 USD"));
  expect(mocks.apiFetch.mock.calls.slice(1, 3)).toEqual([
    ["/billing/change-plan", { method: "POST", body: JSON.stringify({ planId: "pro", period: "yearly", preview: true }) }],
    ["/billing/change-plan", { method: "POST", body: JSON.stringify({ planId: "pro", period: "yearly", confirmedAmount: 24940 }) }],
  ]);
});

it("does not send a monthly checkout when a yearly link is opened before activation", async () => {
  vi.stubEnv("NEXT_PUBLIC_ENABLE_BILLING", "true");
  mocks.search.set("period", "yearly");
  mocks.useAuth.mockReturnValue({ user: { role: "owner" } });
  render(<BillingPage />);

  const upgrade = await screen.findByRole<HTMLButtonElement>("button", { name: "Upgrade to Team" });
  expect(upgrade.disabled).toBe(true);
  fireEvent.click(upgrade);
  expect(mocks.apiFetch.mock.calls.map(([endpoint]) => endpoint)).toEqual(["/billing/status"]);
  fireEvent.click(screen.getByRole("button", { name: "View monthly plans" }));
  expect(upgrade.disabled).toBe(false);
});
