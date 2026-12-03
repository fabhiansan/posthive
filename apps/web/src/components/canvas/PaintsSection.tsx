"use client";

import { useState, type CSSProperties } from "react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";
import type { CanvasDocument, CanvasNode, Limits, NodePatch, Paint, StrokePaint } from "posthive-canvas";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { NumberField } from "./InspectorFields";
import { PaintFields, paintCss, paintSummary } from "./PaintFields";

type Kind = "fill" | "stroke";
/** One paint of the list in DOCUMENT order (index 0 = the bottom paint). A fill has no width. */
type Item = { paint: Paint; width: number; align?: "center" };

const NEW_FILL: Paint = { type: "solid", color: "#000000" };
const NEW_STROKE: Item = { paint: { type: "solid", color: "#282202" }, width: 4 };

/** What a layer holds as a list. The legacy single `fill` / `stroke` reads as a list of one; the arrays take over when present (`[]` is "nothing"). */
function itemsOf(n: CanvasNode, kind: Kind): { items: Item[]; legacy: boolean } {
  if (kind === "fill") {
    const legacy = n.fills === undefined && n.fill !== undefined;
    return { legacy, items: (n.fills ?? (n.fill !== undefined ? [{ type: "solid", color: n.fill } as Paint] : [])).map((paint) => ({ paint, width: 0 })) };
  }
  const legacy = n.strokes === undefined && n.stroke !== undefined;
  const strokes: StrokePaint[] = n.strokes ?? (n.stroke !== undefined ? [{ paint: { type: "solid", color: n.stroke }, width: n.strokeWidth ?? 1 }] : []);
  return { legacy, items: strokes.map((s) => ({ paint: s.paint, width: s.width, align: s.align })) };
}

/** Paints and gradient stops the whole design holds, for its budget (a legacy single colour is one paint). */
function budgetUsed(doc: CanvasDocument): { paints: number; stops: number } {
  let paints = 0;
  let stops = 0;
  for (const n of doc.nodes) {
    paints += (n.fills !== undefined ? n.fills.length : n.fill !== undefined ? 1 : 0) + (n.strokes !== undefined ? n.strokes.length : n.stroke !== undefined ? 1 : 0);
    const all = [...(n.fills ?? []), ...(n.strokes ?? []).map((s) => s.paint)];
    for (const p of all) if (p.type !== "solid") stops += p.stops.length;
  }
  return { paints, stops };
}

interface PaintsSectionProps {
  kind: Kind;
  node: CanvasNode;
  doc: CanvasDocument;
  limits: Limits;
  onPatch(patch: NodePatch, key: string): void;
  onSeal(): void;
}

/**
 * The fills or strokes of one layer. The list shows the TOP paint first (like the layers panel); the document keeps them bottom
 * first, so display row `i` is document index `count - 1 - i`. Test ids use the display row. One row is open at a time.
 */
