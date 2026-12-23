import type { ReactNode } from "react";
import { ArrowRightIcon, CheckIcon, LightbulbIcon, PencilIcon, SparklesIcon, UsersIcon } from "lucide-react";
import { cn } from "@/lib/cn";

/*
 * The 580 x 580 pictures beside the AI assistant's list, one per item. Pictures only: the caller
 * hides them from screen readers, and nothing in here is a real control.
 */

const INK = "text-[#271F02]";
const MUTED = "text-[#7A7358]";

function Frame({ bg, lines, children }: { bg: string; lines?: string; children: ReactNode }) {
  return (
    <div data-assistant-picture className={cn("relative size-145 overflow-hidden rounded-[56px]", bg)}>
      {lines && (
        <>
          {["left-4.5", "right-4.5"].map((side) => (
            <span key={side} className={cn("absolute top-55 flex gap-3.25", side)}>
              {[0, 1, 2, 3, 4].map((i) => <span key={i} className={cn("h-35 w-0.5", lines)} />)}
            </span>
          ))}
        </>
      )}
      {children}
    </div>
  );
}

const IDEAS = [
  { title: "Behind-the-scenes post", sub: "Entertainment · Behind the Scene", icon: LightbulbIcon, place: "top-26 left-22.5", tile: "bg-brand-500" },
  { title: "Client success carousel", sub: "Carousel · Promotional", icon: UsersIcon, place: "top-50.5 left-31.5", tile: "bg-[#FFF1BF]" },
  { title: "Q4 sale seasonal hook", sub: "Promotional · Product Features", icon: SparklesIcon, place: "top-75 left-24.5", tile: "bg-[#FFF1BF]" },
];

export function IdeasPicture() {
  return (
    <Frame
      bg="bg-[linear-gradient(to_bottom,#FFE58A,#FFF3C4_30%,#FFFAEA_50%,#FFD94F_66%,#B88C0E_82%,#271F02)]"
      lines="bg-[#F2B900]/40"
    >
      <p className={cn("absolute top-14 left-22.5 [font:500_1.5rem/2rem_var(--ff-barlow)]", INK)}>Ideas for this week</p>
      {IDEAS.map((idea) => {
        const Icon = idea.icon;
        return (
          <div key={idea.title} className={cn("absolute flex h-20.5 w-91 items-center gap-4 rounded-[22px] bg-white px-4 shadow-[0_12px_30px_rgba(39,31,2,0.12)]", idea.place)}>
            <span className={cn("grid size-12 place-items-center rounded-[14px]", idea.tile, INK)}><Icon className="size-5" /></span>
            <span>
              <span className={cn("block text-[16px] font-semibold", INK)}>{idea.title}</span>
              <span className={cn("block text-[13px]", MUTED)}>{idea.sub}</span>
            </span>
          </div>
        );
      })}
      <div className="absolute top-106 left-18 flex h-19.5 w-109 items-center rounded-[26px] bg-white pr-4 pl-6 shadow-[0_16px_36px_rgba(39,31,2,0.2)]">
        <span className={cn("flex-1 text-[15px]", INK)}>Give me 5 post ideas for our launch</span>
        <span className={cn("grid size-12 place-items-center rounded-2xl bg-brand-500", INK)}><ArrowRightIcon className="size-5" /></span>
      </div>
    </Frame>
  );
}

const CHIPS = [
  { label: "Shorten", icon: PencilIcon, place: "top-37.5 left-89" },
  { label: "Friendly tone", icon: SparklesIcon, place: "top-53 left-83.5" },
  { label: "+3 hashtags", icon: SparklesIcon, place: "top-68.5 left-92" },
];

export function CaptionPicture() {
  return (
    <Frame bg="bg-[linear-gradient(to_bottom,#FFC7A8,#FFE1D0_30%,#FFF5EC_50%,#FF9E7A_68%,#B2452C_84%,#34100A)]">
      <div className="absolute top-12.5 left-16 h-119.5 w-84 rounded-[26px] bg-white px-4 pt-4 shadow-[0_20px_50px_rgba(52,16,10,0.2)]">
        <p className="flex items-center gap-2.5">
          <span className="size-9 rounded-full bg-[#FF8A65]" />
          <span>
            <span className={cn("block text-[14px] font-semibold", INK)}>yourbrand</span>
            <span className={cn("block text-[12px]", MUTED)}>Instagram</span>
          </span>
        </p>
        <div className="relative mt-3.5 h-59 overflow-hidden rounded-2xl bg-linear-to-b from-[#FFD9A0] to-[#FF7A59]">
          <span className="absolute top-7.5 left-42.5 size-23 rounded-full bg-[#FFF3C4]" />
          <span className="absolute -bottom-20 -left-12 h-42 w-72 rounded-[50%] bg-[#E8553A]" />
          <span className="absolute -right-16 -bottom-24 h-46 w-80 rounded-[50%] bg-[#B83A28]" />
        </div>
        <p className={cn("mt-4 text-[15px] leading-5.5", INK)}>Fresh drop, same good energy. Meet the new collection — live today.</p>
        <p className="mt-2 text-[13px] font-semibold text-[#D9452B]">#NewDrop #ShopSmall #MadeForYou</p>
        <p className={cn("absolute bottom-5 left-4.5 text-[12px]", MUTED)}>Under 125 characters</p>
      </div>
      {CHIPS.map((c) => {
        const Icon = c.icon;
        return (
          <span key={c.label} className={cn("absolute flex h-11 items-center gap-2.5 rounded-2xl bg-white px-4 text-[14px] font-semibold shadow-[0_10px_26px_rgba(52,16,10,0.16)]", c.place, INK)}>
            <Icon className="size-4 text-[#D9452B]" />
            {c.label}
          </span>
        );
      })}
    </Frame>
  );
}

