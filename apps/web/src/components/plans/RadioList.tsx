"use client";

import { cn } from "@/lib/cn";

export type RadioOption<T extends string | number> = { value: T; label: string; count?: number };

type Props<T extends string | number> = {
  label: string;
  options: RadioOption<T>[];
  value: T;
  onChange: (value: T) => void;
};

/** The rows of a single-choice filter: a dot, the label and the count at the right; the chosen row is tinted. */
export function RadioList<T extends string | number>({ label, options, value, onChange }: Props<T>) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-0.5">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cn("flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none transition-colors hover:bg-neutral-50 focus-visible:ring-2 focus-visible:ring-ring/40", on && "bg-brand-50 hover:bg-brand-50")}
          >
            <span aria-hidden="true" className={cn("flex size-5 shrink-0 items-center justify-center rounded-full border", on ? "border-neutral-950 bg-neutral-950" : "border-neutral-300 bg-surface")}>
              {on && <span className="size-2 rounded-full bg-brand-500" />}
            </span>
            <span className="min-w-0 flex-1 truncate type-body-m-m text-fg">{o.label}</span>
            {o.count !== undefined && <span className="type-body-r-s text-neutral-500 tabular-nums">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
