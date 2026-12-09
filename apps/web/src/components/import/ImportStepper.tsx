import { CheckIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { STEPS, type ImportStep } from "@/lib/import-file";

type StepInfo = { id: string; title: string; hint?: string };

/**
 * The steps of an import. The step you are on is yellow with its number, finished
 * steps are olive with a check, the rest are grey. On a phone only the circles show, with
 * "Step 2 of 4 · Map columns" under them. The plan import uses the default four steps;
 * another wizard passes its own `steps` (and `current` as one of their ids).
 */
export function ImportStepper({ current, steps = STEPS, label = "Import progress", finished: done = current === "done" }: {
  current: ImportStep | string;
  steps?: ReadonlyArray<StepInfo>;
  label?: string;
  /** Every step is complete (default: the current step is "done"). */
  finished?: boolean;
}) {
  const at = Math.max(0, steps.findIndex((s) => s.id === current));
  // On the last step everything is done: the circle shows a check, not a "4" to be reached
  const finished = done;

  return (
    <nav aria-label={label} className="rounded-2xl border border-border bg-surface px-4 py-4 sm:px-8">
      <ol className="flex items-start">
        {steps.map((step, i) => {
          const isDone = i < at || finished;
          const active = i === at && !finished;
          return (
            <li
              key={step.id}
              aria-current={active ? "step" : undefined}
              className={cn("flex min-w-0 items-start", i < steps.length - 1 && "flex-1")}
            >
              <div className="flex min-w-0 flex-col items-center gap-1.5 text-center">
                <span
                  className={cn(
                    "flex size-8 items-center justify-center rounded-full type-body-sb-s",
                    isDone && "bg-neutral-600 text-white",
                    active && "bg-brand-500 text-neutral-950",
                    !isDone && !active && "bg-neutral-100 text-neutral-600"
                  )}
                >
                  {isDone ? <CheckIcon aria-hidden="true" className="size-4" /> : i + 1}
                  <span className="sr-only">{isDone ? " (done)" : active ? " (current)" : ""}</span>
                </span>
                <span className="hidden max-w-full lg:block">
                  <span className={cn("block truncate type-body-sb-s", active || isDone ? "text-fg" : "text-muted")}>{step.title}</span>
                  {step.hint && <span className="block truncate type-body-r-xs text-muted">{step.hint}</span>}
                </span>
              </div>
              {i < steps.length - 1 && (
                <span aria-hidden="true" className={cn("mx-3 mt-4 h-0.5 flex-1 rounded-full sm:mx-6", i < at || finished ? "bg-neutral-600" : "bg-neutral-100")} />
              )}
            </li>
          );
        })}
      </ol>
      <p className="mt-3 text-center type-body-sb-xs text-fg lg:hidden">
        {finished ? "Done" : `Step ${at + 1} of ${steps.length}`} · {steps[at].title}
      </p>
    </nav>
  );
}
