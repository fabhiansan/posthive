/**
 * What each way of showing a design lets the pointer do. Pure, so it is tested without a canvas (the stage itself needs a
 * browser), and CanvasStage reads every rule from here.
 *
 *  - "designer": everything (a layer is dragged, resized, rotated, selected).
 *  - "marketing": a design made from a published template. Only the layers in `selectable` (the revision's manifest) react
 *    to the pointer, so a click on a locked layer goes through to the artboard; they are edited in the side panel, never
 *    dragged. The layers in `movable` are the person's own (added to this design): those are selected, dragged and resized
 *    like a designer's, and they are not part of the published revision.
 *  - "readonly": a submission being looked at (by the designer who reviews it, or the person who made it). Nothing reacts to
 *    the pointer at all: no selection, no handles, no editing. Zoom and pan still work, because they only move the view.
 */
export type StageMode = "designer" | "marketing" | "readonly";

export interface LayerRules {
  /** The layer can be dragged. */
  draggable: boolean;
  /** The layer receives the pointer (so it can be selected); when false a click passes through to what is beneath it. */
  listening: boolean;
}

export const layerRules = (mode: StageMode, selectable: ReadonlySet<string> | undefined, id: string, movable?: ReadonlySet<string>): LayerRules => {
  // Only a marketing design's own layers may be moved: a published layer keeps the design team's geometry.
  const moves = mode === "designer" || (mode === "marketing" && (movable?.has(id) ?? false));
  return { draggable: moves, listening: moves || (mode === "marketing" && (selectable?.has(id) ?? false)) };
};

/** Only the designer may drag, resize or rotate a group: Marketing's drag would move locked published layers, and a read-only stage moves nothing. */
export const canTransformGroup = (mode: StageMode): boolean => mode === "designer";

/** What a canvas press on layer `id` selects: the designer reaches the leaf's OUTERMOST group ancestor (groups nest) —
 * unless that leaf is already the selection, so its own drag is not cancelled by the re-render. Other modes pick the leaf. */
export const pickTarget = (mode: StageMode, id: string, selectedId: string | null, outermost: (id: string) => string): string =>
  mode === "designer" && selectedId !== id ? outermost(id) : id;

export interface HandleRules {
  /** The Transformer shows resize and rotate handles. */
  handles: boolean;
  /** The Transformer is attached to a selected layer at all (its outline). */
  outline: boolean;
}

/** What the Transformer may do with the selected layer: `movable` is that layer's own draggable rule (a person's own layer). */
export const handleRules = (mode: StageMode, movable = false): HandleRules => ({ handles: mode === "designer" || (mode === "marketing" && movable), outline: mode !== "readonly" });
