// @vitest-environment jsdom
// The Text box of the Inspector reports what is highlighted (Marketing's AI Generate uses it for a partial replace). The real component
// and the real engine; only the callbacks are spies.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LIMITS, addNode, createDocument, createText } from "posthive-canvas";
import { Inspector } from "./Inspector";

const base = createDocument();
const node = { ...createText(base), id: "t1", text: "Old title here" };
const doc = addNode(base, node);

afterEach(cleanup);

function setup(signal = 0) {
  const onTextSelection = vi.fn();
  const onPatch = vi.fn();
  const props = { doc, selected: node, onPatch, onSeal: vi.fn(), focusTextSignal: signal, fonts: ["Inter"], limits: LIMITS, textRoom: 5000, onTextSelection };
  const view = render(<Inspector {...props} />);
  const box = () => screen.getByLabelText("Text") as HTMLTextAreaElement;
  return { onTextSelection, onPatch, box, props, view, again: (over: Partial<typeof props> = {}) => view.rerender(<Inspector {...props} {...over} />) };
}

describe("Inspector Text box: reporting the highlight", () => {
  it("reports a partial highlight with the layer id, the UTF-16 range and the text it was made on", () => {
    const { box, onTextSelection } = setup();
    box().setSelectionRange(4, 9);
    fireEvent.select(box());
    expect(onTextSelection).toHaveBeenLastCalledWith({ layerId: "t1", start: 4, end: 9, text: "Old title here" });
  });

  it("a collapsed caret reports no highlight", () => {
    const { box, onTextSelection } = setup();
    box().setSelectionRange(4, 9);
    fireEvent.select(box());
    box().setSelectionRange(6, 6);
    fireEvent.select(box());
    expect(onTextSelection).toHaveBeenLastCalledWith(null);
  });

  it("typing clears the highlight and still patches the text", () => {
    const { box, onTextSelection, onPatch } = setup();
    box().setSelectionRange(4, 9);
    fireEvent.select(box());
    fireEvent.change(box(), { target: { value: "Old title here!" } });
    expect(onTextSelection).toHaveBeenLastCalledWith(null);
    expect(onPatch).toHaveBeenCalledWith({ text: "Old title here!" }, "t1:text");
  });

  it("a change of the focus signal focuses the box, selects all of it and reports that full selection", () => {
    const { box, onTextSelection, again } = setup(0);
    expect(onTextSelection).not.toHaveBeenCalled();
    again({ focusTextSignal: 1 });
    expect(document.activeElement).toBe(box());
    expect([box().selectionStart, box().selectionEnd]).toEqual([0, 14]);
    expect(onTextSelection).toHaveBeenLastCalledWith({ layerId: "t1", start: 0, end: 14, text: "Old title here" });
    again({ focusTextSignal: 2 }); // a second double-click selects all again
    expect(onTextSelection).toHaveBeenCalledTimes(2);
  });

  it("mounting with a signal that already happened (the narrow-screen sheet opening again) selects nothing and reports nothing", () => {
    const { box, onTextSelection } = setup(3);
    expect(onTextSelection).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(box());
    expect(box().selectionStart).toBe(box().selectionEnd); // no select-all
  });

  it("a re-render with the same signal keeps a partial highlight the person made", () => {
    const { box, onTextSelection, again } = setup(1);
    box().focus();
    box().setSelectionRange(4, 9);
    fireEvent.select(box());
    onTextSelection.mockClear();
    again({ focusTextSignal: 1 });
    expect([box().selectionStart, box().selectionEnd]).toEqual([4, 9]);
    expect(onTextSelection).not.toHaveBeenCalled();
  });
});
