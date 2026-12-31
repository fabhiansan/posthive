import { describe, expect, it } from "vitest";
import { CELL_MAX, TABLE_MAX_COLS, TABLE_MAX_ROWS, parseAssistantText, parseInline } from "./assistantText";

describe("parseAssistantText", () => {
  it("returns nothing for an empty string", () => {
    expect(parseAssistantText("")).toEqual([]);
    expect(parseAssistantText("  \n\n ")).toEqual([]);
  });

  it("keeps plain multi-line text as one paragraph and splits on blank lines", () => {
    expect(parseAssistantText("one\ntwo")).toEqual([{ type: "paragraph", text: "one\ntwo" }]);
    expect(parseAssistantText("one\r\n\r\ntwo")).toEqual([{ type: "paragraph", text: "one" }, { type: "paragraph", text: "two" }]);
  });

  it("reads headings, mapping # and ## to level 2 and ### and #### to level 3", () => {
    expect(parseAssistantText("# A\n## B\n### C\n#### D\n##### E\n#nospace")).toEqual([
      { type: "heading", level: 2, text: "A" },
      { type: "heading", level: 2, text: "B" },
      { type: "heading", level: 3, text: "C" },
      { type: "heading", level: 3, text: "D" },
      { type: "paragraph", text: "##### E\n#nospace" },
    ]);
  });

  it("reads bullet and numbered lists, and a bold or lone asterisk is not a bullet", () => {
    expect(parseAssistantText("Intro\n- a\n* b\n1. c\n2) d\n**bold** text\n*")).toEqual([
      { type: "paragraph", text: "Intro" },
      { type: "list", ordered: false, items: ["a", "b"] },
      { type: "list", ordered: true, items: ["c", "d"] },
      { type: "paragraph", text: "**bold** text\n*" },
    ]);
  });

  it("keeps a numbered list together across a blank line", () => {
    expect(parseAssistantText("1. a\n\n2. b")).toEqual([{ type: "list", ordered: true, items: ["a", "b"] }]);
  });

  it("reads a pipe table, pads short rows and cuts long ones", () => {
    expect(parseAssistantText("| Day | Topic |\n|---|:---:|\n| Mon | Safety |\n| Tue |\n| Wed | A | extra |\n\nAfter")).toEqual([
      { type: "table", header: ["Day", "Topic"], rows: [["Mon", "Safety"], ["Tue", ""], ["Wed", "A"]] },
      { type: "paragraph", text: "After" },
    ]);
    expect(parseAssistantText("Day | Topic\n--- | ---\nMon | A")[0]).toEqual({ type: "table", header: ["Day", "Topic"], rows: [["Mon", "A"]] });
  });

  it("falls back to plain text when the table is malformed", () => {
    const noSeparator = "| a | b |\n| c | d |";
    expect(parseAssistantText(noSeparator)).toEqual([{ type: "paragraph", text: noSeparator }]);
    const mismatch = "| a | b |\n|---|---|---|\n| c | d |";
    expect(parseAssistantText(mismatch).every((b) => b.type !== "table")).toBe(true);
    const wide = `${Array.from({ length: TABLE_MAX_COLS + 1 }, () => "x").join("|")}\n${Array.from({ length: TABLE_MAX_COLS + 1 }, () => "---").join("|")}`;
    expect(parseAssistantText(wide).every((b) => b.type !== "table")).toBe(true);
  });

  it("caps rows (the rest stays plain text) and cell length", () => {
    const body = Array.from({ length: TABLE_MAX_ROWS + 2 }, (_, i) => `| r${i} |`).join("\n");
    const blocks = parseAssistantText(`| h |\n|---|\n${body}`);
    expect(blocks[0]).toMatchObject({ type: "table" });
    expect((blocks[0] as { rows: string[][] }).rows).toHaveLength(TABLE_MAX_ROWS);
    expect(blocks[1]).toMatchObject({ type: "paragraph" });
    const long = parseAssistantText(`| h |\n|---|\n| ${"y".repeat(CELL_MAX + 50)} |`)[0] as { rows: string[][] };
    expect(long.rows[0]![0]).toHaveLength(CELL_MAX);
  });

  it("leaves HTML and links as plain text", () => {
    expect(parseAssistantText("<b>hi</b> [Go](https://x.test)")).toEqual([{ type: "paragraph", text: "<b>hi</b> [Go](https://x.test)" }]);
  });

  it("reads literal backslash-n, backslash-r-backslash-n and backslash-r as line breaks", () => {
    expect(parseAssistantText(String.raw`one\ntwo`)).toEqual([{ type: "paragraph", text: "one\ntwo" }]);
    expect(parseAssistantText(String.raw`one\r\n\r\ntwo`)).toEqual([{ type: "paragraph", text: "one" }, { type: "paragraph", text: "two" }]);
    expect(parseAssistantText(String.raw`one\rtwo`)).toEqual([{ type: "paragraph", text: "one\ntwo" }]);
    expect(parseAssistantText(String.raw`one\n` + "\ntwo\\nthree")).toEqual([{ type: "paragraph", text: "one" }, { type: "paragraph", text: "two\nthree" }]);
  });

  it("parses blocks from literal newlines exactly like real ones", () => {
    const real = "# Title\n\nIntro\n\n- a\n- b\n\n1. x\n2. y\n\n| Day | Topic |\n|---|---|\n| Mon | Safety |";
    const literal = real.replace(/\n/g, "\\n");
    expect(literal).not.toContain("\n");
    expect(parseAssistantText(literal)).toEqual(parseAssistantText(real));
    expect(parseAssistantText(literal).map((b) => b.type)).toEqual(["heading", "paragraph", "list", "list", "table"]);
  });

  it("handles real and literal newlines mixed", () => {
    expect(parseAssistantText("- a\\n- b\n- c")).toEqual([{ type: "list", ordered: false, items: ["a", "b", "c"] }]);
  });

  it("turns double-escaped formatting newlines into paragraphs, a heading and a list", () => {
    expect(parseAssistantText(String.raw`Line 1\n\n## Title\n- item`)).toEqual([
      { type: "paragraph", text: "Line 1" },
      { type: "heading", level: 2, text: "Title" },
      { type: "list", ordered: false, items: ["item"] },
    ]);
  });

  it("keeps a Windows path literal: backslash-n inside C:\\new, C:\\new\\file and a UNC path is not a line break", () => {
    for (const p of [String.raw`C:\new`, String.raw`C:\new\file`, String.raw`C:\new\folder\notes.txt`, String.raw`c:\temp\new\n2`, String.raw`\\server\share\new`, String.raw`\\nas\new\reports`]) {
      expect(parseAssistantText(`Open ${p} now`)).toEqual([{ type: "paragraph", text: `Open ${p} now` }]);
    }
    // nested in markdown shapes
    expect(parseAssistantText(String.raw`- C:\new\file` + "\n" + String.raw`- \\server\share\new`)).toEqual([{ type: "list", ordered: false, items: [String.raw`C:\new\file`, String.raw`\\server\share\new`] }]);
    expect(parseAssistantText(String.raw`| Path |` + "\n|---|\n" + String.raw`| C:\new\reports |`)).toEqual([{ type: "table", header: ["Path"], rows: [[String.raw`C:\new\reports`]] }]);
  });

  it("mixes paths and escaped newlines: the path stays, the breaks around it still break", () => {
    expect(parseAssistantText(String.raw`Saved to C:\new\file.txt\n\n## Next\n- see \\server\share\new\n- done`)).toEqual([
      { type: "paragraph", text: String.raw`Saved to C:\new\file.txt` },
      { type: "heading", level: 2, text: "Next" },
      { type: "list", ordered: false, items: [String.raw`see \\server\share\new`, "done"] },
    ]);
    expect(parseAssistantText(String.raw`C:\new\n- a\r\n- b`)).toEqual([
      { type: "paragraph", text: String.raw`C:\new` },
      { type: "list", ordered: false, items: ["a", "b"] },
    ]);
    expect(parseAssistantText(String.raw`Path C:\new, then\nC:\new2`)).toEqual([{ type: "paragraph", text: String.raw`Path C:\new, then` + "\n" + String.raw`C:\new2` }]);
  });

  it("leaves a real newline after a path and plain words with a colon alone", () => {
    expect(parseAssistantText(String.raw`C:\new` + "\nnext")).toEqual([{ type: "paragraph", text: String.raw`C:\new` + "\nnext" }]);
    expect(parseAssistantText(String.raw`Note:\nnew item and https://x.test\n\nok`)).toEqual([{ type: "paragraph", text: "Note:\nnew item and https://x.test" }, { type: "paragraph", text: "ok" }]);
  });

  it("does not unescape anything else", () => {
    expect(parseAssistantText(String.raw`a\tb \"q\" &amp; \\ <b>x</b> [Go](https://x.test)\n`)).toEqual([
      { type: "paragraph", text: String.raw`a\tb \"q\" &amp; \\ <b>x</b> [Go](https://x.test)` },
    ]);
  });
});

describe("parseInline", () => {
  const t = (text: string) => ({ type: "text", text });
  it("reads bold and italic with both delimiters", () => {
    expect(parseInline("a **b** __c__ *d* _e_ f")).toEqual([
      t("a "), { type: "strong", text: "b" }, t(" "), { type: "strong", text: "c" }, t(" "), { type: "em", text: "d" }, t(" "), { type: "em", text: "e" }, t(" f"),
    ]);
  });

  it("keeps unmatched markers, in-word underscores, spaced stars and lone markers literal", () => {
    for (const s of ["**open", "open**", "*open", "foo_bar_baz", "snake_case_name and a_b", "2 * 3 * 4", "** spaced **", "__ x __", "a ** b", "_", "**", "****"]) {
      expect(parseInline(s)).toEqual([t(s)]);
    }
  });

  it("never reads HTML or links, only the emphasis", () => {
    expect(parseInline("**<script>x</script>**")).toEqual([{ type: "strong", text: "<script>x</script>" }]);
    expect(parseInline("[Go](https://x.test)")).toEqual([t("[Go](https://x.test)")]);
  });
});
