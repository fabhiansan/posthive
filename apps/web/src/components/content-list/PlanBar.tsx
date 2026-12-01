import Link from "next/link";
import { CloudUploadIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/cn";
import type { QuarterPill } from "@/lib/content-list";
import { quarterLabel } from "@/lib/quarter";

type Props = {
  quarters: QuarterPill[];
  /** The quarter on screen; null while the list is about one plan (no pill is lit). */
  active: string | null;
  onPick: (quarter: string) => void;
  /** Marketing makes content: the two buttons are theirs. */
  canWrite: boolean;
};

/** "Plan  [Q4 2026 60] [Q3 2026 48] …  Import plan  Add content": one pill per quarter, the newest on the left. */
export function PlanBar({ quarters, active, onPick, canWrite }: Props) {
  return (
    <Card className="flex-col items-stretch gap-3 px-5 py-4 lg:flex-row lg:items-center lg:gap-4">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
        <span className="type-body-m-s text-muted-foreground">Plan</span>
        <ToggleGroup type="single" value={active ?? ""} onValueChange={onPick} aria-label="Quarter" className="min-w-0">
          {quarters.map((q) => (
            <ToggleGroupItem key={q.key} value={q.key} variant="pill" aria-label={`${quarterLabel(q.key)}, ${q.count} ${q.count === 1 ? "post" : "posts"}`} className="gap-2.5 bg-neutral-100 px-4 py-2 type-body-sb-s text-fg">
              {quarterLabel(q.key)}
              <span className={cn("min-w-6 rounded-full px-1.5 text-center type-body-sb-xxs tabular-nums", q.key === active ? "bg-surface text-fg" : "bg-brand-500 text-neutral-950")}>{q.count}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {canWrite && (
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button asChild variant="olive">
            <Link href="/jobs/import">
              <CloudUploadIcon />
              Import plan
            </Link>
          </Button>
          <Button asChild>
            <Link href="/compose">
              <PlusIcon />
              Add content
            </Link>
          </Button>
        </div>
      )}
    </Card>
  );
}
