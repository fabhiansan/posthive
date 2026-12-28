import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/*
 * Landing section 2 (the designer's Section-2.png): the headline in the middle and six
 * picture-only cards around it. From xl up the cards float at the designer's spots, measured
 * from the middle of the composition (x 640 of the 1380 x 900 frame); below xl they sit in one row that scrolls sideways.
 * The page's useScrollReveal fades each `scroll-hidden` card in; d1–d6 set the order.
 */

const SHADOW = "shadow-[0_30px_50px_rgba(40,34,2,0.35)]";

function Card({ spot, delay, className, children }: { spot: string; delay: string; className: string; children: ReactNode }) {
  return (
    <div data-workflow-card aria-hidden="true" className={cn("scroll-hidden shrink-0 snap-center", delay, spot, SHADOW, className)}>
      {children}
    </div>
  );
}

/** The white cards sit on a frame of the page colour, as in the design. */
const FRAMED = "rounded-[30px] bg-bg p-2.5";
const WHITE = "rounded-[20px] bg-white";

// Day → the coloured bars under it (Nov 2026 starts on a Monday the 2nd in the design).
const PLAN: Record<number, string[]> = {
  3: ["bg-[#E8BB16]"],
  5: ["bg-[#8CB4F8]", "bg-[#C24A8E]"],
  6: ["bg-[#3FC35F]"],
  10: ["bg-[#3FC35F]"],
  11: ["bg-[#8CB4F8]"],
  13: ["bg-[#E8BB16]", "bg-[#3FC35F]"],
  16: ["bg-[#C24A8E]"],
  17: ["bg-[#8CB4F8]"],
  19: ["bg-[#E8BB16]"],
  20: ["bg-[#C24A8E]", "bg-[#8CB4F8]"],
  24: ["bg-[#3FC35F]", "bg-[#E8BB16]"],
  26: ["bg-[#8CB4F8]"],
  27: ["bg-[#C24A8E]"],
};
const TODAY = 12;

function CalendarCard() {
  return (
    <div className={cn(WHITE, "h-42.5 w-66 px-3.5 pt-3.5")}>
      <div className="flex items-center justify-between">
        <p className="font-heading text-xs font-semibold text-neutral-900">November plan</p>
        <span className="rounded-full bg-[#E2F6E7] px-2 py-0.5 text-[8px] font-semibold text-[#1F7A3A]">60 posts</span>
      </div>
      <div className="mt-1.5 grid grid-cols-7 gap-0.75 text-center text-[7px] font-medium text-neutral-500">
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <span key={i}>{d}</span>)}
        {Array.from({ length: 28 }, (_, i) => i + 2).map((day) => (
          <span key={day} className={cn("h-5.5 rounded px-0.75 pt-0.5 text-left text-[6px]", day === TODAY ? "bg-[#FFF3C4]" : "bg-[#FBF9F2]")}>
            {day}
            {(PLAN[day] ?? []).map((bar, i) => <span key={i} className={cn("mt-0.5 block h-0.75 rounded-full", bar)} />)}
          </span>
        ))}
      </div>
    </div>
  );
}

function CaptionCard() {
  return (
    <div className={cn(WHITE, "flex h-31.75 w-50 gap-2.5 p-2.5")}>
      <div className="flex w-21.5 flex-col rounded-xl bg-[#4A3F0F] p-2.5">
        <span className="self-start rounded-full bg-[#E8BB16] px-1.5 text-[6px] leading-[11px] font-bold text-neutral-900">NEW</span>
        <p className="mt-2.5 font-heading text-[13px] leading-[14px] font-bold text-white">Good content, planned.</p>
        <p className="mt-auto text-[6px] text-[#CFC9A8]">@braga.geo</p>
      </div>
      <div className="flex flex-1 flex-col pt-1">
        <p className="text-[9px] font-semibold text-neutral-900">✦ AI caption</p>
        <span className="mt-1 block h-1 rounded-full bg-[#EFEBDD]" />
        <span className="mt-1.25 block h-1 w-[90%] rounded-full bg-[#EFEBDD]" />
        <span className="mt-1.25 block h-1 w-2/3 rounded-full bg-[#EFEBDD]" />
        <div className="mt-3.5 flex gap-1">
          <span className="grid size-4.5 place-items-center rounded-full bg-[#FBE3F0] text-[6px] font-bold text-[#C24A8E]">IG</span>
          <span className="grid size-4.5 place-items-center rounded-full bg-[#E3F0FB] text-[6px] font-bold text-[#1D6FA8]">in</span>
        </div>
        <span className="mt-auto grid h-5.5 place-items-center rounded-lg bg-neutral-900 text-[7.5px] font-semibold text-white">Send to review</span>
      </div>
    </div>
  );
}

const REACH = [
  { day: "Mon", h: "h-6.5" },
  { day: "Tue", h: "h-9.5" },
  { day: "Wed", h: "h-[33px]" },
  { day: "Thu", h: "h-12.5" },
  { day: "Fri", h: "h-16.5", top: true },
  { day: "Sat", h: "h-10.5" },
  { day: "Sun", h: "h-13" },
];

