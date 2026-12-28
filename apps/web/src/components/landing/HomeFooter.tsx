import Link from "next/link";
import { Wordmark } from "@/components/Wordmark";

const GROUPS = [
  {
    title: "Product",
    links: [
      ["Calendar", "/docs#calendar-view"],
      ["Content", "/docs#scheduling-posts"],
      ["Campaigns", "/docs#import-plan"],
      ["AI Assistant", "/features/ai-caption-assist"],
    ],
  },
  {
    title: "Company",
    links: [
      ["About", "#about"],
      ["Blog", "/blog"],
      ["Careers", "mailto:guna@posthive.co?subject=Careers"],
    ],
  },
  {
    title: "Resources",
    links: [
      ["Help center", "/docs"],
      ["Templates", "/docs#post-templates"],
      ["Status", "https://posthive.betteruptime.com/"],
    ],
  },
  {
    title: "Legal",
    links: [
      ["Privacy", "/privacy"],
      ["Terms", "/terms"],
    ],
  },
] as const;

export function HomeFooter() {
  return (
    <footer className="bg-brand-50">
      <div className="mx-auto max-w-290 px-5 pt-14 pb-10 lg:pt-[90px]">
        <div className="grid gap-10 lg:grid-cols-[274px_minmax(0,1fr)]">
          <div>
            <Link href="/" aria-label="LILT" className="flex w-fit rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-900">
              <Wordmark surface="dark" size="md" className="gap-1 text-[#E0A800] [&_svg]:h-[25px]" />
            </Link>
            <p className="mt-4 max-w-[274px] type-body-r-m tracking-[-0.015em] text-neutral-600">
              Good content helps you grow &amp; glow. LILT is the calm workspace for planning, creating and publishing social content — together.
            </p>
          </div>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-x-8 gap-y-7 lg:grid-cols-4 lg:gap-x-10">
            {GROUPS.map(({ title, links }) => (
              <div key={title}>
                <p className="mb-3 type-body-sb-xs tracking-widest text-neutral-600">{title}</p>
                <ul aria-label={title} className="space-y-1">
                  {links.map(([label, href]) => (
                    <li key={label}>
                      <Link
                        href={href}
                        className="inline-flex min-h-6 items-center rounded-sm type-body-r-m text-neutral-800 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
                      >
                        {label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <p className="mt-14 border-t border-neutral-50 pt-6 type-body-r-s text-neutral-600 lg:mt-[76px]">
          © {new Date().getFullYear()} LILT. All rights reserved.
        </p>
      </div>
    </footer>
  );
}
