"use client";

import type { KeyboardEvent } from "react";
import { PlatformIcon } from "@/components/PlatformIcon";
import { StatusPill } from "@/components/dashboard/StatusPill";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/cn";
import { MY_TASK_LABEL, MY_TASK_PILL, dueDate, isUrgent, nextStep, overdue, pathLabel, type MyTaskItem } from "@/lib/my-tasks";
import { platformLabel } from "@/lib/platforms";

type Props = {
  items: MyTaskItem[];
  now: Date;
  /** The workspace needs approval: a draft is sent for review, else it is scheduled. Changes the words of the next step. */
  approvalRequired: boolean;
  /** The number of the first row on screen: 1 on the first page, 11 on the second. */
  firstNumber: number;
  /** A row was clicked, or Enter was pressed on it: the page decides what opens (the editor of a post to fix, else the drawer). */
  onOpen: (item: MyTaskItem) => void;
};

const COLUMNS = ["#", "Task", "Due date", "Platform", "Path", "Next step", "Status"];

/**
 * The posts of one tab for Marketing. No checkboxes: sending many posts for review at once stays in the Content List. A row is
 * a button: Tab reaches it, Enter opens it.
 */
export function MyTaskTable({ items, now, approvalRequired, firstNumber, onOpen }: Props) {
  const onKey = (e: KeyboardEvent<HTMLTableRowElement>, item: MyTaskItem) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onOpen(item);
    }
  };

  return (
    <div className="overflow-x-auto rounded-2xl border border-neutral-200">
      <Table aria-label="Your posts" className="min-w-240 type-body-r-xs">
        <TableHeader className="[&_tr]:border-neutral-50">
          <TableRow className="bg-neutral-50 hover:bg-neutral-50">
            {COLUMNS.map((name) => (
              <TableHead key={name} className="h-9 type-body-r-xs text-neutral-500">
                {name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item, index) => {
            const urgent = isUrgent(item, now);
            const when = dueDate(item.scheduledFor);
            return (
              <TableRow
                key={item.id}
                tabIndex={0}
                aria-label={`Open ${item.title}`}
                onClick={() => onOpen(item)}
                onKeyDown={(e) => onKey(e, item)}
                className="cursor-pointer border-neutral-50 bg-surface align-top outline-none hover:bg-brand-50 focus-visible:bg-brand-50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
              >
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
                  <p className="line-clamp-2 max-w-80 min-w-48 break-words text-neutral-950/70" title={nextStep(item, approvalRequired)}>
                    {nextStep(item, approvalRequired)}
                  </p>
                </TableCell>
                <TableCell className="py-3">
                  <StatusPill status={MY_TASK_PILL[item.state]}>{MY_TASK_LABEL[item.state]}</StatusPill>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
