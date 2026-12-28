// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { HomeFooter } from "./HomeFooter";

afterEach(cleanup);

it("renders one footer with the home link, footer copy and four navigation groups", () => {
  render(<HomeFooter />);

  const footer = screen.getByRole("contentinfo");
  expect(screen.getAllByRole("contentinfo")).toHaveLength(1);
  expect(within(footer).getByRole("link", { name: "LILT" }).getAttribute("href")).toBe("/");
  expect(within(footer).getByText("Good content helps you grow & glow. LILT is the calm workspace for planning, creating and publishing social content — together.")).toBeTruthy();
  expect(within(footer).getByText(`© ${new Date().getFullYear()} LILT. All rights reserved.`)).toBeTruthy();
  const nav = within(footer).getByRole("navigation", { name: "Footer" });
  expect(within(nav).getAllByRole("list").map((list) => list.getAttribute("aria-label"))).toEqual([
    "Product", "Company", "Resources", "Legal",
  ]);
  expect(footer.querySelector("iframe")).toBeNull();
});

it("links each visible label to its approved destination", () => {
  render(<HomeFooter />);

  const nav = within(screen.getByRole("navigation", { name: "Footer" }));
  expect(nav.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["Calendar", "/docs#calendar-view"],
    ["Content", "/docs#scheduling-posts"],
    ["Campaigns", "/docs#import-plan"],
    ["AI Assistant", "/features/ai-caption-assist"],
    ["About", "#about"],
    ["Blog", "/blog"],
    ["Careers", "mailto:guna@posthive.co?subject=Careers"],
    ["Help center", "/docs"],
    ["Templates", "/docs#post-templates"],
    ["Status", "https://posthive.betteruptime.com/"],
    ["Privacy", "/privacy"],
    ["Terms", "/terms"],
  ]);
});
