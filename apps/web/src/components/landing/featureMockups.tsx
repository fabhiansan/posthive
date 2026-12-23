import type { ReactNode } from "react";
import { CheckIcon, PaperclipIcon, RotateCwIcon, SparklesIcon } from "lucide-react";
import { cn } from "@/lib/cn";

/*
 * The app pictures of the features panel: a 496 x 420 coloured stage, an app window cut off at its
 * right and bottom edges, and cards floating over it. Pictures only: hidden from screen readers,
 * nothing in here is a real control.
 */

const INK = "text-[#201F1C]";
const MUTED = "text-[#77756C]";

type StageProps = {
  /** The stage, window frame and bottom fade colours, as complete class names. */
  tone: { stage: string; frame: string; fade: string };
  children?: ReactNode;
  /** Cards floating over the window, placed against the stage. */
  overlay?: ReactNode;
};

function MockupStage({ tone, children, overlay }: StageProps) {
  return (
    <div data-feature-mockup aria-hidden="true" className={cn("relative h-105 w-124 overflow-hidden rounded-3xl", tone.stage)}>
      <div className={cn("absolute top-13.5 left-12 h-99 w-117 rounded-[19px] px-2.5 pt-9.5", tone.frame)}>
        <span className="absolute top-3.5 left-5 flex gap-3.75">
          {[0, 1, 2].map((i) => <span key={i} className="size-2.5 rounded-full bg-white/70" />)}
        </span>
        <div className="relative h-90 overflow-hidden rounded-[14px] bg-white">{children}</div>
      </div>
      <span className={cn("absolute inset-x-0 bottom-0 h-27 bg-linear-to-b", tone.fade)} />
      {overlay}
    </div>
  );
}

const CHIP = {
  Reel: "bg-[#FCE7F0] text-[#C2185B]",
  Blog: "bg-[#E3F2FD] text-[#1565C0]",
  Story: "bg-[#FFF3D6] text-[#8A6100]",
  Promo: "bg-[#E6F6EE] text-[#1E7B4F]",
  Post: "bg-[#EDE7FB] text-[#5B3FC4]",
} as const;

/** March 2026 from Monday the 2nd, three weeks of weekdays, with a post on some days. */
const WEEKS: { day: number; chip?: keyof typeof CHIP }[][] = [
  [{ day: 2, chip: "Reel" }, { day: 3 }, { day: 4, chip: "Blog" }, { day: 5 }, { day: 6 }],
  [{ day: 9 }, { day: 10, chip: "Story" }, { day: 11 }, { day: 12, chip: "Promo" }, { day: 13 }],
  [{ day: 16, chip: "Post" }, { day: 17 }, { day: 18 }, { day: 19 }, { day: 20, chip: "Reel" }],
];

export function CalendarMock() {
  return (
    <MockupStage
      tone={{ stage: "bg-[#1F7F7A]", frame: "bg-[#145A56]", fade: "from-[#1F7F7A]/0 to-[#1F7F7A]/92" }}
      overlay={
        <div className="absolute top-62.5 left-58.5 w-41.5 -rotate-3 rounded-[14px] bg-white px-3.5 py-2.5 shadow-[0_10px_28px_rgba(0,0,0,0.3)]">
          <p className={cn("text-[13px] font-semibold", INK)}>Product teaser</p>
          <p className={cn("text-[11px]", MUTED)}>Thu 10:00 · Scheduled</p>
        </div>
      }
    >
      <div className="flex items-center justify-between pt-3.5 pr-9.25 pl-4">
        <p className={cn("text-[14px] font-semibold", INK)}>March 2026</p>
        <span className={cn("flex h-7.25 w-40.5 items-center gap-1 rounded-[9.6px] bg-[#F1F1EE] p-0.75 text-[11px]", MUTED)}>
          <span className={cn("grid h-5.5 w-14 place-items-center rounded-[7px] bg-white font-medium", INK)}>Month</span>
          <span className="grid flex-1 place-items-center">Week</span>
          <span className="grid flex-1 place-items-center">Day</span>
        </span>
      </div>
      <div className={cn("mt-3.5 ml-4 grid w-97.5 grid-cols-5 gap-1.5 text-[11px]", MUTED)}>
        {["Mon", "Tue", "Wed", "Thu", "Fri"].map((d) => <span key={d} className="pl-0.5">{d}</span>)}
      </div>
      <div className="mt-2 ml-4 w-97.5 space-y-1.5">
        {WEEKS.map((w, i) => (
          <div key={i} className="grid grid-cols-5 gap-1.5">
            {w.map((c) => (
              <div key={c.day} className="flex h-19.5 flex-col rounded-[9px] border border-[#ECEBE6] bg-[#FAFAF8] p-1">
                <span className={cn("pt-0.5 pl-1 text-[10px]", MUTED)}>{c.day}</span>
                {c.chip && <span className={cn("mt-auto grid h-7.25 place-items-center rounded-[7px] text-[11px] font-semibold", CHIP[c.chip])}>{c.chip}</span>}
              </div>
            ))}
          </div>
        ))}
      </div>
    </MockupStage>
  );
}

