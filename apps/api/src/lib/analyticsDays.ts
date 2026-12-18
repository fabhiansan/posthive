// Calendar days as plain "YYYY-MM-DD" strings, always UTC. Analytics stores a platform's own day (LinkedIn's is UTC, Instagram's is
// close to it), so nothing here knows about WIB; the month a post counts in is worked out elsewhere, from its publish time.

const DAY_MS = 86_400_000;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar day in the form YYYY-MM-DD. */
export function isDay(value: string): boolean {
  const m = DAY.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** The UTC day of a moment. */
export function utcDay(at: Date | number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** The first millisecond of a day (UTC). */
export function dayStartMs(day: string): number {
  if (!isDay(day)) throw new Error(`Not a day: ${day}`);
  return Date.parse(`${day}T00:00:00.000Z`);
}

/** The day `n` days after `day` (negative n goes back). */
export function addDays(day: string, n: number): string {
  return utcDay(dayStartMs(day) + n * DAY_MS);
}

/** Every day from `from` to `to`, both included; empty when `from` is after `to`. */
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = dayStartMs(from); t <= dayStartMs(to); t += DAY_MS) out.push(utcDay(t));
  return out;
}

/** A day as the Date a DATE column takes (read one back with utcDay: a DATE comes back as midnight UTC). */
export function columnOfDay(day: string): Date {
  return new Date(dayStartMs(day));
}
