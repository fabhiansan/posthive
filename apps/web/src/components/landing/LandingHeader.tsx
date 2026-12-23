"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MenuIcon, XIcon } from "lucide-react";
import { Wordmark } from "@/components/Wordmark";
import { cn } from "@/lib/cn";

const LINKS = [
  { label: "Features", href: "#features" },
  { label: "AI Assistant", href: "/features/ai-caption-assist" },
  { label: "Pricing", href: "#pricing" },
  { label: "FAQ", href: "/pricing#faq" },
];

const LINK =
  "relative py-1 type-body-m-s text-neutral-800 transition-colors hover:text-neutral-900 after:absolute after:inset-x-0 after:-bottom-0.5 after:h-0.5 after:origin-left after:scale-x-0 after:bg-brand-500 after:transition-transform hover:after:scale-x-100 motion-reduce:after:transition-none";
const LOG_IN = "inline-flex h-10 items-center rounded-xl border border-[#D8B433] px-4 type-body-m-s text-neutral-900 transition-colors hover:bg-brand-100";
const START = "inline-flex h-10 items-center rounded-xl bg-brand-500 px-4 type-body-m-s text-neutral-900 transition-colors hover:bg-brand-400";

type Props = { user: boolean; loading: boolean };

/** The landing page's floating navbar. Other marketing pages still use LandingNav. */
export function LandingHeader({ user, loading }: Props) {
  const [open, setOpen] = useState(false);
  const cta = user ? { label: "Go to scheduler", href: "/dashboard" } : { label: "Start free", href: "/register" };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className="fixed inset-x-0 top-0 z-100 px-6 pt-6 sm:px-8 sm:pt-9 lg:px-16">
      <div className="mx-auto max-w-312 rounded-[18px] border border-neutral-50 bg-brand-50/90 shadow-[0_8px_32px_rgba(40,34,2,0.08)] backdrop-blur-xl">
        <div className="flex h-15 items-center gap-3 pr-3 pl-5">
          <nav aria-label="Main" className="flex flex-1 items-center gap-12">
            <Link href="/" aria-label="Lilt" className="shrink-0">
              <Wordmark surface="dark" size="lg" className="text-[#E0A800]" />
            </Link>
            <ul className="hidden items-center gap-7 lg:flex">
              {LINKS.map((l) => (
                <li key={l.label}>
                  <a href={l.href} className={LINK}>{l.label}</a>
                </li>
              ))}
            </ul>
            {!loading && (
              <div className="ml-auto hidden items-center gap-3 lg:flex">
                {!user && <Link href="/login" className={LOG_IN}>Log in</Link>}
                <Link href={cta.href} className={START}>{cta.label}</Link>
              </div>
            )}
          </nav>

          {!loading && <Link href={cta.href} className={cn(START, "h-9 px-3.5 lg:hidden")}>{cta.label}</Link>}
          <button
            type="button"
            aria-label="Menu"
            aria-expanded={open}
            aria-controls="landing-mobile-menu"
            onClick={() => setOpen((o) => !o)}
            className="grid size-9 cursor-pointer place-items-center rounded-lg text-neutral-900 hover:bg-brand-100 lg:hidden"
          >
            {open ? <XIcon aria-hidden="true" className="size-5" /> : <MenuIcon aria-hidden="true" className="size-5" />}
          </button>
        </div>

        {open && (
          <nav id="landing-mobile-menu" aria-label="Mobile" className="flex flex-col gap-1 border-t border-neutral-50 p-3 lg:hidden">
            {LINKS.map((l) => (
              <a key={l.label} href={l.href} onClick={() => setOpen(false)} className="rounded-lg px-2 py-2.5 type-body-m-s text-neutral-800 hover:bg-brand-100">
                {l.label}
              </a>
            ))}
            {!user && !loading && (
              <Link href="/login" onClick={() => setOpen(false)} className={cn(LOG_IN, "mt-2 justify-center")}>Log in</Link>
            )}
          </nav>
        )}
      </div>
    </header>
  );
}
