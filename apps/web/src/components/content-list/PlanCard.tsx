import Link from "next/link";
import { FolderIcon, HistoryIcon } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { assetUrl } from "@/lib/api";
import type { PlanCardData } from "@/lib/content-list";
import { listDate } from "@/lib/content-list";
import { initialsOf, shortName } from "@/lib/dashboard-format";

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="type-body-r-xs text-neutral-500">{label}</p>
      <div className="mt-0.5 type-body-m-m text-fg">{children}</div>
    </div>
  );
}

/** The plan the list is about: its name and file, when and by whom it was imported, how many contents, and the way to Plan Quartal. */
export function PlanCard({ plan, canOpenHistory = true }: { plan: PlanCardData; canOpenHistory?: boolean }) {
  const by = plan.importedBy;
  return (
    <Card className="flex-col items-stretch gap-4 px-5 py-4 xl:flex-row xl:items-center xl:gap-6">
      <div className="flex min-w-0 flex-1 items-center gap-4">
        <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-bg text-muted-foreground">
          <FolderIcon className="size-5" />
        </span>
        <div className="min-w-0">
          <h2 className="truncate type-body-sb-l text-fg" title={plan.name}>
            {plan.name}
          </h2>
          <p className="mt-0.5 truncate type-body-r-xs text-muted-foreground" title={plan.fileName}>
            {plan.fileName}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
        <Fact label="Imported on">{listDate(plan.importedAt)}</Fact>
        <Fact label="Imported by">
          {by ? (
            <span className="flex items-center gap-2">
              <Avatar className="size-6">
                {by.avatarUrl && <AvatarImage src={assetUrl(by.avatarUrl)} alt="" />}
                <AvatarFallback className="bg-brand-500 text-neutral-950">{initialsOf(by.name)}</AvatarFallback>
              </Avatar>
              {shortName(by.name)}
            </span>
          ) : (
            "—"
          )}
        </Fact>
        <Fact label="Contents">{plan.count} {plan.count === 1 ? "content" : "contents"}</Fact>
        {canOpenHistory && (
          <Button asChild variant="secondary" className="border-neutral-500 text-neutral-600">
            <Link href={`/jobs/plans?viewing=${encodeURIComponent(plan.id)}`}>
              <HistoryIcon />
              Plan history
            </Link>
          </Button>
        )}
      </div>
    </Card>
  );
}
