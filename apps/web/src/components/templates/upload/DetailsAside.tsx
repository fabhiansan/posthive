import { useEffect, useMemo, useState } from "react";
import { EyeOffIcon } from "lucide-react";
import { PlatformIcon } from "@/components/PlatformIcon";
import { cn } from "@/lib/cn";
import { platformLabel } from "@/lib/platforms";
import { formatText } from "@/lib/template-library";
import type { TemplateFormat, TemplatePlatform } from "@/lib/templates";
import type { Info } from "./TemplateInfoStep";
import { EmptyWell } from "./UploadSummaryCard";

const Chip = ({ children }: { children: React.ReactNode }) => (
  <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-neutral-50 px-3 py-1 type-body-m-xs text-neutral-800">{children}</span>
);

/** The strip at the top of the details step: what the template is now (a new one is always a hidden draft) and where it comes from. */
export function TemplateMetaStrip({ source, platforms }: { source: string; platforms: readonly TemplatePlatform[] }) {
  return (
    <div className="card flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-4">
      <Chip>Template: Draft</Chip>
      <Chip><EyeOffIcon aria-hidden className="size-3.5" />Visibility: Hidden from Marketing</Chip>
      <Chip>Source: {source}</Chip>
      {platforms.length > 0 && (
        <span className="ml-auto flex items-center gap-2" aria-label={`Platforms: ${platforms.map(platformLabel).join(", ")}`}>
          {platforms.map((p) => <span key={p} className="flex size-9 items-center justify-center rounded-lg bg-neutral-50" title={platformLabel(p)}><PlatformIcon platform={p} size={20} /></span>)}
        </span>
      )}
    </div>
  );
}

/** What Marketing would see in "Choose template": the cover, the name and a line of what it is, under a tab for each platform. */
export function MarketingPreviewCard({ info, deckSlides }: { info: Info; deckSlides: number | null }) {
  const [tab, setTab] = useState<TemplatePlatform | null>(null);
  const active = tab && info.platforms.includes(tab) ? tab : info.platforms[0] ?? null;
  const cover = useMemo(() => (info.cover ? URL.createObjectURL(info.cover) : null), [info.cover]);
  useEffect(() => () => { if (cover) URL.revokeObjectURL(cover); }, [cover]);
  const format = deckSlides !== null ? "carousel" : info.format;
  const slides = deckSlides ?? (info.slides.trim() ? Number(info.slides) : null);
  const line = [info.type.pillar, formatText({ format: (format || null) as TemplateFormat | null, slides })].filter(Boolean).join(" · ");

  return (
    <section aria-label="Marketing preview" className="card flex min-w-0 flex-col gap-4 p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="type-body-sb-m text-fg">D · Marketing preview</h2>
        <p className="whitespace-nowrap type-body-r-xs text-muted">How it appears in Choose Template</p>
      </div>
      {active && (
        <div role="tablist" aria-label="Platform" className="flex gap-2">
          {info.platforms.map((p) => (
            <button key={p} role="tab" type="button" aria-selected={p === active} onClick={() => setTab(p)} className={cn("chip", p === active && "chip-active")}>
              {platformLabel(p)}
            </button>
          ))}
        </div>
      )}
      <div role={active ? "tabpanel" : undefined} aria-label={active ? `${platformLabel(active)} preview` : undefined} className="flex flex-col gap-3">
        {cover ? (
          <div className="flex aspect-4/5 w-full items-center justify-center overflow-hidden rounded-xl bg-neutral-50">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={cover} alt="Cover image" className="size-full object-contain" />
          </div>
        ) : (
          <EmptyWell>Add a cover image to see it here</EmptyWell>
        )}
        <div>
          {active && <p className="type-body-r-xs text-muted">Shown on {platformLabel(active)}</p>}
          <p className="break-words type-body-sb-s text-fg">{info.type.category ?? "Untitled template"}</p>
          <p className="type-body-r-xs text-muted">{line || "No pillar or format yet"}</p>
          {info.caption.trim() && <p className="mt-2 line-clamp-3 type-body-r-xs text-muted">{info.caption}</p>}
        </div>
      </div>
    </section>
  );
}
