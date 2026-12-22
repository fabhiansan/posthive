"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { COLUMN_GROUPS, DEFAULT_COLUMNS, hasMetric, sanitizeColumns, type ColumnKey } from "@/lib/analytics-posts";

type Props = {
  /** What is applied to the table now. */
  columns: readonly ColumnKey[];
  onApply: (next: readonly ColumnKey[]) => void;
};

/**
 * "Edit columns" (design 8.3): a panel on the button with the columns in two groups. A change counts only after Apply; Escape or a click
 * outside closes it without applying, and it opens again from what is applied. Apply is off while no metric is ticked.
 */
export function PostsColumnPicker({ columns, onApply }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<readonly ColumnKey[]>(columns);

  const toggle = (key: ColumnKey, on: boolean) => setDraft((d) => (on ? [...d, key] : d.filter((k) => k !== key)));
  const valid = hasMetric(draft);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(columns); // always from what is applied, never from a change that was cancelled
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="secondary" className="rounded-full data-[state=open]:bg-neutral-50">
          Edit columns
        </Button>
      </PopoverTrigger>
      <PopoverContent role="dialog" aria-label="Columns shown" align="end" className="w-[min(30rem,calc(100vw-2rem))] rounded-2xl p-5">
        <h2 className="type-head-sb-3 text-fg">Columns shown</h2>
        {COLUMN_GROUPS.map((group) => (
          <fieldset key={group.title} className="mt-4">
            <legend className="type-body-r-s text-muted">{group.title}</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {group.columns.map((c) => {
                const on = draft.includes(c.key);
                return (
                  <label
                    key={c.key}
                    className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 type-body-sb-s ${on ? "border-brand-500 bg-brand-100 text-fg" : "border-border bg-surface text-muted"}`}
                  >
                    <Checkbox checked={on} onCheckedChange={(v) => toggle(c.key, v === true)} aria-label={c.label} />
                    {c.label}
                  </label>
                );
              })}
            </div>
          </fieldset>
        ))}
        {!valid && <p className="mt-3 type-body-r-xs text-red-600">Pick at least one metric.</p>}
        <div className="mt-5 flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setDraft(DEFAULT_COLUMNS)}>
            Reset to default
          </Button>
          <Button
            disabled={!valid}
            onClick={() => {
              onApply(sanitizeColumns(draft));
              setOpen(false);
            }}
          >
            Apply
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
