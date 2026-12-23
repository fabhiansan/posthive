import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/*
 * The app screens drawn inside Section 3's browser frame, measured from the designer's
 * Section-3-*.svg files (920 x 624 frame, 904 x 566 app area). Pictures only: the caller
 * hides them from screen readers, and nothing in here is a real control.
 */

const MUTED = "text-[#8C8668]";
const INK = "text-[#282202]";
const LINE = "border-[#E4E1D3]";

export function BrowserFrame({ url, children }: { url: string; children: ReactNode }) {
  return (
    <div data-story-mockup aria-hidden="true" className="w-230 rounded-[18px] bg-white/60 p-2 shadow-[0_30px_60px_rgba(40,34,2,0.18)]">
      <div className="overflow-hidden rounded-[10px]">
        <div className="flex h-10.5 items-center gap-1.5 bg-[#FAF8F0] px-3.5">
          {[0, 1, 2].map((i) => <span key={i} className="size-2.25 rounded-full bg-neutral-100" />)}
          <span className={cn("ml-3 flex h-6.25 w-42.5 items-center justify-center rounded-[7.5px] border bg-white text-[11px] text-neutral-600", LINE)}>{url}</span>
        </div>
        <div className="flex h-[566px] bg-neutral-50">{children}</div>
      </div>
    </div>
  );
}

const NAV = ["Dashboard", "Import plan", "Content list", "My task", "Templates", "Platform"];

/** The dark app sidebar of the Import, Review and calendar screens. */
export function AppSidebar({ active }: { active: string }) {
  return (
    <div className="flex w-37 shrink-0 flex-col bg-[#4A4005] px-2 pt-4 pb-3.5">
      <p className="px-2 font-heading text-lg leading-none font-bold text-brand-500">LILT</p>
      <ul className="mt-6.5 space-y-1.5">
        {NAV.map((n) => (
          <li key={n} className={cn("flex h-7 items-center gap-2 rounded-[7px] px-2 text-[10.5px]", n === active ? "bg-black/22 font-semibold text-brand-500" : "text-[#EDE6C8]")}>
            <span className={cn("size-2 rounded-xs bg-brand-500", n !== active && "opacity-50")} />
            {n}
          </li>
        ))}
      </ul>
      <span className="mt-auto flex h-7.5 items-center justify-center rounded-md bg-white/18 text-[9px] font-semibold text-white">+ Add account</span>
    </div>
  );
}

/** Breadcrumb, title, line and the avatar every app screen opens with. */
function ScreenHead({ crumb, title, sub }: { crumb: string; title: string; sub: string }) {
  return (
    <div className="relative">
      <p className={cn("text-[9px]", MUTED)}>Content workspace / {crumb}</p>
      <p className={cn("mt-1.5 text-[22px] leading-6.5", INK)}>{title}</p>
      <p className={cn("mt-0.5 text-[10px]", MUTED)}>{sub}</p>
      <span className={cn("absolute top-0 right-0 grid size-7.5 place-items-center rounded-full bg-brand-500 text-[9px] font-bold", INK)}>PA</span>
    </div>
  );
}

function LinkedInMark({ small }: { small?: boolean }) {
  return (
    <span className={cn("grid shrink-0 place-items-center bg-[#0A66C2] font-bold text-white", small ? "size-3 rounded-[4px] text-[6.5px]" : "size-4 rounded-[5px] text-[8px]")}>
      in
    </span>
  );
}

function InstagramMark({ small }: { small?: boolean }) {
  return (
    <span className={cn("grid shrink-0 place-items-center bg-linear-to-br from-[#F77737] to-[#C13584]", small ? "size-3 rounded-[4px]" : "size-4 rounded-[5px]")}>
      <span className={cn("rounded-full border-white", small ? "size-1.5 border" : "size-2 border-[1.5px]")} />
    </span>
  );
}

function Check({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 12 12" className={cn("size-2.5", className)} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 6.2 5 8.5l4.5-5" />
    </svg>
  );
}

const STATUS = {
  Ready: "bg-[#E3F4EA] text-[#1E8A4F]",
  Duplicate: "bg-[#FFF1C7] text-[#8A6A00]",
  Invalid: "bg-[#FDE4E1] text-[#D43C2F]",
} as const;