function PerformanceCard() {
  return (
    <div className={cn(WHITE, "h-42.5 w-66 px-3.5 pt-3.5")}>
      <div className="flex items-center justify-between">
        <p className="font-heading text-xs font-semibold text-neutral-900">Performance</p>
        <span className="rounded-full bg-[#E8EDFD] px-2 py-0.5 text-[8px] font-semibold text-[#3A55A8]">Q4 2026</span>
      </div>
      <div className="mt-2 flex items-center gap-1.5">
        <p className="font-heading text-2xl leading-none font-bold text-neutral-900">48.2K</p>
        <span className="text-[9px] text-neutral-500">reach</span>
        <span className="rounded-full bg-[#E2F6E7] px-1.5 py-px text-[7.5px] font-semibold text-[#1F7A3A]">↑ 18%</span>
      </div>
      <div className="mt-2 flex h-16.5 items-end gap-2">
        {REACH.map((b) => <span key={b.day} className={cn("flex-1 rounded-[5px]", b.h, b.top ? "bg-[#E8BB16]" : "bg-[#CBD8FB]")} />)}
      </div>
      <div className="mt-1 flex gap-2 text-center text-[7px] text-neutral-500">
        {REACH.map((b) => <span key={b.day} className="flex-1">{b.day}</span>)}
      </div>
    </div>
  );
}

const BIG = "font-heading text-[28px] leading-8 font-bold";
const LABEL = "text-[13px] leading-4";
const PILL = "mt-3.5 grid h-9 place-items-center rounded-[10px] text-sm font-semibold";

export function WorkflowSection() {
  return (
    <section id="about" aria-labelledby="workflow-title" className="relative overflow-hidden pt-20 xl:h-225 xl:pt-0">
      <div className="relative z-10 mx-auto max-w-152 px-6 text-center xl:absolute xl:inset-x-0 xl:top-88">
        <h2 id="workflow-title" className="text-balance type-display-m-6 tracking-tight text-neutral-700 sm:type-display-m-4 lg:type-display-m-2">
          Unify your <br className="hidden sm:inline" />
          {/* Yellow on cream by design: one large word, agreed as an exception. */}
          <span className="text-brand-600">content</span> workflow
        </h2>
        <p className="mx-auto mt-6 text-lg leading-7 text-pretty text-neutral-500 sm:text-xl sm:leading-7.5">
          From the first import to the final publish, everything lives in one calm place.
        </p>
      </div>

      <div
        aria-hidden="true"
        className="flex snap-x snap-mandatory items-start gap-6 overflow-x-auto overscroll-x-contain px-6 pt-12 pb-20 [scrollbar-width:none] xl:contents"
      >
        <Card delay="d1" spot="xl:absolute xl:top-[183px] xl:left-[calc(50%-538px)]" className={FRAMED}>
          <CalendarCard />
        </Card>
        <Card delay="d2" spot="xl:absolute xl:top-[118px] xl:left-[calc(50%-122px)]" className={FRAMED}>
          <CaptionCard />
        </Card>
        <Card delay="d3" spot="xl:absolute xl:top-[161px] xl:left-[calc(50%+204px)]" className={FRAMED}>
          <PerformanceCard />
        </Card>
        <Card delay="d4" spot="xl:absolute xl:top-[483px] xl:left-[calc(50%-531px)]" className="w-54.5 rounded-[22px] bg-[#3FC35F] px-5 py-[17px] text-white">
          <p className={cn(LABEL, "text-white/80")}>Review</p>
          <p className={cn(BIG, "mt-1")}>60 posts</p>
          <span className={cn(PILL, "bg-white/25")}>Approved</span>
        </Card>
        <Card delay="d5" spot="xl:absolute xl:top-[444px] xl:left-[calc(50%+295px)]" className="w-51.25 rounded-[22px] bg-[#4F9FD9] px-5 py-[17px] text-white">
          <p className={cn(LABEL, "text-white/80")}>Schedule</p>
          <p className={cn(BIG, "mt-1")}>Fri 14:00</p>
          <p className={cn(LABEL, "mt-1.5 text-white/80")}>Instagram @braga.geo</p>
          <span className={cn(PILL, "bg-white text-[#1D4F7A]")}>Publish</span>
        </Card>
        <Card delay="d6" spot="xl:absolute xl:top-[637px] xl:left-[calc(50%-103px)]" className="w-51.25 rounded-[22px] bg-[#F8D9FA] px-5 py-[17px] text-[#6D1F77]">
          <span className="grid size-7 place-items-center rounded-full bg-[#C1478F] text-xs font-semibold text-white">D</span>
          <p className="mt-2 text-[13px] leading-4 font-bold">Dina (Admin)</p>
          <p className={cn(LABEL, "mt-1.5 text-[#6D1F77]/75")}>Reviewing caption</p>
          <span className={cn(PILL, "bg-white")}>Approve</span>
        </Card>
      </div>
    </section>
  );
}
