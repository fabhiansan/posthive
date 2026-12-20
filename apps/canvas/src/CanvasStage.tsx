import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type Konva from "konva";
import type { KonvaEventObject } from "konva/lib/Node";
import { Ellipse, Group as KonvaGroup, Image as KonvaImage, Layer, Path, Rect, Stage, Text, Transformer } from "react-konva";
import {
  clamp,
  foldScale,
  imageShapeProps,
  isContainer,
  konvaFill,
  konvaStroke,
  limitPatch,
  MAX_ZOOM,
  MIN_ZOOM,
  normalizePathData,
  paintPlan,
  round2,
  scalePath,
  type CanvasDocument,
  type CanvasNode,
  type ClipShape,
  type NodePatch,
} from "./document";
import { exportStage, type ExportOptions } from "./exportImage";
import { groupBounds, subtreeHasRotation, transformSubtree, type Bounds } from "./groups";
import { canTransformGroup, handleRules, layerRules, pickTarget, type StageMode } from "./stageMode";

// Dev-only E2E hook on window (see the effect in CanvasStage): never present in a production bundle.
declare global {
  interface Window {
    __liltCanvas?: { stage: Konva.Stage; transformer: Konva.Transformer } | undefined;
  }
}
// apps/canvas has no node types; this shadows the global only inside this module. Next's DefinePlugin still
// statically replaces process.env.NODE_ENV in the client bundle, so the guard below compiles away in production.
declare const process: { env: { NODE_ENV?: string } };

export interface CanvasStageHandle {
  zoomBy(factor: number): void;
  /** Back to the zoom that shows the whole artboard. */
  fit(): void;
  exportImage(options: ExportOptions): Promise<Blob>;
}

