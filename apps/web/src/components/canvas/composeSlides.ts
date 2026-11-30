import type { CanvasDocument } from "posthive-canvas";
import type { InstanceDetail, InstanceOverrides } from "@/lib/canvas";
import type { CanvasEngine } from "./useCanvasBootstrap";

type ApplyOverrides = CanvasEngine["applyOverrides"];
type SlideBase = { id: string; document: CanvasDocument; manifest: InstanceDetail["manifest"] };
type Instance = Pick<InstanceDetail, "document" | "manifest" | "slides">;

/**
 * The base each slide is composed from. A cloned carousel has one base per published slide; a single image or an
 * instance from before the deck existed has one shared base, repeated for every slide.
 */
export function slideBases(instance: Instance, deck: InstanceOverrides): SlideBase[] {
  const bases = instance.slides?.length ? instance.slides : [{ id: "base", document: instance.document, manifest: instance.manifest }];
  const baseIds = deck.baseSlideIds ?? deck.fields.map((_, i) => bases[Math.min(i, bases.length - 1)].id);
  return deck.fields.map((_, i) => bases.find((s) => s.id === baseIds[i]) ?? bases[Math.min(i, bases.length - 1)]);
}

/**
 * Every slide as it is drawn: the base document with the person's changes applied, and then the layers the person added
 * to that slide. The editor, the thumbnails, the export and the background submission all read slides through this, so
 * they can never disagree about the design.
 */
export function composeSlides(instance: Instance, deck: InstanceOverrides, applyOverrides: ApplyOverrides): CanvasDocument[] {
  return slideBases(instance, deck).map((base, i) => {
    const composed = applyOverrides(base.document, base.manifest, deck.fields[i] ?? []);
    const added = deck.added?.[i] ?? [];
    return added.length === 0 ? composed : { ...composed, nodes: [...composed.nodes, ...added] };
  });
}
