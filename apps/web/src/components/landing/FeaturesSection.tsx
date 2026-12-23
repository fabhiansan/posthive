"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRightIcon, CalendarIcon, ChartNoAxesColumnIcon, FlagIcon, PencilIcon, Share2Icon, UsersIcon, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { useMediaQuery, usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import { AnalyticsMock, CalendarMock, CreationMock, PlanMock, SocialMock, TeamMock } from "./featureMockups";

/*
 * "Core features": six tabs over one card, like the hero's showcase. From xl it moves on every 6 s
 * while on screen and wraps around; hover or focus holds it, reduced motion keeps it still, and a
 * picked tab stops it for good. Below xl the tabs only change when picked.
 */

const INTERVAL_MS = 6000;
const PICTURE_W = 496;

type Feature = { label: string; icon: LucideIcon; title: string; body: string; href?: string; picture: ReactNode };

const FEATURES: Feature[] = [
  {
    label: "Content Calendar",
    icon: CalendarIcon,
    title: "Every post, every channel, one calendar",
    body: "See every post across every channel by month, week or day. Filter by platform and spot gaps instantly.",
    picture: <CalendarMock />,
  },
  {
    label: "Content Creation",
    icon: PencilIcon,
    title: "Write, design and approve in one place",
    body: "Draft captions, attach assets and send for review without leaving the post. Templates keep every piece on-brand.",
    href: "/features/ai-caption-assist",
    picture: <CreationMock />,
  },
  {
    label: "Social Media Management",
    icon: Share2Icon,
    title: "Publish everywhere without switching tabs",
    body: "Connect your accounts, schedule once and publish automatically. Mirror a post to more accounts and follow every result in one place.",
    href: "/features/multi-platform-posting",
    picture: <SocialMock />,
  },
  {
    label: "Campaign Planning",
    icon: FlagIcon,
    title: "Plan campaigns from brief to launch",
    body: "Plan a whole quarter with AI or import your sheet, then follow each plan from draft to published so nothing slips.",
    href: "/features/bulk-csv-scheduling",
    picture: <PlanMock />,
  },
  {
    label: "Team Collaboration",
    icon: UsersIcon,
    title: "Everyone on the same page",
    body: "Assign designers, pin comments on drafts and route approvals to the right people. Every change is tracked.",
    picture: <TeamMock />,
  },
  {
    label: "Marketing Analytics",
    icon: ChartNoAxesColumnIcon,
    title: "Know what works, then do more of it",
    body: "Compare performance across channels and content pillars. Clear reports show reach, engagement and growth over time.",
    picture: <AnalyticsMock />,
  },
];

