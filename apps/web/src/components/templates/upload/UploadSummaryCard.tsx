import type { ReactNode } from "react";
import { LayoutTemplateIcon } from "lucide-react";
import { cn } from "@/lib/cn";

/** The empty well of a template that has no picture yet: an honest outline, not a sample poster. */
export function EmptyWell({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex aspect-4/5 w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border bg-neutral-50 px-4 text-center", className)}>
      <LayoutTemplateIcon aria-hidden className="size-8 text-neutral-500" />
      <p className="type-body-r-xs text-neutral-500">{children ?? "No preview yet"}</p>
    </div>
  );
}

/**
 * The card beside the entry: what the next master template will be so far. Facts the page knows only ("Not set yet" for the
 * rest); `cover` is the picture of a chosen template, else an empty outline.
 */
export function UploadSummaryCard({ name, description, rows, cover, emptyNote }: {
  name: string;
  description: string;
  rows: { label: string; value: string | null }[];
  cover?: ReactNode;
  emptyNote?: string;
}) {
  return (
    <section aria-label="Your next master template" className="card flex min-w-0 flex-col gap-4 p-5">
      <h2 className="type-body-sb-m text-fg">Your next master template</h2>
      {cover ?? <EmptyWell className="max-h-72">{emptyNote}</EmptyWell>}
      <div>
        <p className="break-words type-body-sb-m text-fg">{name}</p>
        <p className="mt-1 type-body-r-s text-muted">{description}</p>
      </div>
      <dl className="flex flex-col gap-3">
        {rows.map((row) => (
          <div key={row.label} className="flex items-baseline justify-between gap-4">
            <dt className="type-body-r-s text-muted">{row.label}</dt>
            <dd className={row.value ? "min-w-0 break-words text-right type-body-m-s text-fg" : "text-right type-body-r-s text-neutral-500"}>{row.value ?? "Not set yet"}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
