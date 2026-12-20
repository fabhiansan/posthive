// @vitest-environment jsdom
// CanvasStage view seam: the full live view (scale, x, y) reaches a host overlay on first fit, zoom, fit and resize.
// react-konva is replaced with inert stand-ins; the real CanvasStage calculation runs.
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { CanvasDocument } from "posthive-canvas";

vi.mock("../../../../canvas/node_modules/react-konva/es/ReactKonva.js", async () => {
  const React = await import("react");
  const Null = () => null;
  const Stage = React.forwardRef(function Stage(_props: unknown, ref: React.Ref<unknown>) {
    React.useImperativeHandle(ref, () => ({ getPointerPosition: () => null }));
    return React.createElement("div", { "data-testid": "mock-stage" });
  });
  const Layer = React.forwardRef(function Layer(_props: unknown, ref: React.Ref<unknown>) {
    React.useImperativeHandle(ref, () => ({ batchDraw: () => {}, findOne: () => null }));
    return null;
  });
  const Transformer = React.forwardRef(function Transformer(_props: unknown, ref: React.Ref<unknown>) {
    React.useImperativeHandle(ref, () => ({ nodes: () => {}, getLayer: () => null }));
    return null;
  });
  return { Stage, Layer, Transformer, Group: Null, Image: Null, Rect: Null, Text: Null, Path: Null, Ellipse: Null };
});

import { CanvasStage, type CanvasStageHandle, type CanvasStageView } from "posthive-canvas";

class ResizeObserverMock {
  static last: ResizeObserverMock | null = null;
  private readonly cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
    ResizeObserverMock.last = this;
  }
  observe() {
    this.emit(800, 600);
  }
  unobserve() {}
  disconnect() {}
  emit(width: number, height: number) {
    this.cb([{ contentRect: { width, height } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
}

const doc: CanvasDocument = { schemaVersion: 1, width: 1000, height: 500, background: { color: "#fff" }, nodes: [] };

beforeEach(() => {
  ResizeObserverMock.last = null;
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CanvasStage onViewChange", () => {
  it("reports the initial fit, toolbar zoom, fit and resize views with no render loop", () => {
    const ref = React.createRef<CanvasStageHandle>();
    const onViewChange = vi.fn<(view: CanvasStageView) => void>();
    render(
      <CanvasStage
        ref={ref}
        doc={doc}
        selectedId={null}
        images={new Map()}
        onSelect={() => {}}
        onChange={() => {}}
        onViewChange={onViewChange}
      />,
    );
    expect(onViewChange).toHaveBeenCalled();
    const initial = onViewChange.mock.calls.at(-1)![0];
    expect(initial.scale).toBeCloseTo(0.704, 10);
    expect(initial.x).toBeCloseTo(48, 10);
    expect(initial.y).toBeCloseTo(124, 10);
    expect(onViewChange.mock.calls.every(([v]) => Number.isFinite(v.scale) && Number.isFinite(v.x) && Number.isFinite(v.y))).toBe(true);

    act(() => ref.current!.zoomBy(2));
    const zoomed = onViewChange.mock.calls.at(-1)![0];
    expect(zoomed.scale).toBeCloseTo(1.408, 10);
    expect(zoomed.x).toBeCloseTo(-304, 10);
    expect(zoomed.y).toBeCloseTo(-52, 10);

    act(() => ref.current!.fit());
    const fitted = onViewChange.mock.calls.at(-1)![0];
    expect(fitted.scale).toBeCloseTo(initial.scale, 10);
    expect(fitted.x).toBeCloseTo(initial.x, 10);
    expect(fitted.y).toBeCloseTo(initial.y, 10);

    act(() => ResizeObserverMock.last!.emit(1000, 1000));
    const resized = onViewChange.mock.calls.at(-1)![0];
    expect(resized.scale).toBeCloseTo(0.904, 10);
    expect(resized.x).toBeCloseTo(48, 10);
    expect(resized.y).toBeCloseTo(274, 10);
  });

  it("keeps the prop optional for other CanvasStage consumers", () => {
    render(<CanvasStage doc={doc} selectedId={null} images={new Map()} onSelect={() => {}} onChange={() => {}} />);
    expect(ResizeObserverMock.last).toBeTruthy();
  });
});
