import Link from "next/link";
import { DownloadIcon, TrophyIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatCount, type OverviewContent } from "@/lib/analytics-overview";

const CHIP = "rounded-md bg-neutral-50 px-2.5 py-1 type-body-r-xs text-fg";

type Props = {
  kind: "top" | "bottom";
  items: OverviewContent[];
};

const COPY = {
  top: { title: "Top 5 contents", sub: "Highest engagement this period · what to repeat", icon: TrophyIcon, badge: "bg-green-50 text-green-700" },
  bottom: { title: "Bottom 5 contents", sub: "Lowest engagement this period · what to rethink", icon: DownloadIcon, badge: "bg-red-50 text-red-600" },
} as const;

/** Five contents with their engagement and views. A row opens the post in the Content List. */
export function TopBottomList({ kind, items }: Props) {
  const c = COPY[kind];
  const Icon = c.icon;
  return (
    <section aria-label={c.title} className="rounded-2xl border border-border bg-surface p-5">
      <header className="flex items-start gap-3">
        <Icon aria-hidden="true" className="mt-1 size-5 text-fg" />
        <div>
          <h2 className="type-head-sb-3 text-fg">{c.title}</h2>
          <p className="type-body-r-s text-muted">{c.sub}</p>
        </div>
      </header>
      <ol className="mt-4 divide-y divide-border">
        {items.map((item, i) => (
          <li key={item.id}>
            <Link href={`/jobs?open=${encodeURIComponent(item.id)}`} className="flex items-start gap-3 rounded-lg py-3 outline-none hover:bg-neutral-50 focus-visible:ring-2 focus-visible:ring-ring/40">
              <span aria-hidden="true" className={cn("grid size-8 shrink-0 place-items-center rounded-full type-body-sb-s", c.badge)}>{i + 1}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate type-body-sb-m text-fg">{item.title}</p>
                <p className="mt-2 flex flex-wrap items-center gap-2">
                  {item.pillar && <span className="rounded-md bg-brand-100 px-2.5 py-1 type-body-r-xs text-fg">{item.pillar}</span>}
                  {item.category && <span className={CHIP}>{item.category}</span>}
                  <span className="type-body-r-xs text-muted">{item.format} · {item.channels}</span>
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="type-body-sb-m tabular-nums text-fg">{formatCount(item.engagement)} eng.</p>
                <p className="type-body-r-xs tabular-nums text-muted">{formatCount(item.views)} views</p>
              </div>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
