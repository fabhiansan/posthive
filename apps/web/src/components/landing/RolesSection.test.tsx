// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RolesSection } from "./RolesSection";

const NAMES = ["Marketers", "Designers", "Business Owners", "Agencies & Teams"];

const toggle = (name: string) => screen.getByRole("button", { name: new RegExp(name) });
const openOnes = () => NAMES.filter((n) => toggle(n).getAttribute("aria-expanded") === "true");
const card = (name: string) => toggle(name).closest("li")!;
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

let wide = true;

beforeEach(() => {
  vi.useFakeTimers();
  wide = true;
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(min-width: 1280px)" && wide }));
  render(<RolesSection />);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("RolesSection", () => {
  it("shows the four roles with Marketers open", () => {
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Built for everyone who touches content.");
    expect(NAMES.map((n) => toggle(n).textContent)).toEqual(["PLANMarketers", "CREATEDesigners", "GROWBusiness Owners", "SCALEAgencies & Teams"]);
    expect(openOnes()).toEqual(["Marketers"]);
  });

  it("opens a hovered card after a short pause, and keeps it open when the pointer leaves", () => {
    fireEvent.mouseEnter(card("Designers"));
    wait(99);
    expect(openOnes()).toEqual(["Marketers"]);
    wait(1);
    expect(openOnes()).toEqual(["Designers"]);
    fireEvent.mouseLeave(card("Designers"));
    wait(1000);
    expect(openOnes()).toEqual(["Designers"]);
  });

  it("ignores a pointer that only passes over a card", () => {
    fireEvent.mouseEnter(card("Business Owners"));
    wait(50);
    fireEvent.mouseLeave(card("Business Owners"));
    wait(1000);
    expect(openOnes()).toEqual(["Marketers"]);
  });

  it("leaves hover alone where the cards are stacked, so opening one never slides another under the pointer", () => {
    wide = false;
    fireEvent.mouseEnter(card("Designers"));
    wait(1000);
    expect(openOnes()).toEqual(["Marketers"]);
  });

  it("opens a card at once on keyboard focus or a tap", () => {
    act(() => toggle("Business Owners").focus());
    expect(openOnes()).toEqual(["Business Owners"]);
    fireEvent.click(toggle("Agencies & Teams"));
    expect(openOnes()).toEqual(["Agencies & Teams"]);
  });

  it("keeps a closed card's details away from screen readers", () => {
    const details = (n: string) => document.getElementById(toggle(n).getAttribute("aria-controls")!)!;
    expect(details("Marketers").hasAttribute("inert")).toBe(false);
    expect(details("Designers").hasAttribute("inert")).toBe(true);
    expect(details("Marketers").textContent).toContain("Quarter planning");
  });

  it("only promises what the app does", () => {
    const text = document.body.textContent ?? "";
    for (const point of ["Plan progress", "Inline comments", "AI planner", "Multi-workspace"]) expect(text).toContain(point);
    expect(text).not.toMatch(/Campaign tracking|LILT adapts/);
    expect(text).toContain("Lilt adapts to how you work.");
  });

  it("loads the photos lazily as decoration", () => {
    const imgs = document.querySelectorAll("img");
    expect(imgs).toHaveLength(4);
    imgs.forEach((img) => {
      expect(img.getAttribute("alt")).toBe("");
      expect(img.getAttribute("loading")).toBe("lazy");
    });
  });
});
