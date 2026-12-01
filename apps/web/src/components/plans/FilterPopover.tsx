"use client";

import type { ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/cn";

type Props = {
  label: string;
  value: string;
  /** The small grey heading inside the panel. */
  heading: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Lit while the filter is not on its "all" value. */
  active: boolean;
  /** Wider than the default for a panel with a calendar. */
  className?: string;
  children: ReactNode;
};

/** One dropdown of the filter row: "Publish status: All ▾". The panel is a Popover so it can hold a list, a footer or a calendar. */
export function FilterPopover({ label, value, heading, open, onOpenChange, active, className, children }: Props) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex h-10 cursor-pointer items-center gap-2 rounded-xl border bg-surface px-3.5 type-body-m-s whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40",
            active || open ? "border-neutral-950 text-fg" : "border-border text-muted-foreground hover:border-neutral-400"
          )}
        >
          <span>{label}:</span>
          <span className="type-body-sb-s text-fg">{value}</span>
          <ChevronDownIcon aria-hidden="true" className={cn("size-4 text-neutral-500 transition-transform", open && "rotate-180")} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className={cn("w-72 rounded-2xl p-2", className)}>
        <p className="px-3 pt-1.5 pb-2 type-body-r-xs text-neutral-500">{heading}</p>
        {children}
      </PopoverContent>
    </Popover>
  );
}
