// @vitest-environment jsdom
// The Text box of the Inspector reports what is highlighted (Marketing's AI Generate uses it for a partial replace). The real component
// and the real engine; only the callbacks are spies.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LIMITS, addNode, createDocument, createImage, createText } from "posthive-canvas";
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

  it("a copy hidden behind an open sheet (aria-hidden) does not take the focus", () => {
    const { box, onTextSelection, view, props } = setup(0);
    box().closest("div")!.setAttribute("aria-hidden", "true");
    view.rerender(<Inspector {...props} focusTextSignal={1} />);
    expect(document.activeElement).not.toBe(box());
    expect(onTextSelection).not.toHaveBeenCalled();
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

describe("Inspector Generate Design metadata (the design team's)", () => {
  it("choosing a Marketing variable sets Text access in the SAME patch, as one step", () => {
    const { onPatch } = setup();
    fireEvent.change(screen.getByLabelText("Marketing variable"), { target: { value: "field_headline" } });
    expect(onPatch).toHaveBeenCalledTimes(1);
    expect(onPatch).toHaveBeenCalledWith({ marketingBinding: "field_headline", permission: "text" }, "t1:marketingBinding");
  });

  it("clearing the variable clears only the binding: the access is not touched", () => {
    const bound = { ...node, marketingBinding: "field_body" as const, permission: "text" as const };
    const view = render(<Inspector {...{ doc, selected: bound, onPatch: vi.fn(), onSeal: vi.fn(), focusTextSignal: 0, fonts: ["Inter"], limits: LIMITS, textRoom: 5000 }} />);
    expect((screen.getByLabelText("Marketing variable") as HTMLSelectElement).value).toBe("field_body");
    view.unmount();
    const onPatch = vi.fn();
    render(<Inspector {...{ doc, selected: bound, onPatch, onSeal: vi.fn(), focusTextSignal: 0, fonts: ["Inter"], limits: LIMITS, textRoom: 5000 }} />);
    fireEvent.change(screen.getByLabelText("Marketing variable"), { target: { value: "" } });
    expect(onPatch).toHaveBeenCalledWith({ marketingBinding: undefined }, "t1:marketingBinding");
  });

  it("Max characters takes a whole number from 1 to 5000, and blank means no limit", () => {
    const { onPatch } = setup();
    const field = screen.getByLabelText("Max characters");
    fireEvent.change(field, { target: { value: "120" } });
    expect(onPatch).toHaveBeenLastCalledWith({ maxChars: 120 }, "t1:maxChars");
    onPatch.mockClear();
    for (const bad of ["0", "5001", "12.5", "-3", "abc"]) fireEvent.change(field, { target: { value: bad } });
    expect(onPatch).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "" } });
    expect(onPatch).toHaveBeenLastCalledWith({ maxChars: undefined }, "t1:maxChars");
  });

  it("an invalid Max characters draft is marked invalid with the allowed range, and clears when it is valid again", () => {
    setup();
    const field = screen.getByLabelText("Max characters");
    fireEvent.change(field, { target: { value: "5001" } });
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Whole number from 1 to 5000")).toBeTruthy();
    fireEvent.change(field, { target: { value: "50" } });
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(screen.queryByText(/Whole number from 1/)).toBeNull();
  });

  describe("an image layer's Photo variable", () => {
    const image = { ...createImage(base, { id: "a1", width: 10, height: 10 }), id: "i1", name: "Pic" };
    const other = { ...createImage(base, { id: "a2", width: 10, height: 10 }), id: "i2", name: "Other" };
    const props = (selected: typeof image, over: Record<string, unknown> = {}) => {
      const onPatch = vi.fn();
      const d = addNode(addNode(base, image), other);
      const all = { doc: d, selected, onPatch, onSeal: vi.fn(), focusTextSignal: 0, fonts: ["Inter"], limits: LIMITS, textRoom: 5000, ...over };
      return { onPatch, all };
    };
    const options = () => Array.from((screen.getByLabelText("Marketing variable") as HTMLSelectElement).options).map((o) => ({ label: o.text, disabled: o.disabled }));

    it("offers None and Photo; choosing Photo sets Image access in the SAME patch, as one undo step", () => {
      const { onPatch, all } = props(image);
      render(<Inspector {...all} />);
      expect(screen.getByText("Generate Design")).toBeTruthy();
      expect(options()).toEqual([{ label: "None", disabled: false }, { label: "Photo", disabled: false }]);
      expect((screen.getByLabelText("Marketing variable") as HTMLSelectElement).value).toBe("");
      fireEvent.change(screen.getByLabelText("Marketing variable"), { target: { value: "field_photo" } });
      expect(onPatch).toHaveBeenCalledTimes(1);
      expect(onPatch).toHaveBeenCalledWith({ marketingBinding: "field_photo", permission: "image" }, "i1:marketingBinding");
    });

    it("None clears only the binding; the access is not touched", () => {
      const { onPatch, all } = props({ ...image, marketingBinding: "field_photo", permission: "image" } as typeof image);
      render(<Inspector {...all} />);
      expect((screen.getByLabelText("Marketing variable") as HTMLSelectElement).value).toBe("field_photo");
      fireEvent.change(screen.getByLabelText("Marketing variable"), { target: { value: "" } });
      expect(onPatch).toHaveBeenCalledWith({ marketingBinding: undefined }, "i1:marketingBinding");
    });

    it("the Photo option is disabled on a second image of the page, with the reason; the holder keeps it enabled", () => {
      const holder = { ...image, marketingBinding: "field_photo", permission: "image" } as typeof image;
      const d = addNode(addNode(base, holder), other);
      render(<Inspector {...{ doc: d, selected: other, onPatch: vi.fn(), onSeal: vi.fn(), focusTextSignal: 0, fonts: ["Inter"], limits: LIMITS, textRoom: 5000 }} />);
      expect(options()).toEqual([{ label: "None", disabled: false }, { label: "Photo", disabled: true }]);
      expect(screen.getByText(/already the Photo/)).toBeTruthy();
      cleanup();
      render(<Inspector {...{ doc: d, selected: holder, onPatch: vi.fn(), onSeal: vi.fn(), focusTextSignal: 0, fonts: ["Inter"], limits: LIMITS, textRoom: 5000 }} />);
      expect(options()).toEqual([{ label: "None", disabled: false }, { label: "Photo", disabled: false }]);
    });

    it("is not offered to Marketing (showPermission off), and a text layer still shows its own three variables", () => {
      const { all } = props(image, { showPermission: false });
      render(<Inspector {...all} />);
      expect(screen.queryByLabelText("Marketing variable")).toBeNull();
      cleanup();
      setup();
      expect(options().map((o) => o.label)).not.toContain("Photo");
    });
  });

  it("is not offered to Marketing (showPermission off)", () => {
    render(<Inspector {...{ doc, selected: node, onPatch: vi.fn(), onSeal: vi.fn(), focusTextSignal: 0, fonts: ["Inter"], limits: LIMITS, textRoom: 5000, showPermission: false }} />);
    expect(screen.queryByLabelText("Marketing variable")).toBeNull();
    expect(screen.queryByLabelText("Max characters")).toBeNull();
  });
});