export function PaintsSection({ kind, node, doc, limits, onPatch, onSeal }: PaintsSectionProps) {
  const { items, legacy } = itemsOf(node, kind);
  const [open, setOpen] = useState<number | null>(0);
  const max = kind === "fill" ? limits.paints : limits.strokes;
  const word = kind === "fill" ? "fill" : "stroke";
  const used = budgetUsed(doc);
  const canAdd = items.length < max && used.paints < limits.totalPaints;
  const stopsRoom = limits.totalGradientStops - used.stops;
  const pointRange = { min: limits.gradientPoint.min * 100, max: limits.gradientPoint.max * 100 };
  const last = items.length - 1;

  // One patch with the whole list: the first edit of a legacy layer sets the array and clears `fill` / `stroke` in the same step.
  const write = (next: Item[], key: string) => {
    const patch: NodePatch =
      kind === "fill"
        ? { fills: next.map((i) => i.paint) }
        : { strokes: next.map((i) => ({ paint: i.paint, width: i.width, ...(i.align && { align: i.align }) })) };
    onPatch(patch, `${node.id}:${kind}:${key}`);
  };
  const discrete = (next: Item[], key: string) => {
    write(next, key);
    onSeal();
  };
  const change = (docIndex: number, part: Partial<Item>, field: string) => write(items.map((it, j) => (j === docIndex ? { ...it, ...part } : it)), `${docIndex}:${field}`);

  const swap = (docIndex: number, other: number) => {
    const next = items.slice();
    [next[docIndex], next[other]] = [next[other], next[docIndex]];
    discrete(next, "order");
  };

  return (
    <section data-testid={`inspector-${word}s`} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="section-label">{kind === "fill" ? "Fill" : "Stroke"}</h3>
        <div className="flex items-center gap-2">
          <span data-testid={`inspector-${word}s-count`} className="type-body-r-xs text-muted" aria-label={`${items.length} of ${max} ${word}s`}>
            {items.length}/{max}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid={`inspector-${word}s-add`}
            aria-label={`Add ${word}`}
            disabled={!canAdd}
            onClick={() => {
              discrete([...items, kind === "fill" ? { paint: NEW_FILL, width: 0 } : NEW_STROKE], "add");
              setOpen(0); // the new paint goes on top, which is row 0
            }}
          >
            <PlusIcon />
          </Button>
        </div>
      </div>

      {node.visible === false && <p className="type-body-r-xs text-muted">This layer is hidden, so its {word}s are kept but not drawn.</p>}
      {legacy && (
        <p data-testid={kind === "fill" ? "inspector-legacy-note" : "inspector-stroke-legacy-note"} className="type-body-r-xs text-muted">
          This layer has one plain {word}. It stays a single {word} until you add a gradient or another {word}.
        </p>
      )}
      {items.length === 0 && (
        <p data-testid={`inspector-${word}s-empty`} className="type-body-r-xs text-muted">
          No {word}. Add one with the + button.
        </p>
      )}

      <ul className="flex flex-col gap-2">
        {items
          .map((item, docIndex) => ({ item, docIndex }))
          .reverse()
          .map(({ item, docIndex }, i) => {
            const test = `inspector-${word}-${i}`;
            const label = `${kind === "fill" ? "Fill" : "Stroke"} ${i + 1}`;
            const isOpen = open === i;
            return (
              <li key={docIndex} data-testid={test} className="rounded-xl border border-border bg-surface">
                <div className="flex items-center gap-1 p-1">
                  <button
                    type="button"
                    data-testid={`${test}-toggle`}
                    aria-expanded={isOpen}
                    aria-label={`${label}: ${paintSummary(item.paint)}`}
                    onClick={() => setOpen(isOpen ? null : i)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg p-1 text-left outline-none hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    <span
                      data-testid={`${test}-swatch`}
                      className="size-5 shrink-0 rounded border border-border [background:var(--g)]"
                      style={{ "--g": paintCss(item.paint) } as CSSProperties}
                    />
                    <span data-testid={`${test}-summary`} className="min-w-0 truncate type-body-r-s text-fg">
                      {paintSummary(item.paint)}
                      {kind === "stroke" && ` · ${item.width}px`}
                    </span>
                  </button>
                  <Button variant="ghost" size="icon-sm" data-testid={`${test}-up`} aria-label={`Move ${label} up`} disabled={i === 0} onClick={() => { swap(docIndex, docIndex + 1); if (open === i) setOpen(i - 1); else if (open === i - 1) setOpen(i); }}>
                    <ArrowUpIcon />
                  </Button>
                  <Button variant="ghost" size="icon-sm" data-testid={`${test}-down`} aria-label={`Move ${label} down`} disabled={i === last} onClick={() => { swap(docIndex, docIndex - 1); if (open === i) setOpen(i + 1); else if (open === i + 1) setOpen(i); }}>
                    <ArrowDownIcon />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    data-testid={`${test}-remove`}
                    aria-label={`Remove ${label}`}
                    onClick={() => {
                      discrete(items.filter((_, j) => j !== docIndex), "remove");
                      setOpen(open === null || open === i ? null : open > i ? open - 1 : open);
                    }}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
                {isOpen && (
                  <div className="flex flex-col gap-2 border-t border-border p-2">
                    {kind === "stroke" && (
                      <div className="grid grid-cols-2 gap-2">
                        <NumberField testId={`${test}-width`} label="Width" ariaLabel={`${label} width`} value={item.width} min={limits.strokeWidth.min} max={limits.strokeWidth.max} onChange={(width) => change(docIndex, { width }, "width")} onSeal={onSeal} />
                        <div className="flex flex-col gap-1">
                          <Label>Align</Label>
                          <NativeSelect size="sm" data-testid={`${test}-align`} aria-label={`${label} align`} value="center" disabled onChange={() => {}}>
                            <NativeSelectOption value="center">Center</NativeSelectOption>
                            <NativeSelectOption value="inside">Inside (not supported)</NativeSelectOption>
                            <NativeSelectOption value="outside">Outside (not supported)</NativeSelectOption>
                          </NativeSelect>
                        </div>
                        <p className="col-span-2 type-body-r-xs text-muted">Only a centred stroke is drawn. Inside and outside strokes from Figma are imported as centred.</p>
                      </div>
                    )}
                    <PaintFields
                      paint={item.paint}
                      box={{ width: node.width, height: node.height }}
                      test={test}
                      label={label}
                      stopsRoom={stopsRoom}
                      pointRange={pointRange}
                      onChange={(paint, field) => change(docIndex, { paint }, field)}
                      onSeal={onSeal}
                    />
                  </div>
                )}
              </li>
            );
          })}
      </ul>
      {items.length >= max && <p className="type-body-r-xs text-muted">A layer can have up to {max} {word}s.</p>}
      {items.length < max && used.paints >= limits.totalPaints && <p className="type-body-r-xs text-muted">This design has reached its paint limit.</p>}
    </section>
  );
}
