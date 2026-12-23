// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { LandingHeader } from "./LandingHeader";

afterEach(cleanup);

const desktop = () => screen.getByRole("navigation", { name: "Main" });
const menuButton = () => screen.getByRole("button", { name: "Menu" });
const hrefs = (root: HTMLElement) =>
  Object.fromEntries(within(root).getAllByRole("link").map((a) => [a.textContent?.trim() || a.getAttribute("aria-label"), a.getAttribute("href")]));

describe("LandingHeader", () => {
  it("links the four sections, Log in and Start free", () => {
    render(<LandingHeader user={false} loading={false} />);
    expect(hrefs(desktop())).toEqual({
      Lilt: "/",
      Features: "#features",
      "AI Assistant": "/features/ai-caption-assist",
      Pricing: "#pricing",
      FAQ: "/pricing#faq",
      "Log in": "/login",
      "Start free": "/register",
    });
  });

  it("swaps Log in and Start free for the scheduler once signed in", () => {
    render(<LandingHeader user loading={false} />);
    const links = hrefs(desktop());
    expect(links["Log in"]).toBeUndefined();
    expect(links["Start free"]).toBeUndefined();
    expect(links["Go to scheduler"]).toBe("/dashboard");
  });

  it("shows neither button while the session is loading", () => {
    render(<LandingHeader user={false} loading />);
    const links = hrefs(desktop());
    expect(links["Log in"]).toBeUndefined();
    expect(links["Start free"]).toBeUndefined();
  });

  it("opens the mobile menu and closes it with Escape", () => {
    render(<LandingHeader user={false} loading={false} />);
    expect(screen.queryByRole("navigation", { name: "Mobile" })).toBeNull();
    fireEvent.click(menuButton());
    expect(menuButton().getAttribute("aria-expanded")).toBe("true");
    const mobile = screen.getByRole("navigation", { name: "Mobile" });
    expect(hrefs(mobile)).toEqual({
      Features: "#features",
      "AI Assistant": "/features/ai-caption-assist",
      Pricing: "#pricing",
      FAQ: "/pricing#faq",
      "Log in": "/login",
    });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("navigation", { name: "Mobile" })).toBeNull();
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
  });

  it("closes the mobile menu when a link is picked", () => {
    render(<LandingHeader user={false} loading={false} />);
    fireEvent.click(menuButton());
    fireEvent.click(within(screen.getByRole("navigation", { name: "Mobile" })).getByRole("link", { name: "Pricing" }));
    expect(screen.queryByRole("navigation", { name: "Mobile" })).toBeNull();
  });

  it("leaves Log in out of the mobile menu once signed in", () => {
    render(<LandingHeader user loading={false} />);
    fireEvent.click(menuButton());
    expect(within(screen.getByRole("navigation", { name: "Mobile" })).queryByRole("link", { name: "Log in" })).toBeNull();
  });
});