describe("Inspector Text box: Marketing's character count", () => {
  const view = (text: string, maxChars: number | null | undefined, showPermission: boolean, onPatch = vi.fn()) => {
    const n = { ...node, text, maxChars: maxChars ?? undefined };
    render(<Inspector {...{ doc, selected: n, onPatch, onSeal: vi.fn(), focusTextSignal: 0, fonts: ["Inter"], limits: LIMITS, textRoom: 5000, showPermission }} />);
    return onPatch;
  };

  it("shows a live N / M under the text, and no warning while it fits", () => {
    view("Hello", 10, false);
    const count = screen.getByText(/^5 \/ 10/);
    expect(count.textContent).toBe("5 / 10");
    expect(screen.getByLabelText("Text").getAttribute("aria-describedby")).toBe(count.id);
  });

  it("over the limit it warns but never blocks typing: the textarea keeps its own limit and the edit still goes through onPatch", () => {
    const onPatch = view("Hello world!", 5, false);
    expect(screen.getByText(/12 \/ 5 · 7 over the limit/)).toBeTruthy();
    const box = screen.getByLabelText("Text") as HTMLTextAreaElement;
    expect(box.maxLength).toBe(5000);
    fireEvent.change(box, { target: { value: "Hello world!!" } });
    expect(onPatch).toHaveBeenLastCalledWith({ text: "Hello world!!" }, "t1:text");
  });

  it("is absent without a limit, and for the designer's view", () => {
    view("Hello", null, false);
    expect(screen.queryByText(/\d \/ \d/)).toBeNull();
    cleanup();
    view("Hello", 10, true);
    expect(screen.queryByText(/^5 \/ 10/)).toBeNull();
  });
});