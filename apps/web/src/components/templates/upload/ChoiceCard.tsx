import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** One option of a native radio group, drawn as a card. The radio is the real control (focus ring on the card). */
export function ChoiceCard({ name, value, checked, onSelect, icon, title, hint, disabled }: {
  name: string;
  value: string;
  checked: boolean;
  onSelect: () => void;
  icon?: ReactNode;
  title: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <label
      className={cn(
        "flex min-h-17.5 cursor-pointer items-center gap-3.5 rounded-xl bg-surface px-3.5 py-3 transition-colors hover:bg-neutral-50 has-focus-visible:ring-2 has-focus-visible:ring-ring/40",
        checked ? "border-2 border-brand-700 bg-brand-100 px-3 hover:bg-brand-100" : "border border-border",
        disabled && "cursor-not-allowed opacity-60",
      )}
    >
      {icon && (
        <span aria-hidden className={cn("grid size-11 shrink-0 place-items-center rounded-lg text-neutral-950 [&_svg]:size-5", checked ? "bg-brand-500" : "bg-brand-100 text-brand-800")}>
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block break-words type-body-m-m text-fg">{title}</span>
        {hint && <span className="block type-body-r-xs text-muted">{hint}</span>}
      </span>
      <input type="radio" name={name} value={value} checked={checked} disabled={disabled} onChange={onSelect} className="sr-only" />
      <span aria-hidden className={cn("grid size-5 shrink-0 place-items-center rounded-full border-2", checked ? "border-brand-800 bg-brand-500" : "border-neutral-300")}>
        {checked && <span className="size-2 rounded-full bg-neutral-950" />}
      </span>
    </label>
  );
}
