import { DownloadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PLATFORMS, PLATFORM_NAME, type PlatformFilter } from "@/lib/analytics-overview";
import { PlatformDot } from "./PlatformDot";

// The tabs the design draws. Overview, Posts, Pillar & format and Mirroring exist; the others are shown so the page looks like the design, but cannot be opened.
export type AnalyticsTab = "overview" | "posts" | "pillars" | "mirroring";
const OPEN: readonly string[] = ["overview", "posts", "pillars", "mirroring"];
const TABS = [
  { value: "overview", label: "Overview" },
  { value: "posts", label: "Posts" },
  { value: "pillars", label: "Pillar & format" },
  { value: "mirroring", label: "Mirroring" },
  { value: "audience", label: "Audience" },
] as const;

type Props = {
  tab: AnalyticsTab;
  onTab: (tab: AnalyticsTab) => void;
  platform: PlatformFilter;
  onPlatform: (platform: PlatformFilter) => void;
  /** The month on screen, and the months that can be picked (newest first). */
  month: string;
  months: Array<{ key: string; label: string }>;
  /** False until the server has said which months exist. */
  canPickMonth: boolean;
  onMonth: (month: string) => void;
  /** Saves what is on the screen as a CSV. Without numbers on screen there is nothing to save. */
  onExport?: () => void;
  canExport: boolean;
  /** false on a tab that always compares both platforms (Mirroring): the switch would mean nothing there. */
  showPlatform?: boolean;
};

/**
 * The tab group, the platform switch, the period and Export: one row under the page title, as in the design. When the row is too
 * narrow, the controls move under the tabs as one group (Export stays next to the period) instead of squeezing the tabs.
 * Every control is 44px high, as in the design.
 */
export function AnalyticsControls({ tab, onTab, platform, onPlatform, month, months, canPickMonth, onMonth, onExport, canExport, showPlatform = true }: Props) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Tabs value={tab} onValueChange={(v) => OPEN.includes(v) && onTab(v as AnalyticsTab)} className="min-w-0 max-w-full">
        {/* justify-start: a centred row that is too wide spills off the left, where it cannot be scrolled to */}
        <TabsList aria-label="Analytics sections" className="h-11 max-w-full justify-start overflow-x-auto [scrollbar-width:none]">
          {TABS.map((t) => (
            <TabsTrigger key={t.value} value={t.value} disabled={!OPEN.includes(t.value)} className="shrink-0 self-stretch px-4">
              {t.label}
              {!OPEN.includes(t.value) && <span className="type-body-sb-xxs text-neutral-500">Soon</span>}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className="flex flex-wrap items-center gap-3">
        {showPlatform && (
          <ToggleGroup type="single" variant="pill" value={platform} onValueChange={(v) => v && onPlatform(v as PlatformFilter)} aria-label="Platform">
            <ToggleGroupItem value="all" size="lg" className="py-1.25">All platforms</ToggleGroupItem>
            {PLATFORMS.map((p) => (
              <ToggleGroupItem key={p} value={p} size="lg" className="py-1.25">
                <PlatformDot platform={p} />
                {PLATFORM_NAME[p]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}

        <label className="flex h-11 items-center gap-1 rounded-xl border border-border bg-surface pl-3 type-body-r-s text-muted">
          Period:
          <NativeSelect aria-label="Period" value={month} disabled={!canPickMonth} onChange={(e) => onMonth(e.target.value)} containerClassName="w-auto" className="rounded-l-none border-0 bg-transparent pl-1 type-body-sb-s text-fg">
            {months.map((m) => (
              <option key={m.key} value={m.key}>{m.label}</option>
            ))}
          </NativeSelect>
        </label>

        <Button variant="olive" className="h-11" disabled={!canExport || !onExport} onClick={onExport}>
          <DownloadIcon />
          Export
        </Button>
      </div>
    </div>
  );
}