const OPTIONS = [
  { label: "Option 1", tone: "from-[#E8F6A0] to-[#7CC576]" },
  { label: "Applied", tone: "from-[#CDEB9A] to-[#2F7A55]", picked: true },
  { label: "Option 3", tone: "from-[#F8FCEB] to-[#9FD38A]" },
];

export function ImagesPicture() {
  return (
    <Frame bg="bg-[linear-gradient(to_bottom,#CDEB9A,#E8F6C9_30%,#F8FCEB_50%,#9FD38A_68%,#2F7A55_84%,#0C2A1E)]">
      <div className="absolute top-12 left-37.5 w-70 rounded-[22px] bg-white px-5.5 pt-5 pb-5 shadow-[0_16px_40px_rgba(12,42,30,0.14)]">
        <p className="text-[11px] font-semibold tracking-[0.14em] text-[#4A8A2A]">AI IMAGE</p>
        <p className={cn("mt-2 text-[19px] leading-6.5", INK)}>Morning light over a green field</p>
        <span className={cn("mt-3.5 inline-flex h-7.5 items-center gap-1.5 rounded-full bg-brand-500 px-3 text-[12px] font-semibold", INK)}>
          <SparklesIcon className="size-3.5" />Generate
        </span>
      </div>
      <svg aria-hidden="true" viewBox="0 0 580 120" className="absolute top-46 left-0 h-30 w-145" fill="none" stroke="#3F7A57" strokeWidth="1.6">
        <path d="M290 0v84M290 30c0 30-180 20-180 54M290 30c0 30 180 20 180 54" />
      </svg>
      <div className="absolute top-67.5 left-10 flex gap-10">
        {OPTIONS.map((o) => (
          <div key={o.label} className="flex flex-col items-center gap-4">
            <span className={cn("block h-42.5 w-35 rounded-[18px] bg-white p-2.5 shadow-[0_14px_34px_rgba(12,42,30,0.18)]", o.picked && "ring-4 ring-brand-500")}>
              <span className={cn("block size-full rounded-xl bg-linear-to-b", o.tone)} />
            </span>
            <span className={cn("flex h-8 items-center gap-1.5 rounded-xl bg-white px-4 text-[13px] font-semibold", INK)}>
              {o.picked && <CheckIcon className="size-3.5 text-[#2F7A55]" strokeWidth={3} />}
              {o.label}
            </span>
          </div>
        ))}
      </div>
    </Frame>
  );
}

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const PLANNED = [
  { col: 0, format: "Post", title: "Product teaser", tone: "top-2 bg-brand-500" },
  { col: 2, format: "Carousel", title: "Customer story", tone: "top-19 bg-[#FFB4C8]" },
  { col: 4, format: "Post", title: "Weekend promo", tone: "top-7.5 bg-[#BFE88A]" },
];

export function PlannerPicture() {
  return (
    <Frame bg="bg-[linear-gradient(to_bottom,#C9C4FF,#E4E0FF_30%,#F8F6FF_50%,#A79BF2_68%,#4B3FA0_84%,#17123A)]" lines="bg-[#8C7EE8]/40">
      <div className="absolute top-21 left-10 h-84 w-125 rounded-[28px] bg-white px-6 pt-6 shadow-[0_20px_50px_rgba(23,18,58,0.16)]">
        <p className="flex items-baseline justify-between px-1">
          <span className={cn("[font:500_1.375rem/1.75rem_var(--ff-barlow)]", INK)}>Your week, planned</span>
          <span className={cn("text-[13px]", MUTED)}>Next week</span>
        </p>
        <div className="mt-4 grid grid-cols-5 gap-2">
          {WEEK.map((d, i) => (
            <div key={d}>
              <p className={cn("text-center text-[13px] font-medium", MUTED)}>{d}</p>
              <div className="relative mt-2.5 h-51.5 rounded-[14px] bg-[#F5F3FC]">
                {PLANNED.filter((p) => p.col === i).map((p) => (
                  <div key={p.title} className={cn("absolute inset-x-1 h-28 rounded-xl px-2.5 pt-2.5", p.tone)}>
                    <p className={cn("text-[13px] font-semibold", INK)}>{p.format}</p>
                    <p className={cn("mt-1 text-[11px] leading-3.75", INK)}>{p.title}</p>
                    <span className="absolute bottom-4.5 left-2.5 h-1.5 w-11 rounded-full bg-[#271F02]/25" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="absolute top-111.5 left-27.5 flex h-17 w-90 items-center gap-3.5 rounded-[22px] bg-white px-3.5 shadow-[0_16px_40px_rgba(23,18,58,0.22)]">
        <span className={cn("grid size-10 place-items-center rounded-[14px] bg-brand-500", INK)}><CheckIcon className="size-4.5" strokeWidth={2.5} /></span>
        <span className={cn("text-[15px] font-semibold", INK)}>3 drafts added to your calendar</span>
      </div>
    </Frame>
  );
}
