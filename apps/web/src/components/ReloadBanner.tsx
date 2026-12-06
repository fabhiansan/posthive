"use client";

// The one top banner of F4.3: an old tab, or a paint capability that changed since this tab loaded, gets a
// "Reload now" button instead of a failing editor later. It never auto-reloads (the button goes through the
// browser's own leave guard for unsaved changes) and it is not dismissible.

import { CircleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { bannerReason, useHealthWatch } from "@/lib/capabilities";
import { TONE } from "@/lib/tone";

const COPY: Record<Exclude<ReturnType<typeof bannerReason>, null>, string> = {
  build: "This tab is running an older version. Reload to continue.",
  "paint-on": "Paint editing is now available. Reload to enable it.",
  "paint-off": "Paint editing is temporarily read-only. Reload for the current version.",
};

export function ReloadBanner() {
  const { initial, latest } = useHealthWatch();
  const reason = bannerReason(initial, latest, process.env.NEXT_PUBLIC_BUILD_ID);
  if (!reason) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed inset-x-0 top-0 z-[9999] flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b px-4 py-2 shadow-sm ${TONE.warning}`}
    >
      <CircleAlertIcon className="size-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0 break-words type-body-r-s">{COPY[reason]}</p>
      <Button size="sm" variant="secondary" className="shrink-0" onClick={() => window.location.reload()}>
        Reload now
      </Button>
    </div>
  );
}
