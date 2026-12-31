import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { ImportMappingError } from "./planningImport.js";
import { reviewDrafts } from "./reviewRows.js";
import { parsePlanningXlsx } from "./planningXlsx.js";

async function workbook(sheets: Record<string, Array<Array<string | number | Date>>>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) {
    const sheet = wb.addWorksheet(name);
    for (const row of rows) sheet.addRow(row);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("parsePlanningXlsx", () => {
  // 1.5 s alone, but it parses a real workbook and the suite runs ~66 files in parallel: the 5 s default was too thin under load
  it("reads the template that ships with the app, and nothing is missing", { timeout: 30_000 }, async () => {
    const buffer = readFileSync(new URL("../../../../web/public/import-plan-template.xlsx", import.meta.url));
    const parsed = await parsePlanningXlsx(buffer);
    expect(parsed.missingFields).toEqual([]);
    const fields = parsed.columns.map((c) => c.field);
    expect(fields).toEqual(expect.arrayContaining(["title", "postDate", "platform"]));
  });

  it("reads a sheet with the importer's own headers", async () => {
    const buffer = await workbook({
      Plan: [
        ["Content Title", "Post Date", "Platform"],
        ["A post", "10-03-2099", "LinkedIn"],
      ],
    });
    const parsed = await parsePlanningXlsx(buffer);
    expect(parsed.missingFields).toEqual([]);
    expect(parsed.drafts[0].fields).toMatchObject({ title: "A post", postDate: "2099-03-10", platforms: ["linkedin"] });
  });

  it("does not refuse a sheet whose headers it does not know: the columns come back to be mapped", async () => {
    const buffer = await workbook({
      Plan: [
        ["Headline", "When", "Where", "Owner"],
        ["A post", "10-03-2099", "LinkedIn", "Rina"],
      ],
    });
    const parsed = await parsePlanningXlsx(buffer);
    expect(parsed.missingFields).toEqual(["title", "postDate", "platform"]);
    expect(parsed.drafts).toEqual([]);
    expect(parsed.columns.map((c) => [c.label, c.sample])).toEqual([
      ["Headline", "A post"],
      ["When", "10-03-2099"],
      ["Where", "LinkedIn"],
      ["Owner", "Rina"],
    ]);
  });

  it("reads the rows once the columns are mapped", async () => {
    const buffer = await workbook({
      Plan: [
        ["Headline", "When", "Where", "Owner"],
        ["A post", "10-03-2099", "LinkedIn", "Rina"],
      ],
    });
    const parsed = await parsePlanningXlsx(buffer, { mapping: { 0: "title", 1: "postDate", 2: "platform", 3: "picContent" } });
    expect(parsed.missingFields).toEqual([]);
    expect(parsed.drafts[0].fields).toMatchObject({ title: "A post", postDate: "2099-03-10", platforms: ["linkedin"] });
    expect(parsed.drafts[0].extras.picContent).toBe("Rina");
  });

  it("turns an Excel date cell into a date once its column is mapped to the publish date", async () => {
    const buffer = await workbook({
      Plan: [
        ["Headline", "When", "Where"],
        ["A post", new Date(Date.UTC(2099, 2, 10)), "Instagram"],
      ],
    });
    const parsed = await parsePlanningXlsx(buffer, { mapping: { 0: "title", 1: "postDate", 2: "platform" } });
    expect(parsed.drafts[0].fields.postDate).toBe("2099-03-10");
  });

  it("prefers a sheet with the importer's headers over one it has to guess", async () => {
    const buffer = await workbook({
      Notes: [["Anything", "Else"], ["a", "b"], ["c", "d"], ["e", "f"]],
      Plan: [["Content Title", "Post Date", "Platform"], ["A post", "10-03-2099", "LinkedIn"]],
    });
    const parsed = await parsePlanningXlsx(buffer);
    expect(parsed.sheetName).toBe("Plan");
    expect(parsed.missingFields).toEqual([]);
  });

  it("refuses a column that is not in the sheet", async () => {
    const buffer = await workbook({ Plan: [["Content Title", "Post Date", "Platform"], ["A", "10-03-2099", "LinkedIn"]] });
    await expect(parsePlanningXlsx(buffer, { mapping: { 0: "title", 9: "caption" } })).rejects.toBeInstanceOf(ImportMappingError);
  });

  it("refuses a file that is not an XLSX", async () => {
    await expect(parsePlanningXlsx(Buffer.from("not a zip"))).rejects.toThrow(/isn't valid/);
  });

  it("refuses a workbook with nothing in it", async () => {
    const buffer = await workbook({ Empty: [] });
    await expect(parsePlanningXlsx(buffer)).rejects.toThrow(/no rows/);
  });
});

describe("parsePlanningXlsx: Copywriting per slide", () => {
  const TOP = ["Category", "", "Content Title", "Post Key", "Content Format", "Slide", "Copywriting", "", "", "Caption", "Aset Pendukung", "Post Date", "Platform", "PIC Content", "Content Review", "", "", "", "Status"];
  const SUB = ["Content Pillar", "Content Category", "", "", "", "", "Headline", "Body", "Desc", "", "", "", "", "", "Acc by", "PIC Design", "Progress Content", "Link Output", ""];
  const row = (c: Record<number, string | number>) => Array.from({ length: 19 }, (_, i) => c[i] ?? "");

  /** The approved-like sheet: merged group cells, vertically merged post cells, and a hidden reference sheet longer than the plan. */
  async function approvedLike(): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    const plan = wb.addWorksheet("Content Plan");
    plan.addRow(TOP);
    plan.addRow(SUB);
    plan.addRow(row({ 0: "Promotional", 1: "Case Study", 2: "Launch", 3: "PK-1", 4: "Carousel", 5: 1, 6: "H1", 7: "B1", 8: "D1", 9: "Cap", 11: "10-03-2099", 12: "LinkedIn" }));
    plan.addRow(row({ 5: 2, 6: "  H2\nline  ", 7: "", 8: "D2" }));
    plan.addRow(row({ 0: "Promotional", 1: "Case Study", 2: "Solo", 3: "PK-2", 4: "Single Image", 5: 1, 6: "S", 11: "11-03-2099", 12: "Instagram" }));
    plan.addRow(row({}));
    for (const range of ["A1:B1", "G1:I1", "O1:R1", "C1:C2", "D1:D2", "C3:C4", "D3:D4", "E3:E4", "L3:L4", "M3:M4"]) plan.mergeCells(range);
    const master = wb.addWorksheet("Master code");
    for (let i = 0; i < 40; i += 1) master.addRow(["Promotional", `Category ${i}`]);
    master.state = "hidden";
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  it("reads merged group headers and merged post cells, and ignores the hidden Master code sheet", async () => {
    const parsed = await parsePlanningXlsx(await approvedLike());
    expect(parsed.sheetName).toBe("Content Plan");
    expect(parsed.header).toMatchObject({ headerRow: 1, subHeaderRow: 2, dataStart: 2 });
    expect(parsed.missingFields).toEqual([]);
    expect(parsed.drafts.map((d) => [d.extras.postKey, d.sourceRow, d.extras.sourceRows, d.extras.contentFormat])).toEqual([
      ["PK-1", 3, [3, 4], "carousel"],
      ["PK-2", 5, [5], "single"],
    ]);
    expect(parsed.drafts[0].extras.slides).toEqual([
      { slide: 1, headline: "H1", body: "B1", description: "D1", sourceRow: 3 },
      { slide: 2, headline: "  H2\nline  ", body: "", description: "D2", sourceRow: 4 },
    ]);
    expect(parsed.drafts[0].fields).toMatchObject({ title: "Launch", postDate: "2099-03-10", platforms: ["linkedin"], caption: "Cap" });
    expect(parsed.totalDataRows).toBe(3);
    expect(reviewDrafts(parsed.drafts).map((r) => r.status)).toEqual(["valid", "valid"]);
  });

  it("does not let a hidden sheet beat the plan sheet when the headers are not recognised", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("Content Plan").addRows([["Working Title", "When", "Where"], ["A post", "10-03-2099", "LinkedIn"]]);
    const master = wb.addWorksheet("Master code");
    master.addRows(Array.from({ length: 30 }, (_, i) => ["Promotional", `Category ${i}`]));
    master.state = "hidden";
    const parsed = await parsePlanningXlsx(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(parsed.sheetName).toBe("Content Plan");
    expect(parsed.candidateSheets).toEqual(["Content Plan", "Master code"]);
  });

  it("still reads an old two-row workbook (one Link Copywrite column) as one post per row, and its hidden Master code stays out", { timeout: 30_000 }, async () => {
    const wb = new ExcelJS.Workbook();
    const plan = wb.addWorksheet("Content Plan");
    plan.addRow(["Category", "", "Content Title", "Link Copywrite", "Caption", "Aset Pendukung", "Post Date", "Platform", "PIC Content", "Content Review", "", "", "", "Status"]);
    plan.addRow(["Content Pillar", "Content Category", "Content Title", "Link Copywrite", "Caption", "Aset Pendukung", "Post Date", "Platform", "PIC Content", "Acc by", "PIC Design", "Progress Content", "Link Output", "Status"]);
    plan.addRow(["Promotional", "Case Study", "Old post", "https://docs.google.com/document/d/old", "Old caption", "", "10-03-2099", "LinkedIn", "Rina", "", "", "", "", "Draft"]);
    const master = wb.addWorksheet("Master code");
    for (let i = 0; i < 40; i += 1) master.addRow(["Promotional", `Category ${i}`]);
    master.state = "hidden";
    const parsed = await parsePlanningXlsx(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(parsed.sheetName).toBe("Content Plan");
    expect(parsed.header.subHeaderRow).toBe(2);
    expect(parsed.columns.some((c) => c.field === "designCopy")).toBe(true);
    expect(parsed.drafts).toHaveLength(1);
    expect(parsed.drafts[0].extras.designCopy).toBe("https://docs.google.com/document/d/old");
    for (const d of parsed.drafts) expect(d.extras.postKey).toBeUndefined();
  });
});