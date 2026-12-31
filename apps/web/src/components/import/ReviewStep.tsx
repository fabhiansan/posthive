"use client";

import { useEffect, useMemo, useState } from "react";
import { FileSpreadsheetIcon } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { InlineAlert } from "@/components/InlineAlert";
import { PlatformIcon } from "@/components/PlatformIcon";
import { cn } from "@/lib/cn";
import { initialsOf } from "@/lib/dashboard-format";
import { formatBytes } from "@/lib/import-file";
import {
  categoryLabel,
  channelCell,
  dateCell,
  groupLabel,
  groupSummary,
  inFileOrder,
  inTab,
  paginate,
  picOf,
  tabCounts,
  type Classified,
  type RowTab,
  type RowTone,
} from "@/lib/import-rows";
import { Pager } from "@/components/Pager";
import { ImportStat } from "./ImportStat";

const TABS: ReadonlyArray<{ key: RowTab; label: string }> = [
  { key: "all", label: "All rows" },
  { key: "valid", label: "Valid" },
  { key: "attention", label: "Needs attention" },
  { key: "excluded", label: "Excluded" },
];

// The table follows the width of its own box (zoom, sidebar, laptop size), never the window. Wide: every column.
// Under 64rem Category and PIC sit under the title; under 46rem Channel, date and Validation join them there too.
const WIDE_ONLY = "hidden @min-[64rem]:table-cell";
const MID_UP = "hidden @min-[46rem]:table-cell";

const BADGE: Record<RowTone, "success" | "danger" | "warning" | "default"> = {
  success: "success",
  danger: "danger",
  warning: "warning",
  neutral: "default",
};

type Props = {
  file: { name: string; size: number; rows: number; mappedColumns: number; totalColumns: number };
  /** Every row with what it is right now (classify), worked out once by the page. */
  items: Classified[];
  /** Everything is locked while the import is being saved. */
  locked: boolean;
  /** How many fixes the user made, for "You fixed 2 records". */
  fixedCount: number;
  onEditMapping: () => void;
  onExclude: (sourceRow: number) => void;
  onInclude: (sourceRow: number) => void;
  /** The header checkbox: include (true) or exclude (false) every row of the open tab, on every page. */
  onSetIncluded: (sourceRows: number[], included: boolean) => void;
  onFix: (sourceRow: number) => void;
};