const ROWS: { title: string; date: string; platform: "linkedin" | "instagram"; status: keyof typeof STATUS }[] = [
  { title: "When Environmental Data Leads to Enforcement", date: "07 Mar · 08:00", platform: "linkedin", status: "Ready" },
  { title: "Dari Peta ke Keputusan: Spatial Decision Support", date: "10 Mar · 09:00", platform: "linkedin", status: "Duplicate" },
  { title: "Geospatial Technology in Indonesia", date: "12 Mar · 10:00", platform: "linkedin", status: "Ready" },
  { title: "Peran Routing & Summary Analysis", date: "Missing", platform: "instagram", status: "Invalid" },
  { title: "Braga's Backcasting 2026", date: "19 Mar · 12:00", platform: "instagram", status: "Ready" },
  { title: "Platform Geospatial Dashboard di Indonesia", date: "24 Mar · 09:00", platform: "linkedin", status: "Ready" },
];

type Stat = { n: string; label: string; tone: string };

const STATS: Stat[] = [
  { n: "74", label: "Total rows", tone: INK },
  { n: "60", label: "Valid", tone: "text-[#1E8A4F]" },
  { n: "6", label: "Invalid", tone: "text-[#D43C2F]" },
  { n: "8", label: "Duplicate", tone: "text-[#8A6A00]" },
];

const CARD = "rounded-[10px] bg-white";

function StatRow({ stats, height }: { stats: Stat[]; height: string }) {
  return (
    <div className="mt-2 grid grid-cols-4 gap-2.5">
      {stats.map((s) => (
        <div key={s.label} className={cn(CARD, height, "px-3.5 pt-2")}>
          <p className={cn("text-[22px] leading-6.5", s.tone)}>{s.n}</p>
          <p className={cn("text-[9px]", MUTED)}>{s.label}</p>
        </div>
      ))}
    </div>
  );
}
const COLS = "grid grid-cols-[26px_330px_138px_116px_1fr] items-center";

export function ImportScreen() {
  return (
    <>
      <AppSidebar active="Import plan" />
      <div className="flex flex-1 flex-col pt-3.5 pr-4 pb-2 pl-4.5">
        <ScreenHead crumb="Import plan" title="Review rows" sub="Check every record before it's added. Nothing is discarded without your say." />

        <div className={cn(CARD, "mt-3 flex h-10.5 items-center gap-3 px-4 text-[10.5px] font-semibold", INK)}>
          <span className="grid size-5 place-items-center rounded-full bg-[#4A4005] text-white"><Check /></span>
          Upload file
          <span className="h-0.5 flex-1 bg-[#4A4005]" />
          <span className="grid size-5 place-items-center rounded-full bg-brand-500 text-[9px]">2</span>
          Review
          <span className="h-0.5 flex-1 bg-[#E4E1D3]" />
          <span className={cn("flex items-center gap-2 font-normal", MUTED)}>
            <span className="grid size-5 place-items-center rounded-full bg-neutral-50 text-[9px]">3</span>Import
          </span>
        </div>

        <div className={cn(CARD, "mt-2 flex h-11.5 items-center gap-3 px-3")}>
          <span className="grid size-7 place-items-center rounded-md bg-[#E3F4EA] text-[8px] font-bold text-[#1E8A4F]">XLS</span>
          <div className="flex-1">
            <p className={cn("text-[11px] font-medium", INK)}>_2026 Content Marketing Plan Braga - Caption.xlsx</p>
            <p className={cn("text-[8.5px]", MUTED)}>312 KB · Header detected on row 4 · 74 rows</p>
          </div>
          <span className={cn("flex h-6.25 items-center rounded-[5.5px] border px-3 text-[9px] font-semibold", LINE, INK)}>Replace file</span>
        </div>

        <StatRow stats={STATS} height="h-14.5" />

        <div className={cn(CARD, "mt-2 overflow-hidden")}>
          <div className={cn(COLS, "h-8 border-b px-3.5 text-[9px]", LINE, MUTED)}>
            <span />
            <span>Content title</span>
            <span>Post date</span>
            <span>Platform</span>
            <span className="pl-1">Status</span>
          </div>
          {ROWS.map((r) => (
            <div key={r.title} className={cn(COLS, "h-9.5 border-b px-3.5 text-[10px] last:border-0", LINE, INK, r.status === "Invalid" && "bg-[#FFF4F0]")}>
              <span className={cn("grid size-3.5 place-items-center rounded", r.status === "Ready" ? "bg-brand-500" : "bg-[#A9A58D]")}>
                {r.status === "Ready" && <Check className="size-2" />}
              </span>
              <span>{r.title}</span>
              <span className={cn(r.date === "Missing" && "text-[#D43C2F]")}>{r.date}</span>
              <span className="pl-2">{r.platform === "linkedin" ? <LinkedInMark /> : <InstagramMark />}</span>
              <span className={cn("grid h-5 w-16 place-items-center rounded-full text-[8px] font-semibold", STATUS[r.status])}>{r.status}</span>
            </div>
          ))}
        </div>

        <div className={cn(CARD, "mt-2 flex h-9.5 items-center justify-between pr-2.5 pl-3.5")}>
          <p className={cn("text-[9px]", MUTED)}>60 of 74 rows selected · 6 invalid · 8 duplicates skipped</p>
          <span className={cn("grid h-6.5 w-29 place-items-center rounded-md bg-brand-500 text-[9.5px] font-semibold", INK)}>Import 60 rows</span>
        </div>
      </div>
    </>
  );
}

