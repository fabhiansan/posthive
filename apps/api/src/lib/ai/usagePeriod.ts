import { monthOf, wibKey, wibStart } from "../dashboardData.js";

/** The AI quota month of an instant: the WIB calendar month ("YYYY-MM"), its first instant (00:00 WIB) and the first instant after it. */
export function aiUsagePeriod(now: Date): { period: string; periodStart: Date; periodEnd: Date } {
  const key = wibKey(now);
  const { start, end } = monthOf(key);
  return { period: key.slice(0, 7), periodStart: wibStart(start), periodEnd: wibStart(end) };
}
