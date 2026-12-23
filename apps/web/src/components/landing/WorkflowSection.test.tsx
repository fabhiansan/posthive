// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { WorkflowSection } from "./WorkflowSection";

afterEach(cleanup);

const cards = () => document.querySelectorAll("[data-workflow-card]");

describe("WorkflowSection", () => {
  it("names the section with its headline and says what it means", () => {
    render(<WorkflowSection />);
    const heading = screen.getByRole("heading", { level: 2 });
    expect(heading.textContent).toBe("Unify your content workflow");
    expect(screen.getByRole("region", { name: "Unify your content workflow" })).toBeTruthy();
    expect(screen.getByText("From the first import to the final publish, everything lives in one calm place.")).toBeTruthy();
  });

  it("draws the six cards as a picture only: hidden from screen readers, nothing to click or focus", () => {
    render(<WorkflowSection />);
    expect(cards()).toHaveLength(6);
    const art = cards()[0].parentElement as HTMLElement;
    expect(art.getAttribute("aria-hidden")).toBe("true");
    expect(within(art).queryAllByRole("button", { hidden: true })).toHaveLength(0);
    expect(within(art).queryAllByRole("link", { hidden: true })).toHaveLength(0);
    expect(art.querySelectorAll("button, a, input, [tabindex]")).toHaveLength(0);
  });

  it("shows the designed cards, with a name on the reviewer", () => {
    render(<WorkflowSection />);
    for (const text of ["November plan", "60 posts", "✦ AI caption", "Send to review", "48.2K", "Q4 2026", "Approved", "Fri 14:00", "Instagram @braga.geo", "Reviewing caption", "Dina (Admin)"]) {
      expect(screen.getAllByText(text).length, text).toBeGreaterThan(0);
    }
    expect(screen.queryByText("(Admin)")).toBeNull();
  });

  it("lets every card fade in on scroll, one after another", () => {
    render(<WorkflowSection />);
    const delays = [...cards()].map((c) => [...c.classList].find((k) => /^d\d$/.test(k)));
    expect([...cards()].every((c) => c.classList.contains("scroll-hidden"))).toBe(true);
    expect(new Set(delays).size).toBeGreaterThan(1);
  });
});