const PEOPLE = ["bg-brand-500", "bg-[#F7B7A3]", "bg-[#BFD8F5]", "bg-[#CDEBB6]"];
const INITIALS = ["PA", "RA", "DM", "NS"];

export function CreationMock() {
  return (
    <MockupStage tone={{ stage: "bg-[#D4145A]", frame: "bg-[#9E0C42]", fade: "from-[#D4145A]/0 to-[#D4145A]/60" }}>
      <div className="flex pt-4.5 pl-4.5">
        {PEOPLE.map((p, i) => (
          <span key={p} className={cn("-mr-1.75 grid size-7.75 place-items-center rounded-full border-[2.4px] border-white text-[10px] font-semibold", p, INK)}>{INITIALS[i]}</span>
        ))}
      </div>
      <div className={cn("absolute top-20 left-13.25 text-[32px] leading-10.5 font-extrabold tracking-[-0.02em]", INK)}>
        <p>Weekend sale</p>
        <div className="relative -ml-1.75 w-69.75 border-[1.5px] border-[#3B82F6] pl-1.5">
          {["-top-1 -left-1", "-top-1 -right-1", "-bottom-1 -left-1", "-bottom-1 -right-1"].map((c) => (
            <span key={c} className={cn("absolute size-2 border-[1.5px] border-[#3B82F6] bg-white", c)} />
          ))}
          <p>starts Friday</p>
        </div>
      </div>
      <div className="absolute top-50.5 left-5.25 w-93 rounded-[14px] bg-white px-3 pt-3 pb-3 shadow-[0_8px_24px_rgba(0,0,0,0.12)]">
        <p className={cn("text-[12px]", MUTED)}>Our biggest drop of the season. Save the date ✨</p>
        <div className={cn("mt-2.5 flex items-center gap-1.75 text-[12px] font-semibold", INK)}>
          <span className="grid h-6.5 place-items-center rounded-full bg-[#F1F1EE] px-2.75">Template</span>
          <span className="flex h-6.5 items-center gap-1 rounded-full bg-[#F1F1EE] px-2.75"><SparklesIcon className="size-3" />AI caption</span>
          <PaperclipIcon className={cn("size-3.5", MUTED)} />
          <span className="ml-auto grid h-7.5 place-items-center rounded-full bg-[#D4145A] px-3.5 text-white">Send for review</span>
        </div>
      </div>
    </MockupStage>
  );
}

function PlatformTile({ platform, className }: { platform: "instagram" | "linkedin"; className?: string }) {
  return platform === "instagram" ? (
    <span className={cn("grid place-items-center rounded-[10.8px] bg-[#E1306C]", className)}>
      <span className="grid size-3.5 place-items-center rounded-[4px] border-[1.6px] border-white">
        <span className="size-1.5 rounded-full border-[1.4px] border-white" />
      </span>
    </span>
  ) : (
    <span className={cn("grid place-items-center rounded-[10.8px] bg-[#0A66C2] text-[13px] font-bold text-white", className)}>in</span>
  );
}

