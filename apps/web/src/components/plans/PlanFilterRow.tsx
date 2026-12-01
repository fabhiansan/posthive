"use client";

import { useState } from "react";
import { SearchIcon } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { assetUrl } from "@/lib/api";
import { cn } from "@/lib/cn";
import { dateToKey, keyToDate } from "@/lib/dateKeys";
import { initialsOf } from "@/lib/dashboard-format";
import {
  NO_FILTERS,
  ON_OPTIONS,
  PUBLISH_OPTIONS,
  byValue,
  filtersActive,
  onValue,
  statusValue,
  yearValue,
  type ImportedOn,
  type PlanFacets,
  type PlanFilters,
  type PublishFilter,
} from "@/lib/plan-quartal";
import { FilterPopover } from "./FilterPopover";
import { RadioList } from "./RadioList";

type Props = {
  filters: PlanFilters;
  onChange: (next: PlanFilters) => void;
  /** The numbers beside the options; null until the first answer. */
  facets: PlanFacets | null;
};

type Which = "status" | "by" | "year" | "on";

/** Search, the four dropdowns (Publish status, Imported by, Year, Imported on) and "Reset filters". */
export function PlanFilterRow({ filters, onChange, facets }: Props) {
  const [open, setOpen] = useState<Which | null>(null);
  const toggle = (which: Which) => (next: boolean) => setOpen(next ? which : open === which ? null : open);
  const set = (patch: Partial<PlanFilters>) => onChange({ ...filters, ...patch });

  return (
    <div className="flex flex-wrap items-center gap-3">
      <InputGroup className="w-full sm:w-72">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput aria-label="Search plans" type="search" placeholder="Search plan name or file" value={filters.q} onChange={(e) => set({ q: e.target.value })} />
      </InputGroup>

      <FilterPopover label="Publish status" value={statusValue(filters.status)} heading="Publish status" open={open === "status"} onOpenChange={toggle("status")} active={filters.status !== "all"}>
        <RadioList<PublishFilter>
          label="Publish status"
          value={filters.status}
          options={PUBLISH_OPTIONS.map((o) => ({ ...o, count: facets?.status[o.value] }))}
          onChange={(status) => {
            set({ status });
            setOpen(null);
          }}
        />
      </FilterPopover>

      <ImportedByFilter open={open === "by"} onOpenChange={toggle("by")} value={filters.by} facets={facets} onApply={(by) => set({ by })} />

      <FilterPopover label="Year" value={yearValue(filters.year)} heading="Year" open={open === "year"} onOpenChange={toggle("year")} active={filters.year !== null}>
        <RadioList<number>
          label="Year"
          value={filters.year ?? 0}
          options={[{ value: 0, label: "All years" }, ...(facets?.years ?? []).map((y) => ({ value: y.year, label: String(y.year), count: y.count }))]}
          onChange={(year) => {
            set({ year: year === 0 ? null : year });
            setOpen(null);
          }}
        />
      </FilterPopover>

      <ImportedOnFilter open={open === "on"} onOpenChange={toggle("on")} filters={filters} onPick={(patch) => set(patch)} close={() => setOpen(null)} />

      {filtersActive(filters) && (
        <Button variant="ghost" onClick={() => onChange(NO_FILTERS)}>
          Reset filters
        </Button>
      )}
    </div>
  );
}

