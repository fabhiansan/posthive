// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import userEvent from "@testing-library/user-event";
import { FaqSection } from "./FaqSection";

afterEach(cleanup);

it("shows seven questions in design order with the platform answer open", () => {
  render(<FaqSection />);

  const faq = screen.getByRole("region", { name: "Questions, answered." });
  expect(faq.id).toBe("faq");
  const buttons = within(faq).getAllByRole("button");
  expect(buttons.map((button) => button.textContent?.trim())).toEqual([
    "Which social media platforms does Lilt support?",
    "Can I manage multiple accounts or brands?",
    "How does team collaboration work?",
    "What’s the difference between the free trial and Pro?",
    "How does billing work?",
    "Can I cancel anytime?",
    "What can the AI Marketing Assistant do?",
  ]);
  expect(within(faq).getAllByRole("button", { expanded: true })).toEqual([buttons[0]]);
  const panel = document.getElementById(buttons[0].getAttribute("aria-controls") ?? "");
  expect(screen.getByRole("region", { name: "Which social media platforms does Lilt support?" })).toBe(panel);
  expect(panel?.textContent).toMatch(/schedule Instagram and LinkedIn.*Threads, TikTok and YouTube is planned/);
});

it("switches the active answer and lets visitors close it", () => {
  render(<FaqSection />);

  const first = screen.getByRole("button", { expanded: true });
  const billing = screen.getByRole("button", { name: "How does billing work?" });
  fireEvent.click(billing);
  expect(screen.getAllByRole("button", { expanded: true })).toEqual([billing]);
  expect(screen.queryByRole("region", { name: first.textContent ?? "" })).toBeNull();

  const panel = document.getElementById(billing.getAttribute("aria-controls") ?? "");
  expect(screen.getByRole("region", { name: "How does billing work?" })).toBe(panel);
  expect(panel?.textContent).toMatch(/monthly per workspace.*USD.*preview yearly pricing with a 20% discount.*coming soon/);

  fireEvent.click(billing);
  expect(screen.queryByRole("button", { expanded: true })).toBeNull();
  expect(screen.queryByRole("region", { name: "How does billing work?" })).toBeNull();
});

it("keeps focus on the trigger and exposes only the active answer during keyboard navigation", async () => {
  const user = userEvent.setup();
  render(<FaqSection />);
  const buttons = screen.getAllByRole("button");

  await user.tab();
  expect(document.activeElement).toBe(buttons[0]);
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("button", { expanded: true })).toBeNull();
  expect(document.activeElement).toBe(buttons[0]);

  await user.tab();
  expect(document.activeElement).toBe(buttons[1]);
  await user.keyboard(" ");
  expect(screen.getAllByRole("button", { expanded: true })).toEqual([buttons[1]]);
  expect(screen.getAllByRole("region").map((region) => region.id)).toEqual([
    "faq", buttons[1].getAttribute("aria-controls"),
  ]);

  await user.keyboard("{Tab}{Enter}{Tab} ");
  expect(screen.getAllByRole("button", { expanded: true })).toEqual([buttons[3]]);
  expect(document.activeElement).toBe(buttons[3]);
  expect(screen.getAllByRole("region")).toHaveLength(2);
});

it("links Contact support to the existing support email", () => {
  render(<FaqSection />);

  expect(screen.getByRole("link", { name: "Contact support" }).getAttribute("href")).toBe("mailto:guna@posthive.co");
});
