"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ImagePlusIcon, MousePointerClickIcon, PlusIcon, RotateCcwIcon, Trash2Icon, XIcon } from "lucide-react";
import type { BlendMode, CanvasDocument, CanvasNode, Limits, NodePatch, Permission, TextNode } from "posthive-canvas";
import { fontWeights } from "posthive-canvas/fonts";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { BINDING_LABELS, MARKETING_BINDINGS, PHOTO_BINDINGS, PHOTO_BINDING_LABELS, type MarketingBinding, type PhotoBinding } from "@/lib/copywriting";
import { ColorField, NumberField } from "./InspectorFields";
import { PaintsSection } from "./PaintsSection";

const WEIGHT_LABEL: Readonly<Record<string, string>> = { "400": "Regular", "500": "Medium", "600": "Semibold", "700": "Bold" };

interface InspectorProps {
  doc: CanvasDocument;
  selected: CanvasNode | undefined;
  /**
   * The selected group's derived bounds (engine groupBounds), read-only: a group draws nothing itself, so its stored
   * box, rotation and opacity are decorative and the editable controls are withheld. Undefined: nothing is shown.
   */
  groupBounds?: { x: number; y: number; width: number; height: number } | null;
  /**
   * Changes the selected layer. Edits that share a `key` (typing, dragging a colour) undo as one step;
   * onSeal ends that run (a field lost focus).
   */
  onPatch(patch: NodePatch, key: string): void;
  /** Changes the artboard's background. Omitted where the background is not the person's to set. */
  onBackground?(color: string): void;
  onSeal(): void;
  /** Deletes the selected layer. Omitted for a layer the person may not delete. */
  onDelete?(): void;
  /** Offers the Marketing access control. False for Marketing: the design team's setting is authoritative and hidden there. */
  showPermission?: boolean;
  /**
   * Offers the node blend mode and the Fill / Stroke paint lists (gradients, several paints). The design team's alone: only the
   * designer's editor sets it. Without it the layer keeps the plain colour fields, and a layer that already has paint lists
   * gets no colour field at all (the server refuses any change Marketing makes to them).
   */
  paintEditable?: boolean;
  /** Takes the selected layer back to the revision's own properties. Omitted when there is nothing to reset. */
  onReset?(): void;
  /** Replaces the selected image. */
  onReplaceImage?(file: File): void;
  uploading?: boolean;
  /** Changes whenever the text box should take focus (a double-click on a text layer). */
  focusTextSignal: number;
  /** The font names the editor can draw. */
  fonts: readonly string[];
  /** Every field's range. The engine holds the same numbers to every edit; they are read here, never repeated. */
  limits: Limits;
  /** How long the selected text layer's text may be (engine textRoom): what it holds plus what is left of the design's budget. */
  textRoom: number;
  /**
   * Marketing's editor only: the highlighted part of the Text box (UTF-16 offsets and the text they are about), or null when nothing is
   * highlighted. A blur does not report: the person is on their way to the AI tab, and the highlight is what they mean.
   */
  onTextSelection?(range: { layerId: string; start: number; end: number; text: string } | null): void;
}

/** The designer's character limit for a bound layer: blank = none. Typing is kept as typed; only a whole number from 1 to `max` is sent, anything else is ignored. */
function MaxCharsField({ value, max, onChange, onSeal }: { value: number | null; max: number; onChange(next: number | null): void; onSeal(): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const hintId = useId();
  const raw = (draft ?? "").trim();
  const invalid = draft !== null && raw !== "" && !(/^\d{1,6}$/.test(raw) && Number(raw) >= 1 && Number(raw) <= max);
  return (
    <div className="flex flex-col gap-1">
      <Label>Max characters</Label>
      <Input
        inputMode="numeric"
        aria-label="Max characters"
        placeholder="No limit"
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? hintId : undefined}
        value={draft ?? (value === null ? "" : String(value))}
        onChange={(e) => {
          const next = e.target.value.trim();
          setDraft(e.target.value);
          if (next === "") onChange(null);
          else if (/^\d{1,6}$/.test(next) && Number(next) >= 1 && Number(next) <= max) onChange(Number(next));
        }}
        onBlur={() => {
          setDraft(null); // an invalid draft falls back to the saved value
          onSeal();
        }}
      />
      {invalid && (
        <p id={hintId} role="alert" className="type-body-r-xs text-red-600">
          Whole number from 1 to {max}
        </p>
      )}
    </div>
  );
}

