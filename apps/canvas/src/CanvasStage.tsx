import { useEffect, useImperativeHandle, useRef, useState } from "react";
import type Konva from "konva";
import type { KonvaEventObject } from "konva/lib/Node";
import { Ellipse, Group as KonvaGroup, Image as KonvaImage, Layer, Path, Rect, Stage, Text, Transformer } from "react-konva";
import { clamp, foldScale, imageShapeProps, limitPatch, MAX_ZOOM, MIN_ZOOM, round2, type CanvasDocument, type CanvasNode, type ClipShape, type NodePatch } from "./document";
import { exportStage, type ExportOptions } from "./exportImage";
import { handleRules, layerRules, type StageMode } from "./stageMode";

export interface CanvasStageHandle {
  zoomBy(factor: number): void;
  /** Back to the zoom that shows the whole artboard. */
  fit(): void;
  exportImage(options: ExportOptions): Promise<Blob>;
}

export interface CanvasStageProps {
  doc: CanvasDocument;
  /**
   * "designer" (the default) edits everything. "marketing" is for a design made from a published template: nothing can be
   * dragged, resized or rotated, and only the layers in `selectable` react to the pointer; a click anywhere else, on a
   * locked layer included, goes through to the artboard and clears the selection. The server enforces the same rule.
   * "readonly" shows a submitted design: nothing reacts to the pointer (no selection, no handles); zoom and pan still work.
   * What each mode allows is in stageMode.ts.
   */
  mode?: StageMode;
  /** The layer ids Marketing may select (the revision's manifest). Used only in "marketing" mode. */
  selectable?: ReadonlySet<string>;
  /** The layer ids Marketing added to its own design: selected, dragged and resized. Used only in "marketing" mode. */
  movable?: ReadonlySet<string>;
  selectedId: string | null;
  /** Decoded image per asset id. A layer whose image is not here yet is drawn as a grey placeholder. */
  images: ReadonlyMap<string, HTMLImageElement>;
  /** The real font family behind each name in the document (next/font generates them). */
  fonts?: Readonly<Record<string, string>>;
  /** Loads families the document draws, injected by the host: the engine never imports a web loader. */
  loadFonts?: (names: readonly string[]) => Promise<void>;
  onSelect(id: string | null): void;
  /** One finished drag or resize: position, rotation and size of a layer. */
  onChange(id: string, patch: NodePatch): void;
  onEditText?(id: string): void;
  onZoomChange?(scale: number): void;
  /** Styles the host element, which fills the space the editor may use. It shows data-panning while Space is held. */
  className?: string;
  ref?: React.Ref<CanvasStageHandle>;
}

interface View {
  scale: number;
  x: number;
  y: number;
}

const MARGIN = 48;
const MIN_BOX = 8;
const ALL_ANCHORS = ["top-left", "top-center", "top-right", "middle-right", "bottom-right", "bottom-center", "bottom-left", "middle-left"];
// Text grows by its width (side handles) or proportionally (corners); never by height alone.
const TEXT_ANCHORS = ["top-left", "top-right", "bottom-right", "bottom-left", "middle-right", "middle-left"];
const SELECTION = "#876114";

/**
 * What a clip keeps, in absolute artboard coordinates, as a Path2D (so no transform is left active in the context). A path clip is its
 * 0..1000 data stretched to the box; otherwise a rectangle with optional radius. Rotation turns it clockwise about the box centre.
 */
function clipPath2D(c: ClipShape): [Path2D, CanvasFillRule] {
  const turn = new DOMMatrix().translate(c.x + c.width / 2, c.y + c.height / 2).rotate(c.rotation ?? 0).translate(-(c.x + c.width / 2), -(c.y + c.height / 2));
  const shape = new Path2D();
  if (c.path) {
    shape.addPath(new Path2D(c.path), turn.translate(c.x, c.y).scale(c.width / 1000, c.height / 1000));
    return [shape, c.fillRule ?? "nonzero"];
  }
  const r = clamp(c.radius ?? 0, 0, Math.min(c.width, c.height) / 2);
  const [x0, y0, x1, y1] = [c.x, c.y, c.x + c.width, c.y + c.height];
  const base = new Path2D();
  base.moveTo(x0 + r, y0);
  base.arcTo(x1, y0, x1, y1, r);
  base.arcTo(x1, y1, x0, y1, r);
  base.arcTo(x0, y1, x0, y0, r);
  base.arcTo(x0, y0, x1, y0, r);
  base.closePath();
  shape.addPath(base, turn);
  return [shape, "nonzero"];
}

