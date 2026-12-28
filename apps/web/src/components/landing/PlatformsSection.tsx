import Image from "next/image";
import Link from "next/link";
import { ArrowUpRightIcon } from "lucide-react";

const PLATFORMS = [
  { id: "instagram", name: "Instagram" },
  { id: "linkedin", name: "LinkedIn" },
  { id: "threads", name: "Threads" },
  { id: "tiktok", name: "TikTok" },
  { id: "youtube", name: "YouTube" },
] as const;

const SUITES = [
  {
    id: "instagram",
    title: "Instagram suite",
    description: "Schedule feed posts, carousels and Reels. Review posts with your team before they go live.",
  },
  {
    id: "linkedin",
    title: "LinkedIn suite",
    description: "Publish to personal profiles and company pages, collect approvals and track page engagement in Lilt.",
  },
] as const;

export function PlatformsSection() {
  return (
    <section aria-labelledby="platforms-title" className="mx-auto max-w-229 px-5 pt-16 pb-20 sm:px-6 md:pt-19 md:pb-29">
      <div className="scroll-hidden d1 flex flex-col items-center text-center">
        <p className="flex min-h-8 w-fit items-center rounded-full border border-neutral-900 px-4 type-body-sb-xs tracking-wide text-neutral-800">
          SOCIAL MEDIA INTEGRATION
        </p>
        <h2 id="platforms-title" className="mt-4 text-balance type-display-m-6 tracking-tight text-neutral-900 sm:[font:500_3.5rem/3.75rem_var(--ff-barlow)]">
          Every channel, one calendar.
        </h2>
        <p className="mt-3 max-w-125 text-pretty type-body-r-m text-neutral-600 sm:type-body-r-l">
          Plan, review and schedule your Instagram and LinkedIn posts from one calendar.
        </p>
      </div>

      <div className="scroll-hidden d2 mx-auto mt-9 sm:mt-11">
        <ul role="list" aria-label="Social media platforms" className="mx-auto grid max-w-[292px] grid-cols-5 gap-2 text-center sm:max-w-[512px] sm:gap-4.5">
          {PLATFORMS.map(({ id, name }, index) => (
            <li key={id} className="min-w-0">
              <div className="relative grid aspect-square place-items-center rounded-2xl bg-neutral-50 sm:rounded-[25px]">
                {index > 0 && (
                  <span aria-hidden="true" className="absolute top-1/2 right-full h-5 w-2 -translate-y-1/2 bg-neutral-50 sm:h-8 sm:w-4.5" />
                )}
                <Image src={`/landing/platforms/${id}.svg`} alt="" width={40} height={40} className="size-7 sm:size-10" />
              </div>
              <span translate="no" className="mt-2 block type-body-sb-xxs text-neutral-800 sm:type-body-sb-xs">{name}</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-center text-pretty type-body-r-s text-neutral-600">
          Threads, TikTok and YouTube are planned for the web editor.
        </p>
      </div>

      <div className="scroll-hidden d3 mt-7 grid gap-4.5 md:grid-cols-2">
        {SUITES.map(({ id, title, description }) => (
          <Link
            key={id}
            href={`/platforms/${id}`}
            aria-labelledby={`platforms-${id}-title`}
            className="flex min-h-44.5 min-w-0 touch-manipulation scroll-mt-28 scroll-mb-20 flex-col rounded-[22px] bg-neutral-50 p-5.5 hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-neutral-700 focus-visible:ring-offset-2 motion-safe:transition-colors"
          >
            <div className="mb-8 flex items-center justify-between">
              <Image src={`/landing/platforms/${id}.svg`} alt="" width={32} height={32} />
              <span aria-hidden="true" className="grid size-6.5 place-items-center rounded-lg bg-white text-neutral-900">
                <ArrowUpRightIcon className="size-3.5" strokeWidth={2.5} />
              </span>
            </div>
            <h3 id={`platforms-${id}-title`} className="text-balance text-neutral-900 [font:500_1.5rem/1.75rem_var(--ff-barlow)]">{title}</h3>
            <p className="mt-1.5 type-body-r-s text-neutral-600">{description}</p>
          </Link>
        ))}
      </div>
    </section>
  );
}
