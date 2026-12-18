import { cn } from "@/lib/cn";
import type { AnalyticsPlatform } from "@/lib/analytics-overview";

/** The platform's own colour, written out in full so Tailwind sees it (CLAUDE.md: platform-native colours are arbitrary classes). */
export const PLATFORM_DOT: Record<AnalyticsPlatform, string> = {
  instagram: "bg-[#e1306c]",
  linkedin: "bg-[#0077b5]",
};

/** The same colours for the chart's lines, which take a colour value and not a class. */
export const PLATFORM_HEX: Record<AnalyticsPlatform, string> = {
  instagram: "#e1306c",
  linkedin: "#0077b5",
};

export function PlatformDot({ platform, className }: { platform: AnalyticsPlatform; className?: string }) {
  return <span aria-hidden="true" className={cn("inline-block size-2 shrink-0 rounded-full", PLATFORM_DOT[platform], className)} />;
}