const isTextField = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export function CanvasStage({ doc, mode = "designer", selectable, movable, selectedId, images, fonts, loadFonts, onSelect, onChange, onEditText, onZoomChange, className, ref }: CanvasStageProps) {
  const host = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const shadowLayer = useRef<Konva.Layer>(null);
  const contentLayer = useRef<Konva.Layer>(null);
  const uiLayer = useRef<Konva.Layer>(null);
  const transformer = useRef<Konva.Transformer>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // null = "fit the artboard", which follows the host's size; set once the person zooms or pans.
  const [manual, setManual] = useState<View | null>(null);
  const [panning, setPanning] = useState(false);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) =>
      setSize({ width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height) }),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Konva paints with the fallback face when a stylesheet arrives late and does not redraw by itself.
  useEffect(() => {
    if (!loadFonts) return;
    const names = [...new Set(doc.nodes.flatMap((n) => (n.type === "text" ? [n.fontFamily] : [])))];
    if (names.length === 0) return;
    let live = true;
    void Promise.resolve()
      .then(() => loadFonts(names))
      .then(() => {
        if (!live) return;
        const stage = stageRef.current;
        if (!stage) return;
        // Konva caches line breaks; re-setting the family makes it measure again with the face that just arrived.
        stage.find("Text").forEach((node) => node.setAttr("fontFamily", (node as Konva.Text).fontFamily()));
        stage.batchDraw();
      })
      .catch(() => {}); // a missing face must not break the editor
    return () => {
      live = false;
    };
  }, [doc, loadFonts]);

  // Space + drag pans. Only while focus is on the canvas (or nowhere), so Space still presses a focused button.
  useEffect(() => {
    const onCanvas = (t: EventTarget | null) => t === document.body || (t instanceof Node && !!host.current?.contains(t));
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || isTextField(e.target) || !onCanvas(e.target)) return;
      e.preventDefault();
      setPanning(true);
    };
    const up = (e: KeyboardEvent) => e.code === "Space" && setPanning(false);
    const release = () => setPanning(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
    };
  }, []);

  const fitScale = clamp(Math.min((size.width - MARGIN * 2) / doc.width, (size.height - MARGIN * 2) / doc.height, 1), MIN_ZOOM, 1);
  const view: View = manual ?? {
    scale: fitScale,
    x: (size.width - doc.width * fitScale) / 2,
    y: (size.height - doc.height * fitScale) / 2,
  };

  const zoomAt = (factor: number, at: { x: number; y: number }) => {
    const scale = clamp(view.scale * factor, MIN_ZOOM, MAX_ZOOM);
    const k = scale / view.scale;
    setManual({ scale, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k });
  };
  const centre = () => ({ x: size.width / 2, y: size.height / 2 });

  useImperativeHandle(ref, () => ({
    zoomBy: (factor) => zoomAt(factor, centre()),
    fit: () => setManual(null),
    exportImage: (options) => {
      const stage = stageRef.current;
      if (!stage || !shadowLayer.current || !uiLayer.current) return Promise.reject(new Error("The editor is not ready."));
      return exportStage(stage, [shadowLayer.current, uiLayer.current], doc, images, options);
    },
  }));

  useEffect(() => onZoomChange?.(view.scale), [view.scale, onZoomChange]);

  // A read-only stage has no selection, whatever the host passes: nothing is outlined.
  const outline = mode !== "readonly";
  const selected = outline ? doc.nodes.find((n) => n.id === selectedId) : undefined;
  // Marketing: handles only on the person's own layer; a published field is edited in the side panel, never dragged.
  const { handles } = handleRules(mode, selected ? layerRules(mode, selectable, selected.id, movable).draggable : false);
  // The Transformer follows the selected Konva node. It is re-attached after every document change
  // because the node it holds may have been redrawn.
  useEffect(() => {
    const tr = transformer.current;
    if (!tr) return;
    const node = selected ? contentLayer.current?.findOne((n: Konva.Node) => n.id() === selected.id) : null;
    tr.nodes(node && node.isVisible() ? [node] : []);
    tr.getLayer()?.batchDraw();
  }, [selected, doc, images]);

  const onWheel = (e: KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault();
    const lines = e.evt.deltaMode === 1 ? 16 : 1; // Firefox reports a mouse wheel in lines
    const dx = e.evt.deltaX * lines;
    const dy = e.evt.deltaY * lines;
    if (e.evt.ctrlKey || e.evt.metaKey) zoomAt(Math.exp(-dy * 0.0025), stageRef.current?.getPointerPosition() ?? centre());
    else setManual({ ...view, x: view.x - dx, y: view.y - dy });
  };

  const focusCanvas = () => host.current?.focus({ preventScroll: true });
  const pressBackground = (e: KonvaEventObject<MouseEvent | TouchEvent>) => {
    focusCanvas();
    if (panning) return;
    const t = e.target;
    if (t === t.getStage() || t.name() === "artboard") onSelect(null);
  };
  const pick = (id: string) => (e: KonvaEventObject<MouseEvent | TouchEvent>) => {
    focusCanvas();
    if (panning) return; // let the press reach the stage, which pans
    e.cancelBubble = true;
    onSelect(id);
  };

  const shared = (n: CanvasNode) => ({
    id: n.id,
    name: "node",
    x: n.x,
    y: n.y,
    rotation: n.rotation,
    opacity: n.opacity,
    visible: n.visible,
    // Marketing: a locked layer does not listen, so a click passes through it to a field beneath, or to the artboard.
    // Read-only: no layer listens. (stageMode.ts)
    draggable: !panning && layerRules(mode, selectable, n.id, movable).draggable,
    listening: layerRules(mode, selectable, n.id, movable).listening,
    perfectDrawEnabled: false,
    onMouseDown: pick(n.id),
    onTouchStart: pick(n.id),
    onDragEnd: (e: KonvaEventObject<DragEvent>) => {
      e.cancelBubble = true;
      // A drag can end past the limits (far off the artboard at low zoom). The document keeps the clamped
      // value, and so must the Konva node: if the clamp leaves the document unchanged nothing re-renders,
      // and the node would stay where the mouse left it.
      const patch = limitPatch(n, { x: round2(e.target.x()), y: round2(e.target.y()) });
      e.target.position({ x: patch.x ?? n.x, y: patch.y ?? n.y });
      onChange(n.id, patch);
    },
    onTransformEnd: (e: KonvaEventObject<Event>) => {
      // Konva leaves the resize as a scale on the node. Fold it into the size and reset it, so the
      // document never stores a scaled node. Position and rotation are held to the limits and written back
      // for the reason above; the size is drawn from the document, whose width and height are what is stored.
      const node = e.target;
      const sx = node.scaleX();
      const sy = node.scaleY();
      node.scaleX(1);
      node.scaleY(1);
      const patch = limitPatch(n, { x: round2(node.x()), y: round2(node.y()), rotation: round2(node.rotation()), ...foldScale(n, sx, sy) });
      // A path's scale is derived (width / 1000), not 1: put it back in case a clamp leaves the document unchanged and nothing re-renders.
      if (n.type === "path") {
        node.scaleX((patch.width ?? n.width) / 1000);
        node.scaleY((patch.height ?? n.height) / 1000);
      }
      node.position({ x: patch.x ?? n.x, y: patch.y ?? n.y });
      node.rotation(patch.rotation ?? n.rotation);
      onChange(n.id, patch);
    },
    ...(n.shadow && {
      shadowColor: n.shadow.color,
      shadowBlur: n.shadow.blur,
      shadowOffsetX: n.shadow.offsetX,
      shadowOffsetY: n.shadow.offsetY,
      shadowOpacity: n.shadow.opacity,
    }),
  });

  const paint = (n: CanvasNode) => ({ fill: n.fill, stroke: n.stroke, strokeWidth: n.stroke ? (n.strokeWidth ?? 1) : 0 });

  function renderNode(n: CanvasNode) {
    switch (n.type) {
      case "rect":
        return <Rect key={n.id} {...shared(n)} {...paint(n)} width={n.width} height={n.height} cornerRadius={n.cornerRadius ?? 0} />;
      case "ellipse":
        // Konva draws an ellipse from its centre; the offset puts its top-left corner at (x, y) like every other layer.
        return (
          <Ellipse key={n.id} {...shared(n)} {...paint(n)} radiusX={n.width / 2} radiusY={n.height / 2} offsetX={-n.width / 2} offsetY={-n.height / 2} />
        );
      case "text":
        return (
          <Text
            key={n.id}
            {...shared(n)}
            {...paint(n)}
            text={n.text}
            width={n.width}
            fontFamily={fonts?.[n.fontFamily] ?? n.fontFamily}
            fontSize={n.fontSize}
            fontStyle={n.fontStyle}
            align={n.align}
            lineHeight={n.lineHeight}
            letterSpacing={n.letterSpacing}
            onDblClick={mode === "readonly" ? undefined : () => onEditText?.(n.id)}
            onDblTap={mode === "readonly" ? undefined : () => onEditText?.(n.id)}
          />
        );
      case "image": {
        const img = images.get(n.assetId);
        if (!img) return <Rect key={n.id} {...shared(n)} width={n.width} height={n.height} cornerRadius={n.cornerRadius ?? 0} fill="#D6D2C0" />;
        return (
          <KonvaImage
            key={n.id}
            {...shared(n)}
            {...imageShapeProps(n, img)}
          />
        );
      }
      case "path":
        // Data lives in a 0..1000 box and is stretched by a derived scale; the stroke is divided by it so it stays n.strokeWidth px.
        return (
          <Path
            key={n.id}
            {...shared(n)}
            {...paint(n)}
            data={n.path}
            fillRule={n.fillRule}
            scaleX={n.width / 1000}
            scaleY={n.height / 1000}
            strokeWidth={n.stroke ? ((n.strokeWidth ?? 1) * 1000) / n.width : 0}
          />
        );
      case "group":
        return null; // a group draws nothing itself; a clipped one is built by renderOwned
    }
  }

  // A layer is drawn inside its nearest clipped ancestor group (null: at the top). Children keep absolute coordinates and document order.
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const ownerOf = (n: CanvasNode): string | null => {
    const seen = new Set([n.id]);
    for (let p = n.parentId === null ? undefined : byId.get(n.parentId); p && !seen.has(p.id); p = p.parentId === null ? undefined : byId.get(p.parentId)) {
      if (p.type === "group" && p.clip) return p.id;
      seen.add(p.id);
    }
    return null;
  };
  const owners = new Map(doc.nodes.map((n) => [n.id, ownerOf(n)]));
  const renderOwned = (owner: string | null): React.ReactNode[] =>
    doc.nodes
      .filter((n) => owners.get(n.id) === owner)
      .map((n) => (n.type === "group" && n.clip ? <KonvaGroup key={n.id} clipFunc={() => clipPath2D(n.clip!)}>{renderOwned(n.id)}</KonvaGroup> : renderNode(n)));
  const docClip = doc.clip;

  const keepRatio = selected?.type === "text" || selected?.type === "image";

  return (
    <div ref={host} tabIndex={-1} data-panning={panning || undefined} className={className}>
      {size.width > 0 && size.height > 0 && (
        <Stage
          ref={stageRef}
          width={size.width}
          height={size.height}
          x={view.x}
          y={view.y}
          scaleX={view.scale}
          scaleY={view.scale}
          draggable={panning}
          onWheel={onWheel}
          onMouseDown={pressBackground}
          onTouchStart={pressBackground}
          onDragEnd={(e) => {
            if (e.target === e.target.getStage()) setManual({ ...view, x: e.target.x(), y: e.target.y() });
          }}
        >
          <Layer ref={shadowLayer} listening={false}>
            <Rect width={doc.width} height={doc.height} fill="#FFFFFF" shadowColor="#282202" shadowOpacity={0.18} shadowBlur={24} shadowOffsetY={6} />
          </Layer>
          <Layer ref={contentLayer}>
            <Rect name="artboard" width={doc.width} height={doc.height} fill={doc.background.color} />
            {docClip ? <KonvaGroup clipFunc={() => clipPath2D(docClip)}>{renderOwned(null)}</KonvaGroup> : renderOwned(null)}
          </Layer>
          <Layer ref={uiLayer}>
            <Transformer
              ref={transformer}
              flipEnabled={false}
              keepRatio={keepRatio}
              enabledAnchors={!handles ? [] : selected?.type === "text" ? TEXT_ANCHORS : ALL_ANCHORS}
              rotateEnabled={handles}
              resizeEnabled={handles}
              rotationSnaps={[0, 90, 180, 270]}
              rotationSnapTolerance={4}
              anchorSize={9}
              anchorCornerRadius={2}
              anchorStroke={SELECTION}
              anchorFill="#FFFFFF"
              borderStroke={SELECTION}
              boundBoxFunc={(prev, next) => (next.width < MIN_BOX || next.height < MIN_BOX ? prev : next)}
            />
          </Layer>
        </Stage>
      )}
    </div>
  );
}
