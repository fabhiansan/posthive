// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { GetStartedSection } from "./GetStartedSection";

afterEach(cleanup);

it("shows the closing headline, the three roles and one registration link", () => {
  render(<GetStartedSection user={false} loading={false} />);

  expect(screen.getByRole("heading", { name: "From the first post to the final report" })).toBeTruthy();
  for (const label of ["Marketer", "Organized", "Designer", "On-brand", "Social Media Manager", "On time"]) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  expect(screen.getAllByRole("link")).toEqual([screen.getByRole("link", { name: "Start for free" })]);
  expect(screen.getByRole("link").getAttribute("href")).toBe("/register");
});

it("links signed-in users to the scheduler", () => {
  render(<GetStartedSection user loading={false} />);

  expect(screen.getAllByRole("link")).toEqual([screen.getByRole("link", { name: "Go to scheduler" })]);
  expect(screen.getByRole("link").getAttribute("href")).toBe("/dashboard");
});

it("waits for authentication before showing a CTA", () => {
  render(<GetStartedSection user={false} loading />);
  expect(screen.queryByRole("link")).toBeNull();
});