const STATUS = {
  Published: "bg-[#E6F6EE] text-[#1E7B4F]",
  Scheduled: "bg-[#E3F2FD] text-[#1565C0]",
  Failed: "bg-[#FDE4E1] text-[#C62828]",
} as const;

const OUTGOING: { platform: "instagram" | "linkedin"; title: string; sub: string; status: keyof typeof STATUS }[] = [
  { platform: "instagram", title: "Behind the scenes", sub: "@braga.geo · Reel · 08:00", status: "Published" },
  { platform: "linkedin", title: "Behind the scenes", sub: "Braga Geo · 08:00", status: "Published" },
  { platform: "instagram", title: "Weekend sale carousel", sub: "@braga.studio · mirrored · 10:00", status: "Failed" },
];

export function SocialMock() {
  return (
    <MockupStage
      tone={{ stage: "bg-[#0A74B5]", frame: "bg-[#075783]", fade: "from-[#0A74B5]/0 to-[#0A74B5]/60" }}
      overlay={
        <>
          <span className="absolute top-6.25 left-57 flex h-12.5 items-center gap-2.5 rounded-[14px] bg-[#201F1C] pr-4 pl-3.5 text-[13px] font-semibold text-white shadow-[0_10px_24px_rgba(0,0,0,0.25)]">
            <span className="grid size-6.5 place-items-center rounded-full bg-[#1FA862]"><CheckIcon className="size-3.5" strokeWidth={3} /></span>
            Published to 2 channels
          </span>
          <div className={cn("absolute top-94.5 left-4.75 flex gap-2.25 text-[13px] font-semibold", INK)}>
            {(["instagram", "linkedin"] as const).map((p) => (
              <span key={p} className="flex h-8.5 items-center gap-2 rounded-full bg-white pr-3 pl-3.5 shadow-[0_6px_16px_rgba(0,0,0,0.12)]">
                {p === "instagram" ? <span className="size-3.5 rounded-[4px] border-[1.6px] border-[#E1306C]" /> : <span className="text-[12px] font-bold text-[#0A66C2]">in</span>}
                {p === "instagram" ? "Instagram" : "LinkedIn"}
                <CheckIcon className="size-3.5 text-[#1FA862]" strokeWidth={2.5} />
              </span>
            ))}
          </div>
        </>
      }
    >
      <div className="flex items-center justify-between pt-4 pr-9.5 pl-4">
        <p className={cn("text-[15px] font-semibold", INK)}>Publishing</p>
        <span className="grid h-6.5 place-items-center rounded-full bg-[#E3F2FD] px-2.75 text-[12px] font-semibold text-[#1565C0]">Today</span>
      </div>
      <ul className="mt-4 space-y-2.5 px-4">
        {OUTGOING.map((o, i) => (
          <li key={i} className="flex h-15.5 w-96.5 items-center gap-3 rounded-xl bg-[#F7F9FB] px-3">
            <PlatformTile platform={o.platform} className="size-9 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate text-[13px] font-semibold", INK)}>{o.title}</span>
              <span className={cn("block truncate text-[12px]", MUTED)}>{o.sub}</span>
            </span>
            <span className={cn("flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold", STATUS[o.status])}>
              {o.status}
              {o.status === "Failed" && <><span aria-hidden="true">·</span><RotateCwIcon className="size-3" />Retry</>}
            </span>
          </li>
        ))}
      </ul>
    </MockupStage>
  );
}

const PLAN_BARS = [
  { label: "Brief", className: "top-22.25 left-4 w-28.75 bg-[#FFE7B8] text-[#8A5A00]" },
  { label: "Design", className: "top-33.75 left-19.75 w-39 bg-brand-500 text-[#201F1C]" },
  { label: "Review", className: "top-45 left-45 w-32.5 bg-[#FBC2A4] text-[#8A3A12]" },
  { label: "Publish", className: "top-56.5 left-66.5 w-33.5 bg-[#201F1C] text-white" },
];

