// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CanvasDocument, CanvasNode } from "posthive-canvas";
import { LayersPanel } from "./LayersPanel";

afterEach(cleanup);

const node = (id: string, type: "rect" | "group", parentId: string | null, visible = true): CanvasNode => ({
  id,
  name: id,
  parentId,
  type,
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  rotation: 0,
  opacity: 1,
  visible,
  permission: "protected",
});

const doc = (...nodes: CanvasNode[]): CanvasDocument => ({ schemaVersion: 1, width: 100, height: 100, background: { color: "#fff" }, nodes });

const setup = (nodes: CanvasNode[], selectedId: string | null = null) => {
  const onSelect = vi.fn();
  const onToggleVisible = vi.fn();
  const onMove = vi.fn();
  const onRename = vi.fn();
  const utils = render(<LayersPanel nodes={nodes} selectedId={selectedId} onSelect={onSelect} onToggleVisible={onToggleVisible} onMove={onMove} onRename={onRename} nameMaxLength={60} />);
  return { ...utils, onSelect, onToggleVisible, onMove, onRename };
};

/** The row buttons (aria-pressed with a label; the eye button has one too but no text) in display order. */
const rowNames = (container: HTMLElement) =>
  [...container.querySelectorAll("button[aria-pressed]")].filter((b) => b.textContent).map((b) => b.textContent);

const rowOf = (name: string) => screen.getByRole("button", { name }).closest("li") as HTMLElement;

describe("LayersPanel", () => {
  it("lists a flat document top-first and selects a row on click", async () => {
    const { container, onSelect } = setup(doc(node("a", "rect", null), node("b", "rect", null), node("c", "rect", null)).nodes);
    expect(rowNames(container)).toEqual(["c", "b", "a"]);
    await userEvent.click(screen.getByRole("button", { name: "b" }));
    expect(onSelect).toHaveBeenCalledWith("b");
  });

  it("renders a nested tree with children indented under their group, siblings reversed", () => {
    const { container } = setup(doc(node("childA", "rect", "G"), node("childB", "rect", "G"), node("G", "group", null), node("top", "rect", null)).nodes);
    expect(rowNames(container)).toEqual(["top", "G", "childB", "childA"]);
    expect(rowOf("G").style.getPropertyValue("--d")).toBe("0");
    expect(rowOf("childB").style.getPropertyValue("--d")).toBe("1");
    expect(screen.getByRole("button", { name: "childB" }).className).toContain("pl-[calc(0.5rem+var(--d)*0.75rem)]");
  });

  it("collapses and expands a group's descendants, keeping state across selection changes", async () => {
    const { container } = setup(doc(node("kid", "rect", "G"), node("G", "group", null)).nodes);
    const chevron = screen.getByRole("button", { name: "Collapse G" });
    expect(chevron.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(chevron);
    expect(rowNames(container)).toEqual(["G"]);
    const expand = screen.getByRole("button", { name: "Expand G" });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(screen.getByRole("button", { name: "G" })); // selection changes, collapse stays
    expect(rowNames(container)).toEqual(["G"]);
    await userEvent.click(expand);
    expect(rowNames(container)).toEqual(["G", "kid"]);
  });

  it("selects a group or one of its children with the right id", async () => {
    const { onSelect } = setup(doc(node("kid", "rect", "G"), node("G", "group", null)).nodes);
    await userEvent.click(screen.getByRole("button", { name: "G" }));
    await userEvent.click(screen.getByRole("button", { name: "kid" }));
    expect(onSelect.mock.calls).toEqual([["G"], ["kid"]]);
  });

  it("toggles a group's visibility and dims the whole subtree", async () => {
    const { rerender, onToggleVisible } = setup(doc(node("kid", "rect", "G"), node("G", "group", null)).nodes);
    await userEvent.click(screen.getByRole("button", { name: "Hide G" }));
    expect(onToggleVisible).toHaveBeenCalledWith("G");
    const props = { onSelect: () => {}, onToggleVisible: () => {}, onMove: () => {}, onRename: () => {}, nameMaxLength: 60 };
    rerender(<LayersPanel nodes={doc(node("kid", "rect", "G"), node("G", "group", null, false)).nodes} selectedId={null} {...props} />);
    expect(screen.getByRole("button", { name: "G" }).className).toContain("opacity-50");
    expect(screen.getByRole("button", { name: "kid" }).className).toContain("opacity-50");
    rerender(<LayersPanel nodes={doc(node("kid", "rect", "G", false), node("G", "group", null)).nodes} selectedId={null} {...props} />);
    expect(screen.getByRole("button", { name: "kid" }).className).toContain("opacity-50"); // its own eye too
    expect(screen.getByRole("button", { name: "G" }).className).not.toContain("opacity-50");
  });

  it("moves the selected row up and down", async () => {
    const { onMove } = setup(doc(node("a", "rect", null), node("b", "rect", null), node("c", "rect", null)).nodes, "b");
    await userEvent.click(screen.getByRole("button", { name: "Bring forward" }));
    await userEvent.click(screen.getByRole("button", { name: "Send backward" }));
    expect(onMove.mock.calls).toEqual([["b", "up"], ["b", "down"]]);
  });

  it("disables the move buttons at the ends of the list", async () => {
    const flat = doc(node("a", "rect", null), node("b", "rect", null), node("c", "rect", null)).nodes;
    const props = { onSelect: () => {}, onToggleVisible: () => {}, onMove: () => {}, onRename: () => {}, nameMaxLength: 60 };
    const { rerender } = render(<LayersPanel nodes={flat} selectedId="c" {...props} />);
    expect((screen.getByRole("button", { name: "Bring forward" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<LayersPanel nodes={flat} selectedId="a" {...props} />);
    expect((screen.getByRole("button", { name: "Send backward" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("renames a nested child row via F2", async () => {
    const { onRename } = setup(doc(node("kid", "rect", "G"), node("G", "group", null)).nodes);
    fireEvent.keyDown(screen.getByRole("button", { name: "kid" }), { key: "F2" });
    const field = screen.getByLabelText("Layer name") as HTMLInputElement;
    expect(field.value).toBe("kid");
    await userEvent.clear(field);
    await userEvent.type(field, "Renamed{Enter}");
    expect(onRename).toHaveBeenCalledWith("kid", "Renamed");
  });

  it("renders nodes with a dangling or non-group parentId at the root", () => {
    const { container } = setup(doc(node("orphan", "rect", "ghost"), node("childOfRect", "rect", "top"), node("top", "rect", null)).nodes);
    expect(rowNames(container)).toEqual(["top", "childOfRect", "orphan"]);
    expect(rowOf("orphan").style.getPropertyValue("--d")).toBe("0");
    expect(screen.queryByRole("button", { name: "Expand orphan" })).toBeNull(); // no chevron
  });
});
