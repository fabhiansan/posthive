// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CanvasDocument } from "posthive-canvas";
import { SlideNavigator } from "./SlideNavigator";
import type { CanvasEngine } from "./useCanvasBootstrap";

afterEach(cleanup);

const doc = (width: number, height = 100): CanvasDocument => ({ schemaVersion: 1, width, height, background: { color: "#fff" }, nodes: [] });
// The navigator only needs the engine's stage component and MIN_ZOOM; a plain element stands in for Konva in jsdom.
const engine = { MIN_ZOOM: 0.05, CanvasStage: ({ doc: d }: { doc: CanvasDocument }) => <span data-testid="thumb" data-width={d.width} /> } as unknown as CanvasEngine;

describe("SlideNavigator", () => {
  it("sizes each thumbnail host from its own slide at minimum zoom, keeping every aspect ratio", () => {
    render(<SlideNavigator engine={engine} slides={[doc(1080, 1350), doc(1080, 1080), doc(1920, 1080)]} active={0} images={new Map()} max={20} onSelect={() => {}} onAdd={() => {}} />);
    const host = (i: number) => screen.getAllByTestId("thumb")[i].parentElement!;
    const box = (i: number) => [host(i).style.getPropertyValue("--tw"), host(i).style.getPropertyValue("--th")];
    expect(box(0)).toEqual(["54px", "67.5px"]);
    expect(box(1)).toEqual(["54px", "54px"]);
    expect(box(2)).toEqual(["96px", "54px"]);
    expect(parseFloat(box(0)[0]) / parseFloat(box(0)[1])).toBeCloseTo(1080 / 1350);
    expect(screen.getByRole("button", { name: "Slide 1" }).className).toContain("border-2"); // the border is outside the host, so it never eats into the artboard
  });

  it("shows the position and one selectable tile per slide, and selects a slide", async () => {
    const onSelect = vi.fn();
    render(<SlideNavigator engine={engine} slides={[doc(100), doc(200), doc(300)]} active={0} images={new Map()} max={20} onSelect={onSelect} onAdd={() => {}} />);
    expect(screen.getByText((_, element) => element?.tagName === "P" && element.textContent === "Slide 1 / 3")).toBeTruthy();
    expect(screen.getAllByTestId("thumb")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Slide 1" }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Slide 2" }));
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it("appends a slide until the maximum, then Add slide is off", async () => {
    const onAdd = vi.fn();
    const { rerender } = render(<SlideNavigator engine={engine} slides={[doc(100), doc(100)]} active={0} images={new Map()} max={20} onSelect={() => {}} onAdd={onAdd} />);
    await userEvent.click(screen.getByRole("button", { name: /Add slide/ }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    rerender(<SlideNavigator engine={engine} slides={Array.from({ length: 20 }, () => doc(100))} active={0} images={new Map()} max={20} onSelect={() => {}} onAdd={onAdd} />);
    expect((screen.getByRole("button", { name: /Add slide/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("SlideNavigator, a designer's deck", () => {
  const slides = [doc(100), doc(200), doc(300)];

  it("deletes only the active slide, and never when two are left", async () => {
    const onDelete = vi.fn();
    const { rerender } = render(<SlideNavigator engine={engine} slides={slides} active={1} images={new Map()} max={20} onSelect={() => {}} onAdd={() => {}} onDelete={onDelete} onMove={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Delete slide" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    rerender(<SlideNavigator engine={engine} slides={[doc(100), doc(200)]} active={0} images={new Map()} max={20} onSelect={() => {}} onAdd={() => {}} onDelete={onDelete} onMove={() => {}} />);
    expect((screen.getByRole("button", { name: "Delete slide" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("moves the active slide one place, but not past either end", async () => {
    const onMove = vi.fn();
    const { rerender } = render(<SlideNavigator engine={engine} slides={slides} active={1} images={new Map()} max={20} onSelect={() => {}} onAdd={() => {}} onMove={onMove} />);
    await userEvent.click(screen.getByRole("button", { name: "Move slide left" }));
    await userEvent.click(screen.getByRole("button", { name: "Move slide right" }));
    expect(onMove.mock.calls).toEqual([[-1], [1]]);
    rerender(<SlideNavigator engine={engine} slides={slides} active={0} images={new Map()} max={20} onSelect={() => {}} onAdd={() => {}} onMove={onMove} />);
    expect((screen.getByRole("button", { name: "Move slide left" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