/** A quarter plan laid out by week: where its posts are, from brief to publish, and how many are ready. */
export function PlanMock() {
  return (
    <MockupStage
      tone={{ stage: "bg-[#F29F05]", frame: "bg-[#BF7A00]", fade: "from-[#F29F05]/0 to-[#F29F05]/60" }}
      overlay={
        <div className="absolute top-72.25 left-4.75 w-55.25 rounded-[14px] bg-white px-3.75 pt-3 pb-3 shadow-[0_12px_28px_rgba(0,0,0,0.18)]">
          <p className="flex items-baseline justify-between">
            <span className={cn("text-[12px]", MUTED)}>Posts ready</span>
            <span className={cn("text-[16px] font-bold", INK)}>12 / 20</span>
          </p>
          <span className="mt-2 block h-2 rounded-full bg-[#F1F1EE]">
            <span className="block h-2 w-3/5 rounded-full bg-[#F29F05]" />
          </span>
          <p className={cn("mt-2 text-[11px]", MUTED)}>Q1 plan · ends 31 Mar</p>
        </div>
      }
    >
      <p className={cn("flex items-center gap-2 pt-4 pl-4 text-[15px] font-semibold", INK)}>
        <svg viewBox="0 0 16 16" className="size-4 text-[#F29F05]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 14V2.5h8l-1.5 3L11 8.5H3" /></svg>
        Q1 Content Plan
      </p>
      <div className={cn("mt-3.5 ml-4 grid w-100 grid-cols-4 text-[11px]", MUTED)}>
        {["Week 1", "Week 2", "Week 3", "Week 4"].map((w) => <span key={w} className="pl-1.5">{w}</span>)}
      </div>
      {["left-4", "left-29.25", "left-54.5", "left-79.75"].map((x) => <span key={x} className={cn("absolute top-19.75 h-54 w-px bg-[#ECEBE6]", x)} />)}
      <span className="absolute top-18.25 left-57.5 h-58 border-l-[1.5px] border-dashed border-[#E5484D]">
        <span className="absolute -top-1 -left-1.5 size-2.5 rounded-full bg-[#E5484D]" />
      </span>
      {PLAN_BARS.map((b) => (
        <span key={b.label} className={cn("absolute flex h-8.5 items-center rounded-[9.6px] px-3 text-[12px] font-semibold", b.className)}>{b.label}</span>
      ))}
    </MockupStage>
  );
}

export function TeamMock() {
  return (
    <MockupStage
      tone={{ stage: "bg-[#5B4BD6]", frame: "bg-[#3F31A8]", fade: "from-[#5B4BD6]/0 to-[#5B4BD6]/60" }}
      overlay={
        <span className={cn("absolute top-88.5 left-5.5 flex h-11.5 items-center gap-2.5 rounded-full bg-white pr-4.5 pl-3.5 text-[12px] font-medium shadow-[0_10px_24px_rgba(0,0,0,0.18)]", INK)}>
          <span className="grid size-6 place-items-center rounded-full bg-[#1FA862] text-white"><CheckIcon className="size-3.5" strokeWidth={3} /></span>
          Dina approved the post · now
        </span>
      }
    >
      <div className="flex items-center justify-between pt-4 pr-11.25 pl-4">
        <p className={cn("text-[15px] font-semibold", INK)}>Reel draft · round 2</p>
        <span className="grid h-6.5 place-items-center rounded-full bg-[#FFF3D6] px-2.75 text-[12px] font-semibold text-[#8A6100]">In review</span>
      </div>
      <ul className="mt-4.5 space-y-5 pl-4">
        <li className="flex gap-2.5">
          <span className={cn("grid size-8.5 shrink-0 place-items-center rounded-full bg-brand-500 text-[11px] font-semibold", INK)}>DA</span>
          <div className="w-84 rounded-xl bg-[#F5F4FC] px-3 py-2.5">
            <p className={cn("flex items-center gap-1.5 text-[12px] font-semibold", INK)}>
              Dina (Admin)
              <span className="rounded-full bg-[#5B4BD6]/12 px-1.5 text-[10px] font-semibold text-[#5B4BD6]">Pinned · slide 2</span>
            </p>
            <p className={cn("mt-0.5 text-[12px]", MUTED)}>Make the hook shorter.</p>
          </div>
        </li>
        <li className="flex gap-2.5">
          <span className={cn("grid size-8.5 shrink-0 place-items-center rounded-full bg-[#F7B7A3] text-[11px] font-semibold", INK)}>RA</span>
          <div className="w-84 rounded-xl bg-[#F5F4FC] px-3 py-2.5">
            <p className={cn("text-[12px] font-semibold", INK)}>Rani</p>
            <p className={cn("mt-0.5 text-[12px]", MUTED)}>Sent round 2 for review · 10:12</p>
          </div>
        </li>
      </ul>
      <div className="mt-6.5 ml-15 flex gap-2.5 text-[13px] font-semibold">
        <span className={cn("grid h-9 w-38.75 place-items-center rounded-full bg-[#F1F1EE]", INK)}>Request changes</span>
        <span className="grid h-9 w-23.25 place-items-center rounded-full bg-[#5B4BD6] text-white">Approve</span>
      </div>
    </MockupStage>
  );
}

