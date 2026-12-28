// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { PlatformsSection } from "./PlatformsSection";

afterEach(cleanup);

it("shows the five launch platforms in order and explains which three are planned for the editor", () => {
  render(<PlatformsSection />);
  const section = screen.getByRole("region", { name: "Every channel, one calendar." });
  const platforms = within(section).getByRole("list");

  expect(within(platforms).getAllByRole("listitem").map((item) => item.textContent?.trim())).toEqual([
    "Instagram", "LinkedIn", "Threads", "TikTok", "YouTube",
  ]);
  expect(within(platforms).queryByRole("link")).toBeNull();
  expect(within(section).getByText("Plan, review and schedule your Instagram and LinkedIn posts from one calendar.")).toBeTruthy();
  expect(within(section).getByText("Threads, TikTok and YouTube are planned for the web editor.")).toBeTruthy();
});

it("links only the Instagram and LinkedIn suite cards to their platform guides", () => {
  render(<PlatformsSection />);

  expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
    "/platforms/instagram", "/platforms/linkedin",
  ]);
  expect(screen.getByRole("link", { name: "Instagram suite" }).getAttribute("href")).toBe("/platforms/instagram");
  expect(screen.getByRole("link", { name: "LinkedIn suite" }).getAttribute("href")).toBe("/platforms/linkedin");
});
