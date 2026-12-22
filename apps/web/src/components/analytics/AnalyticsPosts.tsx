"use client";

import { Fragment, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/cn";
import { PLATFORM_NAME, formatCount, formatRate } from "@/lib/analytics-overview";
import {
  DEFAULT_SORT, HEAD, NATIVE, NO_FILTERS, filterOptions, filterRows, isFiltered, nextSort, onlyLabel, pageOf, sortRows, dateParts,
  type ApiPosts, type ColumnKey, type Filters, type MetricColumn, type Numbers, type PlatformNumbers, type PostRow, type Sort, type SortKey,
} from "@/lib/analytics-posts";
import { useColumnChoice } from "@/lib/useColumnChoice";
import { PlatformDot } from "./PlatformDot";
import { PostsColumnPicker } from "./PostsColumnPicker";

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const FORMAT_OPTIONS = [["single", "Single"], ["carousel", "Carousel"], ["reels", "Reels"]] as const;
const NUMERIC = (key: ColumnKey): key is MetricColumn => !["pillar", "format", "platform", "designPic", "designFile"].includes(key);

// What account an opened row's platform line is about (design 8.2). Fixed words: analytics only reads Instagram professional accounts
// and LinkedIn Company Pages (a personal profile's posts never reach it), and Lilt does not store Business vs Creator.
const ACCOUNT_KIND: Record<PlatformNumbers["platform"], string> = { instagram: "Professional account", linkedin: "Company page" };

const show = (key: MetricColumn, n: Numbers): string => (key === "rate" ? formatRate(n[key]) : formatCount(n[key]));

type Props = {
  data: ApiPosts;
  userId: string;
  workspaceId: string;
  /** Told whenever the contents on screen change (filtered, in the order shown, all pages), so Export saves exactly them. */
  onShown: (rows: readonly PostRow[]) => void;
};

/** The Posts tab: one row per content, with filters, sort, 25 a page, and a choice of columns. A row opens to the numbers per platform. */
export function AnalyticsPosts({ data, userId, workspaceId, onShown }: Props) {
  const { columns, save } = useColumnChoice(userId, workspaceId);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sort, setSort] = useState<Sort>(DEFAULT_SORT);
  const [wanted, setWanted] = useState(1);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());

  const options = filterOptions(data.contents);
  const filtered = sortRows(filterRows(data.contents, filters), sort);
  const page = pageOf(filtered, wanted);
  // `filtered` is a new array every render, so it is the answer, the filters and the sort that say the list changed
  useEffect(() => {
    onShown(sortRows(filterRows(data.contents, filters), sort));
  }, [data, filters, sort, onShown]);
  const change = (patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setWanted(1); // a narrower list may be shorter than the page we are on
  };

  if (data.contents.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-border bg-surface px-6 py-16 text-center">
        <h2 className="type-head-sb-3 text-fg">No contents in {data.month.label}</h2>
        <p className="mx-auto mt-1 max-w-xl type-body-r-s text-muted">Nothing was published on Instagram or LinkedIn in this period. A content shows up here the day it goes out.</p>
      </div>
    );
  }

  const metrics = columns.filter(NUMERIC);
  const has = (key: ColumnKey) => columns.includes(key);
  const toggleRow = (id: string) => setOpened((s) => { const next = new Set(s); if (!next.delete(id)) next.add(id); return next; });
  const total = filtered.length;
  // the columns before the numbers: open button, date, content, and each optional context column that is on (Platform is a line in Content)
  const lead = 3 + ["format", "designPic", "designFile"].filter((k) => has(k as ColumnKey)).length;

  return (
    <>
      <section className="rounded-2xl border border-border bg-white p-5">
        <header className="flex items-start justify-between gap-4">
          <div>
            <h2 className="type-head-sb-4 text-fg">{plural(data.contents.length, "content", "contents")} · {data.month.label}</h2>
            <p className="mt-1 type-body-r-s text-muted">Context comes from your content plan. Metrics are filled in automatically from Instagram and LinkedIn.</p>
          </div>
          <PostsColumnPicker columns={columns} onApply={save} />
        </header>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <label className="min-w-52 flex-1 basis-72">
            <input
              type="search"
              aria-label="Search content title"
              placeholder="Search content title"
              value={filters.search}
              onChange={(e) => change({ search: e.target.value })}
              className="h-11 w-full rounded-xl border border-border bg-bg px-3 type-body-r-s text-fg outline-none focus:border-primary focus:ring-2 focus:ring-ring/30"
            />
          </label>
          <Filter label="Pillar" value={filters.pillar ?? ""} onChange={(v) => change({ pillar: v || null })} options={options.pillars.map((p) => [p, p])} all="All" />
          <Filter label="Category" value={filters.category ?? ""} onChange={(v) => change({ category: v || null })} options={options.categories.map((c) => [c, c])} all="All" />
          <Filter label="Format" value={filters.format ?? ""} onChange={(v) => change({ format: (v || null) as Filters["format"] })} options={FORMAT_OPTIONS.map(([v, l]) => [v, l])} all="All" />
          <Filter label="Slides" value={filters.slides === null ? "" : String(filters.slides)} onChange={(v) => change({ slides: v ? Number(v) : null })} options={options.slides.map((n) => [String(n), String(n)])} all="Any" />
          <button type="button" disabled={!isFiltered(filters)} onClick={() => { setFilters(NO_FILTERS); setWanted(1); }} className="cursor-pointer type-body-sb-s text-fg underline-offset-2 hover:underline disabled:cursor-default disabled:text-muted disabled:no-underline">
            Reset filters
          </button>
        </div>

        {total === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-border px-6 py-12 text-center">
            <h3 className="type-head-sb-3 text-fg">No contents match these filters</h3>
            <button type="button" onClick={() => { setFilters(NO_FILTERS); setWanted(1); }} className="mt-2 cursor-pointer type-body-sb-s text-fg underline underline-offset-2">
              Reset filters
            </button>
          </div>
        ) : (
          <>
            <div className="mt-4 overflow-x-auto rounded-xl border border-border">
              <table aria-label="Post performance" className="w-full min-w-max border-collapse type-body-r-s text-fg">
                <thead className="bg-neutral-50">
                  <tr>
                    <th className="sticky left-0 z-10 w-10 bg-neutral-50" aria-label="Open" />
                    <SortHead label="Date" sortKey="date" sort={sort} onSort={(k) => { setSort(nextSort(sort, k)); setWanted(1); }} className="sticky left-10 z-10 bg-neutral-50 text-left" />
                    <th className="min-w-56 px-3 py-3 text-left type-body-sb-xs text-muted">Content</th>
                    {has("format") && <th className="px-3 py-3 text-left type-body-sb-xs text-muted">Format</th>}
                    {has("designPic") && <th className="px-3 py-3 text-left type-body-sb-xs text-muted">Design PIC</th>}
                    {has("designFile") && <th className="px-3 py-3 text-left type-body-sb-xs text-muted">Design file</th>}
                    {metrics.map((m) => (
                      <SortHead key={m} label={HEAD[m]!} sortKey={m} sort={sort} onSort={(k) => { setSort(nextSort(sort, k)); setWanted(1); }} className="text-right" />
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {page.rows.map((r) => (
                    <Row key={r.id} row={r} columns={columns} metrics={metrics} open={opened.has(r.id)} onToggle={() => toggleRow(r.id)} platformFilter={data.platform} lead={lead} />
                  ))}
                </tbody>
              </table>
            </div>

            <footer className="mt-3 flex items-center justify-between gap-3">
              <p className="type-body-r-xs text-muted">Showing {page.from}–{page.to} of {plural(page.total, "content", "contents")}</p>
              {page.pages > 1 && (
                <div className="flex items-center gap-2">
                  <Button variant="secondary" size="sm" disabled={page.page <= 1} onClick={() => setWanted(page.page - 1)} aria-label="Previous page">Previous</Button>
                  <span className="type-body-r-xs text-muted">Page {page.page} of {page.pages}</span>
                  <Button variant="secondary" size="sm" disabled={page.page >= page.pages} onClick={() => setWanted(page.page + 1)} aria-label="Next page">Next</Button>
                </div>
              )}
            </footer>
          </>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-labelledby="dash-note" className="rounded-2xl border border-border bg-surface p-5">
          <h2 id="dash-note" className="type-head-sb-4 text-fg">Why some cells show a dash</h2>
          <p className="mt-2 type-body-r-s text-muted">
            A dash (–) means the platform does not provide that metric. A 0 means the data exists and the value is zero. LinkedIn has no saves metric, so the Saves column is Instagram-only — filling it with 0 would pull the average down and make the monthly report wrong.
          </p>
        </section>
        <section aria-labelledby="er-note" className="rounded-2xl border border-border bg-surface p-5">
          <h2 id="er-note" className="type-head-sb-4 text-fg">How engagement rate is read</h2>
          <p className="mt-2 type-body-r-s text-muted">
            ER = engagement ÷ unique reach. Compare ER only between posts on the same platform: Instagram 10% and LinkedIn 8% does not mean Instagram is better, because audiences and the way impressions are counted differ. Open a row to see the original metric names (views / impressions, reach / unique impressions).
          </p>
        </section>
      </div>
    </>
  );
}

function Filter({ label, value, onChange, options, all }: { label: string; value: string; onChange: (v: string) => void; options: ReadonlyArray<readonly [string, string]>; all: string }) {
  return (
    <label className="flex h-11 items-center gap-1 rounded-xl border border-border bg-surface pl-3 type-body-r-s text-muted">
      {label}:
      <NativeSelect aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} containerClassName="w-auto" className="rounded-l-none border-0 bg-transparent pl-1 type-body-sb-s text-fg">
        <option value="">{all}</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>{l}</option>
        ))}
      </NativeSelect>
    </label>
  );
}

