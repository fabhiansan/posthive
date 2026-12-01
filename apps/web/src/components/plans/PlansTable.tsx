"use client";

import type { KeyboardEvent } from "react";
import { ChevronRightIcon, FileTextIcon } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { assetUrl } from "@/lib/api";
import { cn } from "@/lib/cn";
import { initialsOf, shortName } from "@/lib/dashboard-format";
import { importedOnText, type PlanItem } from "@/lib/plan-quartal";

type Props = {
  items: PlanItem[];
  /** The plan the Content List was showing when "Plan history" was pressed. */
  viewing: string | null;
  onOpen: (plan: PlanItem) => void;
};

/** One row per imported plan: the file, when and by whom, how many contents, and how far they are published. A row opens the plan's Content List. */
export function PlansTable({ items, viewing, onOpen }: Props) {
  function onKey(e: KeyboardEvent<HTMLTableRowElement>, plan: PlanItem) {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onOpen(plan);
    }
  }

  return (
    <Table aria-label="Imported plans" className="min-w-196 table-fixed">
      <TableHeader>
        <TableRow className="bg-bg hover:bg-bg">
          <TableHead className="w-[30%]">Plan</TableHead>
          <TableHead className="w-44">Imported on</TableHead>
          <TableHead className="w-40">Imported by</TableHead>
          <TableHead className="w-32">Contents</TableHead>
          <TableHead>Publish status</TableHead>
          <TableHead className="w-10" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((p) => {
          const here = p.id === viewing;
          return (
            <TableRow
              key={p.id}
              tabIndex={0}
              aria-label={`Open ${p.name}`}
              onClick={() => onOpen(p)}
              onKeyDown={(e) => onKey(e, p)}
              className={cn("cursor-pointer align-middle outline-none hover:bg-brand-50 focus-visible:bg-brand-50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset", here ? "bg-brand-50" : "bg-surface")}
            >
              <TableCell className="whitespace-normal">
                <div className="flex min-w-0 items-center gap-3">
                  <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand-800">
                    <FileTextIcon className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="flex min-w-0 items-center gap-2">
                      <span className="truncate type-body-sb-m text-fg" title={p.name}>
                        {p.name}
                      </span>
                      {here && <span className="shrink-0 rounded-full bg-brand-100 px-2 py-0.5 type-body-sb-xxs text-brand-800">Viewing</span>}
                    </p>
                    <p className="truncate type-body-r-xs text-muted-foreground" title={p.fileName}>
                      {p.fileName}
                    </p>
                  </div>
                </div>
              </TableCell>
              <TableCell className="tabular-nums whitespace-nowrap">{importedOnText(p.importedAt)}</TableCell>
              <TableCell>
                {p.importedBy ? (
                  <span className="flex items-center gap-2">
                    <Avatar className="size-7">
                      {p.importedBy.avatarUrl && <AvatarImage src={assetUrl(p.importedBy.avatarUrl)} alt="" />}
                      <AvatarFallback className="bg-brand-100 text-brand-800">{initialsOf(p.importedBy.name)}</AvatarFallback>
                    </Avatar>
                    <span className="truncate">{shortName(p.importedBy.name)}</span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                <span className="type-body-sb-m tabular-nums">{p.count}</span> <span className="text-muted-foreground">{p.count === 1 ? "content" : "contents"}</span>
              </TableCell>
              <TableCell>
                <dl className="grid w-fit grid-cols-[auto_auto] gap-x-6 gap-y-0.5 type-body-r-xs">
                  <dt className="text-muted-foreground">Published</dt>
                  <dd className="type-body-sb-s text-green-700 tabular-nums">{p.published}</dd>
                  <dt className="text-muted-foreground">Not published</dt>
                  <dd className="type-body-sb-s text-fg tabular-nums">{p.count - p.published}</dd>
                </dl>
              </TableCell>
              <TableCell className="text-neutral-500">
                <ChevronRightIcon aria-hidden="true" className="size-4" />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
