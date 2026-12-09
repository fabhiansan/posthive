import { LayoutTemplateIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ChoiceCard } from "./ChoiceCard";

export interface PickItem { id: string; title: string; hint: string }

/** A radio list of designs or templates, with its loading, failed and empty states. `items` is a string while loading or failed. */
export function PickList({ legend, name, items, state, selected, onSelect, onRetry, empty }: {
  legend: string;
  name: string;
  items: PickItem[];
  state: "loading" | "ready" | string;
  selected: string | null;
  onSelect(id: string): void;
  onRetry(): void;
  empty: string;
}) {
  return (
    <fieldset className="flex flex-col gap-3 border-t border-border pt-4" aria-busy={state === "loading"}>
      <legend className="sr-only">{legend}</legend>
      <h3 className="type-body-sb-m text-fg" aria-hidden>{legend}</h3>
      {state === "loading" ? (
        <p role="status" className="type-body-r-s text-muted">Loading…</p>
      ) : state !== "ready" ? (
        <div role="alert" className="flex flex-col items-start gap-2 type-body-r-s text-red-600">
          {state}
          <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>
        </div>
      ) : items.length === 0 ? (
        <p className="type-body-r-s text-muted">{empty}</p>
      ) : (
        items.map((item) => (
          <ChoiceCard key={item.id} name={name} value={item.id} checked={selected === item.id} onSelect={() => onSelect(item.id)} icon={<LayoutTemplateIcon />} title={item.title} hint={item.hint} />
        ))
      )}
    </fieldset>
  );
}
