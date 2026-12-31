// A minimal, safe markdown subset for assistant chat text: paragraphs, headings, bullet / numbered lists and pipe tables.
// Everything stays text: no HTML, no links, no actions are ever read out of the words (links stay as the plain text the AI wrote).

export type AssistantBlock =
  | { type: "paragraph"; text: string }
  | { type: "heading"; level: 2 | 3; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; header: string[]; rows: string[][] };

export const TABLE_MAX_COLS = 8;
export const TABLE_MAX_ROWS = 50;
export const CELL_MAX = 300;

const HEADING = /^ {0,3}(#{1,4})\s+(.+?)(?:\s+#+)?\s*$/;
const BULLET = /^\s{0,6}[-*]\s+(\S.*)$/;
const NUMBERED = /^\s{0,6}\d{1,3}[.)]\s+(\S.*)$/;
const SEPARATOR_CELL = /^:?-{3,}:?$/;

function cells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => {
    const t = c.replace(/\\\|/g, "|").trim();
    return t.length > CELL_MAX ? `${t.slice(0, CELL_MAX - 1)}…` : t;
  });
}

function isSeparator(line: string, columns: number): boolean {
  if (!line.includes("|") || !line.includes("-")) return false;
  const c = cells(line);
  return c.length === columns && c.every((x) => SEPARATOR_CELL.test(x));
}

export type InlineSpan = { type: "text" | "strong" | "em"; text: string };

// Emphasis only: ** / __ bold, * / _ italic. Underscores never match inside a word (foo_bar_baz); unmatched markers stay literal; no nesting, links or code.
const EMPHASIS = new RegExp(
  [
    String.raw`(?<![A-Za-z0-9_])__(?=\S)(.+?)(?<=\S)__(?![A-Za-z0-9_])`,
    String.raw`\*\*(?=\S)(.+?)(?<=\S)\*\*`,
    String.raw`(?<![A-Za-z0-9_])_(?=[^\s_])(.+?)(?<=[^\s_])_(?![A-Za-z0-9_])`,
    String.raw`\*(?=[^\s*])(.+?)(?<=[^\s*])\*`,
  ].join("|"),
  "g",
);

/** Splits one line or cell of text into plain and emphasised spans. The words are never read as HTML. */
export function parseInline(text: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let last = 0;
  for (const m of text.matchAll(EMPHASIS)) {
    if (m.index > last) spans.push({ type: "text", text: text.slice(last, m.index) });
    const bold = m[1] !== undefined || m[2] !== undefined;
    spans.push({ type: bold ? "strong" : "em", text: m[1] ?? m[2] ?? m[3] ?? m[4]! });
    last = m.index + m[0].length;
  }
  if (last < text.length) spans.push({ type: "text", text: text.slice(last) });
  return spans;
}

// The model sometimes double-escapes newlines, so a literal backslash-n arrives as text. The subset has no code blocks, so it is a line break
// (revisit if code spans are added) - except inside a Windows path (C:\new, \\server\share\new), where backslash-n is the start of a folder name.
const NAME = String.raw`[^\s\\/:*?"<>|]`;
// A path segment that is really an escaped break: \n, \r or \r\n that ends the word or is followed by a block start (so C:\new\n- item still breaks).
const BREAK = String.raw`(?:r\\n|r|n)(?:(?!${NAME})|(?:#{1,4}|[-*]|\d{1,3}[.)])\s|\|)`;
// shortcut: C:\dir\nNext (a break glued to a word) reads as a path segment "nNext"; the model's own text is the only fix.
const WIN_PATH = new RegExp(String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[nr]))(?:[A-Za-z]:|\\\\${NAME}+)(?:\\(?!${BREAK})${NAME}+)+`, "g");
const ESCAPED_BREAK = /\\r\\n|\\r|\\n/g;

function unescapeBreaks(input: string): string {
  let out = "";
  let last = 0;
  for (const m of input.matchAll(WIN_PATH)) {
    out += input.slice(last, m.index).replace(ESCAPED_BREAK, "\n") + m[0];
    last = m.index + m[0].length;
  }
  return out + input.slice(last).replace(ESCAPED_BREAK, "\n");
}

/** Parses assistant text into blocks. Anything that is not clearly one of the supported shapes stays a plain paragraph. */
export function parseAssistantText(input: string): AssistantBlock[] {
  const lines = unescapeBreaks(input).replace(/\r\n?/g, "\n").split("\n");
  const blocks: AssistantBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "paragraph", text: para.join("\n") });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") {
      flush();
      continue;
    }

    const h = HEADING.exec(line);
    if (h) {
      flush();
      blocks.push({ type: "heading", level: h[1]!.length <= 2 ? 2 : 3, text: h[2]! });
      continue;
    }

    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    const item = bullet ?? numbered;
    if (item) {
      flush();
      const ordered = !bullet;
      const last = blocks[blocks.length - 1];
      // Items of the same kind join one list (also across a blank line) as long as no other block came in between.
      if (last && last.type === "list" && last.ordered === ordered) last.items.push(item[1]!.trim());
      else blocks.push({ type: "list", ordered, items: [item[1]!.trim()] });
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length) {
      const header = cells(line);
      if (header.length >= 1 && header.length <= TABLE_MAX_COLS && isSeparator(lines[i + 1]!, header.length)) {
        flush();
        const rows: string[][] = [];
        let j = i + 2;
        while (j < lines.length && rows.length < TABLE_MAX_ROWS && lines[j]!.includes("|") && lines[j]!.trim() !== "") {
          const row = cells(lines[j]!).slice(0, header.length);
          while (row.length < header.length) row.push("");
          rows.push(row);
          j++;
        }
        blocks.push({ type: "table", header, rows });
        i = j - 1;
        continue;
      }
    }

    para.push(line.trimEnd());
  }
  flush();
  return blocks;
}
