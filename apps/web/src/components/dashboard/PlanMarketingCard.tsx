import Link from "next/link";
import { CloudUploadIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { quarterMonths } from "@/lib/dashboard-format";
import { percentOf } from "./StatCard";
import type { PlanQuarter } from "./types";

type Props = {
  plan: PlanQuarter;
  /** The person writes posts (not the approvers when the workspace needs approval): without it there is no Add content or Import plan. */
  canWrite?: boolean;
};

/** The quarter's plan: how many of the planned posts are out, and the two ways to add more. */
export function PlanMarketingCard({ plan, canWrite = true }: Props) {
  const { label, planned, published } = plan;
  const hasPlan = planned > 0;
  const complete = hasPlan && published >= planned;
  return (
    <Card className="flex-col gap-4 px-5 py-4 xl:flex-row xl:items-center xl:gap-5">
      <div className="xl:shrink-0">
        <h2 className="whitespace-nowrap type-head-m-5 text-fg">Plan Marketing</h2>
        <p className="type-body-r-xs text-muted-foreground">{[label, quarterMonths(label)].filter(Boolean).join(" · ")}</p>
      </div>
      <div className="min-w-0 flex-1 space-y-2 xl:min-w-48">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="type-head-r-3 text-fg tabular-nums">{hasPlan ? published : planned}</span>
          <span className="type-body-r-xs text-muted-foreground">
            {hasPlan
              ? `/ ${planned} ${planned === 1 ? "post" : "posts"} published · ${complete ? `${label.split(" ")[0]} plan complete` : label}`
              : `posts planned in ${label}`}
          </span>
        </p>
        {hasPlan && <Progress value={percentOf(published, planned)} aria-label={`Posts published: ${published} of ${planned}`} />}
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
