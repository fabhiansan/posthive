"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { RingBackdrop } from "./RingBackdrop";
import styles from "./ClosingCtaSection.module.css";

type Props = { user: boolean; loading: boolean };

export function ClosingCtaSection({ user, loading }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [paused, setPaused] = useState(false);
  const [canAnimate, setCanAnimate] = useState(false);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(panel);
    setCanAnimate(true);
    return () => observer.disconnect();
  }, []);

  return (
    <section aria-labelledby="closing-cta-title" className="mx-auto max-w-345 px-5 py-10 md:py-15">
      <div
        ref={panelRef}
        className="relative isolate grid min-h-125 place-items-center overflow-hidden rounded-[28px] bg-brand-500 px-5 py-16 md:min-h-170 md:rounded-[48px]"
      >
        <div
          aria-hidden="true"
          className={cn("pointer-events-none absolute inset-y-0 left-1/2 w-[122%] -translate-x-1/2 md:w-full", styles.backdrop)}
          data-running={visible && !paused}
        >
          <RingBackdrop />
          <div className={cn("absolute inset-0", styles.light)} />
        </div>

        <div className="relative flex w-full flex-col items-center text-center">
          <p className="inline-flex min-h-8 w-fit items-center rounded-full border border-neutral-900 px-4 type-body-sb-xs tracking-wide text-neutral-700">
            READY WHEN YOU ARE
          </p>
          <h2
            id="closing-cta-title"
            className="mt-6 max-w-[43rem] text-balance tracking-tight text-neutral-900 [font:600_2.5rem/1.03_var(--ff-barlow)] sm:[font:600_3.5rem/1.08_var(--ff-barlow)] lg:mt-7 lg:[font:600_4.375rem/4.75rem_var(--ff-barlow)]"
          >
            Your calmest content week starts here.
          </h2>
          <p className="mt-6 max-w-150 text-pretty type-body-r-m text-neutral-700 sm:type-body-r-l">
            Plan the week once, let AI draft the posts and approve them together. LILT publishes each one right on time.
          </p>
          <div className="mt-9 min-h-[57px]">
            {!loading && (
              <Link
                href={user ? "/dashboard" : "/register"}
                className="inline-flex min-h-[57px] items-center justify-center rounded-xl bg-neutral-900 px-6 py-3 type-body-m-m text-brand-500 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-900 sm:min-w-[234px] sm:type-body-m-l"
              >
                {user ? "Go to scheduler" : "Start free — it’s quick"}
              </Link>
            )}
          </div>
        </div>
        {canAnimate && (
          <button
            type="button"
            onClick={() => setPaused((value) => !value)}
            className={cn("absolute bottom-3 left-4 min-h-10 cursor-pointer rounded-lg px-2 type-body-m-xs text-neutral-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 md:left-6", styles.motionControl)}
          >
            {paused ? "Resume animation" : "Pause animation"}
          </button>
        )}
      </div>
    </section>
  );
}
