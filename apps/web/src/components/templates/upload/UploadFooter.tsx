import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * The bar under the scroller of the wizard: a white 56 px card (stacked below `lg`, where the status wraps) with what is true
 * now on the left (read out when it changes) and the buttons on the right. The page puts it OUTSIDE the scroller, so it never
 * covers content; on a phone the buttons fill the width. The buttons never shrink: the status gives way (ellipsis) instead.
 * `warn` shows the status as a reason something cannot go on; `statusId` lets a disabled button point at it.
 */
export function UploadFooter({ status, dot, warn, statusId, children }: { status: ReactNode; dot?: boolean; warn?: boolean; statusId?: string; children: ReactNode }) {
  return (
    <div className="card flex shrink-0 flex-col gap-3 px-4 py-3 lg:h-14 lg:flex-row lg:items-center lg:justify-between lg:px-6 lg:py-0">
      <p id={statusId} role="status" className={cn("min-w-0 flex-1 truncate type-body-r-xs max-lg:whitespace-normal", warn ? "text-brand-800" : "text-muted")}>
        {dot && <span aria-hidden className="mr-2 inline-block size-2 rounded-full bg-neutral-500 align-middle" />}
        {status}
      </p>
      <div className="flex shrink-0 gap-2 max-sm:flex-wrap max-sm:[&>*]:flex-1 sm:justify-end">{children}</div>
    </div>
  );
}
