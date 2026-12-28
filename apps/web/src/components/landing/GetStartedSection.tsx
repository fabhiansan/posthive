"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowUpRightIcon, DownloadIcon, SparkleIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { RoleBackdrop } from "./RoleBackdrop";
import styles from "./GetStartedSection.module.css";

const CARDS = [
  {
    role: "marketer",
    label: "Marketer",
    result: "Organized",
    icon: DownloadIcon,
    portrait: { width: 438, height: 818, className: "left-[21.32%] w-[57.63%]" },
    roleColor: "from-[#6B6535] via-[#6B6535] to-[#6B6535]/65",
    resultColor: "to-[#EFEBD3]",
  },
  {
    role: "designer",
    label: "Designer",
    result: "On-brand",
    icon: SparkleIcon,
    portrait: { width: 626, height: 888, className: "left-[16.09%] w-[68.04%]" },
    roleColor: "from-[#7A5C00] via-[#7A5C00] to-[#7A5C00]/65",
    resultColor: "to-[#FFE27A]",
  },
  {
    role: "social-media-manager",
    label: "Social Media Manager",
    result: "On time",
    icon: ArrowUpRightIcon,
    portrait: { width: 470, height: 820, className: "left-[19.21%] w-[61.84%]" },
    roleColor: "from-[#98492B] via-[#98492B] to-[#98492B]/65",
    resultColor: "to-[#FFDDC7]",
  },
] as const;

type Props = { user: boolean; loading: boolean };

export function GetStartedSection({ user, loading }: Props) {
  const cards = useRef<HTMLUListElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = cards.current;
    if (!el || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <section id="get-started" aria-labelledby="get-started-title" className="px-6 py-20 xl:py-30">
      <div className="mx-auto flex max-w-150 flex-col items-center text-center">
        <p className="flex h-10 min-w-30 items-center justify-center rounded-full border border-neutral-900 px-4 type-body-sb-xs tracking-wider text-neutral-900">
          GET STARTED
        </p>
        <h2 id="get-started-title" className="mt-5 max-w-140 text-balance type-display-m-6 tracking-tight text-neutral-900 sm:[font:500_4rem/4rem_var(--ff-barlow)]">
          From the first post to the final report
        </h2>
        <p className="mt-4 text-pretty type-body-r-m text-neutral-600 sm:type-body-r-l">
          Everything around your content, handled in one place. Import your plan, create with AI, approve with your team and publish at the best time, without the busywork.
        </p>
        <div className="mt-5 min-h-12">
          {!loading && (
            <Link
              href={user ? "/dashboard" : "/register"}
              className="inline-flex min-h-12 min-w-36 items-center justify-center rounded-xl bg-neutral-900 px-5 type-body-sb-m text-brand-100 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-900"
            >
              {user ? "Go to scheduler" : "Start for free"}
            </Link>
          )}
        </div>
      </div>

      <ul
        ref={cards}
        role="list"
        className={cn(
          "mx-auto mt-6 grid max-w-315 grid-cols-1 items-center justify-items-center gap-6 lg:grid-cols-[380fr_460fr_380fr] lg:gap-5",
          visible && styles.playing,
        )}
      >
        {CARDS.map(({ role, label, result, icon: Icon, portrait, roleColor, resultColor }) => {
          const isDesigner = role === "designer";
          const frame = isDesigner ? "top-[10%]" : "top-[13.793%]";

          return (
            <li
              key={role}
              className={cn(
                "relative w-full min-w-0 text-neutral-900",
                isDesigner ? "aspect-[460/400] max-w-115" : "aspect-[380/348] max-w-95 lg:-translate-y-1",
              )}
            >
              <div className={cn("absolute inset-x-0 bottom-0 overflow-hidden rounded-[32px]", frame)}>
                <RoleBackdrop role={role} />
              </div>
              <div className="absolute inset-0 overflow-hidden rounded-b-[32px]">
                <Image
                  src={`/landing/get-started/${role}.webp`}
                  width={portrait.width}
                  height={portrait.height}
                  alt=""
                  sizes={isDesigner ? "(min-width: 1380px) 313px, (min-width: 1024px) 23vw, 313px" : "(min-width: 1380px) 235px, (min-width: 1024px) 18vw, 235px"}
                  className={cn("absolute top-0 h-auto", portrait.className)}
                />
              </div>
              <div aria-hidden="true" className={cn("pointer-events-none absolute inset-x-0 bottom-0", frame)}>
                <div className="absolute top-[8%] left-[6%] grid size-10 place-items-center rounded-2xl bg-brand-50/85 xl:size-13">
                  <Icon className="size-5 xl:size-6" strokeWidth={2} />
                </div>
              </div>
              <span className={cn("absolute top-1/2 -left-2 rounded-full bg-linear-to-r px-3 py-2 type-body-m-xs text-white shadow-md xl:px-4.5 xl:type-body-m-s", roleColor)}>
                {label}
              </span>
              <span className={cn("absolute top-[65%] -right-2 rounded-full bg-linear-to-r from-white px-3 py-2 type-body-m-xs shadow-md xl:px-4.5 xl:type-body-m-s", resultColor)}>
                {result}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
