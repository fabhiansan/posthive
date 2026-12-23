"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowRightIcon, CheckIcon, PlusIcon, RotateCwIcon, SendIcon, ArrowDownToLineIcon, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import { BrowserFrame, CalendarScreen, CanvasScreen, ImportScreen, ReviewScreen } from "./storyMockups";

/*
 * Landing section 3 (the designer's Section-3*.svg): five steps on a yellow field, each a
 * headline, an app screen in a browser frame and two floating notes. It plays once, 6 s a
 * step, only while on screen, and stops on Done; picking a step stops it, Restart replays.
 * From xl the frame and notes sit on the designer's 1380-wide stage (frame top = 0), scaled
 * down to the section's width; below xl only the frame is scaled and the notes follow it.
 */

const INTERVAL_MS = 6000;
const STAGE_W = 1380;
const FRAME_W = 920;
const SIDE_PAD = 40;

type Note = { accent: string; title: ReactNode; body: string; extra?: ReactNode };
type Step = {
  label: string;
  title: string;
  body: string;
  url: string;
  screen: ReactNode;
  left?: Note & { top: string };
  right?: Note & { top: string };
};

const SWATCHES = [
  "from-[#B07C3C] to-[#3D2810] ring-3 ring-brand-500",
  "from-[#BBD4C0] to-[#2F5C49]",
  "from-[#F6E4B4] to-[#C98F4C]",
  "from-[#C9D6E4] to-[#3C5A7A]",
];

const STEPS: Step[] = [
  {
    label: "Import",
    title: "Your whole quarter, in one upload.",
    body: "Drop in the spreadsheet you already have. Lilt checks every row first, so nothing messy reaches your calendar.",
    url: "app.lilt.studio/import",
    screen: <ImportScreen />,
    left: { top: "top-37", accent: "bg-[#2BAE66]", title: "60 posts ready", body: "Pulled from 74 spreadsheet rows. No copy-paste marathon." },
    right: { top: "top-82", accent: "bg-[#D43C2F]", title: "14 rows flagged", body: "6 invalid and 8 duplicates caught before they cost you." },
  },
  {
    label: "Create",
    title: "A canvas that writes with you.",
    body: "Design the post and let AI draft the headline and background. No blank-page panic, no switching tools.",
    url: "app.lilt.studio/studio",
    screen: <CanvasScreen />,
    left: { top: "top-47", accent: "bg-[#3B6FE0]", title: "3 headlines, one click", body: "Pick a type, tone and length. Apply the winner straight to the layer." },
    right: {
      top: "top-89.5",
      accent: "",
      title: "4 image options",
      body: "1:1 · 4:5 · 9:16 · 16:9",
      extra: (
        <div className="mt-4 flex gap-1.5">
          {SWATCHES.map((s) => <span key={s} className={cn("h-30 w-9.75 rounded-lg bg-linear-to-b", s)} />)}
        </div>
      ),
    },
  },
  {
    label: "Approve",
    title: "Sign-off without the chat chaos.",
    body: "Admins see the real design, caption and schedule side by side. Approve it, or send it back with a clear note.",
    url: "app.lilt.studio/review",
    screen: <ReviewScreen />,
    left: { top: "top-72", accent: "bg-[#E8365D]", title: "One place to decide", body: "No screenshots in group chats. No “which version is final?”" },
    right: {
      top: "top-44.5",
      accent: "bg-[#2BAE66]",
      title: <><CheckIcon aria-hidden="true" className="mr-1 inline size-5" strokeWidth={3} />Approved</>,
      body: "Dina (Admin) signed off. Scheduled for Sat, 07 Mar · 08:00.",
    },
  },
  {
    label: "Publish",
    title: "Schedule once. Show up on time.",
    body: "Approved posts land on one calendar and go out to your channels, while your team gets on with the next idea.",
    url: "app.lilt.studio/calendar",
    screen: <CalendarScreen />,
    left: { top: "top-34.5", accent: "bg-[#F08C00]", title: "Sat · 08:00", body: "LinkedIn + Instagram, scheduled together." },
    right: { top: "top-92", accent: "bg-[#2BAE66]", title: "Post published", body: "If a publish ever fails, retry it in one click." },
  },
  {
    label: "Done",
    title: "From messy sheet to published post.",
    body: "Import, create, approve and publish in one calm workspace your whole team understands.",
    url: "app.lilt.studio",
    screen: <CalendarScreen />,
  },
];

