// Plan Quartal: the imported plans, the four filters (publish status, imported by, year, imported on) and the line under the table.
// Pure, so it is tested without a screen; components/plans read it.
import { apiFetch } from "./api";
import { formatPlanDate } from "./import-rows";
import { formatTime, wibDateKey } from "./datetime";
import { shortName } from "./dashboard-format";

export interface PlanItem {
  id: string;
  name: string;
  fileName: string;
  importedAt: string;
  importedBy: { id: string; name: string; avatarUrl: string | null } | null;
  count: number;
  published: number;
}

export interface PlanFacets {
  status: { all: number; full: number; partial: number; none: number };
  by: { id: string; name: string; avatarUrl: string | null; count: number }[];
  years: { year: number; count: number }[];
}

export interface PlansAnswer {
  items: PlanItem[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  facets: PlanFacets;
}

export type PublishFilter = "all" | "full" | "partial" | "none";
export type ImportedOn = "any" | "30d" | "3m" | "year" | "custom";

export interface PlanFilters {
  q: string;
  status: PublishFilter;
  /** User ids; none = everyone. */
  by: string[];
  /** The year of the import, or null for every year. */
  year: number | null;
  on: ImportedOn;
  /** "YYYY-MM-DD" days of a custom range. */
  from: string;
  to: string;
}

export const NO_FILTERS: PlanFilters = { q: "", status: "all", by: [], year: null, on: "any", from: "", to: "" };

export const PUBLISH_OPTIONS: { value: PublishFilter; label: string }[] = [
  { value: "all", label: "All plans" },
  { value: "full", label: "Fully published" },
  { value: "partial", label: "Partially published" },
  { value: "none", label: "Not published" },
];

export const ON_OPTIONS: { value: Exclude<ImportedOn, "custom">; label: string }[] = [
  { value: "any", label: "Any date" },
  { value: "30d", label: "Last 30 days" },
  { value: "3m", label: "Last 3 months" },
  { value: "year", label: "This year" },
];

/** True when any filter is set (the "Reset filters" link shows). */
export const filtersActive = (f: PlanFilters): boolean => f.q.trim() !== "" || f.status !== "all" || f.by.length > 0 || f.year !== null || f.on !== "any";

/** The API's query for the filters and a page. */
export function plansQuery(f: PlanFilters, page: number): string {
  const p = new URLSearchParams({ page: String(page) });
  if (f.q.trim()) p.set("q", f.q.trim());
  if (f.status !== "all") p.set("status", f.status);
  if (f.by.length > 0) p.set("by", f.by.join(","));
  if (f.year !== null) p.set("year", String(f.year));
  if (f.on !== "any") {
    p.set("on", f.on);
    if (f.on === "custom") {
      p.set("from", f.from);
      p.set("to", f.to);
    }
  }
  return p.toString();
}

export const fetchPlans = (f: PlanFilters, page: number) => apiFetch<PlansAnswer>(`/plans?${plansQuery(f, page)}`);

/** What the trigger of each dropdown shows after its label: "All", "Putri A. +1", "2026", "Last 30 days", "05 Jan – 09 Feb". */
export const statusValue = (s: PublishFilter): string => (s === "all" ? "All" : (PUBLISH_OPTIONS.find((o) => o.value === s)?.label ?? "All"));

export function byValue(ids: string[], people: { id: string; name: string }[]): string {
  if (ids.length === 0) return "All";
  const first = people.find((p) => p.id === ids[0]);
  const name = first ? shortName(first.name) : "1 person";
  return ids.length === 1 ? name : `${name} +${ids.length - 1}`;
}

export const yearValue = (year: number | null): string => (year === null ? "All" : String(year));

export function onValue(f: Pick<PlanFilters, "on" | "from" | "to">): string {
  if (f.on === "custom") return f.from && f.to ? `${formatPlanDate(f.from).slice(0, 6)} – ${formatPlanDate(f.to).slice(0, 6)}` : "Custom";
  return ON_OPTIONS.find((o) => o.value === f.on)?.label ?? "Any date";
}

/** "05 Jan 2026 · 11:05" in WIB. */
export function importedOnText(iso: string): string {
  const d = new Date(iso);
  return `${formatPlanDate(wibDateKey(d))} · ${formatTime(d)}`;
}

/** The line under the heading: "12 plans · select a plan to open its content list". */
export const plansLine = (total: number): string => `${total} ${total === 1 ? "plan" : "plans"} · select a plan to open its content list`;

/** "Showing 1–10 of 12 plans" */
export function showingLine(page: number, pageSize: number, shown: number, total: number): string {
  if (total === 0) return "No plans to show";
  const first = (page - 1) * pageSize + 1;
  return `Showing ${first}–${first + shown - 1} of ${total} ${total === 1 ? "plan" : "plans"}`;
}
