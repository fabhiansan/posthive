import Link from "next/link";
import { ClockIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { bannerItems, syncLine, PLATFORM_NAME, type BannerItem, type BannerPlatform } from "@/lib/analytics-overview";
import { reconnectUrlOf } from "@/lib/platform-connect";
import { cn } from "@/lib/cn";

const DOT: Record<BannerItem["tone"], string> = {
  ok: "bg-green-500",
  warn: "bg-brand-500",
  bad: "bg-red-500",
  off: "bg-neutral-300",
};

type Props = {
  lastSyncedAt: string | null;
  platforms: BannerPlatform[];
  /** Reconnecting and connecting an account is for the people who manage accounts; everyone else only reads the state. */
  canManage: boolean;
};

/**
 * "Last synced …  ● Instagram connected  ● LinkedIn · access expires in 6 days   [Reconnect LinkedIn]": where the numbers come from and whether
 * they still flow. Shown only while an account needs the person (not connected, a personal LinkedIn profile, expiring, reconnect); when every
 * platform is healthy there is nothing to say, so nothing is drawn.
 */
export function SyncBanner({ lastSyncedAt, platforms, canManage }: Props) {
  const items = bannerItems(platforms);
  if (items.every((item) => item.tone === "ok")) return null;
  return (
    <section aria-label="Data sync" className="flex flex-col gap-3 rounded-2xl border border-brand-200 bg-brand-50 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2">
        <p className="flex items-center gap-2 type-body-r-s text-muted">
          <ClockIcon aria-hidden="true" className="size-4" />
          {syncLine(lastSyncedAt)}
        </p>
        {items.map((item) => (
          <p key={item.platform} className="flex items-center gap-2 type-body-sb-s text-fg">
            <span aria-hidden="true" className={cn("size-2 rounded-full", DOT[item.tone])} />
            {item.text}
          </p>
        ))}
      </div>
      {canManage && (
        <div className="flex shrink-0 flex-wrap gap-2">
          {items.filter((i) => i.action).map((item) =>
            item.action === "reconnect" ? (
              <Button key={item.platform} asChild variant="secondary" size="sm">
                <a href={reconnectUrlOf({ platform: item.platform, linkedinPage: true })}>Reconnect {PLATFORM_NAME[item.platform]}</a>
              </Button>
            ) : (
              <Button key={item.platform} asChild variant="secondary" size="sm">
                <Link href="/settings?tab=platform">{item.action === "page" ? "Connect a Company Page" : `Connect ${PLATFORM_NAME[item.platform]}`}</Link>
              </Button>
            ),
          )}
        </div>
      )}
    </section>
  );
}
