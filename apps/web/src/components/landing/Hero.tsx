"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowDownToLineIcon,
  ArrowRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  FileIcon,
  PlayIcon,
  SendIcon,
  SparklesIcon,
  type LucideIcon,
} from "lucide-react";
import { PlatformIcon } from "@/components/PlatformIcon";
import { cn } from "@/lib/cn";

/** The "Watch 2-min demo" video. The button stays hidden while this is empty. */
export const DEMO_URL = "";

const INTERVAL_MS = 6000;

type Tone = { tab: string; tile: string; well: string; bar: string; badge: string };
type Step = {
  label: string;
  icon: LucideIcon;
  badge?: string;
  title: string;
  body: string;
  href?: string;
  tone: Tone;
  mockup: (active: boolean) => ReactNode;
};

// Colours come from the designer's showcase files.
const STEPS: Step[] = [
  {
    label: "Import",
    icon: ArrowDownToLineIcon,
    title: "Bring your content plan in seconds",
    body: "Upload your Q4 spreadsheet or brief and Lilt turns every row into a scheduled draft. No retyping, no copy-paste.",
    href: "/features/bulk-csv-scheduling",
    tone: { tab: "bg-[#34C36B]", tile: "bg-[#71D597]", well: "bg-[#EBF9F0]", bar: "bg-[#71D597]/60", badge: "" },
    mockup: (active) => <ImportCard active={active} />,
  },
  {
    label: "Create",
    icon: SparklesIcon,
    badge: "AI",
    title: "AI drafts your posts in your brand voice",
    body: "Describe the idea and get captions, hooks and hashtags for every channel, tuned to how your brand sounds.",
    href: "/features/ai-caption-assist",
    tone: { tab: "bg-[#4A7BE6]", tile: "bg-[#80A3EE]", well: "bg-[#EFF3FD]", bar: "bg-[#80A3EE]/60", badge: "bg-[#D4DFF9]" },
    mockup: () => <CreateCard />,
  },
  {
    label: "Approve",
    icon: CircleCheckIcon,
    title: "Approvals without the back-and-forth",
    body: "Route drafts to the right people, collect comments in place and move forward once everything is signed off.",
    tone: { tab: "bg-[#F9335A]", tile: "bg-[#FB708C]", well: "bg-[#FFEFF2]", bar: "bg-[#FB708C]/45", badge: "" },
    mockup: () => <ApproveCard />,
  },
  {
    label: "Publish",
    icon: SendIcon,
    title: "Publish on time, automatically",
    body: "Approved posts go out to Instagram and LinkedIn at the date and time you set, so nothing goes out late.",
    href: "/features/multi-platform-posting",
    tone: { tab: "bg-[#F2A20C]", tile: "bg-[#F6BE55]", well: "bg-[#FEF6E7]", bar: "bg-[#F6BE55]/60", badge: "" },
    mockup: () => <PublishCard />,
  },
];

type Props = { user: boolean; loading: boolean; demoUrl?: string };