const VERBS: { word: string; icon: LucideIcon; tile: string; text: string }[] = [
  { word: "Import", icon: ArrowDownToLineIcon, tile: "bg-[#34C36B]", text: "text-[#34C36B]" },
  { word: "Create", icon: PlusIcon, tile: "bg-[#4A7BE6]", text: "text-[#4A7BE6]" },
  { word: "Approve", icon: CheckIcon, tile: "bg-[#F9335A]", text: "text-[#F9335A]" },
  { word: "Publish", icon: SendIcon, tile: "bg-[#F2A20C]", text: "text-[#F2A20C]" },
];

/** The lead-in above the yellow section (Section-3.svg): four coloured verbs that fade in one by one. */
export function StoryIntro() {
  return (
    <ul className="flex flex-col items-center gap-1 py-40 xl:py-58">
      {VERBS.map((v, i) => {
        const Icon = v.icon;
        return (
          <li key={v.word} className={cn("scroll-hidden flex items-center gap-4 sm:gap-6", `d${i + 1}`)}>
            <span aria-hidden="true" className={cn("grid size-11 place-items-center rounded-xl text-white sm:size-16.25 sm:rounded-2xl", v.tile)}>
              <Icon className="size-5 sm:size-7" strokeWidth={2} />
            </span>
            <span className={cn("text-6xl leading-none font-bold tracking-[-0.04em] sm:text-[100px] sm:leading-[105px]", v.text)}>{v.word}</span>
          </li>
        );
      })}
    </ul>
  );
}

function StepNote({ note, className }: { note: Note; className?: string }) {
  return (
    <div className={cn("rounded-2xl bg-white px-4 pt-4.5 pb-5 shadow-[0_20px_40px_rgba(40,34,2,0.18)]", className)}>
      {note.accent && <span className={cn("block h-1 w-7 rounded-full", note.accent)} />}
      <p className={cn("font-heading text-[22px] leading-6.5 font-semibold text-neutral-900", note.accent && "mt-3")}>{note.title}</p>
      <p className="mt-1.5 text-[12.5px] leading-[17px] text-neutral-500">{note.body}</p>
      {note.extra}
    </div>
  );
}

type Props = { user: boolean; loading: boolean };

