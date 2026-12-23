"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CheckIcon } from "lucide-react";
import { cn } from "@/lib/cn";

/*
 * "Who it's for": four role cards in a row from xl, one open at a time. Hovering a card opens
 * it after a short pause (so a pointer passing over does nothing), focus or a tap opens it at
 * once, and the last one stays open. Below xl the cards stack and open like an accordion.
 */

const HOVER_DELAY_MS = 100;

const ROLES = [
  {
    tag: "PLAN",
    name: "Marketers",
    body: "Plan campaigns, hit deadlines and prove impact with real numbers.",
    points: ["Quarter planning", "Plan progress", "Analytics"],
    photo: "/landing/role-marketers.webp",
  },
  {
    tag: "CREATE",
    name: "Designers",
    body: "Get clear briefs, share drafts and collect feedback in one place.",
    points: ["Briefs & assets", "Inline comments", "Version history"],
    photo: "/landing/role-designers.webp",
  },
  {
    tag: "GROW",
    name: "Business Owners",
    body: "Stay consistent on social without hiring a full team.",
    points: ["AI planner", "Auto-publish", "Simple dashboard"],
    photo: "/landing/role-business-owners.webp",
  },
  {
    tag: "SCALE",
    name: "Agencies & Teams",
    body: "Manage many brands, approvals and clients without the chaos.",
    points: ["Multi-workspace", "Approvals", "Team roles"],
    photo: "/landing/role-agencies-teams.webp",
  },
];

export function RolesSection() {
  const [open, setOpen] = useState(0);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const id = useId();

  const cancelHover = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  };
  const hover = (i: number) => {
    cancelHover();
    // Only the row (xl) opens on hover: in the stacked list an opening card moves the others
    // under the pointer, which would open them in turn.
    if (!window.matchMedia?.("(min-width: 1280px)").matches) return;
    hoverTimer.current = setTimeout(() => setOpen(i), HOVER_DELAY_MS);
  };
  useEffect(() => cancelHover, []);

  return (
    <section aria-labelledby={`${id}-title`} className="mx-auto max-w-292 px-5 py-24 sm:px-6 xl:py-32.5">
      <span className="scroll-hidden d1 flex h-8 w-fit items-center rounded-full border border-neutral-900 px-4 text-[11px] font-semibold tracking-[0.08em] text-neutral-900">
        WHO IT’S FOR
      </span>
      <h2 id={`${id}-title`} className="scroll-hidden d2 mt-5 max-w-150 type-display-m-6 tracking-tight text-neutral-900 sm:[font:500_3.5rem/3.75rem_var(--ff-barlow)]">
        Built for everyone who touches content.
      </h2>
      <p className="scroll-hidden d3 mt-4.5 type-body-r-m text-neutral-500 sm:type-body-r-l">Whether you post for one brand or forty, Lilt adapts to how you work.</p>

      <ul className="scroll-hidden d4 mt-12 flex flex-col gap-3 xl:mt-13.5 xl:h-105 xl:flex-row">
        {ROLES.map((r, i) => {
          const isOpen = i === open;
          return (
            <li
              key={r.name}
              onMouseEnter={() => hover(i)}
              onMouseLeave={cancelHover}
              className={cn(
                "relative overflow-hidden rounded-[28px] border border-neutral-50 transition-[flex-grow,background-color,box-shadow] duration-300 motion-reduce:transition-none xl:min-w-0 xl:basis-0",
                "before:pointer-events-none before:absolute before:inset-x-0 before:bottom-0 before:h-37.5 before:bg-linear-to-b before:from-[#FFF6D1]/0 before:to-[#FFD966]/35",
                isOpen ? "bg-white shadow-[0_24px_40px_-24px_rgba(40,34,2,0.22)] xl:grow-[2.6]" : "bg-white/60 xl:grow",
              )}
            >
              <h3>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={`${id}-${i}`}
                  onFocus={() => setOpen(i)}
                  onClick={() => setOpen(i)}
                  className="block w-full cursor-pointer px-6 pt-6 pb-5 text-left after:absolute after:inset-0 xl:w-auto xl:px-7.25 xl:pt-7.5 xl:pb-0"
                >
                  <span className="block text-[10.5px] font-semibold tracking-[0.14em] text-[#997300]">{r.tag}</span>
                  <span
                    className={cn(
                      "mt-1.5 block text-neutral-900",
                      isOpen ? "[font:500_1.75rem/2.125rem_var(--ff-barlow)] xl:w-53 xl:[font:500_2rem/2.375rem_var(--ff-barlow)]" : "[font:500_1.5rem/1.875rem_var(--ff-barlow)]",
                    )}
                  >
                    {r.name}
                  </span>
                </button>
              </h3>

              <div
                id={`${id}-${i}`}
                inert={!isOpen}
                className={cn(
                  "relative px-6 pb-6 transition-[opacity,visibility] duration-300 motion-reduce:transition-none xl:static xl:block xl:px-7.25 xl:pb-0",
                  isOpen ? "sm:grid sm:grid-cols-[1fr_200px] sm:gap-6 xl:visible xl:opacity-100 xl:delay-150" : "hidden xl:invisible xl:opacity-0",
                )}
              >
                <div className="flex flex-col">
                  <p className="mt-2 type-body-r-m text-neutral-500 xl:w-53">{r.body}</p>
                  <ul className="mt-6 space-y-2.5 xl:absolute xl:bottom-7 xl:left-7.25 xl:mt-0">
                    {r.points.map((p) => (
                      <li key={p} className="flex items-center gap-3 type-body-sb-s text-neutral-700">
                        <span aria-hidden="true" className="grid size-5.5 shrink-0 place-items-center rounded-full bg-brand-500 text-neutral-900">
                          <CheckIcon className="size-3.5" strokeWidth={3} />
                        </span>
                        {p}
                      </li>
                    ))}
                  </ul>
                </div>
                <img
                  src={r.photo}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  width={230}
                  height={388}
                  className="mt-6 aspect-[230/300] w-full rounded-[20px] object-cover sm:mt-2 sm:aspect-[4/5] xl:absolute xl:top-4 xl:right-4 xl:mt-0 xl:h-97 xl:w-57.5"
                />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