const blendLabel = (mode: string) => mode.charAt(0).toUpperCase() + mode.slice(1).replace(/-/g, " ");

export function Inspector({
  doc,
  selected,
  groupBounds: bounds,
  onPatch,
  onBackground,
  onSeal,
  onDelete,
  showPermission = true,
  paintEditable = false,
  onReset,
  onReplaceImage,
  uploading = false,
  focusTextSignal,
  fonts,
  limits,
  textRoom,
  onTextSelection,
}: InspectorProps) {
  const textBox = useRef<HTMLTextAreaElement>(null);
  const countId = useId();
  const file = useRef<HTMLInputElement>(null);
  const reportSelection = (el: HTMLTextAreaElement) =>
    onTextSelection?.(el.selectionEnd > el.selectionStart && selected ? { layerId: selected.id, start: el.selectionStart, end: el.selectionEnd, text: el.value } : null);
  // The signal the box last answered. A remount (the narrow-screen sheet closing and opening) starts with the current value, so only an
  // actual double-click selects all: it must never overwrite what the person had highlighted.
  const handledSignal = useRef(focusTextSignal);
  useEffect(() => {
    if (handledSignal.current === focusTextSignal) return;
    handledSignal.current = focusTextSignal;
    // An open sheet hides the page behind it (aria-hidden): that copy of the panel must not take the focus from the sheet's.
    if (focusTextSignal > 0 && textBox.current && !textBox.current.closest('[aria-hidden="true"]')) {
      textBox.current.focus();
      textBox.current.select();
      reportSelection(textBox.current); // select() is a full selection too
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs only when the signal changes
  }, [focusTextSignal]);

  if (!selected) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-b border-border px-4 py-3 type-body-r-s">
          <dt className="text-muted">Canvas size</dt>
          <dd className="text-right text-fg">{doc.width} × {doc.height} px</dd>
        </dl>
        {onBackground && (
          <div className="border-b border-border p-4">
            <ColorField label="Background" value={doc.background.color} onChange={onBackground} onSeal={onSeal} />
          </div>
        )}
        <Empty className="border-0">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MousePointerClickIcon />
            </EmptyMedia>
            <EmptyTitle>Nothing selected</EmptyTitle>
            <EmptyDescription>Select a layer to change its position, size and style.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const n = selected;
  const key = (field: string) => `${n.id}:${field}`;
  const num = (field: keyof NodePatch, value: number, range: { min: number; max: number }, extra: { label: string; step?: number }) => (
    <NumberField
      testId={`inspector-${field}`}
      label={extra.label}
      value={value}
      min={range.min}
      max={range.max}
      step={extra.step}
      onChange={(v) => onPatch({ [field]: v } as NodePatch, key(field))}
      onSeal={onSeal}
    />
  );
  const text = n.type === "text" ? (n as TextNode) : null;
  const weights = text ? fontWeights(text.fontFamily) : [];
  // On a family switch, a weight it does not ship becomes the nearest one it does (400 wins a tie).
  const closestWeight = (family: string): string | undefined => {
    if (!text) return undefined;
    const available = fontWeights(family);
    if (available.includes(text.fontStyle)) return undefined;
    const at = Number(text.fontStyle);
    return available.reduce((best, w) => (Math.abs(Number(w) - at) < Math.abs(Number(best) - at) ? w : best), available[0] ?? "400");
  };
  // A page has at most one Photo: another image already holds it.
  const photoTaken = doc.nodes.some((o) => o.id !== n.id && o.type === "image" && o.marketingBinding === "field_photo");
  const hasFill = n.type === "rect" || n.type === "ellipse" || n.type === "text" || n.type === "path";
  const hasStroke = n.type === "rect" || n.type === "ellipse" || n.type === "path";
  // A group blends only as a clipped or blended container (the renderer composites one); a plain group's blend does nothing.
  const groupContainer = n.type === "group" && (n.clip !== undefined || n.blendMode !== undefined);
  const blendField = (
    <div className="flex min-w-0 flex-col gap-1">
      <Label>Blend</Label>
      {/* Absence means normal: the document never stores "normal". */}
      <NativeSelect
        size="sm"
        data-testid="inspector-node-blend"
        aria-label="Blend mode"
        value={n.blendMode ?? ""}
        onChange={(e) => {
          onPatch({ blendMode: (e.target.value || undefined) as BlendMode | undefined }, key("blend"));
          onSeal();
        }}
      >
        <NativeSelectOption value="">Normal</NativeSelectOption>
        {limits.blendModes.map((mode) => (
          <NativeSelectOption key={mode} value={mode}>{blendLabel(mode)}</NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate type-body-sb-s text-fg">{n.name}</p>
        <div className="flex shrink-0 items-center gap-1">
          {onReset && (
            <Button variant="ghost" size="sm" onClick={onReset}>
              <RotateCcwIcon /> Reset
            </Button>
          )}
          {onDelete && (
            <Button variant="ghost" size="icon-sm" aria-label="Delete layer" onClick={onDelete}>
              <Trash2Icon />
            </Button>
          )}
        </div>
      </div>

      {/* Who may change this layer once the design is published to a template. Only text and image layers can be opened up. */}
      {showPermission && (
        <section className="flex flex-col gap-2">
          <h3 className="section-label">Marketing access</h3>
          {text || n.type === "image" ? (
            <>
              <NativeSelect size="sm" aria-label="Marketing access" value={n.permission} onChange={(e) => onPatch({ permission: e.target.value as Permission }, key("permission"))} onBlur={onSeal}>
                <NativeSelectOption value="protected">Protected</NativeSelectOption>
                <NativeSelectOption value={text ? "text" : "image"}>{text ? "Text editable" : "Image replaceable"}</NativeSelectOption>
              </NativeSelect>
              <p className="type-body-r-xs text-muted">
                {n.permission === "protected" ? "Marketing cannot change this layer." : text ? "Marketing can change this layer's text only." : "Marketing can replace this layer's image only."}
              </p>
            </>
          ) : (
            <p className="type-body-r-xs text-muted">Shapes are always protected: Marketing cannot change them.</p>
          )}
        </section>
      )}

      {/* The design team's metadata for Generate Design (Marketing never sees or changes it). */}
      {text && showPermission && (
        <section className="flex flex-col gap-2">
          <h3 className="section-label">Generate Design</h3>
          <div className="flex flex-col gap-1">
            <Label>Marketing variable</Label>
            <NativeSelect
              size="sm"
              aria-label="Marketing variable"
              value={text.marketingBinding ?? ""}
              onChange={(e) => {
                const value = e.target.value as MarketingBinding | "";
                // A bound layer must be one Marketing can edit, so choosing a variable also sets the access, in the SAME patch (one undo step).
                // Clearing the variable changes nothing else: the access stays as the designer left it.
                onPatch(value ? { marketingBinding: value, permission: "text" } : { marketingBinding: undefined }, key("marketingBinding"));
                onSeal();
              }}
            >
              <NativeSelectOption value="">None</NativeSelectOption>
              {MARKETING_BINDINGS.map((b) => (
                <NativeSelectOption key={b} value={b}>{BINDING_LABELS[b]}</NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <MaxCharsField key={n.id} value={text.maxChars ?? null} max={limits.text.length} onChange={(v) => onPatch({ maxChars: v ?? undefined }, key("maxChars"))} onSeal={onSeal} />
          <p className="type-body-r-xs text-muted">
            A layer with a Marketing variable is filled from the post&apos;s Copywriting, so choosing one sets this layer&apos;s Marketing access to Text. The limit is optional: with none, its text is never shortened.
          </p>
        </section>
      )}

      {n.type === "image" && showPermission && (
        <section className="flex flex-col gap-2">
          <h3 className="section-label">Generate Design</h3>
          <div className="flex flex-col gap-1">
            <Label>Marketing variable</Label>
            <NativeSelect
              size="sm"
              aria-label="Marketing variable"
              value={n.marketingBinding ?? ""}
              onChange={(e) => {
                const value = e.target.value as PhotoBinding | "";
                // Like a text variable: a bound layer must be one Marketing can replace, so Photo also sets the access, in the SAME patch (one undo step).
                onPatch(value ? { marketingBinding: value, permission: "image" } : { marketingBinding: undefined }, key("marketingBinding"));
                onSeal();
              }}
            >
              <NativeSelectOption value="">None</NativeSelectOption>
              {PHOTO_BINDINGS.map((b) => (
                <NativeSelectOption key={b} value={b} disabled={photoTaken && n.marketingBinding !== b}>{PHOTO_BINDING_LABELS[b]}</NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <p className="type-body-r-xs text-muted">
            {photoTaken && n.marketingBinding !== "field_photo"
              ? "Another image on this page is already the Photo. A page has one."
              : "The Photo is the one image the AI may replace with a photo from the post. Choosing it sets this layer's Marketing access to Image replaceable."}
          </p>
        </section>
      )}

      {text && (
        <section className="flex flex-col gap-2">
          <h3 className="section-label">Text</h3>
          <Textarea
            ref={textBox}
            value={text.text}
            rows={4}
            maxLength={textRoom}
            aria-label="Text"
            aria-describedby={!showPermission && text.maxChars != null ? countId : undefined}
            onChange={(e) => {
              onTextSelection?.(null); // typing replaces the highlight
              onPatch({ text: e.target.value }, key("text"));
            }}
            onSelect={(e) => reportSelection(e.currentTarget)}
            onBlur={onSeal}
          />
          {/* Marketing's typing is never blocked by the design team's limit (only AI text must fit): the count and the warning are all it gets. */}
          {!showPermission && text.maxChars != null && (
            <p id={countId} aria-live="polite" className={cn("type-body-r-xs", text.text.length > text.maxChars ? "text-brand-800" : "text-muted")}>
              {text.text.length.toLocaleString("en-US")} / {text.maxChars.toLocaleString("en-US")}
              {text.text.length > text.maxChars && ` · ${(text.text.length - text.maxChars).toLocaleString("en-US")} over the limit. You can still keep it; AI text always fits.`}
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <Label>Font</Label>
              <NativeSelect
                size="sm"
                aria-label="Font"
                value={text.fontFamily}
                onChange={(e) => {
                  const fontFamily = e.target.value;
                  const fontStyle = closestWeight(fontFamily);
                  onPatch(fontStyle ? { fontFamily, fontStyle } : { fontFamily }, key("font"));
                }}
                onBlur={onSeal}
              >
                {fonts.map((f) => (
                  <NativeSelectOption key={f} value={f}>{f}</NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1">
              <Label>Weight</Label>
              <NativeSelect size="sm" aria-label="Weight" value={text.fontStyle} onChange={(e) => onPatch({ fontStyle: e.target.value }, key("weight"))} onBlur={onSeal}>
                {weights.map((w) => (
                  <NativeSelectOption key={w} value={w}>{WEIGHT_LABEL[w] ?? w}</NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            {num("fontSize", text.fontSize, limits.text.fontSize, { label: "Size" })}
            <div className="flex flex-col gap-1">
              <Label>Align</Label>
              <NativeSelect size="sm" aria-label="Align" value={text.align} onChange={(e) => onPatch({ align: e.target.value as TextNode["align"] }, key("align"))} onBlur={onSeal}>
                <NativeSelectOption value="left">Left</NativeSelectOption>
                <NativeSelectOption value="center">Center</NativeSelectOption>
                <NativeSelectOption value="right">Right</NativeSelectOption>
              </NativeSelect>
            </div>
            {num("lineHeight", text.lineHeight, limits.text.lineHeight, { label: "Line height", step: 0.1 })}
            {num("letterSpacing", text.letterSpacing, limits.text.letterSpacing, { label: "Letter spacing" })}
          </div>
        </section>
      )}

      {n.type === "image" && (
        <section className="flex flex-col gap-2">
          <h3 className="section-label">Image</h3>
          <div className="flex flex-col gap-1">
            <Label>Fit</Label>
            <NativeSelect size="sm" aria-label="Fit" value={n.fit} onChange={(e) => onPatch({ fit: e.target.value as "cover" | "contain" }, key("fit"))} onBlur={onSeal}>
              <NativeSelectOption value="cover">Fill the box (crops)</NativeSelectOption>
              <NativeSelectOption value="contain">Show the whole image</NativeSelectOption>
            </NativeSelect>
          </div>
          {onReplaceImage && (
            <>
              <Button variant="secondary" size="sm" className="self-start" disabled={uploading} aria-busy={uploading} onClick={() => file.current?.click()}>
                {uploading ? <Spinner size="sm" label="Uploading image" /> : <ImagePlusIcon />} Replace image
              </Button>
              <input
                ref={file}
                type="file"
                accept="image/png,image/svg+xml,.png,.svg"
                hidden
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  e.target.value = ""; // so picking the same file again still fires
                  if (picked) onReplaceImage(picked);
                }}
              />
            </>
          )}
          {showPermission && <p className="type-body-r-xs text-muted">When Marketing replaces this image, it keeps this fit. Marketing cannot change it.</p>}
        </section>
      )}

      {n.type === "group" ? (
        <section className="flex flex-col gap-2">
          <h3 className="section-label">Group bounds</h3>
          {bounds && (
            <div className="grid grid-cols-2 gap-2">
              {/* Read-only: a group's descendants keep absolute coordinates, so the group is moved and resized on the canvas or in the layer list. */}
              <NumberField label="X" value={bounds.x} min={limits.position.min} max={limits.position.max} disabled onChange={() => {}} onSeal={() => {}} />
              <NumberField label="Y" value={bounds.y} min={limits.position.min} max={limits.position.max} disabled onChange={() => {}} onSeal={() => {}} />
              <NumberField label="Width" value={bounds.width} min={limits.size.min} max={limits.size.max} disabled onChange={() => {}} onSeal={() => {}} />
              <NumberField label="Height" value={bounds.height} min={limits.size.min} max={limits.size.max} disabled onChange={() => {}} onSeal={() => {}} />
            </div>
          )}
          {paintEditable && groupContainer && blendField}
        </section>
      ) : (
        <section className="flex flex-col gap-2">
          <h3 className="section-label">Position and size</h3>
          <div className="grid grid-cols-2 gap-2">
            {num("x", n.x, limits.position, { label: "X" })}
            {num("y", n.y, limits.position, { label: "Y" })}
            {num("width", n.width, limits.size, { label: "Width" })}
            {/* A text layer's height follows its text, so it is not a setting. */}
            {text ? null : num("height", n.height, limits.size, { label: "Height" })}
            {num("rotation", n.rotation, limits.rotation, { label: "Rotation" })}
            <NumberField
              label="Opacity %"
              value={n.opacity * 100}
              min={limits.opacity.min * 100}
              max={limits.opacity.max * 100}
              onChange={(v) => onPatch({ opacity: Math.round(v) / 100 }, key("opacity"))}
              onSeal={onSeal}
            />
            {paintEditable && blendField}
          </div>
        </section>
      )}

      {paintEditable && n.type === "rect" && (
        <section className="flex flex-col gap-2">
          <h3 className="section-label">Appearance</h3>
          {num("cornerRadius", n.cornerRadius ?? 0, limits.cornerRadius, { label: "Corner radius" })}
        </section>
      )}
      {paintEditable && hasFill && <PaintsSection key={`${n.id}:fill`} kind="fill" node={n} doc={doc} limits={limits} onPatch={onPatch} onSeal={onSeal} />}
      {paintEditable && hasStroke && <PaintsSection key={`${n.id}:stroke`} kind="stroke" node={n} doc={doc} limits={limits} onPatch={onPatch} onSeal={onSeal} />}

      {!paintEditable && (hasFill || hasStroke) && (
        <section className="flex flex-col gap-2">
          <h3 className="section-label">Style</h3>
          {/* Paint lists are the design team's: a layer that has one keeps its colours here, never rewritten by a plain colour. */}
          {hasFill && n.fills === undefined && <ColorField label={text ? "Text colour" : "Fill"} value={n.fill ?? "#000000"} onChange={(c) => onPatch({ fill: c }, key("fill"))} onSeal={onSeal} />}
          {n.type === "rect" && num("cornerRadius", n.cornerRadius ?? 0, limits.cornerRadius, { label: "Corner radius" })}
          {((hasFill && n.fills !== undefined) || (hasStroke && n.strokes !== undefined)) && <p className="type-body-r-xs text-muted">This layer's fills and strokes are set by the design team.</p>}
          {hasStroke && n.strokes === undefined &&
            (n.stroke ? (
              <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                <ColorField label="Stroke" value={n.stroke} onChange={(c) => onPatch({ stroke: c }, key("stroke"))} onSeal={onSeal} />
                {num("strokeWidth", n.strokeWidth ?? 1, limits.strokeWidth, { label: "Stroke width" })}
                <Button variant="ghost" size="icon-sm" aria-label="Remove stroke" onClick={() => onPatch({ stroke: undefined, strokeWidth: undefined }, key("stroke-off"))}>
                  <XIcon />
                </Button>
              </div>
            ) : (
              <Button variant="secondary" size="sm" onClick={() => onPatch({ stroke: "#282202", strokeWidth: 4 }, key("stroke-on"))}>
                <PlusIcon /> Add stroke
              </Button>
            ))}
        </section>
      )}
    </div>
  );
}
