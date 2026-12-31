"use client";

import type { ReactNode } from "react";
import { ImagePlusIcon, PaletteIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import type { PathAWorkflow } from "@/lib/post-editor";

type Props = {
  picked: PathAWorkflow | null;
  onPick: (workflow: PathAWorkflow) => void;
  /** Why a workflow cannot be used now (the post already holds the other kind of design); shown in place of its hint. */
  disabledTemplate?: string | null;
  disabledDirect?: string | null;
  /** The post cannot be changed: both are shown, neither is pickable. */
  locked?: boolean;
  /** The template picker, shown under the choice only for "Use a template". */
  template: ReactNode;
};

function Choice({ on, title, hint, icon, reason, locked, onPick }: { on: boolean; title: string; hint: string; icon: ReactNode; reason?: string | null; locked?: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      disabled={Boolean(reason) || locked}
      onClick={onPick}
      className={cn(
        "flex h-full w-full cursor-pointer flex-col items-start gap-2 rounded-xl border p-4 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60",
        on ? "border-brand-500 bg-brand-100/60" : "border-border bg-surface hover:bg-neutral-50",
      )}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand-800" aria-hidden="true">{icon}</span>
      <span className="block type-body-sb-s text-fg">{title}</span>
      <span className="block type-body-r-xs text-muted">{reason ?? hint}</span>
    </button>
  );
}

/** Path A: how the design is made. A template customised in the Studio, or a finished design uploaded as it is (no template, no Studio). */
export function PathAWorkflowPicker({ picked, onPick, disabledTemplate, disabledDirect, locked, template }: Props) {
  return (
    <div className="flex flex-col gap-3">
      <h3 id="path-a-workflow-heading" className="type-body-sb-s text-fg">How do you want to make this design?</h3>
      <div role="radiogroup" aria-labelledby="path-a-workflow-heading" className="grid gap-3 sm:grid-cols-2">
        <Choice
          on={picked === "template"}
          title="Use a template"
          hint="Pick a template that fits the content format, then customise it in the Studio."
          icon={<PaletteIcon className="size-5" />}
          reason={disabledTemplate}
          locked={locked}
          onPick={() => onPick("template")}
        />
        <Choice
          on={picked === "direct"}
          title="Direct Upload"
          hint="Upload your own finished design. No template or Studio needed."
          icon={<ImagePlusIcon className="size-5" />}
          reason={disabledDirect}
          locked={locked}
          onPick={() => onPick("direct")}
        />
      </div>
      {picked === "template" && template}
    </div>
  );
}
