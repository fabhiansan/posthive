import type { ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, EyeIcon, FileTextIcon, HeartIcon, InfoIcon, PercentIcon, UserIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import {
  PLATFORMS, PLATFORM_NAME, changeBadge, formatCount, formatFollowers, formatRate, postsDelta,
  type AnalyticsPlatform, type ApiOverview, type Badge,
} from "@/lib/analytics-overview";
import { PlatformDot } from "./PlatformDot";

const TREND_STYLE: Record<Badge["tone"], string> = {
  up: "bg-green-50 text-green-700",
  down: "bg-red-50 text-red-600",
  flat: "bg-neutral-50 text-muted",
  none: "bg-neutral-50 text-muted",
};

function Trend({ badge, compareLabel }: { badge: Badge; compareLabel: string }) {
  return (
    <p className="flex flex-wrap items-center gap-2">
      <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 type-body-sb-xxs", TREND_STYLE[badge.tone])}>
        {badge.tone === "up" && <ArrowUpIcon aria-hidden="true" className="size-3" />}
        {badge.tone === "down" && <ArrowDownIcon aria-hidden="true" className="size-3" />}
        <span className="sr-only">{badge.tone === "up" ? "Up " : badge.tone === "down" ? "Down " : ""}</span>
        {badge.text}
      </span>
      <span className="type-body-r-xs text-muted">vs {compareLabel}</span>
    </p>
  );
}

/** One line per platform under a card: "● Instagram 14,520". `shown` are the platforms the page is about. */
function Split({ shown, value }: { shown: readonly AnalyticsPlatform[]; value: (p: AnalyticsPlatform) => string }) {
  return (
    <ul className="mt-auto space-y-1.5 border-t border-border pt-3">
      {shown.map((p) => (
        <li key={p} className="flex items-center gap-2 type-body-r-s text-fg">
          <PlatformDot platform={p} />
          {PLATFORM_NAME[p]} <span className="tabular-nums">{value(p)}</span>
        </li>
      ))}
    </ul>
  );
}

function Card({ icon, label, info, children }: { icon: ReactNode; label: string; info?: string; children: ReactNode }) {
  return (
    <article aria-label={label} className="flex min-h-56 flex-col gap-3 rounded-2xl border border-border bg-surface p-5">
      <header className="flex items-center gap-2.5 text-muted">
        <span aria-hidden="true" className="grid size-8 place-items-center rounded-full bg-neutral-50 text-fg [&_svg]:size-4">{icon}</span>
        <h3 className="type-body-r-s">{label}</h3>
        {info && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label={`About ${label}`} className="ml-auto cursor-pointer rounded-full text-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring/40">
                <InfoIcon aria-hidden="true" className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{info}</TooltipContent>
          </Tooltip>
        )}
      </header>
      {children}
    </article>
  );
}

const BIG = "type-display-m-6 tabular-nums text-fg";

const ENGAGEMENT_INFO = "Instagram: likes + comments + shares + saves. LinkedIn: reactions + comments + shares + clicks. The two are added, but the platforms count differently.";
const RATE_INFO = "Engagement divided by reach, from this month's totals. Each platform measures it its own way, so the two are not combined.";
const FOLLOWERS_INFO = "People who started following in this period. People who stopped following are not taken off.";

/** The five cards of the Overview. With one platform picked the rate is one number; with both it says "Per platform". */
export function KpiCards({ data }: { data: ApiOverview }) {
  const { cards } = data;
  const shown: readonly AnalyticsPlatform[] = data.platform === "all" ? PLATFORMS : [data.platform];
  const cmp = data.compare.label;
  const perPlatform = (map: Partial<Record<AnalyticsPlatform, number | null>>, fmt: (n: number | null) => string) => (p: AnalyticsPlatform) => fmt(map[p] ?? null);

  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
      <Card icon={<EyeIcon />} label="Total views">
        <p className={BIG}>{formatCount(cards.views.total)}</p>
        <Trend badge={changeBadge(cards.views.change)} compareLabel={cmp} />
        <Split shown={shown} value={perPlatform(cards.views.byPlatform, formatCount)} />
      </Card>

      <Card icon={<HeartIcon />} label="Total engagement" info={ENGAGEMENT_INFO}>
        <p className={BIG}>{formatCount(cards.engagement.total)}</p>
        <Trend badge={changeBadge(cards.engagement.change)} compareLabel={cmp} />
        <Split shown={shown} value={perPlatform(cards.engagement.byPlatform, formatCount)} />
      </Card>

      <Card icon={<PercentIcon />} label="Engagement rate" info={RATE_INFO}>
        {data.platform === "all" ? (
          <div>
            <p className="type-head-sb-4 text-fg">Per platform</p>
            <p className="mt-1 type-body-r-xs text-muted">Not combined — definitions differ</p>
          </div>
        ) : (
          <p className={BIG}>{formatRate(cards.engagementRate.total)}</p>
        )}
        <Split shown={shown} value={perPlatform(cards.engagementRate.byPlatform, formatRate)} />
      </Card>

      <Card icon={<UserIcon />} label="New followers" info={FOLLOWERS_INFO}>
        <p className={BIG}>{formatFollowers(cards.followers.total)}</p>
        <Trend badge={changeBadge(cards.followers.change)} compareLabel={cmp} />
        <Split shown={shown} value={perPlatform(cards.followers.byPlatform, formatFollowers)} />
      </Card>

      <Card icon={<FileTextIcon />} label="Posts published">
        <p className={BIG}>{cards.posts.total}</p>
        <Trend badge={postsDelta(cards.posts.delta)} compareLabel={cmp} />
        {data.platform === "all" ? (
          <ul className="mt-auto space-y-1.5 border-t border-border pt-3">
            <li className="flex items-center gap-2 type-body-r-s text-fg"><span aria-hidden="true" className="size-2 rounded-full bg-neutral-300" />On both platforms: <span className="tabular-nums">{cards.posts.both}</span></li>
            <li className="flex items-center gap-2 type-body-r-s text-fg"><span aria-hidden="true" className="size-2 rounded-full bg-neutral-300" />One platform: <span className="tabular-nums">{cards.posts.one}</span></li>
          </ul>
        ) : (
          <Split shown={shown} value={(p) => String(cards.posts.byPlatform[p] ?? 0)} />
        )}
      </Card>
    </div>
  );
}