/** Step 3: the counts, the tabs, and one row per record with what is wrong with it and what to do. */
export function ReviewStep({ file, items, locked, fixedCount, onEditMapping, onExclude, onInclude, onSetIncluded, onFix }: Props) {
  const [tab, setTab] = useState<RowTab>("all");
  const [page, setPage] = useState(1);

  const counts = tabCounts(items);
  const shown = useMemo(() => inFileOrder(items.filter((i) => inTab(i, tab))), [items, tab]);
  const view = paginate(shown, page);
  const includedShown = shown.filter((i) => !i.row.removed).length;
  const allOn = shown.length > 0 && includedShown === shown.length;
  const excludedNote = counts.excluded;

  // Fixing the last row of a page, or switching tab, can leave the page number past the end
  useEffect(() => {
    if (page !== view.page) setPage(view.page);
  }, [page, view.page]);

  const allGood = counts.attention === 0 && counts.valid > 0;
  const grouped = groupSummary(items.map((i) => i.row));
  // A Post Key problem cannot be edited here: say where it is fixed
  const needsFile = items.some((i) => i.state.needsAttention && !i.state.fixable);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <section aria-label="File" className="flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-surface px-5 py-4">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-bg text-neutral-600">
          <FileSpreadsheetIcon aria-hidden="true" className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate type-body-sb-m">{file.name}</p>
          <p className="type-body-r-xs text-muted">
            {formatBytes(file.size)} · {file.rows} {file.rows === 1 ? "row" : "rows"} · {file.mappedColumns} of {file.totalColumns} columns mapped
            {grouped && ` · ${grouped} grouped by Post Key`}
          </p>
        </div>
        <Button variant="secondary" onClick={onEditMapping} disabled={locked}>
          Edit mapping
        </Button>
      </section>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <ImportStat value={counts.all} label="Total records" />
        <ImportStat value={counts.valid} label="Valid records" tone="success" />
        <ImportStat value={counts.attention} label="Records requiring attention" tone={counts.attention > 0 ? "danger" : "default"} />
        <ImportStat value={counts.excluded} label="Excluded records" tone={counts.excluded > 0 ? "brand" : "default"} />
      </div>

      {counts.attention > 0 ? (
        <InlineAlert tone="danger" title={`${counts.attention} ${counts.attention === 1 ? "row needs" : "rows need"} your attention before import`}>
          Fix them, or exclude them; excluded rows stay in the Excluded tab and can be included again any time.
          {needsFile && " A Post Key problem can't be edited here: correct it in your file and upload it again, or exclude that post."}
        </InlineAlert>
      ) : allGood ? (
        <InlineAlert tone="success" title="All records are ready to import">
          {fixedCount > 0 ? `You fixed ${fixedCount} ${fixedCount === 1 ? "record" : "records"}. ` : ""}
          {counts.valid} {counts.valid === 1 ? "row" : "rows"} will be added to your content list as drafts.
          {excludedNote > 0 ? ` ${excludedNote} excluded ${excludedNote === 1 ? "row" : "rows"} won't be imported; you can include them again before confirming.` : ""}
        </InlineAlert>
      ) : (
        <InlineAlert tone="warning" title="Nothing to import yet">
          Every row is excluded. Include at least one row to continue.
        </InlineAlert>
      )}

      <section aria-labelledby="rows-title" className="rounded-2xl border border-border bg-surface p-4 sm:p-5">
        <h2 id="rows-title" className="sr-only">
          Records
        </h2>
        <Tabs value={tab} onValueChange={(v) => { setTab(v as RowTab); setPage(1); }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              {/* wraps to a second line on a narrow box: a hidden-scrollbar strip would hide the Excluded tab */}
              <TabsList aria-label="Row views" className="flex-wrap justify-start border-0 bg-transparent p-0">
                {TABS.map((t) => (
                  <TabsTrigger key={t.key} value={t.key} className="group-data-[variant=default]/tabs-list:data-[state=active]:bg-bg group-data-[variant=default]/tabs-list:data-[state=active]:text-fg">
                    {t.label}
                    <Badge
                      variant={t.key === "attention" && counts.attention > 0 ? "danger" : t.key === "valid" ? "success" : "plain"}
                      className="ml-1 min-w-5 justify-center rounded-full px-1.5"
                    >
                      {counts[t.key]}
                    </Badge>
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <p className="type-body-r-xs text-muted">Fix a record to edit it · Exclude keeps it out of this import only</p>
          </div>
        </Tabs>

        {/* @container: on a narrow box (zoomed in, small laptop) Category and PIC fold under the title and Channel keeps only its icons, so nothing scrolls sideways */}
        <div className="@container mt-3 rounded-xl border border-border">
          <Table aria-label={TABS.find((t) => t.key === tab)?.label} className="min-w-80">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-10">
                  <Checkbox
                    aria-label={`Include every row in ${TABS.find((t) => t.key === tab)?.label ?? "this view"}`}
                    checked={allOn ? true : includedShown > 0 ? "indeterminate" : false}
                    disabled={locked || shown.length === 0}
                    onCheckedChange={() => onSetIncluded(shown.map((i) => i.row.sourceRow), !allOn)}
                  />
                </TableHead>
                <TableHead className="w-10">#</TableHead>
                <TableHead>Content title</TableHead>
                <TableHead className={MID_UP}>Channel</TableHead>
                <TableHead className={MID_UP}>Publish date</TableHead>
                <TableHead className={WIDE_ONLY}>Category</TableHead>
                <TableHead className={WIDE_ONLY}>Content PIC</TableHead>
                <TableHead className={MID_UP}>Validation</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.items.map((item) => (
                <ReviewRowView key={item.row.sourceRow} item={item} locked={locked} onExclude={onExclude} onInclude={onInclude} onFix={onFix} />
              ))}
            </TableBody>
          </Table>
          {view.items.length === 0 && (
            <p className="px-4 py-10 text-center type-body-r-s text-muted">
              {tab === "attention" ? "Nothing needs attention." : tab === "excluded" ? "No rows are excluded." : tab === "valid" ? "No valid rows yet." : "This file has no rows."}
            </p>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 type-body-r-xs text-muted">
          <p aria-live="polite">
            {view.total === 0 ? "No rows" : `Showing ${view.from}–${view.to} of ${view.total} ${view.total === 1 ? "row" : "rows"}`}
          </p>
          <Pager page={view.page} pageCount={view.pageCount} onPage={setPage} />
        </div>
      </section>
    </div>
  );
}

function ReviewRowView({ item, locked, onExclude, onInclude, onFix }: {
  item: Classified;
  locked: boolean;
  onExclude: (sourceRow: number) => void;
  onInclude: (sourceRow: number) => void;
  onFix: (sourceRow: number) => void;
}) {
  const { row, state } = item;
  const channel = channelCell(row);
  const date = dateCell(row);
  const category = categoryLabel(row.fields.category);
  const pic = picOf(row);
  const title = row.fields.title.trim();
  const group = groupLabel(row);

  return (
    <TableRow
      data-state={row.removed ? "excluded" : undefined}
      className={cn(state.needsAttention && "bg-red-50/60", row.removed && "bg-neutral-50")}
    >
      <TableCell>
        <Checkbox
          aria-label={`Include row ${row.sourceRow}`}
          checked={!row.removed}
          disabled={locked}
          onCheckedChange={(v) => (v === true ? onInclude(row.sourceRow) : onExclude(row.sourceRow))}
        />
      </TableCell>
      <TableCell className="type-mono-r-xs text-muted">{row.sourceRow}</TableCell>
      <TableCell className="min-w-40 whitespace-normal @min-[46rem]:max-w-72">
        <p className={cn("type-body-m-s", !title && "text-muted")}>{title || "Untitled"}</p>
        {group && (
          <p className="type-body-r-xs text-muted" title={row.details.sourceRows?.length ? `File rows ${row.details.sourceRows.join(", ")}` : undefined}>
            {group}
          </p>
        )}
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 type-body-r-xs text-muted @min-[46rem]:hidden">
          <ChannelView channel={channel} />
          <span aria-hidden="true">·</span>
          <DateView date={date} />
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 type-body-r-xs text-muted @min-[64rem]:hidden">
          <span className="@min-[46rem]:hidden">
            <ValidationBadge state={state} />
          </span>
          <span>{category ?? "No category"} · {pic ?? "Unassigned"}</span>
        </div>
        {state.note && <p className={cn("type-body-r-xs", state.needsAttention ? (state.tone === "danger" ? "text-red-600" : "text-brand-800") : "text-brand-800")}>{state.note}</p>}
      </TableCell>
      <TableCell className={MID_UP}>
        <ChannelView channel={channel} />
      </TableCell>
      <TableCell className={cn("whitespace-nowrap", MID_UP)}>
        <DateView date={date} />
      </TableCell>
      <TableCell className={cn("whitespace-nowrap", WIDE_ONLY)}>{category ?? <span className="text-muted">—</span>}</TableCell>
      <TableCell className={WIDE_ONLY}>
        {pic ? (
          <span className="inline-flex items-center gap-2">
            <Avatar size="sm">
              <AvatarFallback className="bg-brand-500 text-neutral-950">{initialsOf(pic)}</AvatarFallback>
            </Avatar>
            {pic}
          </span>
        ) : (
          <span className="text-muted">Unassigned</span>
        )}
      </TableCell>
      <TableCell className={MID_UP}>
        <ValidationBadge state={state} />
      </TableCell>
      <TableCell className="text-right whitespace-nowrap">
        {row.removed ? (
          <Button variant="ghost" size="sm" disabled={locked} onClick={() => onInclude(row.sourceRow)} aria-label={`Include row ${row.sourceRow}`}>
            Include
          </Button>
        ) : state.needsAttention && state.fixable ? (
          <Button variant="ghost" size="sm" disabled={locked} onClick={() => onFix(row.sourceRow)} aria-label={`Fix row ${row.sourceRow}`}>
            Fix
          </Button>
        ) : (
          <Button variant="ghost" size="sm" className="text-red-600 hover:text-red-600" disabled={locked} onClick={() => onExclude(row.sourceRow)} aria-label={`Exclude row ${row.sourceRow}`}>
            Exclude
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

function ChannelView({ channel }: { channel: ReturnType<typeof channelCell> }) {
  if (channel.names.length === 0) return <span className="text-muted">—</span>;
  return (
    <span title={channel.names.join(", ")} className={cn("inline-flex items-center gap-2 whitespace-nowrap", channel.unreadable && "text-red-600")}>
      {channel.platforms.map((p) => <PlatformIcon key={p} platform={p} size={16} />)}
      {/* Narrow: the icons say it (the name is the tooltip); a channel with no icon always keeps its text */}
      <span className={cn(channel.platforms.length > 0 && "sr-only @min-[48rem]:not-sr-only")}>{channel.names.join(", ")}</span>
    </span>
  );
}

function DateView({ date }: { date: ReturnType<typeof dateCell> }) {
  return <span className={cn("whitespace-nowrap", date.unreadable && "text-red-600")}>{date.text || <span className="text-muted">—</span>}</span>;
}

function ValidationBadge({ state }: { state: Classified["state"] }) {
  return (
    <Badge variant={BADGE[state.tone]} className="gap-1.5">
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", state.tone === "success" ? "bg-green-600" : state.tone === "danger" ? "bg-red-500" : "bg-brand-600")} />
      {state.label}
    </Badge>
  );
}
