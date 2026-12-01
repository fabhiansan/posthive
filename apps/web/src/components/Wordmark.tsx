import { BRAND } from "../lib/brand";
import { cn } from "../lib/cn";

type Props = {
  /** `full`: the mark plus the LILT letters. `mark`: the icon only. */
  variant?: "full" | "mark";
  /** `light`: cream, white and yellow surfaces. `dark`: the dark sidebar. */
  surface?: "light" | "dark";
  size?: "sm" | "md" | "lg";
  className?: string;
};

// A logo is not body typography, so it sets its own size instead of a `type-*` token.
const MARK_SIZE = { sm: "size-7", md: "size-8", lg: "size-9" } as const;
const LETTER_HEIGHT = { sm: "h-3.5", md: "h-4", lg: "h-5" } as const;

/** Brand logo. Rendered with <img> + flat paths (no <defs> ids), so several can share a page. */
export function Wordmark({ variant = "full", surface = "light", size = "md", className }: Props) {
  const dark = surface === "dark";
  const src = dark ? "/icon-transparent.svg" : "/icon.svg";
  if (variant === "mark") {
    return <img src={src} alt={BRAND.name} className={cn("shrink-0", MARK_SIZE[size], className)} />;
  }
  return (
    <span
      role="img"
      aria-label={BRAND.name}
      className={cn("inline-flex items-center gap-2", dark ? "text-[#FFD24B]" : "text-brand-900", className)}
    >
      <img src={src} alt="" aria-hidden="true" className={cn("shrink-0", MARK_SIZE[size])} />
      <svg viewBox="786 147 1374 509" aria-hidden="true" className={cn("w-auto", LETTER_HEIGHT[size])} fill="currentColor">
        <path d="M1899.8 655.933V230.147H1737.35V147.067H2159.42V230.147H1996.23V655.933H1899.8Z" />
        <path d="M1518.77 655.933C1463.54 655.933 1418.77 611.162 1418.77 555.933V147.067H1515.2V572.111H1770.38V655.933H1518.77Z" />
        <path d="M1209.42 655.933V147.067H1305.85V655.933H1209.42Z" />
        <path d="M886.367 655.933C831.139 655.933 786.367 611.162 786.367 555.933V147.067H882.8V572.111H1118.97C1129.47 572.111 1137.97 580.618 1137.97 591.111V636.933C1137.97 647.427 1129.47 655.933 1118.97 655.933H886.367Z" />
      </svg>
    </span>
  );
}