export function StorySection({ user, loading }: Props) {
  const [index, setIndex] = useState(0);
  const [onScreen, setOnScreen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [stopped, setStopped] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const [scale, setScale] = useState({ s: 1, sw: 1 });
  const ref = useRef<HTMLElement>(null);
  const firstDot = useRef<HTMLButtonElement>(null);
  const last = STEPS.length - 1;

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => {
      const w = e.contentRect.width;
      setScale({ s: Math.min(1, (w - SIDE_PAD) / FRAME_W), sw: Math.min(1, w / STAGE_W) });
    });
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
    if (!onScreen || paused || stopped || reducedMotion || index === last) return;
    const t = setTimeout(() => setIndex((i) => i + 1), INTERVAL_MS);
    return () => clearTimeout(t);
  }, [index, onScreen, paused, stopped, reducedMotion, last]);

  const pick = (i: number) => {
    setIndex(i);
    setStopped(true);
  };
  const restart = () => {
    setIndex(0);
    setStopped(false);
    // Restart disappears once we leave Done; keep a keyboard user's place on step 01.
    firstDot.current?.focus();
  };

  return (
    <section
      ref={ref}
      aria-label="Lilt in five steps"
      className="relative overflow-hidden bg-brand-500"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <img src="/landing/story-bg.svg" alt="" aria-hidden="true" loading="lazy" decoding="async" className="pointer-events-none absolute inset-0 size-full object-cover" />

      <div data-story-stage className="relative grid" style={{ "--s": scale.s, "--sw": scale.sw } as CSSProperties}>
        {STEPS.map((s, i) => {
          const active = i === index;
          const done = i === last;
          return (
            <div
              key={s.label}
              aria-hidden={!active}
              inert={!active}
              className={cn(
                "col-start-1 row-start-1 flex flex-col transition-opacity duration-500 motion-reduce:transition-none",
                // Below xl the notes stack under the frame, so steps differ in height: only the
                // shown one takes space there, or Done (no notes) would leave a hole above the CTA.
                active ? "opacity-100" : "pointer-events-none opacity-0 max-xl:absolute max-xl:inset-x-0 max-xl:top-0",
              )}
            >
              <div className="mx-auto max-w-240 px-5 pt-16 text-center sm:px-6 xl:min-h-54 xl:pt-21">
                <h2 className="text-balance tracking-tight text-neutral-900 [font:600_2rem/2.5rem_var(--ff-barlow)] sm:[font:600_2.75rem/3.25rem_var(--ff-barlow)] xl:[font:600_3.5rem/4rem_var(--ff-barlow)]">
                  {s.title}
                </h2>
                <p className="mx-auto mt-3 max-w-165 text-pretty type-body-r-m text-neutral-700 sm:type-body-r-l">{s.body}</p>
              </div>

              <div className="relative mt-8 h-[calc(624px*var(--s,1))] xl:mt-4 xl:h-[calc(624px*var(--sw,1))]">
                <div className="absolute top-0 left-1/2 h-156 w-230 origin-top -translate-x-1/2 scale-(--s) xl:w-345 xl:scale-(--sw)">
                  <div className="absolute top-0 left-0 xl:left-57.5">
                    <BrowserFrame url={s.url}>{s.screen}</BrowserFrame>
                  </div>
                  {s.left && <StepNote note={s.left} className={cn("absolute left-9 hidden w-51.5 xl:block", s.left.top)} />}
                  {s.right && <StepNote note={s.right} className={cn("absolute left-284.5 hidden w-51.5 xl:block", s.right.top)} />}
                  {done && (
                    <div aria-hidden="true" className="hidden tracking-tight text-neutral-900 [font:600_2.3125rem/1_var(--ff-barlow)] xl:block">
                      <p className="absolute top-78 right-[1175px] -translate-y-1/2 whitespace-nowrap">Simple</p>
                      <p className="absolute top-78 left-[1175px] -translate-y-1/2 whitespace-nowrap">calm &amp; clear</p>
                    </div>
                  )}
                </div>
              </div>

              {(s.left || s.right) && (
                <div className="mx-auto mt-6 grid w-full max-w-115 items-start gap-3 px-5 sm:max-w-230 sm:grid-cols-2 sm:px-6 xl:hidden">
                  {s.left && <StepNote note={s.left} />}
                  {s.right && <StepNote note={s.right} />}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="relative mt-8 flex flex-col items-center gap-4 xl:mt-5.5">
        {loading ? (
          <span className="h-12 w-43 animate-pulse rounded-xl bg-neutral-900/20" />
        ) : (
          <Link
            href={user ? "/dashboard" : "/register"}
            className="inline-flex h-12 items-center gap-3 rounded-xl bg-neutral-900 px-6.5 type-body-sb-m text-brand-500 shadow-[0_8px_22px_rgba(40,34,2,0.25)] transition-colors hover:bg-neutral-800"
          >
            {user ? "Go to scheduler" : "Start for free"}
            <ArrowRightIcon aria-hidden="true" className="size-4" />
          </Link>
        )}
        {!user && !loading && <p className="type-body-m-s text-neutral-700">14-day free trial · No credit card required</p>}
      </div>

      <div className="relative mt-10 flex min-h-10.5 flex-wrap items-center justify-between gap-4 px-5 pb-8 sm:px-10 xl:static xl:mt-0 xl:block xl:h-14.5 xl:p-0">
        <div className="flex items-center gap-3.5 xl:absolute xl:bottom-8.5 xl:left-10">
          {STEPS.map((s, i) => {
            const active = i === index;
            return (
              <div key={s.label} className="flex items-center gap-3.5">
                <button
                  ref={i === 0 ? firstDot : undefined}
                  type="button"
                  aria-label={`Step ${i + 1}: ${s.label}`}
                  aria-current={active ? "step" : undefined}
                  onClick={() => pick(i)}
                  className={cn(
                    "grid size-7 cursor-pointer place-items-center rounded-full border text-[11px] transition-colors",
                    active ? "border-neutral-900 bg-neutral-900 text-brand-500" : "border-neutral-900/40 text-neutral-900/60 hover:border-neutral-900 hover:text-neutral-900",
                  )}
                >
                  {String(i + 1).padStart(2, "0")}
                </button>
                {active && <span aria-hidden="true" className="type-body-sb-m text-neutral-900">{s.label}</span>}
              </div>
            );
          })}
        </div>

        {index === last && (
          <button
            type="button"
            onClick={restart}
            className="inline-flex h-10.5 cursor-pointer items-center gap-2 rounded-xl border-2 border-neutral-900 px-6 type-body-sb-m text-neutral-900 transition-colors hover:bg-neutral-900 hover:text-brand-500 xl:absolute xl:right-10 xl:bottom-7"
          >
            <RotateCwIcon aria-hidden="true" className="size-4" />
            Restart
          </button>
        )}
      </div>
    </section>
  );
}
