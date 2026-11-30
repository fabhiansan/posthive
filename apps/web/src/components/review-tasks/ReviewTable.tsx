"use client";

import type { KeyboardEvent } from "react";
import { PlatformIcon } from "@/components/PlatformIcon";
import { StatusPill } from "@/components/dashboard/StatusPill";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/cn";
import { platformLabel } from "@/lib/platforms";
import { REVIEW_LABEL, REVIEW_PILL, briefLine, dueDate, isUrgent, overdue, pathLabel, type ReviewItem } from "@/lib/review-tasks";

type Props = {
  items: ReviewItem[];
  selected: ReadonlySet<string>;
  now: Date;
  /** The number of the first row on screen: 1 on the first page, 11 on the second. */
  firstNumber: number;
  onToggle: (id: string) => void;
  onToggleAll: (ids: string[], on: boolean) => void;
  /** A row was clicked, or Enter was pressed on it: the page decides what opens (the review of a pending post, else the drawer). */
  onOpen: (item: ReviewItem) => void;
};

const COLUMNS = ["#", "Task", "Due date", "Platform", "Path", "Brief / notes", "Status"];

/**
 * The posts of one tab for the approver. Only a pending row has a checkbox: an answered post cannot be approved or rejected
 * again, so ticking it would only be skipped later. A row is a button: Tab reaches it, Enter opens it; the checkbox keeps
 * its own click.
 */
export function ReviewTable({ items, selected, now, firstNumber, onToggle, onToggleAll, onOpen }: Props) {
  const pendingIds = items.filter((i) => i.review === "pending").map((i) => i.id);
  const allOn = pendingIds.length > 0 && pendingIds.every((id) => selected.has(id));
  const someOn = !allOn && pendingIds.some((id) => selected.has(id));

  // Keys count only when the row itself has focus, so Enter on the checkbox inside is the checkbox's
  const onKey = (e: KeyboardEvent<HTMLTableRowElement>, item: ReviewItem) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onOpen(item);
    }
  };

  return (
    <div className="overflow-x-auto rounded-2xl border border-neutral-200">
      <Table aria-label="Posts for approval" className="min-w-240 type-body-r-xs">
        <TableHeader className="[&_tr]:border-neutral-50">
          <TableRow className="bg-neutral-50 hover:bg-neutral-50">
            <TableHead className="h-9 w-10">
              {pendingIds.length > 0 && (
                <Checkbox
                  aria-label="Select all pending posts on this page"
                  checked={allOn ? true : someOn ? "indeterminate" : false}
                  onCheckedChange={(v) => onToggleAll(pendingIds, v === true)}
                />
              )}
            </TableHead>
            {COLUMNS.map((name) => (
              <TableHead key={name} className="h-9 type-body-r-xs text-neutral-500">
                {name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item, index) => {
            const on = selected.has(item.id);
            const urgent = isUrgent(item, now);
            const when = dueDate(item.scheduledFor);
            return (
              <TableRow
                key={item.id}
                tabIndex={0}
                aria-label={`Open ${item.title}`}
                data-state={on ? "selected" : undefined}
                onClick={() => onOpen(item)}
                onKeyDown={(e) => onKey(e, item)}
                className={cn("cursor-pointer border-neutral-50 bg-surface align-top outline-none hover:bg-brand-50 focus-visible:bg-brand-50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset", on && "bg-brand-50")}
              >
                <TableCell className="w-10 py-3" onClick={(e) => e.stopPropagation()}>
                  {item.review === "pending" && <Checkbox aria-label={`Select ${item.title}`} checked={on} onCheckedChange={() => onToggle(item.id)} />}
                </TableCell>
                <TableCell className="w-10 py-3 tabular-nums text-neutral-500">{firstNumber + index}</TableCell>
                <TableCell className="py-3 whitespace-normal">
                  <p className="line-clamp-2 max-w-64 min-w-40 type-body-m-xs break-words text-neutral-950" title={item.title}>
                    {item.title}
                  </p>
                </TableCell>
                <TableCell className="py-3 whitespace-nowrap">
                  {when ? (
                    <>
                      <p className={urgent ? "text-red-500" : "text-neutral-950"}>{when.day}</p>
                      <p className={cn("mt-1", urgent ? "text-red-500" : "text-neutral-950/60")}>
                        {when.time}
                        {overdue(item, now) && " · Overdue"}
                      </p>
                    </>
                  ) : (
                    <span className="text-neutral-950/60">No date</span>
                  )}
                </TableCell>
                <TableCell className="min-w-36 py-3 whitespace-normal">
                  {item.channels.length > 0 ? (
                    <ul className="space-y-1.5">
                      {item.channels.map((c) => (
                        <li key={c} className="flex min-w-0 items-center gap-2">
                          <PlatformIcon platform={c} size={18} />
                          <span className="min-w-0 truncate">{platformLabel(c)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-neutral-950/60">No channel</span>
                  )}
                </TableCell>
                <TableCell className="py-3 whitespace-nowrap text-neutral-950/70">{pathLabel(item.path)}</TableCell>
                <TableCell className="py-3 whitespace-normal">
                  <p className="line-clamp-2 max-w-80 min-w-48 break-words text-neutral-950/70" title={briefLine(item)}>
                    {briefLine(item)}
                  </p>
                </TableCell>
                <TableCell className="py-3">
                  <StatusPill status={REVIEW_PILL[item.review]}>{REVIEW_LABEL[item.review]}</StatusPill>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