/** Imported by: several people, applied together (Clear empties the ticks, Apply sends them). */
function ImportedByFilter({ open, onOpenChange, value, facets, onApply }: { open: boolean; onOpenChange: (o: boolean) => void; value: string[]; facets: PlanFacets | null; onApply: (ids: string[]) => void }) {
  const people = facets?.by ?? [];
  const [draft, setDraft] = useState<string[]>(value);
  const flip = (id: string) => setDraft((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]));

  return (
    <FilterPopover
      label="Imported by"
      value={byValue(value, people)}
      heading="Imported by"
      open={open}
      onOpenChange={(o) => {
        // a panel that opens starts from what is applied: ticks left behind by a closed one are dropped
        if (o) setDraft(value);
        onOpenChange(o);
      }}
      active={value.length > 0}
    >
      <ul className="flex flex-col gap-0.5">
        {people.map((p) => {
          const on = draft.includes(p.id);
          return (
            <li key={p.id}>
              <label className={cn("flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-neutral-50", on && "bg-brand-50 hover:bg-brand-50")}>
                <Checkbox checked={on} onCheckedChange={() => flip(p.id)} aria-label={p.name} className="size-5" />
                <Avatar className="size-7">
                  {p.avatarUrl && <AvatarImage src={assetUrl(p.avatarUrl)} alt="" />}
                  <AvatarFallback className="bg-brand-100 text-brand-800">{initialsOf(p.name)}</AvatarFallback>
                </Avatar>
                <span className="min-w-0 flex-1 truncate type-body-m-m text-fg">{p.name}</span>
                <span className="type-body-r-s text-neutral-500 tabular-nums">{p.count}</span>
              </label>
            </li>
          );
        })}
        {people.length === 0 && <li className="px-3 py-2 type-body-r-s text-muted-foreground">No one has imported a plan yet.</li>}
      </ul>
      <div className="mt-1 flex items-center justify-between border-t border-border px-1 pt-2">
        <Button
          variant="ghost"
          onClick={() => {
            setDraft([]);
            onApply([]);
            onOpenChange(false);
          }}
        >
          Clear
        </Button>
        <Button
          onClick={() => {
            onApply(draft);
            onOpenChange(false);
          }}
        >
          Apply
        </Button>
      </div>
    </FilterPopover>
  );
}

/** Imported on: Any date, the last 30 days or 3 months, this year, or a range of days picked on a calendar. */
function ImportedOnFilter({ open, onOpenChange, filters, onPick, close }: { open: boolean; onOpenChange: (o: boolean) => void; filters: PlanFilters; onPick: (patch: Partial<PlanFilters>) => void; close: () => void }) {
  const [ranging, setRanging] = useState(false);
  const [range, setRange] = useState<{ from?: Date; to?: Date }>({});
  const custom = filters.on === "custom";

  return (
    <FilterPopover
      label="Imported on"
      value={onValue(filters)}
      heading="Imported on"
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setRanging(false);
          setRange({ from: keyToDate(filters.from), to: keyToDate(filters.to) });
        }
        onOpenChange(o);
      }}
      active={filters.on !== "any"}
      className={ranging ? "w-auto" : undefined}
    >
      {ranging ? (
        <div>
          <Calendar mode="range" autoFocus selected={range.from ? { from: range.from, to: range.to } : undefined} onSelect={(r) => setRange(r ?? {})} />
          <div className="flex items-center justify-between border-t border-border px-1 pt-2">
            <Button variant="ghost" onClick={() => setRanging(false)}>
              Back
            </Button>
            <Button
              disabled={!range.from || !range.to}
              onClick={() => {
                if (range.from && range.to) onPick({ on: "custom", from: dateToKey(range.from), to: dateToKey(range.to) });
                close();
              }}
            >
              Apply
            </Button>
          </div>
        </div>
      ) : (
        <>
          <RadioList<ImportedOn>
            label="Imported on"
            value={filters.on}
            options={ON_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            onChange={(on) => {
              onPick({ on, from: "", to: "" });
              close();
            }}
          />
          <button
            type="button"
            onClick={() => setRanging(true)}
            className={cn("mt-0.5 w-full cursor-pointer rounded-xl px-3 py-2.5 text-left type-body-m-m text-fg outline-none transition-colors hover:bg-neutral-50 focus-visible:ring-2 focus-visible:ring-ring/40", custom && "bg-brand-50 hover:bg-brand-50")}
          >
            Custom range…
          </button>
        </>
      )}
    </FilterPopover>
  );
}