function SortHead({ label, sortKey, sort, onSort, className }: { label: string; sortKey: SortKey; sort: Sort; onSort: (k: SortKey) => void; className?: string }) {
  const on = sort.key === sortKey;
  return (
    <th aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} className={cn("px-3 py-3 type-body-sb-xs text-muted", className)}>
      <button type="button" onClick={() => onSort(sortKey)} className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap hover:text-fg">
        {label}
        {on ? (sort.dir === "asc" ? <ArrowUpIcon aria-hidden="true" className="size-3" /> : <ArrowDownIcon aria-hidden="true" className="size-3" />) : null}
      </button>
    </th>
  );
}

function Row({ row, columns, metrics, open, onToggle, platformFilter, lead }: { row: PostRow; columns: readonly ColumnKey[]; metrics: MetricColumn[]; open: boolean; onToggle: () => void; platformFilter: ApiPosts["platform"]; lead: number }) {
  const has = (key: ColumnKey) => columns.includes(key);
  const { day, weekday } = dateParts(row.date);
  const dots = row.channels === "Both" ? (["instagram", "linkedin"] as const) : row.channels === "Instagram" ? (["instagram"] as const) : (["linkedin"] as const);
  const note = (key: MetricColumn) => (platformFilter === "all" && key !== "views" ? (row.only as Partial<Record<string, "instagram" | "linkedin">>)[key] : undefined);

  return (
    <Fragment>
      <tr className={cn("border-t border-border align-top", open && "bg-brand-50")}>
        <td className={cn("sticky left-0 z-10 px-3 py-4", open ? "bg-brand-50" : "bg-white")}>
          <button type="button" aria-expanded={open} aria-label="Show numbers per platform" onClick={onToggle} className={cn("grid size-7 cursor-pointer place-items-center rounded-md", open ? "bg-brand-500 text-accent-fg" : "text-muted hover:text-fg")}>
            {open ? <ChevronUpIcon aria-hidden="true" className="size-4" /> : <ChevronDownIcon aria-hidden="true" className="size-4" />}
          </button>
        </td>
        <td className={cn("sticky left-10 z-10 px-3 py-4", open ? "bg-brand-50" : "bg-white")}>
          <p className="type-body-sb-m text-fg">{day}</p>
          <p className="type-body-r-xs text-muted">{weekday}</p>
        </td>
        <td className="min-w-56 max-w-64 px-3 py-4">
          <Link href={`/jobs?open=${row.id}`} className="type-body-sb-m text-fg hover:underline">{row.title}</Link>
          {has("pillar") && (row.pillar || row.category) && (
            <p className="mt-2 flex flex-wrap gap-2">
              {row.pillar && <span className="rounded-md bg-brand-100 px-2.5 py-1 type-body-r-xs text-fg">{row.pillar}</span>}
              {row.category && <span className="rounded-md bg-neutral-50 px-2.5 py-1 type-body-r-xs text-muted">{row.category}</span>}
            </p>
          )}
          {has("platform") && (
            <p className="mt-2 flex items-center gap-1.5">
              {dots.map((p) => <PlatformDot key={p} platform={p} />)}
              <span className="type-body-r-xs text-muted">{row.channels === "Both" ? "Mirrored" : `${row.channels} only`}</span>
            </p>
          )}
          {!row.synced && <p className="mt-2 type-body-r-xs text-muted">No numbers yet</p>}
        </td>
        {has("format") && <td className="px-3 py-4 whitespace-nowrap type-body-r-xs text-muted">{row.format}</td>}
        {has("designPic") && <td className="px-3 py-4 whitespace-nowrap">{row.designPic ?? <span className="text-muted">–</span>}</td>}
        {has("designFile") && (
          <td className="px-3 py-4 whitespace-nowrap">
            {row.designFigmaUrl ? <a href={row.designFigmaUrl} target="_blank" rel="noopener noreferrer" aria-label="Open design file" className="underline underline-offset-2">Open</a> : <span className="text-muted">–</span>}
          </td>
        )}
        {metrics.map((m) => {
          const by = note(m);
          return (
            <td key={m} className="px-3 py-4 text-right tabular-nums">
              <span className={cn(m === "views" || m === "reach" ? "type-body-sb-m" : "type-body-r-m")}>{show(m, row.total)}</span>
              {by && <span className={cn("block type-body-r-xxs", by === "instagram" ? "text-[#e1306c]" : "text-[#0077b5]")}>{onlyLabel(by)}</span>}
            </td>
          );
        })}
      </tr>
      {open && row.platforms.map((p) => <PlatformLine key={p.platform} p={p} metrics={metrics} lead={lead} />)}
    </Fragment>
  );
}

