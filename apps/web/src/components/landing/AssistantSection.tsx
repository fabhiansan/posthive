"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRightIcon, ImageIcon, LightbulbIcon, PencilIcon, SparklesIcon, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import { CaptionPicture, IdeasPicture, ImagesPicture, PlannerPicture } from "./assistantPictures";

/*
 * "AI Marketing Assistant": four items, one open at a time, with the matching picture beside them.
 * A bar under the open item fills in 6 s and the next item opens when it is full (animationend),
 * so pausing the bar pauses the rotation: off screen, under the pointer or with focus inside.
 * A click opens that item with a fresh bar and the rotation carries on; reduced motion has no bar.
 */

const PICTURE_W = 580;

type Item = { name: string; icon: LucideIcon; line: string; href?: string; picture: ReactNode };

const ITEMS: Item[] = [
  { name: "AI Content Ideas", icon: LightbulbIcon, line: "Fresh post ideas from your brand, key messages and content pillars.", picture: <IdeasPicture /> },
  {
    name: "Caption Assistant",
    icon: PencilIcon,
    line: "Write, rewrite or shorten captions and hashtags in your brand’s tone.",
    href: "/features/ai-caption-assist",
    picture: <CaptionPicture />,
  },
  { name: "AI Images", icon: ImageIcon, line: "Generate an image or a background for your design from a short prompt.", picture: <ImagesPicture /> },
  { name: "AI Marketing Planner", icon: SparklesIcon, line: "Plan a whole quarter with AI and turn it into drafts on your calendar.", picture: <PlannerPicture /> },
];

export function AssistantSection() {
  const [index, setIndex] = useState(0);
  const [cycle, setCycle] = useState(0);
  const [onScreen, setOnScreen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [scale, setScale] = useState(1);
  const reducedMotion = usePrefersReducedMotion();
  const ref = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting), { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // The picture is drawn at 580 px; a narrower column shrinks it to fit.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setScale(Math.min(1, e.contentRect.width / PICTURE_W)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const open = (i: number) => {
    setIndex(i);
    setCycle((c) => c + 1);
  };
  const running = onScreen && !paused;

  return (
    <section
      ref={ref}
      aria-labelledby="assistant-title"
      className="mx-auto grid max-w-312 px-5 py-24 sm:px-6 xl:grid-cols-[580px_540px] xl:justify-between xl:py-32.5"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="xl:col-start-2 xl:row-start-1 xl:pt-7.25">
        <p className="scroll-hidden d1 flex items-center gap-2.5 type-body-sb-s text-neutral-900">
          <span className="grid size-6.5 place-items-center rounded-lg bg-brand-500">
            <SparklesIcon aria-hidden="true" className="size-3.5" strokeWidth={2.25} />
          </span>
          AI Marketing Assistant
        </p>
        <h2 id="assistant-title" className="scroll-hidden d2 mt-4 type-display-m-6 tracking-tight text-neutral-900 sm:[font:500_2.5rem/2.8125rem_var(--ff-barlow)]">
          An assistant that already knows your brand voice.
        </h2>
        <p className="scroll-hidden d3 mt-3 max-w-118 type-body-r-m text-neutral-600">
          Ideas, captions, images and full-quarter plans — mapped straight into your calendar.
        </p>
      </div>

      <div
        ref={stageRef}
        data-assistant-stage
        style={{ "--as": scale } as CSSProperties}
        className="scroll-hidden d2 relative mt-10 h-[calc(580px*var(--as,1))] w-full xl:col-start-1 xl:row-span-2 xl:row-start-1 xl:mt-0"
      >
        <div aria-hidden="true" className="absolute top-0 left-1/2 size-145 origin-top -translate-x-1/2 scale-(--as)">
          {ITEMS.map((it, i) => (
            <div key={it.name} className={cn("absolute inset-0 transition-opacity duration-500 motion-reduce:transition-none", i === index ? "opacity-100" : "opacity-0")}>
              {it.picture}
            </div>
          ))}
        </div>
      </div>

      <ul className="scroll-hidden d3 mt-10 xl:col-start-2 xl:row-start-2 xl:mt-3.25">
        {ITEMS.map((it, i) => {
          const active = i === index;
          const Icon = it.icon;
          return (
            <li key={it.name} className="relative border-b-2 border-[#E4E1D6]">
              <button
                type="button"
                aria-expanded={active}
                aria-controls={active ? `assistant-item-${i}` : undefined}
                onClick={() => open(i)}
                className={cn(
                  "flex h-15 w-full cursor-pointer items-center gap-3.5 text-left text-[18px] font-semibold transition-colors",
                  active ? "text-neutral-900" : "text-[#A09A82] hover:text-neutral-700",
                )}
              >
                <Icon aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.75} />
                {it.name}
              </button>
              {active && (
                <div id={`assistant-item-${i}`} className="-mt-1.5 flex items-end gap-6 pb-6">
                  <p className="flex-1 text-[15px] leading-6 text-neutral-600">{it.line}</p>
                  {it.href && (
                    <Link
                      href={it.href}
                      aria-label={`Learn more about ${it.name}`}
                      className="grid size-8.5 shrink-0 place-items-center rounded-[9px] bg-[#EFEDE4] text-neutral-900 transition-colors hover:bg-brand-500"
                    >
                      <ArrowUpRightIcon aria-hidden="true" className="size-4" />
                    </Link>
                  )}
                </div>
              )}
              {active && !reducedMotion && (
                <span
                  key={`${i}-${cycle}`}
                  data-assistant-progress
                  onAnimationEnd={() => setIndex((n) => (n + 1) % ITEMS.length)}
                  className={cn(
                    "absolute inset-x-0 -bottom-0.5 h-0.5 origin-left bg-[#F2B900] animate-[landingProgress_6s_linear_forwards]",
                    !running && "[animation-play-state:paused]",
                  )}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
