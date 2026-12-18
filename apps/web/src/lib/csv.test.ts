import { describe, expect, it } from "vitest";
import { csvCell, csvLines } from "./csv";

describe("a CSV cell", () => {
  it("text is quoted and a quote inside it is doubled", () => {
    expect(csvCell("Dewi")).toBe('"Dewi"');
    expect(csvCell('Dewi "D" K')).toBe('"Dewi ""D"" K"');
    expect(csvCell("a, b\nc")).toBe('"a, b\nc"');
  });

  it("text a spreadsheet would run as a formula gets a quote in front", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe('"\'=HYPERLINK(""http://x"")"');
    for (const start of ["+1", "-1", "@sum", "\tx", "\rx"]) expect(csvCell(start)).toBe(`"'${start}"`);
  });

  it("a number is written as it is, even a negative one (it is not a formula), and null is an empty cell", () => {
    expect(csvCell(33610)).toBe("33610");
    expect(csvCell(-8)).toBe("-8");
    expect(csvCell(9.8)).toBe("9.8");
    expect(csvCell(0)).toBe("0");
    expect(csvCell(null)).toBe("");
  });
});

describe("the lines", () => {
  it("rows are joined by commas and CRLF, with a line ending at the end", () => {
    expect(csvLines([["a", 1], ["b", null]])).toBe('"a",1\r\n"b",\r\n');
  });

  it("an empty row is a blank line, which is how blocks are told apart", () => {
    expect(csvLines([["a"], [], ["b"]])).toBe('"a"\r\n\r\n"b"\r\n');
  });
});
