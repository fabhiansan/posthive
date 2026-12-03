"use client";

import { useState, type CSSProperties } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import type { GradientStop, Paint } from "posthive-canvas";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ColorField, NumberField } from "./InspectorFields";

// ── Pure paint rules (no React): what the editor below shows and writes ─────────────────────────────────────────────
// The document stores a linear gradient as two points normalized to the layer's box (x by width, y by height). The Inspector's
// "angle" is the standard form of those points: a line through the box centre, 0° pointing right, turning clockwise, long enough
// to span the whole box. Anything else (an imported handle that stops short or sits off-centre) is "custom" and kept until the
// angle or "Reset to box" replaces it.

export const GRADIENT_STOPS_MIN = 2;
export const GRADIENT_STOPS_MAX = 16;
const RADIUS_PERCENT = { min: 1, max: 200 } as const;
const ANGLE_EPSILON = 1e-3;

export type PaintType = Paint["type"];
export const PAINT_TYPE_LABEL: Readonly<Record<PaintType, string>> = { solid: "Solid", "linear-gradient": "Linear gradient", "radial-gradient": "Radial gradient" };

const round = (n: number, digits = 6) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};
const rgb = (color: string): [number, number, number] => [parseInt(color.slice(1, 3), 16), parseInt(color.slice(3, 5), 16), parseInt(color.slice(5, 7), 16)];
export const rgba = (color: string, opacity: number): string => {
  const [r, g, b] = rgb(color);
  return `rgba(${r},${g},${b},${round(Math.min(1, Math.max(0, opacity)), 4)})`;
};
const hex = (parts: number[]): string => `#${parts.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase()}`;

/** Stops by position, stable for equal positions (the order the engine stores them in). */
export const sortStops = <T extends { position: number }>(stops: readonly T[]): T[] => [...stops].sort((a, b) => a.position - b.position);

const stopsCss = (stops: readonly GradientStop[], opacity: number) => sortStops(stops).map((s) => `${rgba(s.color, s.opacity * opacity)} ${round(s.position * 100, 2)}%`).join(", ");

/** The CSS `background` of a swatch or preview bar for a paint. A gradient is previewed along a horizontal bar. */
export function paintCss(paint: Paint, bar = false): string {
  const o = paint.opacity ?? 1;
  if (paint.type === "solid") return rgba(paint.color, o);
  const list = stopsCss(paint.stops, bar ? 1 : o);
  return paint.type === "linear-gradient" || bar ? `linear-gradient(90deg, ${list})` : `radial-gradient(circle, ${list})`;
}

/** One line for a row: "Solid #FF0000", "Linear gradient, 3 stops", with the paint's own opacity when it is not full. */
export function paintSummary(paint: Paint): string {
  const o = paint.opacity ?? 1;
  const base = paint.type === "solid" ? `Solid ${paint.color}` : `${PAINT_TYPE_LABEL[paint.type]}, ${paint.stops.length} stops`;
  return o < 1 ? `${base} · ${Math.round(o * 100)}%` : base;
}

/** The standard line of a linear gradient: through the box centre at `angle`° (clockwise from right), spanning the whole box. */
export function standardLinear(angle: number, width: number, height: number): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const rad = (angle * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
  const at = (sign: number) => ({ x: round((width / 2 + sign * dx * half) / width), y: round((height / 2 + sign * dy * half) / height) });
  return { start: at(-1), end: at(1) };
}