/** The Stage transform: the artboard origin at (x, y) and its scale, all in the host's CSS pixels. */
export interface CanvasStageView {
  scale: number;
  x: number;
  y: number;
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
  /**
   * One finished group gesture (drag, resize, rotate): the whole next document, already transformed by the engine
   * (groups.ts). The host commits it as ONE undo step and autosaves it. Omitted: group gestures are refused.
   */
  onDocumentChange?(next: CanvasDocument): void;
  onEditText?(id: string): void;
  onZoomChange?(scale: number): void;
  /** The full live view (fit, resize, zoom, pan): overlays map normalized artboard coordinates through it. */
  onViewChange?(view: CanvasStageView): void;
  /** Styles the host element, which fills the space the editor may use. It shows data-panning while Space is held. */
  className?: string;
  /** Space + drag pans (default). A decorative preview sets false so it never swallows the page's Space key. */
  panWithSpace?: boolean;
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
// A group whose content is turned scales uniformly, through its corners only (a side handle would shear it).
const CORNER_ANCHORS = ["top-left", "top-right", "bottom-right", "bottom-left"];
const SELECTION = "#876114";
// The draggable stand-in Konva node a selected group is moved and transformed through (in the UI layer, so exports hide it).
const GROUP_PROXY = "group-proxy";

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

export function CanvasStage({ doc, mode = "designer", selectable, movable, selectedId, images, fonts, loadFonts, onSelect, onChange, onDocumentChange, onEditText, onZoomChange, onViewChange, className, panWithSpace = true, ref }: CanvasStageProps) {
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
    if (!panWithSpace) return;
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
  }, [panWithSpace]);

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

  // Layout effect so a host overlay is placed before paint; `size` is a dependency because the fit view moves with it.
  useLayoutEffect(() => {
    if (size.width === 0 || size.height === 0) return;
    onViewChange?.({ scale: view.scale, x: view.x, y: view.y });
  }, [onViewChange, view.scale, view.x, view.y, size.width, size.height]);

  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const invisible = new Set(doc.nodes.filter((n) => !n.visible).map((n) => n.id));
  // A node under ANY invisible ancestor group is not drawn (the SVG preview already cascades); a broken or cyclic
  // parent chain fails closed (not drawn), like editableLayers does.
  const isHidden = (n: CanvasNode): boolean => {
    if (invisible.has(n.id)) return true;
    let at: CanvasNode = n;
    const seen = new Set([n.id]);
    for (let steps = 0; at.parentId !== null; steps++) {
      const p = byId.get(at.parentId);
      if (!p || steps >= byId.size || seen.has(p.id)) return true;
      if (invisible.has(p.id)) return true;
      seen.add(p.id);
      at = p;
    }
    return false;
  };
  // Designer picking: a click on a leaf selects its OUTERMOST group ancestor (groups nest), so the group is moved as one.
  const outermostGroup = (id: string): string => {
    let at = byId.get(id);
    let outer = id;
    const seen = new Set([id]);
    while (at && at.parentId !== null && !seen.has(at.parentId)) {
      const p = byId.get(at.parentId);
      if (!p) break;
      seen.add(p.id);
      if (p.type === "group") outer = p.id;
      at = p;
    }
    return outer;
  };

  // A read-only stage has no selection, whatever the host passes: nothing is outlined.
  const outline = mode !== "readonly";
  const selected = outline ? doc.nodes.find((n) => n.id === selectedId) : undefined;
  // Marketing: handles only on the person's own layer; a published field is edited in the side panel, never dragged.
  const { handles } = handleRules(mode, selected ? layerRules(mode, selectable, selected.id, movable).draggable : false);

  // Group interaction (designer only, stageMode.ts): a selected group is dragged and transformed through a proxy on the
  // UI layer, so the absolute coordinates of its descendants are never touched until the gesture commits and the engine
  // (groups.ts) bakes the transform into them.
  const groupSel = selected?.type === "group" && canTransformGroup(mode) ? selected : undefined;
  const groupBox = groupSel ? groupBounds(doc, groupSel.id) : null;
  const groupTurned = groupSel ? subtreeHasRotation(doc, groupSel.id) : false;
  const groupHidden = groupSel ? isHidden(groupSel) : false;

  // The Transformer follows the selected Konva node (the group proxy for a selected group). It is re-attached after
  // every document change because the node it holds may have been redrawn.
  useEffect(() => {
    const tr = transformer.current;
    if (!tr) return;
    const node = groupSel
      ? (uiLayer.current?.findOne((n: Konva.Node) => n.id() === GROUP_PROXY) ?? null)
      : selected
        ? (contentLayer.current?.findOne((n: Konva.Node) => n.id() === selected.id) ?? null)
        : null;
    tr.nodes(node && node.isVisible() ? [node] : []);
    tr.getLayer()?.batchDraw();
  }, [selected, groupSel, doc, images]);

  // Dev-only E2E hook: browser tests derive handle and proxy positions from the rendered Transformer and Stage instead of
  // guessing screen coordinates. Inlined out of production bundles; dropped when the stage unmounts. `size` is a dep so the
  // hook is refreshed the moment the Stage mounts (it renders only once the host has a size).
  useEffect(() => {
    if (process.env.NODE_ENV === "production" || typeof window === "undefined") return;
    const current = stageRef.current;
    const tr = transformer.current;
    const area = (stage: Konva.Stage | null | undefined) => {
      const rect = stage?.container?.()?.parentElement?.getBoundingClientRect?.();
      return (rect?.width ?? 0) * (rect?.height ?? 0);
    };
    const hook = window.__liltCanvas;
    if (current && tr && (!hook?.stage || area(current) >= area(hook.stage))) window.__liltCanvas = { stage: current, transformer: tr };
    else if (!current || !tr) {
      if (hook?.stage === current) delete window.__liltCanvas;
    }
    return () => {
      if (window.__liltCanvas?.stage === current) delete window.__liltCanvas;
    };
  }, [selected, groupSel, doc, images, size]);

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
    onSelect(pickTarget(mode, id, selectedId, outermostGroup));
  };

  // What every layer (a shape, or the group of a multi-paint layer) answers to: its id, place, pointer rules and move/resize.
  const shared = (n: CanvasNode) => {
    const rules = layerRules(mode, selectable, n.id, movable);
    // Designer: a layer inside a group is not dragged alone — a click selects the group and the proxy moves it as one.
    // The already-selected leaf is the exception: it is dragged by itself (picked from the Layers panel or double-clicked).
    const nested = mode === "designer" && outermostGroup(n.id) !== n.id;
    return {
      id: n.id,
      name: "node",
      x: n.x,
      y: n.y,
      rotation: n.rotation,
      opacity: n.opacity,
      visible: n.visible,
      // Marketing: a locked layer does not listen, so a click passes through it to a field beneath, or to the artboard.
      // Read-only: no layer listens. (stageMode.ts)
      draggable: !panning && rules.draggable && (!nested || n.id === selectedId),
      listening: rules.listening,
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
        // Konva leaves the resize as a scale on the node (the shape, or the group of a multi-paint layer). Fold it into the size
        // and reset it, so the document never stores a scaled node. Position and rotation are held to the limits and written back
        // for the reason above; the size is drawn from the document, whose width and height are what is stored.
        const node = e.target;
        const sx = node.scaleX();
        const sy = node.scaleY();
        node.scaleX(1);
        node.scaleY(1);
        const patch = limitPatch(n, { x: round2(node.x()), y: round2(node.y()), rotation: round2(node.rotation()), ...foldScale(n, sx, sy) });
        node.position({ x: patch.x ?? n.x, y: patch.y ?? n.y });
        node.rotation(patch.rotation ?? n.rotation);
        onChange(n.id, patch);
      },
    };
  };

  const shadowOf = (n: CanvasNode): Konva.ShapeConfig =>
    n.shadow
      ? { shadowColor: n.shadow.color, shadowBlur: n.shadow.blur, shadowOffsetX: n.shadow.offsetX, shadowOffsetY: n.shadow.offsetY, shadowOpacity: n.shadow.opacity }
      : {};

  const editText = (n: CanvasNode) => (mode === "readonly" ? {} : { onDblClick: () => onEditText?.(n.id), onDblTap: () => onEditText?.(n.id) });
  // Designer only: a double-click on a non-text leaf selects the leaf itself, so a child inside a selected group is reachable.
  const dblSelect = (n: CanvasNode) =>
    mode === "designer" && n.type !== "text" ? { onDblClick: () => onSelect(n.id), onDblTap: () => onSelect(n.id) } : {};

  // The geometry of a rect, ellipse, text or path, drawn with whatever paint props it is given. One call per shape: a layer with
  // several paints draws the same geometry once per paint.
  const geometry = (n: CanvasNode, key: string, props: Konva.ShapeConfig) => {
    switch (n.type) {
      case "rect":
        return <Rect key={key} {...props} width={n.width} height={n.height} cornerRadius={n.cornerRadius ?? 0} />;
      case "ellipse":
        // Konva draws an ellipse from its centre; the offset puts its top-left corner at (x, y) like every other layer.
        return <Ellipse key={key} {...props} radiusX={n.width / 2} radiusY={n.height / 2} offsetX={-n.width / 2} offsetY={-n.height / 2} />;
      case "text":
        return (
          <Text
            key={key}
            {...props}
            text={n.text}
            width={n.width}
            fontFamily={fonts?.[n.fontFamily] ?? n.fontFamily}
            fontSize={n.fontSize}
            fontStyle={n.fontStyle}
            align={n.align}
            lineHeight={n.lineHeight}
            letterSpacing={n.letterSpacing}
          />
        );
      case "path":
        // Drawn in pixels (the 0..1000 data scaled to the box), so a stroke is n.strokeWidth px and a gradient is in pixels too.
        return <Path key={key} {...props} data={scalePath(normalizePathData(n.path), n.width / 1000, n.height / 1000)} fillRule={n.fillRule} />;
      default:
        return null;
    }
  };

  function renderNode(n: CanvasNode) {
    if (n.type === "group") return null; // a group draws nothing itself; a clipped or blended one is a container (renderOwned)
    if (isHidden(n)) return null; // a node under any invisible ancestor group is not drawn
    if (n.type === "image") {
      const img = images.get(n.assetId);
      const props = { ...shared(n), ...shadowOf(n), perfectDrawEnabled: false, globalCompositeOperation: n.blendMode };
      if (!img) return <Rect key={n.id} {...props} width={n.width} height={n.height} cornerRadius={n.cornerRadius ?? 0} fill="#D6D2C0" />;
      return <KonvaImage key={n.id} {...props} {...imageShapeProps(n, img)} />;
    }

    const { fills, strokes, grouped, isolated } = paintPlan(n);
    // The paint box: an ellipse's local space has its centre at the origin, everything else its top-left corner.
    const box = { width: n.width, height: n.height, ...(n.type === "ellipse" && { offsetX: n.width / 2, offsetY: n.height / 2 }) };
    const blend = n.blendMode;

    // One fill and one stroke (or fewer): one shape. A paint's opacity is in its colour, so the shape's opacity stays the node's.
    // Konva paints text black when it has no fill, so a text meant to have none (explicit `fills: []`, or a stroke-only layer of a group)
    // gets a clear fill: it draws nothing but keeps the text's hit area. A stroke-only shape is filled clear too, so a paint that
    // used to be a fill cannot leave its colour behind on a reused Konva node.
    const noFill: Konva.ShapeConfig = { fill: "rgba(0,0,0,0)" };
    if (!grouped) {
      const props = { ...shared(n), ...shadowOf(n), perfectDrawEnabled: false, globalCompositeOperation: blend, ...konvaFill(fills[0], box), ...konvaStroke(strokes[0], box), ...(n.type === "text" && fills.length === 0 ? noFill : {}) };
      return geometry(n, n.id, { ...props, ...(n.type === "text" && editText(n)), ...dblSelect(n) });
    }

    // Several paints: one group that carries the layer's identity (id, position, pointer rules, selection), and one shape per paint,
    // fills then strokes, bottom first. Only the bottom shape listens (a click or drag on it bubbles to the group) and casts the shadow.
    // The group is composited as one image only when the node blends or is see-through; otherwise its paints just stack.
    const layers: Konva.ShapeConfig[] = [...fills.map((f) => ({ ...konvaFill(f, box), strokeWidth: 0 })), ...strokes.map((s) => ({ ...noFill, ...konvaStroke(s, box) }))];
    return (
      <KonvaGroup key={n.id} {...shared(n)} isolated={isolated} globalCompositeOperation={blend} {...(n.type === "text" && editText(n))} {...dblSelect(n)}>
        {layers.map((l, i) => geometry(n, `${n.id}:${i}`, { ...l, listening: i === 0, perfectDrawEnabled: false, ...(i === 0 ? shadowOf(n) : { shadowEnabled: false }) }))}
      </KonvaGroup>
    );
  }

  // A layer is drawn inside its nearest clipped ancestor group (null: at the top). Children keep absolute coordinates and document order.
  const ownerOf = (n: CanvasNode): string | null => {
    const seen = new Set([n.id]);
    for (let p = n.parentId === null ? undefined : byId.get(n.parentId); p && !seen.has(p.id); p = p.parentId === null ? undefined : byId.get(p.parentId)) {
      if (isContainer(p)) return p.id;
      seen.add(p.id);
    }
    return null;
  };
  const owners = new Map(doc.nodes.map((n) => [n.id, ownerOf(n)]));
  // A clipping or blending group is a container with no id (so selection never finds it). Its own opacity is not applied again:
  // the children carry the inherited one. A blending one is isolated, so its children blend inside it and it blends once; the clip
  // is applied before the blend.
  const renderOwned = (owner: string | null): React.ReactNode[] =>
    doc.nodes
      .filter((n) => owners.get(n.id) === owner)
      .map((n) =>
        n.type === "group" && isContainer(n) ? (
          isHidden(n) ? null : (
            <KonvaGroup key={n.id} clipFunc={n.clip ? () => clipPath2D(n.clip!) : undefined} isolated={n.blendMode !== undefined} globalCompositeOperation={n.blendMode}>
              {renderOwned(n.id)}
            </KonvaGroup>
          )
        ) : (
          renderNode(n)
        ),
      );
  const docClip = doc.clip;

  const keepRatio = selected?.type === "text" || selected?.type === "image" || groupTurned;

  // A group gesture ends on the proxy: the engine transforms the whole subtree once (groups.ts) and the host commits it
  // as ONE undo step. The proxy is centre-anchored (offset = half the box), so its position IS the bounds centre and it
  // pivots about the centre. The group's own stored box is part of the subtree, so it is never translated twice.
  const centreOf = (b: Bounds) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
  const resetProxy = (node: Konva.Node, at: { x: number; y: number }) => {
    node.scaleX(1);
    node.scaleY(1);
    node.rotation(0);
    node.position(at);
  };
  const onGroupDragEnd = (e: KonvaEventObject<DragEvent>) => {
    e.cancelBubble = true;
    if (!groupSel || !groupBox) return;
    const at = centreOf(groupBox); // the document did not move during the drag, so this is still the old centre
    const to = e.target.position();
    const next = transformSubtree(doc, groupSel.id, { pivot: at, translateX: to.x - at.x, translateY: to.y - at.y });
    // Refused whole (GROUP_LIMIT or worse): put the proxy back and commit nothing. Reset before the re-render either way,
    // so the proxy is never left holding the gesture.
    resetProxy(e.target, at);
    if (!("error" in next)) onDocumentChange?.(next);
  };
  const onGroupTransformEnd = (e: KonvaEventObject<Event>) => {
    e.cancelBubble = true;
    const node = e.target;
    if (!groupSel || !groupBox) return;
    const at = centreOf(groupBox);
    let sx = node.scaleX();
    let sy = node.scaleY();
    // keepRatio can leave a ~1e-12 float drift between sx and sy; the engine's GROUP_SHEAR gate is exact, so turned
    // content passes the average for both when the two agree to under 1e-6.
    if (groupTurned && Math.abs(sx - sy) < 1e-6) sx = sy = (sx + sy) / 2;
    const rot = node.rotation();
    const to = node.position();
    // Reset BEFORE applying: the next render draws the proxy from the document and must not double-apply the gesture.
    resetProxy(node, at);
    const next = transformSubtree(doc, groupSel.id, { pivot: at, translateX: to.x - at.x, translateY: to.y - at.y, rotate: rot, scaleX: sx, scaleY: sy });
    if (!("error" in next)) onDocumentChange?.(next);
  };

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
            {/* The selected group's draggable stand-in: derived bounds, centre-anchored, invisible fill. Only here while a
              group is selected, so it is out of hit-testing the rest of the time and never reaches the PNG export. */}
            {groupSel && groupBox && !groupHidden && (
              <Rect
                id={GROUP_PROXY}
                name={GROUP_PROXY}
                x={groupBox.x + groupBox.width / 2}
                y={groupBox.y + groupBox.height / 2}
                offsetX={groupBox.width / 2}
                offsetY={groupBox.height / 2}
                width={groupBox.width}
                height={groupBox.height}
                draggable={!panning}
                fill="rgba(0,0,0,0)"
                stroke={SELECTION}
                dash={[5, 4]}
                strokeWidth={1}
                onMouseDown={focusCanvas}
                onTouchStart={focusCanvas}
                onDragEnd={onGroupDragEnd}
                onTransformEnd={onGroupTransformEnd}
              />
            )}
            <Transformer
              ref={transformer}
              flipEnabled={false}
              keepRatio={keepRatio}
              enabledAnchors={!handles ? [] : groupSel ? (groupTurned ? CORNER_ANCHORS : ALL_ANCHORS) : selected?.type === "text" ? TEXT_ANCHORS : ALL_ANCHORS}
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
