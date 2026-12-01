// Plan Quartal: the imported plans, how far each is published, and the filters of the page. Pure, so the rules are testable
// without the database.
import { addDays, isDateKey, wibKey, wibStart } from "./dashboardData.js";

export interface PlanRow {
  id: string;
  name: string;
  fileName: string;
  importedAt: Date;
  importedBy: { id: string; name: string; avatarUrl: string | null } | null;
  /** The posts of the plan this person sees. */
  count: number;
  /** Of them, the ones that went out. */
  published: number;
}

export type PublishStatus = "full" | "partial" | "none";

export const publishStatusOf = (p: Pick<PlanRow, "count" | "published">): PublishStatus =>
  p.published >= p.count ? "full" : p.published === 0 ? "none" : "partial";

export interface PlanFilters {
  q?: string;
  /** all | full | partial | none */
  status?: string;
  /** User ids of the importers. */
  by?: string[];
  /** The year of the import day (WIB). */
  year?: number;
  /** any | 30d | 3m | year | custom */
  on?: string;
  /** Two WIB days, for on=custom. */
  from?: string;
  to?: string;
}

/** The instants an `on` filter lets through (`to` is the first one after the range), or null for "any". */
function importedWindow(f: PlanFilters, now: Date): { from: Date; to: Date | null } | null {
  switch (f.on) {
    case "30d":
      return { from: new Date(now.getTime() - 30 * 86_400_000), to: null };
    case "3m": {
      const [y, m, d] = wibKey(now).split("-").map(Number);
      const back = new Date(Date.UTC(y, m - 1 - 3, 1));
      const lastDay = new Date(Date.UTC(back.getUTCFullYear(), back.getUTCMonth() + 1, 0)).getUTCDate();
      const day = `${back.getUTCFullYear()}-${String(back.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(d, lastDay)).padStart(2, "0")}`;
      return { from: wibStart(day), to: null };
    }
    case "year":
      return { from: wibStart(`${wibKey(now).slice(0, 4)}-01-01`), to: null };
    case "custom":
      if (isDateKey(f.from) && isDateKey(f.to) && f.from <= f.to) return { from: wibStart(f.from), to: wibStart(addDays(f.to, 1)) };
      return null;
    default:
      return null;
  }
}

export function filterPlans(rows: PlanRow[], f: PlanFilters, now: Date = new Date()): PlanRow[] {
  const q = f.q?.trim().toLowerCase();
  const window = importedWindow(f, now);
  return rows.filter((p) => {
    if (q && !p.name.toLowerCase().includes(q) && !p.fileName.toLowerCase().includes(q)) return false;
    if (f.status && f.status !== "all" && publishStatusOf(p) !== f.status) return false;
    if (f.by && f.by.length > 0 && !(p.importedBy && f.by.includes(p.importedBy.id))) return false;
    if (f.year !== undefined && Number(wibKey(p.importedAt).slice(0, 4)) !== f.year) return false;
    if (window && (p.importedAt < window.from || (window.to !== null && p.importedAt >= window.to))) return false;
    return true;
  });
}

export interface PlanFacets {
  status: { all: number; full: number; partial: number; none: number };
  by: { id: string; name: string; avatarUrl: string | null; count: number }[];
  years: { year: number; count: number }[];
}

/** The numbers beside the dropdown options: counted over all the plans, not over the filtered ones. */
export function planFacets(rows: PlanRow[]): PlanFacets {
  const status = { all: rows.length, full: 0, partial: 0, none: 0 };
  const by = new Map<string, { id: string; name: string; avatarUrl: string | null; count: number }>();
  const years = new Map<number, number>();
  for (const p of rows) {
    status[publishStatusOf(p)] += 1;
    if (p.importedBy) {
      const seen = by.get(p.importedBy.id);
      if (seen) seen.count += 1;
      else by.set(p.importedBy.id, { ...p.importedBy, count: 1 });
    }
    const year = Number(wibKey(p.importedAt).slice(0, 4));
    years.set(year, (years.get(year) ?? 0) + 1);
  }
  return {
    status,
    by: [...by.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    years: [...years.entries()].map(([year, count]) => ({ year, count })).sort((a, b) => b.year - a.year),
  };
}
