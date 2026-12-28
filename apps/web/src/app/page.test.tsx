// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RootPage from "./page";

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("places the closing CTA and footer immediately after Get Started", () => {
  const { container } = render(<RootPage />);
  const getStarted = container.querySelector('section[aria-labelledby="get-started-title"]');
  const closingCta = container.querySelector('section[aria-labelledby="closing-cta-title"]');
  const footer = screen.getByRole("contentinfo");

  expect(closingCta).not.toBeNull();
  expect(getStarted?.nextElementSibling).toBe(closingCta);
  expect(closingCta?.nextElementSibling).toBe(footer);
});

it("omits the legacy sections and the floating Discord link", () => {
  render(<RootPage />);
  const oldHeadings = [
    /Write once,\s*schedule for both/i,
    /Reels, Stories,\s*and Carousels/i,
    /Drag to reschedule\.\s*Instantly/i,
    /First comment\.\s*On every platform/i,
    /Tailor every post\s*per account/i,
    /Schedule hundreds\s*of posts from a CSV/i,
    /Use with Claude,\s*Cursor, or any AI agent/i,
    /Loved by creators & teams/i,
  ];

  for (const name of oldHeadings) {
    expect(screen.queryByRole("heading", { name, hidden: true })).toBeNull();
  }
  expect(screen.queryByText(/Hey, I.m Guna/i)).toBeNull();
  expect(screen.queryByRole("link", { name: "Join Discord", hidden: true })).toBeNull();
});

it("links About to the visible workflow introduction", () => {
  const { container } = render(<RootPage />);
  const targets = container.querySelectorAll("#about");

  expect(screen.getByRole("link", { name: "About" }).getAttribute("href")).toBe("#about");
  expect(targets).toHaveLength(1);
  expect(targets[0].querySelector("#workflow-title")).not.toBeNull();
});