/** One platform of an opened row: its name under the content, and its own numbers with the platform's own names for them. */
function PlatformLine({ p, metrics, lead }: { p: PlatformNumbers; metrics: MetricColumn[]; lead: number }) {
  return (
    <tr aria-label={PLATFORM_NAME[p.platform]} className="border-t border-border bg-neutral-50 align-top">
      <td colSpan={2} />
      <td colSpan={lead - 2} className="px-3 py-3">
        {/* the platform's colour bar runs along its name and the kind of account, as in the design */}
        <div className={cn("border-l-[3px] pl-2.5", p.platform === "instagram" ? "border-[#e1306c]" : "border-[#0077b5]")}>
          <p className={cn("type-body-sb-m", p.platform === "instagram" ? "text-[#e1306c]" : "text-[#0077b5]")}>{PLATFORM_NAME[p.platform]}</p>
          <p className="type-body-r-xs text-muted">{ACCOUNT_KIND[p.platform]}</p>
          {!p.synced && <p className="mt-1 type-body-r-xs text-muted">No numbers yet</p>}
        </div>
      </td>
      {metrics.map((m) => (
        <td key={m} className="px-3 py-3 text-right tabular-nums">
          <span className="type-body-r-s text-muted">{show(m, p)}</span>
          <span className="block type-body-r-xxs text-muted">{NATIVE[p.platform][m] ?? ""}</span>
        </td>
      ))}
    </tr>
  );
}
