"use client";

import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** A number box that keeps what is being typed apart from the layer's value ("", "-" and "1." are not numbers yet). */
export function NumberField({
  testId,
  label,
  ariaLabel,
  value,
  min,
  max,
  step = 1,
  disabled,
  onChange,
  onSeal,
}: {
  testId?: string;
  label: string;
  /** Names the box for a screen reader when the visible label alone is not unique (one per paint row). */
  ariaLabel?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onChange(value: number): void;
  onSeal(): void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        data-testid={testId}
        aria-label={ariaLabel}
        type="number"
        inputMode="decimal"
        value={draft ?? String(Math.round(value * 100) / 100)}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        className="h-8 rounded-lg px-2 py-0"
        onChange={(e) => {
          setDraft(e.target.value);
          const n = e.target.valueAsNumber;
          if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
        }}
        onBlur={() => {
          setDraft(null);
          onSeal();
        }}
      />
    </div>
  );
}

export function ColorField({
  testId,
  label,
  ariaLabel,
  value,
  disabled,
  onChange,
  onSeal,
}: {
  testId?: string;
  label: string;
  ariaLabel?: string;
  value: string;
  disabled?: boolean;
  onChange(value: string): void;
  onSeal(): void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex h-8 items-center gap-2 rounded-lg border border-border bg-bg px-2">
        {/* The browser's own colour picker: it returns #rrggbb, which is what the document stores. */}
        <input
          id={id}
          data-testid={testId}
          aria-label={ariaLabel}
          type="color"
          value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#000000"}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          onBlur={onSeal}
          className="size-5 shrink-0 cursor-pointer rounded border-0 bg-transparent p-0"
        />
        <span className="truncate type-mono-r-xs text-muted">{value}</span>
      </div>
    </div>
  );
}