/** The direction of a linear gradient in the box's own pixels, 0 ≤ angle < 360. */
export function linearAngle(paint: Extract<Paint, { type: "linear-gradient" }>, width: number, height: number): number {
  const deg = (Math.atan2((paint.end.y - paint.start.y) * height, (paint.end.x - paint.start.x) * width) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/** The handles are exactly what the angle alone would make. False means imported (or hand-edited) handles the angle would overwrite. */
export function isStandardLinear(paint: Extract<Paint, { type: "linear-gradient" }>, width: number, height: number): boolean {
  const std = standardLinear(linearAngle(paint, width, height), width, height);
  return [paint.start.x - std.start.x, paint.start.y - std.start.y, paint.end.x - std.end.x, paint.end.y - std.end.y].every((d) => Math.abs(d) < ANGLE_EPSILON);
}

/** The same paint as another type. Solid → gradient seeds two stops (the colour, fading to clear); gradient → solid keeps the first stop's colour and drops the stops; linear ↔ radial keeps them. */
export function switchPaintType(paint: Paint, type: PaintType): Paint {
  if (paint.type === type) return paint;
  const opacity = paint.opacity === undefined ? {} : { opacity: paint.opacity };
  if (type === "solid") return { type, color: paint.type === "solid" ? paint.color : (sortStops(paint.stops)[0]?.color ?? "#000000"), ...opacity };
  const stops = paint.type === "solid" ? [{ position: 0, color: paint.color, opacity: 1 }, { position: 1, color: paint.color, opacity: 0 }] : paint.stops;
  return type === "linear-gradient"
    ? { type, stops, start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 }, ...opacity }
    : { type, stops, center: { x: 0.5, y: 0.5 }, radius: 0.5, ...opacity };
}

/** A new stop in the middle of the widest gap between neighbours, coloured halfway between them. `stops` must be sorted. */
export function stopInWidestGap(stops: readonly GradientStop[]): { index: number; stop: GradientStop } {
  let at = 0;
  for (let i = 1; i < stops.length - 1; i++) if (stops[i + 1].position - stops[i].position > stops[at + 1].position - stops[at].position) at = i;
  const a = stops[at];
  const b = stops[at + 1];
  const mix = (x: number, y: number) => (x + y) / 2;
  const [ar, ag, ab] = rgb(a.color);
  const [br, bg, bb] = rgb(b.color);
  return { index: at + 1, stop: { position: round(mix(a.position, b.position)), color: hex([mix(ar, br), mix(ag, bg), mix(ab, bb)]), opacity: round(mix(a.opacity, b.opacity), 4) } };
}

// ── Stop rows ───────────────────────────────────────────────────────────────────────────────────────────────────────
// A stop has no id in the document. While one is edited the rows keep the order they were typed in, so the row under the
// cursor never jumps; the engine stores them sorted, and the rows sort on blur. A row's id is local and never saved.

type StopRow = GradientStop & { id: number };
let nextStopId = 0;
const mint = (stops: readonly GradientStop[]): StopRow[] => stops.map((s) => ({ ...s, id: nextStopId++ }));
const bare = ({ position, color, opacity }: StopRow): GradientStop => ({ position, color, opacity });
const sameStops = (a: readonly GradientStop[], b: readonly GradientStop[]) => a.length === b.length && a.every((s, i) => s.position === b[i].position && s.color === b[i].color && s.opacity === b[i].opacity);

function useStopRows(stops: readonly GradientStop[]) {
  const [rows, setRows] = useState<StopRow[]>(() => mint(stops));
  // The document changed under the rows (undo, redo, a refused edit): start from what it holds.
  if (!sameStops(sortStops(rows).map(bare), sortStops(stops))) setRows(mint(stops));
  return [rows, setRows] as const;
}

const withOpacity = <P extends Paint>(paint: P, percent: number): P => {
  const { opacity: _drop, ...rest } = paint;
  return percent >= 100 ? (rest as P) : ({ ...rest, opacity: Math.round(percent) / 100 } as P);
};

interface PaintFieldsProps {
  paint: Paint;
  /** The layer's size in pixels: an angle is measured in it. */
  box: { width: number; height: number };
  /** Test id prefix, e.g. "inspector-fill-0". */
  test: string;
  /** Names the fields for a screen reader, e.g. "Fill 1". */
  label: string;
  /** How many more gradient stops the whole design may take (its budget minus what it holds). */
  stopsRoom: number;
  /** Keyed edits (typing, dragging a colour) pass a `field` the caller turns into one undo run. */
  onChange(paint: Paint, field: string): void;
  onSeal(): void;
  /** The point range of a radial centre, as percent. */
  pointRange: { min: number; max: number };
}

/** Everything that edits one paint: type, colour or gradient geometry, stops and opacity. Position, order and removal belong to the list. */
export function PaintFields({ paint, box, test, label, stopsRoom, onChange, onSeal, pointRange }: PaintFieldsProps) {
  const discrete = (next: Paint, field: string) => {
    onChange(next, field);
    onSeal();
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <Label>Type</Label>
        <NativeSelect
          size="sm"
          data-testid={`${test}-type`}
          aria-label={`${label} type`}
          value={paint.type}
          onChange={(e) => discrete(switchPaintType(paint, e.target.value as PaintType), "type")}
        >
          {(Object.keys(PAINT_TYPE_LABEL) as PaintType[]).map((t) => (
            <NativeSelectOption key={t} value={t} disabled={t !== "solid" && paint.type === "solid" && stopsRoom < GRADIENT_STOPS_MIN}>
              {PAINT_TYPE_LABEL[t]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {paint.type === "solid" && stopsRoom < GRADIENT_STOPS_MIN && <p className="type-body-r-xs text-muted">This design has used all its gradient stops.</p>}
      </div>

      {paint.type === "solid" && <ColorField testId={`${test}-color`} label="Colour" ariaLabel={`${label} colour`} value={paint.color} onChange={(color) => onChange({ ...paint, color }, "color")} onSeal={onSeal} />}

      {paint.type === "linear-gradient" && <LinearFields paint={paint} box={box} test={test} label={label} onChange={onChange} onSeal={onSeal} />}
      {paint.type === "radial-gradient" && <RadialFields paint={paint} test={test} label={label} onChange={onChange} onSeal={onSeal} pointRange={pointRange} />}
      {paint.type !== "solid" && <Stops paint={paint} test={test} label={label} stopsRoom={stopsRoom} onChange={onChange} onSeal={onSeal} />}

      <NumberField
        testId={`${test}-opacity`}
        label="Paint opacity %"
        ariaLabel={`${label} opacity`}
        value={(paint.opacity ?? 1) * 100}
        min={0}
        max={100}
        onChange={(v) => onChange(withOpacity(paint, v), "opacity")}
        onSeal={onSeal}
      />
    </div>
  );
}

type Report = Pick<PaintFieldsProps, "onChange" | "onSeal"> & { test: string; label: string };

function LinearFields({ paint, box, test, label, onChange, onSeal }: Report & { paint: Extract<Paint, { type: "linear-gradient" }>; box: PaintFieldsProps["box"] }) {
  const angle = linearAngle(paint, box.width, box.height);
  const custom = !isStandardLinear(paint, box.width, box.height);
  const standard = (deg: number) => ({ ...paint, ...standardLinear(deg, box.width, box.height) });
  return (
    <div className="flex flex-col gap-1">
      <NumberField
        testId={`${test}-angle`}
        label="Angle °"
        ariaLabel={`${label} angle`}
        value={angle}
        min={0}
        max={360}
        onChange={(deg) => onChange(standard(deg), "angle")}
        onSeal={onSeal}
      />
      <p className="type-body-r-xs text-muted">0° points right and turns clockwise. The gradient spans the whole layer.</p>
      {custom && (
        <div className="flex flex-col items-start gap-1">
          <span data-testid={`${test}-custom-handles`} className="rounded-full border border-brand-400 bg-brand-100 px-2 py-0.5 type-body-sb-xs text-brand-800">Custom handles</span>
          <p className="type-body-r-xs text-muted">The handles came from an import and do not span the layer. Editing the angle replaces them; stop edits keep them.</p>
          <Button
            variant="secondary"
            size="sm"
            data-testid={`${test}-reset-box`}
            onClick={() => {
              onChange(standard(angle), "reset-box");
              onSeal();
            }}
          >
            Reset to box
          </Button>
        </div>
      )}
    </div>
  );
}

function RadialFields({ paint, test, label, onChange, onSeal, pointRange }: Report & { paint: Extract<Paint, { type: "radial-gradient" }>; pointRange: PaintFieldsProps["pointRange"] }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="grid grid-cols-3 gap-2">
        <NumberField testId={`${test}-center-x`} label="Center X %" ariaLabel={`${label} center X`} value={paint.center.x * 100} min={pointRange.min} max={pointRange.max} onChange={(v) => onChange({ ...paint, center: { ...paint.center, x: round(v / 100) } }, "center-x")} onSeal={onSeal} />
        <NumberField testId={`${test}-center-y`} label="Center Y %" ariaLabel={`${label} center Y`} value={paint.center.y * 100} min={pointRange.min} max={pointRange.max} onChange={(v) => onChange({ ...paint, center: { ...paint.center, y: round(v / 100) } }, "center-y")} onSeal={onSeal} />
        <NumberField testId={`${test}-radius`} label="Radius %" ariaLabel={`${label} radius`} value={paint.radius * 100} min={RADIUS_PERCENT.min} max={RADIUS_PERCENT.max} onChange={(v) => onChange({ ...paint, radius: round(v / 100) }, "radius")} onSeal={onSeal} />
      </div>
      <p className="type-body-r-xs text-muted">Radius is a share of the layer's longer side. Radial gradients are always circular; an elliptical one from Figma is approximated on import.</p>
    </div>
  );
}

function Stops({ paint, test, label, stopsRoom, onChange, onSeal }: Report & { paint: Exclude<Paint, { type: "solid" }>; stopsRoom: number }) {
  const [rows, setRows] = useStopRows(paint.stops);
  const emit = (next: StopRow[], field: string) => {
    setRows(next);
    onChange({ ...paint, stops: next.map(bare) }, field);
  };
  const edit = (id: number, patch: Partial<GradientStop>, field: string) => emit(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)), `stop-${id}-${field}`);
  const seal = () => {
    setRows((r) => sortStops(r));
    onSeal();
  };
  const full = rows.length >= GRADIENT_STOPS_MAX || stopsRoom < 1;
  return (
    <div data-testid={`${test}-stops`} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label>Stops</Label>
        <span className="type-body-r-xs text-muted">{rows.length}/{GRADIENT_STOPS_MAX}</span>
      </div>
      <div data-testid={`${test}-stops-bar`} className="h-3 rounded-full border border-border bg-bg [background:var(--g)]" style={{ "--g": paintCss(paint, true) } as CSSProperties} />
      {rows.map((r, s) => (
        <div key={r.id} data-testid={`${test}-stop-${s}`} className="flex flex-col gap-1 rounded-lg border border-border p-2">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <ColorField testId={`${test}-stop-${s}-color`} label="Colour" ariaLabel={`${label} stop ${s + 1} colour`} value={r.color} onChange={(color) => edit(r.id, { color }, "color")} onSeal={seal} />
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              data-testid={`${test}-stop-${s}-remove`}
              aria-label={`Remove ${label} stop ${s + 1}`}
              disabled={rows.length <= GRADIENT_STOPS_MIN}
              onClick={() => {
                emit(rows.filter((x) => x.id !== r.id), "stop-remove");
                onSeal();
              }}
            >
              <XIcon />
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <NumberField testId={`${test}-stop-${s}-position`} label="Position %" ariaLabel={`${label} stop ${s + 1} position`} value={r.position * 100} min={0} max={100} onChange={(v) => edit(r.id, { position: round(v / 100) }, "position")} onSeal={seal} />
            <NumberField testId={`${test}-stop-${s}-opacity`} label="Opacity %" ariaLabel={`${label} stop ${s + 1} opacity`} value={r.opacity * 100} min={0} max={100} onChange={(v) => edit(r.id, { opacity: Math.round(v) / 100 }, "opacity")} onSeal={seal} />
          </div>
        </div>
      ))}
      <Button
        variant="secondary"
        size="sm"
        className="self-start"
        data-testid={`${test}-stops-add`}
        disabled={full}
        onClick={() => {
          const sorted = sortStops(rows);
          const { index, stop } = stopInWidestGap(sorted);
          const [row] = mint([stop]);
          emit([...sorted.slice(0, index), row, ...sorted.slice(index)], "stop-add");
          onSeal();
        }}
      >
        <PlusIcon /> Add stop
      </Button>
      {full && <p className="type-body-r-xs text-muted">{rows.length >= GRADIENT_STOPS_MAX ? `A gradient can have up to ${GRADIENT_STOPS_MAX} stops.` : "This design has used all its gradient stops."}</p>}
    </div>
  );
}