/** Landing page hero: headline, calls to action and the four-step showcase. */
export function Hero({ user, loading, demoUrl = DEMO_URL }: Props) {
  return (
    <section className="relative mx-3 mt-3 overflow-hidden rounded-[28px] bg-linear-to-b from-[#7e6a0b] to-[#dcb024] px-4 pt-30 pb-5 sm:mx-5 sm:mt-5 sm:rounded-[40px] sm:px-8 lg:pt-42 lg:pb-16">
      <img src="/landing/hero-bg.svg" alt="" aria-hidden="true" fetchPriority="high" className="pointer-events-none absolute inset-0 size-full object-cover object-[35%_0%] sm:object-center" />

      <div className="relative text-center">
        <h1 className="mx-auto text-balance type-display-m-6 tracking-tight text-white sm:type-display-m-4 lg:type-display-m-1">
          All your content, planned <br className="hidden sm:inline" />in one calm place.
        </h1>
        <p className="mx-auto mt-4 max-w-140 type-body-r-l text-white/90 sm:mt-2">
          From AI-powered planning to approvals and analytics, Lilt gets the busywork done with fewer tools and less effort.
        </p>

        <div className="mt-9 flex flex-col items-stretch justify-center gap-3 sm:mt-14 sm:flex-row sm:items-center sm:gap-4">
          {loading ? (
            <span className="h-13 w-52 animate-pulse self-center rounded-xl bg-white/30" />
          ) : (
            <Link
              href={user ? "/dashboard" : "/register"}
              className="inline-flex h-13 items-center justify-center rounded-xl bg-brand-500 px-5.5 type-body-m-m text-neutral-900 transition-colors hover:bg-brand-400"
            >
              {user ? "Go to scheduler" : "Start free — it’s quick"}
            </Link>
          )}
          {demoUrl && (
            <a
              href={demoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-13 items-center justify-center gap-2.5 rounded-xl bg-white px-5.5 type-body-m-m text-neutral-900 transition-colors hover:bg-brand-50"
            >
              <PlayIcon aria-hidden="true" className="size-4 fill-current" />
              Watch 2-min demo
            </a>
          )}
        </div>

        {!user && !loading && (
          <p className="mt-5.5 type-body-r-xs text-white/85">
            <Link href="/register" className="underline underline-offset-2 transition-colors hover:text-white">
              Sign up with email
            </Link>{" "}
            <span aria-hidden="true">•</span> No credit card required
          </p>
        )}

        <Showcase />
      </div>
    </section>
  );
}

function Showcase() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  // A visitor who picks a step has taken over: the showcase stops moving for good.
  const [stopped, setStopped] = useState(false);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (paused || reducedMotion || stopped) return;
    const t = setTimeout(() => setIndex((i) => (i + 1) % STEPS.length), INTERVAL_MS);
    return () => clearTimeout(t);
  }, [index, paused, reducedMotion, stopped]);

  const go = (i: number) => (i + STEPS.length) % STEPS.length;
  const pick = (i: number) => {
    setIndex(go(i));
    setStopped(true);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const next =
      e.key === "ArrowRight" ? go(index + 1)
      : e.key === "ArrowLeft" ? go(index - 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? STEPS.length - 1
      : null;
    if (next === null) return;
    e.preventDefault();
    pick(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <section
      aria-label="How Lilt works"
      className="mt-6.5"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="flex items-center justify-center gap-1 sm:gap-3">
        <button
          type="button"
          aria-label="Previous step"
          onClick={() => pick(index - 1)}
          className="grid size-9 cursor-pointer place-items-center rounded-full text-neutral-700 transition-colors hover:bg-white/40"
        >
          <ChevronLeftIcon aria-hidden="true" className="size-5" />
        </button>
        <div role="tablist" aria-label="Steps" className="flex gap-2.5 sm:gap-3.5" onKeyDown={onKeyDown}>
          {STEPS.map((s, i) => {
            const active = i === index;
            const Icon = s.icon;
            return (
              <button
                key={s.label}
                ref={(el) => { tabRefs.current[i] = el; }}
                type="button"
                role="tab"
                id={`hero-step-${i}`}
                aria-label={s.label}
                aria-selected={active}
                aria-controls={`hero-panel-${i}`}
                tabIndex={active ? 0 : -1}
                onClick={() => pick(i)}
                className={cn(
                  "relative grid size-12 cursor-pointer place-items-center rounded-[18px] ring-3 transition-colors sm:size-14.5 sm:rounded-[20px]",
                  active ? cn(s.tone.tab, "text-white ring-[#FCFBF8]") : "bg-white/55 text-neutral-700 ring-white/80 hover:bg-white/75",
                )}
              >
                <Icon aria-hidden="true" className="size-5.5" />
                {active && (
                  // The stem that joins the picked tab to the panel.
                  <svg aria-hidden="true" viewBox="0 0 40 16" className="absolute top-[calc(100%+2px)] left-1/2 h-4 w-10 -translate-x-1/2 fill-[#FCFBF8]">
                    <path d="M13 0h14v3c0 7 4 13 13 13H0c9 0 13-6 13-13z" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          aria-label="Next step"
          onClick={() => pick(index + 1)}
          className="grid size-9 cursor-pointer place-items-center rounded-full text-neutral-700 transition-colors hover:bg-white/40"
        >
          <ChevronRightIcon aria-hidden="true" className="size-5" />
        </button>
      </div>

      <div className="mx-auto mt-4.5 grid max-w-219 rounded-[28px] bg-[#FCFBF8] text-left shadow-[0_24px_60px_rgba(40,34,2,0.18)] sm:rounded-[36px]">
        {STEPS.map((s, i) => (
          <StepPanel key={s.label} step={s} index={i} active={i === index} />
        ))}
      </div>
    </section>
  );
}

function StepPanel({ step, index, active }: { step: Step; index: number; active: boolean }) {
  const Icon = step.icon;
  return (
    <div
      role="tabpanel"
      id={`hero-panel-${index}`}
      aria-labelledby={`hero-step-${index}`}
      aria-hidden={!active}
      inert={!active}
      className={cn(
        "col-start-1 row-start-1 grid gap-6 p-5 transition-opacity duration-500 motion-reduce:transition-none sm:p-8 lg:grid-cols-[330px_430px] lg:justify-between lg:gap-9 lg:p-10",
        active ? "opacity-100" : "pointer-events-none opacity-0",
      )}
    >
      <div className="flex flex-col justify-center">
        <p className="flex items-center gap-2.5">
          <span className={cn("grid size-6.5 place-items-center rounded-[9px] text-neutral-900", step.tone.tile)}>
            <Icon aria-hidden="true" className="size-3.5" strokeWidth={2.5} />
          </span>
          <span className="type-body-m-m text-neutral-900">{step.label}</span>
          {step.badge && (
            <span className={cn("rounded-lg px-2 type-body-sb-xxs text-neutral-900", step.tone.badge)}>{step.badge}</span>
          )}
        </p>
        <h2 className="mt-5 text-balance type-display-m-6 tracking-tight text-neutral-900">{step.title}</h2>
        <p className="mt-4 type-body-r-m text-neutral-500">{step.body}</p>
        {step.href && (
          <Link
            href={step.href}
            className="mt-8 inline-flex items-center gap-2 self-start border-b-2 border-neutral-900 pb-1 type-body-sb-m text-neutral-900 transition-colors hover:border-brand-600"
          >
            Learn more
            <ArrowRightIcon aria-hidden="true" className="size-4" />
          </Link>
        )}
      </div>

      <div aria-hidden="true" className={cn("relative flex h-75 items-center justify-center overflow-hidden rounded-[22px]", step.tone.well)}>
        {step.label === "Approve" ? <Pills tone={step.tone} /> : <Bars tone={step.tone} />}
        <div className="relative w-full max-w-75 px-3 sm:px-0">{step.mockup(active)}</div>
      </div>
    </div>
  );
}

const BAR_HEIGHTS = ["h-19", "h-[99px]", "h-[78px]", "h-[101px]", "h-20", "h-[103px]", "h-[82px]", "h-[105px]"];

/** The thin bars either side of the card. */
function Bars({ tone }: { tone: Tone }) {
  const side = (cls: string) => (
    <div className={cn("absolute inset-y-0 flex items-center gap-[7px]", cls)}>
      {BAR_HEIGHTS.map((h, i) => <span key={i} className={cn("w-0.5 rounded-full", h, tone.bar)} />)}
    </div>
  );
  return (
    <>
      {side("left-2.5")}
      {side("right-2.5")}
    </>
  );
}

/** Approve's softer, wider pills (the designer drew them instead of bars). */
function Pills({ tone }: { tone: Tone }) {
  const pill = (cls: string) => <span className={cn("absolute rounded-full", tone.bar, cls)} />;
  return (
    <>
      {pill("-left-3.5 top-27.5 h-27.5 w-7.5")}
      {pill("left-6 top-20 h-42.5 w-6")}
      {pill("left-14.5 top-32.5 h-22.5 w-5")}
      {pill("right-5 top-32.5 h-22.5 w-5")}
      {pill("right-14.5 top-20 h-42.5 w-6")}
      {pill("right-0 top-27.5 h-27.5 w-7.5")}
    </>
  );
}

const CARD = "rounded-2xl bg-white p-4 shadow-[0_10px_30px_rgba(40,34,2,0.10)]";
const CHIP = "inline-flex h-4.5 items-center gap-1 rounded-lg px-2 type-body-sb-xxs";

function ImportCard({ active }: { active: boolean }) {
  return (
    <div className={CARD}>
      <div className="flex items-center gap-3">
        <span className="grid size-8 place-items-center rounded-[9px] bg-[#D9F2E0] text-[#1A804D]">
          <FileIcon className="size-3.5" strokeWidth={2.25} />
        </span>
        <div className="min-w-0">
          <p className="truncate type-body-sb-xs text-neutral-900">2026 Content Plan.xlsx</p>
          <p className="type-body-r-xxs text-neutral-500">60 posts detected · 2 channels</p>
        </div>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#DFF5E7]">
        <div
          className={cn(
            "h-full rounded-full bg-[#71D597] transition-[width] duration-1000 ease-out motion-reduce:transition-none",
            active ? "w-3/4" : "w-0",
          )}
        />
      </div>
      <div className="mt-2.5 flex gap-1.5">
        <span className={cn(CHIP, "bg-brand-100 text-neutral-700")}>Draft 60</span>
        <span className={cn(CHIP, "bg-[#E0F5E6] text-[#1A734D]")}>
          Mapped <CheckIcon className="size-2.5" strokeWidth={3} />
        </span>
      </div>
      <span className="mt-2.5 flex h-9 items-center justify-center rounded-[10px] bg-neutral-900 type-body-sb-xs text-white">
        Import 60 posts
      </span>
    </div>
  );
}

function CreateCard() {
  return (
    <div className={cn(CARD, "space-y-3")}>
      <p className="flex h-9 items-center rounded-xl border border-neutral-50 px-3 type-body-r-xs text-neutral-500">
        Write a Reel caption for our Q4 launch
      </p>
      <div className="h-25 rounded-xl bg-[#EDF2FD] p-3">
        <p className="flex items-center gap-1.5 type-body-sb-xs text-neutral-800">
          <SparklesIcon className="size-3.5 text-[#B38000]" />
          Generated in your brand voice
        </p>
        <p className="mt-1.5 type-body-r-xs text-neutral-900">
          Q4 is here. Plan less, publish more — your calm content calendar is ready to go.
        </p>
      </div>
      <div className="flex gap-2">
        {(["instagram", "linkedin"] as const).map((p) => (
          <span key={p} className="inline-flex h-7 items-center gap-1.5 rounded-[10px] border border-neutral-50 px-2 type-body-sb-xs text-neutral-900">
            <PlatformIcon platform={p} size={16} />
            {p === "instagram" ? "Instagram" : "LinkedIn"}
          </span>
        ))}
      </div>
    </div>
  );
}

const REVIEWS = [
  { who: "RN", avatar: "bg-[#BFE6CC]", title: "Q4 launch Reel", status: "Approved", chip: "bg-[#E0F5E6] text-[#1A734D]" },
  { who: "DW", avatar: "bg-[#FFD9B3]", title: "Hiring announcement", status: "Changes requested", chip: "bg-[#FFEDD1] text-[#B3590D]" },
  { who: "PT", avatar: "bg-brand-500", title: "Giveaway caption", status: "In review", chip: "bg-brand-100 text-neutral-700" },
];

function ApproveCard() {
  return (
    <div className={CARD}>
      <p className="flex items-center gap-2 type-body-sb-s text-neutral-900">
        Needs review
        <span className="rounded-lg bg-[#FED6DE] px-1.5 type-body-sb-xxs">3</span>
      </p>
      <ul className="mt-3 space-y-2.75">
        {REVIEWS.map((r) => (
          <li key={r.who} className="flex items-center gap-3">
            <span className={cn("grid size-6.5 shrink-0 place-items-center rounded-full type-body-sb-xxs text-neutral-900", r.avatar)}>{r.who}</span>
            <span className="min-w-0 flex-1 truncate type-body-m-xs text-neutral-900">{r.title}</span>
            <span className={cn(CHIP, "shrink-0", r.chip)}>{r.status}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const SCHEDULED = [
  { platform: "instagram" as const, title: "Product teaser Reel", when: "Fri · 10:00" },
  { platform: "linkedin" as const, title: "Customer story post", when: "Wed · 08:30" },
];

function PublishCard() {
  return (
    <div className={CARD}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="type-body-sb-s text-neutral-900">Auto-publish</p>
          <p className="type-body-r-xs text-neutral-500">Goes out at the time you set</p>
        </div>
        <span className="relative h-5.5 w-9.5 shrink-0 rounded-full bg-[#33B380]">
          <span className="absolute top-0.5 right-0.5 size-4.5 rounded-full bg-white" />
        </span>
      </div>
      <ul className="mt-3 space-y-2.75">
        {SCHEDULED.map((s) => (
          <li key={s.title} className="flex h-11.25 items-center gap-3 rounded-xl bg-[#FEF7E9] px-3">
            <PlatformIcon platform={s.platform} size={24} />
            <div className="min-w-0 flex-1">
              <p className="truncate type-body-sb-xs text-neutral-900">{s.title}</p>
              <p className="type-body-r-xxs text-neutral-500">{s.when}</p>
            </div>
            <span className={cn(CHIP, "bg-[#FADEA8] text-neutral-900")}>Scheduled</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
