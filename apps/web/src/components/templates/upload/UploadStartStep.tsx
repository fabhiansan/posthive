import type { ReactNode } from "react";
import { CheckIcon, FileUpIcon, LayoutTemplateIcon, PlusIcon } from "lucide-react";
import { ENTRY_ORDER, type Entry } from "@/lib/template-upload";
import { ChoiceCard } from "./ChoiceCard";

const COPY: Record<Entry, { title: string; hint: string; icon: ReactNode }> = {
  fig: { title: "Upload a Figma file (.fig)", hint: "Import frames from a Figma file on your computer.", icon: <FileUpIcon /> },
  choose: { title: "Choose an existing template", hint: "Open a template from your library to edit it. Nothing is created.", icon: <LayoutTemplateIcon /> },
  blank: { title: "Start from a blank canvas", hint: "Create the template, then design it from scratch in Studio.", icon: <PlusIcon /> },
};

const REQUIREMENTS = [
  "Export a .fig file from Figma (File → Save local copy).",
  "Each frame becomes one slide: keep every slide the same size, up to 20 frames.",
  "A frame can have up to 500 objects and 80,000 characters of text.",
  "After the import, set in Studio which layers Marketing may edit.",
];

/**
 * The entry card: the three ways to start. The requirements belong to the .fig choice and show for it only; `children`
 * is what another choice needs (the template list of "Choose an existing template"). The .fig row is disabled while the
 * import is unavailable (read-only paint rollout).
 */
export function UploadStartStep({ entry, onEntry, figAvailable, children }: { entry: Entry; onEntry(entry: Entry): void; figAvailable: boolean; children?: ReactNode }) {
  return (
    <fieldset className="card flex min-w-0 flex-col gap-4 p-5">
      <legend className="sr-only">How would you like to start?</legend>
      <div>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="type-body-sb-m text-fg">How would you like to start?</h2>
          <span className="type-body-r-xxs text-neutral-500">Choose one option</span>
        </div>
        <p className="mt-1 type-body-r-s text-muted">Start from a Figma design, an existing template or a fresh canvas.</p>
      </div>
      <div className="flex flex-col gap-3">
        {ENTRY_ORDER.map((e) => (
          <ChoiceCard
            key={e}
            name="start"
            value={e}
            checked={entry === e}
            disabled={e === "fig" && !figAvailable}
            onSelect={() => onEntry(e)}
            icon={COPY[e].icon}
            title={COPY[e].title}
            hint={e === "fig" && !figAvailable ? "Figma import is not available in this environment yet." : COPY[e].hint}
          />
        ))}
      </div>

      {entry === "fig" && (
        <section aria-labelledby="fig-requirements" className="flex flex-col gap-3 border-t border-border pt-4">
          <h3 id="fig-requirements" className="type-body-sb-m text-fg">Figma file requirements</h3>
          <ul className="flex flex-col gap-2.5">
            {REQUIREMENTS.map((line) => (
              <li key={line} className="flex items-start gap-2 type-body-r-s text-muted">
                <CheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-neutral-500" />
                {line}
              </li>
            ))}
          </ul>
          <span className="inline-flex w-fit items-center gap-2 rounded-full bg-brand-100 px-3 py-1.5 type-body-sb-xs text-brand-800">
            <FileUpIcon aria-hidden className="size-4" />
            Figma file (.fig)
          </span>
          <p className="type-body-r-xs text-muted">Up to 50 MB per file · Only .fig files are supported</p>
        </section>
      )}
      {children}
    </fieldset>
  );
}
