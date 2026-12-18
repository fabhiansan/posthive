import { saveFile } from "./save-file";

// A spreadsheet reads a text cell that starts with one of these as a formula, and a name or a link is typed by a person
const FORMULA_START = /^[=+\-@\t\r]/;

/** One cell: text is quoted (and made safe), a number is written as it is, null is empty. */
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Rows as CSV lines; an empty row is a blank line. */
export function csvLines(rows: ReadonlyArray<ReadonlyArray<string | number | null>>): string {
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** Gives the browser the CSV to save. The BOM in front makes Excel read it as UTF-8. */
export function downloadCsv(name: string, csv: string): void {
  saveFile(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }), name);
}
