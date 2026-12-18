import { DownloadIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PLATFORMS, PLATFORM_NAME, type PlatformFilter } from "@/lib/analytics-overview";
import { PlatformDot } from "./PlatformDot";

// The tabs the design draws. Only Overview exists yet: the others are shown so the page looks like the design, but cannot be opened.
const TABS = [
  { value: "overview", label: "Overview" },
  { value: "posts", label: "Posts" },
  { value: "pillar", label: "Pillar & format" },
  { value: "mirroring", label: "Mirroring" },
  { value: "audience", label: "Audience" },
] as const;

type Props = {
  platform: PlatformFilter;
  onPlatform: (platform: PlatformFilter) => void;
  /** The month on screen, and the months that can be picked (newest first). */
  month: string;
  months: Array<{ key: string; label: string }>;
  onMonth: (month: string) => void;
  /** Saves what is on the screen as a CSV. Without numbers on screen there is nothing to save. */
  onExport: () => void;
  canExport: boolean;
};

/** The tab group, the platform switch and the period: the row under the page title. */
export function AnalyticsControls({ platform, onPlatform, month, months, onMonth, onExport, canExport }: Props) {
  return (
    <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
      <Tabs value="overview" className="min-w-0">
        <TabsList aria-label="Analytics sections" className="max-w-full overflow-x-auto">
          {TABS.map((t) => (
            <TabsTrigger key={t.value} value={t.value} disabled={t.value !== "overview"} className="px-4 py-2">
              {t.label}
              {t.value !== "overview" && <Badge variant="plain" className="px-1.5 py-0 type-body-sb-xxs">Soon</Badge>}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className="flex flex-wrap items-center gap-3">
        <ToggleGroup type="single" variant="pill" value={platform} onValueChange={(v) => onPlatform(v as PlatformFilter)} aria-label="Platform" className="rounded-full border border-border bg-surface p-1">
          <ToggleGroupItem value="all" size="lg">All platforms</ToggleGroupItem>
          {PLATFORMS.map((p) => (
            <ToggleGroupItem key={p} value={p} size="lg">
              <PlatformDot platform={p} />
              {PLATFORM_NAME[p]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <label className="flex items-center gap-2 rounded-xl border border-border bg-surface pl-3 type-body-r-s text-muted">
          Period:
          <NativeSelect aria-label="Period" value={month} onChange={(e) => onMonth(e.target.value)} containerClassName="w-auto" className="rounded-l-none border-0 bg-transparent type-body-sb-s">
            {months.map((m) => (
              <option key={m.key} value={m.key}>{m.label}</option>
            ))}
          </NativeSelect>
        </label>

        <Button variant="secondary" disabled={!canExport} onClick={onExport}>
          <DownloadIcon />
          Export
        </Button>
      </div>
    </div>
  );
}