const TOOLS = [
  <path key="s" d="M4 3l9 4-4 1.5L7.5 13z" />,
  <rect key="r" x="3.5" y="3.5" width="9" height="9" rx="0.5" />,
  <circle key="c" cx="8" cy="8" r="4.5" />,
  <path key="t" d="M4 4h8M8 4v9" />,
  <g key="i"><rect x="3" y="3.5" width="10" height="9" rx="1" /><path d="m3.5 11 3-3 2 2 1.5-1.5 2.5 2.5" /></g>,
];

const LAYERS = [
  { name: "Subhead", icon: "T" },
  { name: "Brand", icon: "T" },
  { name: "Background", icon: "□" },
];

const SUGGESTIONS = [
  { text: "Environmental data only matters when someone acts on it.", applied: true },
  { text: "Monitoring finds the problem. Enforcement fixes it." },
  { text: "When data leads to action, regions change." },
];

export function CanvasScreen() {
  return (
    <div className="flex flex-1 flex-col bg-white">
      <div className={cn("flex h-11 shrink-0 items-center border-b px-2.5", LINE)}>
        <span className={cn("grid h-6.5 w-11.5 place-items-center rounded-md bg-neutral-50 text-[10px]", INK)}>← P</span>
        <span className={cn("ml-3 text-[11px] font-semibold", INK)}>Untitled design</span>
        <div className={cn("ml-[96px] flex items-center gap-1", INK)}>
          {TOOLS.map((t, i) => (
            <span key={i} className={cn("grid size-6.5 place-items-center rounded-md", i === 0 && "bg-[#FFF4CC]")}>
              <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round">{t}</svg>
            </span>
          ))}
        </div>
        <span className={cn("ml-auto grid h-7 w-20 place-items-center rounded-md bg-brand-500 text-[10px] font-semibold", INK)}>↓ Export</span>
      </div>

      <div className="flex flex-1">
        <div className="w-37.5 shrink-0 px-2 pt-4">
          <p className={cn("px-2 text-[10px] font-semibold", INK)}>Layers</p>
          <p className={cn("mt-3 flex h-6.75 items-center gap-2.5 rounded-[6.5px] border border-brand-500 bg-[#FFFCEB] px-2.5 text-[10.5px] font-medium", INK)}>
            T<span className="flex-1">Headline</span>
            <span className="rounded bg-[#FFF1B8] px-1.5 text-[7.5px] leading-4 font-semibold">✦ AI</span>
          </p>
          {LAYERS.map((l) => (
            <p key={l.name} className={cn("mt-1.25 flex h-6.75 items-center gap-2.5 px-2.5 text-[10.5px]", MUTED)}>
              <span className={INK}>{l.icon}</span>{l.name}
            </p>
          ))}
        </div>

        <div className="relative flex-1 bg-neutral-50">
          <div className="absolute top-15.5 left-15 size-97 rounded-xs bg-[#362102] px-7.75 pt-7.75 shadow-[0_10px_30px_rgba(40,34,2,0.25)]">
            <span className="inline-block rounded-[3.5px] border border-brand-500 px-2 text-[8px] leading-4 font-semibold tracking-wide text-brand-500">ENVIRONMENTAL INSIGHT</span>
            <div className="relative mt-3 border-[1.5px] border-brand-500 py-0.5 pr-2 pl-1">
              {["top-0 left-0", "top-0 right-0", "bottom-0 left-0", "bottom-0 right-0"].map((c) => (
                <span key={c} className={cn("absolute size-2 -translate-1/2 rounded-[1px] border-[1.5px] border-brand-500 bg-white", c, c.includes("right") && "translate-x-1/2", c.includes("bottom") && "translate-y-1/2")} />
              ))}
              <p className="text-[28px] leading-8.5 font-medium text-white">Environmental data only matters when someone acts on it.</p>
            </div>
            <p className="mt-9 text-[11px] leading-4.5 text-white/85">Most regional monitoring fails not for lack of data — it fails because no one acts on it in time.</p>
            <p className="absolute bottom-7.5 left-7.75 text-[10px] font-medium text-brand-500">braga.geo</p>
            <span className="absolute bottom-6.5 left-32.5 flex h-7 w-32 items-center justify-center gap-1 rounded-full bg-[#1C1B22] text-[9px] font-semibold text-white">
              <Check className="size-2" />Headline updated
            </span>
          </div>
          <span className={cn("absolute bottom-4.75 left-53.5 grid h-6 w-20 place-items-center rounded-full bg-white text-[9px]", MUTED)}>−&nbsp;&nbsp;100%&nbsp;&nbsp;+</span>
        </div>

        <div className={cn("w-61.5 shrink-0 border-l", LINE)}>
          <div className={cn("grid h-9.25 grid-cols-2 border-b text-center text-[10.5px]", LINE)}>
            <span className={cn("grid place-items-center", MUTED)}>Properties</span>
            <span className={cn("grid place-items-center border-b-[3px] border-brand-500 font-semibold", INK)}>✦ AI Generate</span>
          </div>
          <div className="px-3 pt-2.5">
            <div className="grid h-7 grid-cols-2 rounded-lg bg-neutral-50 p-0.5 text-center text-[9.5px]">
              <span className={cn("grid place-items-center rounded-md bg-white font-semibold", INK)}>T&nbsp;&nbsp;Text</span>
              <span className={cn("grid place-items-center", MUTED)}>Image</span>
            </div>
            <p className={cn("mt-3.5 text-[8.5px]", MUTED)}>What should it say?</p>
            <p className={cn("mt-1 h-12.75 rounded-[7.5px] border px-2.5 py-1.5 text-[9px] leading-3.5", LINE, INK)}>
              Short headline for a carousel: how environmental data leads to enforcement action
            </p>
            <div className={cn("mt-2.5 flex gap-1 text-[8.5px] font-semibold", INK)}>
              {["Headline", "Caption", "CTA", "Hashtags"].map((c, i) => (
                <span key={c} className={cn("flex h-5.25 items-center rounded-full border px-2.5", i === 0 ? "border-brand-500 bg-[#FFF1B8]" : LINE)}>{c}</span>
              ))}
            </div>
            <span className={cn("mt-2.5 grid h-8 place-items-center rounded-lg bg-brand-500 text-[10px] font-semibold", INK)}>✦ Generate text</span>
            <p className="mt-3.5 flex items-center justify-between">
              <span className={cn("text-[10px] font-semibold", INK)}>3 suggestions</span>
              <span className={cn("text-[8.5px]", MUTED)}>↻ Regenerate</span>
            </p>
            {SUGGESTIONS.map((s, i) => (
              <div key={i} className={cn("mt-2.25 flex h-19.25 flex-col rounded-[9.5px] border px-3 pt-2.5 pb-1.5", s.applied ? "border-brand-500 bg-[#FFFCEB]" : cn("bg-white", LINE))}>
                <p className={cn("text-[9.5px] leading-3.5", INK)}>{s.text}</p>
                <p className="mt-auto flex items-center justify-between">
                  <span className={cn("text-[8px]", MUTED)}>Option {i + 1}</span>
                  <span className={cn("flex h-5 w-21.25 items-center justify-center gap-1 rounded-[5.5px] border border-brand-500 bg-[#FFF1B8] text-[8.5px] font-semibold", INK)}>
                    {s.applied ? <><Check className="size-2" />Applied</> : "Apply to layer"}
                  </span>
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

const FIELD = cn("rounded-[5.5px] border bg-[#F4F3EC] px-2 pt-1.5", LINE);

const REVIEW_FIELDS = [
  { label: "Content title", value: "When Environmental Data Leads to Enforcement", height: "h-11.75" },
  { label: "Caption", value: "Most regional monitoring fails not for lack of data — it fails because no one acts on it in time.", height: "h-16.25" },
  { label: "Publishing", value: "LinkedIn · Instagram · Sat, 07 Mar · 08:00", height: "h-11.25" },
];

/** My Task's review page: the submitted carousel, its fields, a comment box and the decision bar. */
export function ReviewScreen() {
  return (
    <>
      <AppSidebar active="My task" />
      <div className="flex flex-1 flex-col pt-3.5 pr-4 pb-2 pl-4.5">
        <ScreenHead crumb="Review" title="Review" sub="Submitted by Rina A. · Wed, 04 Mar 2026 · 10:12 · Designer" />

        <div className="mt-3 grid grid-cols-[448px_1fr] grid-rows-[226px_1fr] gap-2">
          <div className={cn(CARD, "row-span-2 flex flex-col rounded-xl px-4 pt-3.5 pb-2.5")}>
            <p className="flex items-baseline justify-between">
              <span className={cn("text-[11px] font-semibold", INK)}>Design preview</span>
              <span className={cn("text-[8.5px]", MUTED)}>LinkedIn · PDF · 5 pages</span>
            </p>
            <div className="relative mx-auto mt-3 size-70 rounded-xs bg-[#362102] px-5.5 pt-5.5">
              <span className="inline-block rounded-[3.5px] border border-brand-500 px-2 text-[6px] leading-3 font-semibold tracking-wide text-brand-500">ENVIRONMENTAL INSIGHT</span>
              <p className="mt-2.5 text-[22px] leading-6 font-medium text-white">Environmental data only matters when someone acts on it.</p>
              <p className="mt-7 text-[8px] leading-3.25 text-white/85">Most regional monitoring fails not for lack of data — it fails because no one acts on it in time.</p>
              <p className="absolute bottom-5.5 left-5.5 text-[7.5px] font-medium text-brand-500">braga.geo</p>
            </div>
            <div className="mt-3.5 flex justify-center gap-1.5">
              {[1, 2, 3, 4, 5].map((n) => (
                <span key={n} className={cn("grid h-10.5 w-8.5 place-items-center rounded-[5px] bg-[#362102] text-[9px] font-semibold text-white", n === 1 && "border-2 border-brand-500")}>{n}</span>
              ))}
            </div>
            <p className={cn("mt-auto text-[8.5px]", MUTED)}>Page 1 / 5 · env-enforcement-carousel.pdf · 1.2 MB</p>
          </div>

          <div className={cn(CARD, "rounded-xl px-3 pt-3.5")}>
            <p className={cn("text-[11px] font-semibold", INK)}>Content</p>
            {REVIEW_FIELDS.map((f, i) => (
              <div key={f.label} className={cn(FIELD, f.height, i === 0 ? "mt-2.5" : "mt-2")}>
                <p className={cn("text-[7.5px]", MUTED)}>{f.label}</p>
                <p className={cn("mt-1 text-[9px] leading-3.25", INK)}>{f.value}</p>
              </div>
            ))}
          </div>

          <div className={cn(CARD, "flex flex-col rounded-xl px-3 pt-3.5 pb-2")}>
            <p className={cn("text-[11px] font-semibold", INK)}>Comment</p>
            <div className={cn(FIELD, "mt-2.5 h-29.75")}>
              <p className={cn("text-[7.5px]", MUTED)}>Comment for Marketing (required to reject)</p>
              <p className={cn("mt-1.5 text-[10px]", MUTED)}>Write feedback…</p>
            </div>
            <p className={cn("mt-auto text-[8px]", MUTED)}>Feedback stays attached to the post</p>
          </div>
        </div>

        <div className={cn(CARD, "mt-2 flex h-12 items-center gap-3 rounded-xl pr-3 pl-3.5")}>
          <p className={cn("flex-1 text-[9.5px]", MUTED)}>Only Admin can approve or reject</p>
          <span className="grid h-7.25 w-18.25 place-items-center rounded-[8.5px] border border-[#D43C2F] text-[9.5px] font-semibold text-[#D43C2F]">Reject</span>
          <span className={cn("grid h-7.5 w-21 place-items-center rounded-[9px] bg-brand-500 text-[9.5px] font-semibold", INK)}>Approve</span>
        </div>
      </div>
    </>
  );
}

const PLAN_STATS: Stat[] = [
  { n: "18", label: "Draft", tone: INK },
  { n: "9", label: "In review", tone: "text-[#8A6100]" },
  { n: "21", label: "Approved", tone: "text-[#1E8A4F]" },
  { n: "12", label: "Published", tone: "text-[#1E8A4F]" },
];

const CHIP_STATUS = {
  Published: "bg-[#E3F4EA] text-[#1E8A4F]",
  Approved: "bg-[#FFF1C7] text-[#8A6100]",
  "In review": "bg-[#E6EEFF] text-[#2F5BC4]",
  Draft: "bg-[#EFEDE3] text-[#8C8668]",
} as const;

type Chip = { time: string; title: string; platform: "linkedin" | "instagram"; status: keyof typeof CHIP_STATUS };

const CHIPS: Record<number, Chip> = {
  7: { time: "08:00", title: "Environmental data…", platform: "linkedin", status: "Published" },
  12: { time: "10:00", title: "Geospatial tech…", platform: "linkedin", status: "Published" },
  19: { time: "12:00", title: "Braga's Backcasting", platform: "instagram", status: "Approved" },
  24: { time: "09:00", title: "Geospatial dashboard", platform: "linkedin", status: "Approved" },
  26: { time: "15:00", title: "Reels: recap", platform: "instagram", status: "In review" },
  28: { time: "10:00", title: "Satellite imagery 101", platform: "linkedin", status: "Draft" },
};

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** March 2026 from Monday the 2nd, four weeks. */
const DAYS = Array.from({ length: 28 }, (_, i) => i + 2);

/** The Content List calendar (Publish), also the picture behind Done. */
export function CalendarScreen() {
  return (
    <>
      <AppSidebar active="Content list" />
      <div className="flex flex-1 flex-col pt-3.5 pr-4 pb-2 pl-4.5">
        <ScreenHead crumb="Content list" title="Content list" sub="60 posts imported from your quarterly plan, all on one calendar." />
        <StatRow stats={PLAN_STATS} height="h-14" />

        <div className={cn(CARD, "mt-2 flex-1 rounded-xl px-4.5 pt-2.75")}>
          <div className="flex h-5.5 items-center">
            <span className={cn("text-[12px] tracking-[0.2em]", INK)}>‹›</span>
            <span className={cn("ml-3 text-[13px] font-semibold", INK)}>March 2026</span>
            <span className={cn("ml-auto text-[9px]", MUTED)}>Day</span>
            <span className={cn("ml-5 text-[9px]", MUTED)}>Week</span>
            <span className={cn("ml-5 grid h-5.5 w-15 place-items-center rounded-full bg-brand-500 text-[9px] font-semibold", INK)}>Month</span>
          </div>
          <div className={cn("mt-2 grid h-5 grid-cols-7 items-center text-[8.5px]", MUTED)}>
            {WEEKDAYS.map((d) => <span key={d} className="pl-2">{d}</span>)}
          </div>
          <div className="mt-1 grid grid-cols-7 gap-0.5 border border-[#E4E1D3] bg-[#E4E1D3]">
            {DAYS.map((d) => {
              const c = CHIPS[d];
              return (
                <div key={d} className="h-20.5 bg-white px-1.25 pt-1.5">
                  <p className={cn("pl-1.5 text-[9px] leading-3", INK)}>{d}</p>
                  {c && (
                    <div className={cn("mt-1.5 h-13.25 rounded-[6.5px] border border-[#F1E4A8] bg-[#FFFCEB] px-1.25 pt-1.5 text-[8px]", INK)}>
                      <p className="flex items-center gap-1.5">
                        {c.platform === "linkedin" ? <LinkedInMark small /> : <InstagramMark small />}
                        {c.time}
                      </p>
                      <p className="mt-1 truncate text-[7.5px] leading-3">{c.title}</p>
                      <p className={cn("mt-1 grid h-3.5 w-14 place-items-center rounded-full text-[6.5px] font-semibold", CHIP_STATUS[c.status])}>{c.status}</p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}
