// @vitest-environment jsdom
// The last onboarding step creates the first post. A workspace that needs approval never schedules on create (the server
// answers SUBMIT_REQUIRED): the page must keep the post as a draft and move on, not show an error on the first screen.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  search: new URLSearchParams("step=3"),
}));

vi.mock("../../lib/api", () => ({ apiFetch: h.apiFetch, API_BASE: "http://api" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push, replace: h.replace }), useSearchParams: () => h.search }));
vi.mock("canvas-confetti", () => ({ default: vi.fn() }));
vi.mock("../../components/PlatformIcon", () => ({ PlatformIcon: () => null }));
vi.mock("../../components/Wordmark", () => ({ Wordmark: () => null }));
vi.mock("../../components/DateTimePicker", () => ({ DateTimePicker: () => null }));
vi.mock("../../components/accounts/LinkedInPagesDialog", () => ({ LinkedInPagesDialog: () => null, useLinkedInPick: () => ({ linkedinPick: null, closeLinkedInPick: () => {} }) }));
vi.mock("../../components/accounts/ConnectDialogs", () => ({ LinkedInConnectDialog: () => null, oauthErrorText: (s: string) => s }));

import OnboardingPage from "./page";

const refused = Object.assign(new Error("Save this post as a draft"), { status: 403, data: { code: "SUBMIT_REQUIRED" } });

function serve(onCreate: (body: { draft: boolean }) => unknown) {
  h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    if (path === "/accounts") return [{ id: "a1", platform: "linkedin", displayName: "Lilt" }];
    if (path === "/jobs" && init?.method === "POST") return onCreate(JSON.parse(init.body!));
    throw new Error(`unexpected ${path}`);
  });
}

const schedule = async () => {
  render(<OnboardingPage />);
  await userEvent.type(await screen.findByPlaceholderText("What do you want to share today?"), "Hello");
  await userEvent.click(screen.getByRole("button", { name: "Schedule my first post" }));
};

beforeEach(() => {
  h.apiFetch.mockReset();
  h.replace.mockReset();
  h.push.mockReset();
  h.search.set("step", "3");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("shows monthly USD plan previews in step 4 for an India timezone", async () => {
  vi.stubEnv("NEXT_PUBLIC_ENABLE_BILLING", "true");
  h.search.set("step", "4");
  const options = Intl.DateTimeFormat().resolvedOptions();
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...options, timeZone: "Asia/Kolkata" });
  serve(() => ({ id: "p1" }));
  render(<OnboardingPage />);

  for (const price of ["$9", "$29", "$49"]) expect(screen.getByText(price)).toBeTruthy();
  expect(screen.queryByText(/₹/)).toBeNull();
  expect(screen.getAllByText("per workspace / month")).toHaveLength(3);
  await userEvent.click(screen.getByRole("button", { name: /Start posting/ }));
  expect(h.replace).toHaveBeenCalledWith("/dashboard");
  expect(h.apiFetch.mock.calls.some(([path]) => String(path).startsWith("/billing/"))).toBe(false);
});

describe("onboarding: the first post", () => {
  it("is scheduled when the workspace lets the person schedule", async () => {
    serve(() => ({ id: "p1" }));
    await schedule();
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/dashboard"));
    const posts = h.apiFetch.mock.calls.filter((c) => c[0] === "/jobs");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0][1].body).draft).toBe(false);
  });

  it("is kept as a draft, with no error shown, when the server says approval is needed (SUBMIT_REQUIRED)", async () => {
    serve((body) => {
      if (!body.draft) throw refused;
      return { id: "p1" };
    });
    await schedule();
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/dashboard"));
    const posts = h.apiFetch.mock.calls.filter((c) => c[0] === "/jobs").map((c) => JSON.parse(c[1].body).draft);
    expect(posts).toEqual([false, true]);
    expect(screen.queryByText(/Save this post as a draft/)).toBeNull();
  });

  it("any other failure is still shown to the person", async () => {
    serve(() => {
      throw Object.assign(new Error("Pick at least one account"), { status: 400, data: {} });
    });
    await schedule();
    expect(await screen.findByText(/Pick at least one account/)).toBeTruthy();
    expect(h.replace).not.toHaveBeenCalled();
  });
});