export function FeaturesSection() {
  const [index, setIndex] = useState(0);
  const [onScreen, setOnScreen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [stopped, setStopped] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  // Only the wide layout has a fixed card height; below it a tab change moves the page under the card.
  const wide = useMediaQuery("(min-width: 1280px)");
  const ref = useRef<HTMLElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const pictureRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const count = FEATURES.length;

  // The picture is drawn at 496 px wide; narrower cards shrink it to fit.
  useEffect(() => {
    const el = pictureRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setScale(Math.min(1, e.contentRect.width / PICTURE_W)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting), { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!wide || !onScreen || paused || stopped || reducedMotion) return;
    const t = setTimeout(() => setIndex((i) => (i + 1) % count), INTERVAL_MS);
    return () => clearTimeout(t);
  }, [index, wide, onScreen, paused, stopped, reducedMotion, count]);

  const wrap = (i: number) => (i + count) % count;
  const pick = (i: number) => {
    setIndex(wrap(i));
    setStopped(true);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const next =
      e.key === "ArrowRight" ? wrap(index + 1)
      : e.key === "ArrowLeft" ? wrap(index - 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? count - 1
      : null;
    if (next === null) return;
    e.preventDefault();
    pick(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <section
      ref={ref}
      id="features"
      aria-labelledby="features-title"
      className="mx-auto max-w-292 scroll-mt-24 px-5 py-24 sm:px-6 xl:py-32.5"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className="scroll-hidden d1 flex h-8 w-fit items-center rounded-full border border-neutral-900 px-4 text-[11px] font-semibold tracking-[0.08em] text-neutral-900">
        CORE FEATURES
      </span>
      <h2 id="features-title" className="scroll-hidden d2 mt-5 type-display-m-6 tracking-tight text-neutral-900 sm:[font:500_3.5rem/3.75rem_var(--ff-barlow)]">
        Everything content teams need. <br className="hidden sm:block" />
        Nothing they don’t.
      </h2>

      <div className="scroll-hidden d3 mt-12 rounded-[36px] bg-linear-to-b from-[#F1ECD6] via-[#FFF6D1] via-55% to-brand-500 px-4 pt-8 pb-6 sm:px-8 xl:h-171 xl:px-12 xl:pt-11 xl:pb-0 xl:mt-16">
        <div role="tablist" aria-label="Features" onKeyDown={onKeyDown} className="flex justify-center gap-2 sm:gap-3.5">
          {FEATURES.map((f, i) => {
            const active = i === index;
            const Icon = f.icon;
            return (
              <button
                key={f.label}
                ref={(el) => { tabRefs.current[i] = el; }}
                type="button"
                role="tab"
                id={`feature-tab-${i}`}
                aria-label={f.label}
                aria-selected={active}
                aria-controls={`feature-panel-${i}`}
                tabIndex={active ? 0 : -1}
                onClick={() => pick(i)}
                className={cn(
                  "grid size-11 cursor-pointer place-items-center rounded-[16px] ring-3 ring-white transition-colors sm:size-16 sm:rounded-[22px]",
                  active ? "bg-brand-500 text-neutral-900 shadow-[0_10px_24px_rgba(40,34,2,0.25)]" : "bg-white/60 text-neutral-600 hover:bg-white/85",
                )}
              >
                <Icon aria-hidden="true" className="size-5 sm:size-6" strokeWidth={1.75} />
              </button>
            );
          })}
        </div>

        <div
          data-feature-stage
          style={{ "--fs": scale } as CSSProperties}
          className="relative mt-6 grid rounded-[28px] bg-[#FDFCF8] shadow-[0_30px_60px_-30px_rgba(40,34,2,0.35)] sm:rounded-[32px] xl:mt-7 xl:h-125"
        >
          {FEATURES.map((f, i) => {
            const active = i === index;
            const Icon = f.icon;
            return (
              <div
                key={f.label}
                role="tabpanel"
                id={`feature-panel-${i}`}
                aria-labelledby={`feature-tab-${i}`}
                aria-hidden={!active}
                inert={!active}
                className={cn(
                  "col-start-1 row-start-1 grid gap-8 p-6 transition-opacity duration-500 motion-reduce:transition-none sm:p-10 xl:grid-cols-[392px_496px] xl:items-center xl:justify-between xl:py-10 xl:pr-10 xl:pl-12",
                  // Below xl the text and picture stack and the tabs differ in height: only the shown one takes space.
                  active ? "opacity-100" : "pointer-events-none opacity-0 max-xl:absolute max-xl:inset-x-0 max-xl:top-0",
                )}
              >
                <div>
                  <p className="flex items-center gap-3">
                    <span className="grid size-8 place-items-center rounded-[10px] bg-brand-500 text-neutral-900">
                      <Icon aria-hidden="true" className="size-4" strokeWidth={2.25} />
                    </span>
                    <span className="[font:500_1.25rem/1.75rem_var(--ff-barlow)] text-neutral-900">{f.label}</span>
                  </p>
                  <h3 className="mt-5.5 text-balance text-neutral-900 [font:500_1.75rem/2.125rem_var(--ff-barlow)] sm:[font:500_2.5rem/2.8125rem_var(--ff-barlow)]">{f.title}</h3>
                  <p className="mt-5.5 max-w-95 type-body-r-m text-neutral-500">{f.body}</p>
                  {f.href && (
                    <Link href={f.href} className="mt-5.5 inline-flex items-center gap-2 border-b-2 border-neutral-900 pb-0.5 type-body-sb-m text-neutral-900 transition-colors hover:border-brand-600">
                      Learn more
                      <ArrowRightIcon aria-hidden="true" className="size-4" />
                    </Link>
                  )}
                </div>
                <div ref={i === 0 ? pictureRef : undefined} className="relative h-[calc(420px*var(--fs,1))] w-full xl:h-105">
                  <div className="absolute top-0 left-1/2 origin-top -translate-x-1/2 scale-(--fs)">{f.picture}</div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