const MONTHS = [
  { m: "Oct", ig: "h-15", li: "h-9" },
  { m: "Nov", ig: "h-20.5", li: "h-13.25" },
  { m: "Dec", ig: "h-17.5", li: "h-11.5" },
  { m: "Jan", ig: "h-25.75", li: "h-15.5" },
  { m: "Feb", ig: "h-22.25", li: "h-18" },
  { m: "Mar", ig: "h-33", li: "h-21" },
];

export function AnalyticsMock() {
  return (
    <MockupStage
      tone={{ stage: "bg-[#3D3406]", frame: "bg-[#252002]", fade: "from-[#3D3406]/0 to-[#3D3406]/70" }}
      overlay={
        <div className="absolute top-84.75 left-4.75 flex h-16.25 w-70 items-center gap-3 rounded-2xl bg-white px-3.75 shadow-[0_12px_28px_rgba(0,0,0,0.25)]">
          <span className={cn("grid size-10.25 place-items-center rounded-xl bg-brand-500", INK)}><SparklesIcon className="size-4.5" /></span>
          <span>
            <span className={cn("block text-[13px] font-semibold", INK)}>Top post: Behind the scenes</span>
            <span className={cn("block text-[12px]", MUTED)}>2.4k saves · make more like this</span>
          </span>
        </div>
      }
    >
      <div className="flex items-start justify-between pt-4 pr-11 pl-4">
        <div>
          <p className={cn("text-[12px]", MUTED)}>Total reach</p>
          <p className="mt-1 flex items-center gap-3.5">
            <span className={cn("text-[28px] leading-8 font-semibold tracking-tight", INK)}>34,716</span>
            <span className="flex h-6.5 items-center gap-1 rounded-full bg-[#E6F6EE] px-2.5 text-[12px] font-semibold text-[#1E7B4F]">▲ 18%</span>
          </p>
        </div>
        <p className={cn("mt-2 flex gap-4 text-[11px]", MUTED)}>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#FFC21A]" />Instagram</span>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#3D3406]" />LinkedIn</span>
        </p>
      </div>
      <div className="absolute top-27 left-5.25 flex h-33 w-92.75 items-end justify-between">
        {MONTHS.map((x) => (
          <span key={x.m} className="flex items-end gap-0.75">
            <span className={cn("w-5.5 rounded-md bg-[#FFC21A]", x.ig)} />
            <span className={cn("w-5.5 rounded-md bg-[#3D3406]", x.li)} />
          </span>
        ))}
      </div>
      <div className={cn("absolute top-62 left-5.25 flex w-92.75 justify-between text-[11px]", MUTED)}>
        {MONTHS.map((x) => <span key={x.m} className="w-11.75 text-center">{x.m}</span>)}
      </div>
    </MockupStage>
  );
}
