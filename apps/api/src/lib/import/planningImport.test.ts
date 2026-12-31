import { describe, expect, it } from "vitest";
import { ImportMappingError, makeImportKey, parsePlanningCsv } from "./planningImport.js";
import { commitFromDrafts, reviewDrafts } from "./reviewRows.js";

const csv = [
  "Content Title,Post Date,Platform,Content Category,Caption",
  "Good post,10-03-2099,LinkedIn,Case Study,Hello",
  ",11-03-2099,Instagram,Case Study,No title",
  "Bad date,31-02-2099,LinkedIn,,",
  "Bad platform,12-03-2099,TikTok,,",
].join("\n");

describe("parsePlanningCsv drafts", () => {
  const parsed = parsePlanningCsv(csv);

  it("returns a draft for every row, including the invalid ones", () => {
    expect(parsed.drafts.map((d) => d.sourceRow)).toEqual([2, 3, 4, 5]);
  });

  it("keeps the raw values of an invalid row so they can be fixed", () => {
    const badDate = parsed.drafts[2];
    expect(badDate.fields.title).toBe("Bad date");
    expect(badDate.fields.postDate).toBe("");
    expect(badDate.rawPostDate).toBe("31-02-2099");
    const badPlatform = parsed.drafts[3];
    expect(badPlatform.platformError).toBe("Unsupported channel: TikTok.");
  });

  it("reviews the file the same way the old parser did", () => {
    const reviewed = reviewDrafts(parsed.drafts);
    expect(reviewed.map((r) => r.status)).toEqual(["valid", "invalid", "invalid", "invalid"]);
    expect(reviewed[1].errors[0]).toMatchObject({ field: "title" });
    expect(reviewed[2].errors[0].message).toMatch(/31-02-2099/);
  });

  it("imports the whole file once every problem row is fixed", () => {
    const plan = commitFromDrafts(parsed.drafts, {
      include: [2, 3, 4, 5],
      edits: {
        3: { title: "Now titled" },
        4: { postDate: "2099-03-11" },
        5: { platforms: ["instagram"] },
      },
    });
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.rows.map((r) => r.title)).toEqual(["Good post", "Now titled", "Bad date", "Bad platform"]);
  });
});

// A plan that does not use the importer's header names: the user maps the columns by hand.
const foreign = [
  "Post Title,Brief,Platform,Type,Date,Copy,PIC,Notes",
  "5 Habits of Fast-Moving Teams,Carousel on async approval,IG,carousel,18/11/2026,Most teams lose hours,Rina S.,Use warm photos",
  "Year-End Recap,Highlights of 2026,LinkedIn,document,24/11/2026,,Dimas P.,",
].join("\n");

describe("a file whose headers the importer does not know", () => {
  it("is not refused: it comes back with its columns and what is still missing", () => {
    const parsed = parsePlanningCsv(foreign);
    expect(parsed.columns.map((c) => [c.label, c.field])).toEqual([
      ["Post Title", "title"], // "post title" is a known alias
      ["Brief", null],
      ["Platform", "platform"],
      ["Type", null],
      ["Date", "postDate"],
      ["Copy", null], // "copy" alone is not a header the importer knows
      ["PIC", null],
      ["Notes", null],
    ]);
    expect(parsed.missingFields).toEqual([]);
  });

  it("keeps the first value of each column as the sample", () => {
    const parsed = parsePlanningCsv(foreign);
    expect(parsed.columns.find((c) => c.label === "Brief")?.sample).toBe("Carousel on async approval");
    // Copy is empty in row 3 but filled in row 2: the sample is the first filled cell
    expect(parsed.columns.find((c) => c.label === "Copy")?.sample).toBe("Most teams lose hours");
  });

  it("reads no row while a required field has no column, and says which", () => {
    // ("Headline" is a column of its own now: the Copywriting per slide)
    const parsed = parsePlanningCsv("Working Title,When,Where\nA post,2099-03-10,LinkedIn");
    expect(parsed.missingFields).toEqual(["title", "postDate", "platform"]);
    expect(parsed.drafts).toEqual([]);
    expect(parsed.columns.map((c) => c.label)).toEqual(["Working Title", "When", "Where"]);
    expect(parsed.columns.every((c) => c.field === null)).toBe(true);
  });

  it("reads the rows once the user maps the three required columns", () => {
    const parsed = parsePlanningCsv("Headline,When,Where\nA post,2099-03-10,LinkedIn", {
      mapping: { 0: "title", 1: "postDate", 2: "platform" },
    });
    expect(parsed.missingFields).toEqual([]);
    expect(parsed.drafts).toHaveLength(1);
    expect(parsed.drafts[0].fields).toMatchObject({ title: "A post", postDate: "2099-03-10", platforms: ["linkedin"] });
    expect(parsed.columns.map((c) => c.field)).toEqual(["title", "postDate", "platform"]);
  });

  it("the user's choice wins over the guess, and a column set to null is not read", () => {
    const parsed = parsePlanningCsv(foreign, {
      mapping: { 0: "title", 1: "caption", 2: "platform", 3: null, 4: "postDate", 5: null, 6: "picContent", 7: null },
    });
    expect(parsed.drafts[0].fields.caption).toBe("Carousel on async approval");
    expect(parsed.drafts[0].extras.designCopy).toBe(""); // Copy was set to "don't import"
    expect(parsed.drafts[0].extras.picContent).toBe("Rina S.");
  });

  it("refuses a field mapped to two columns", () => {
    expect(() => parsePlanningCsv(foreign, { mapping: { 0: "title", 1: "title" } })).toThrow(ImportMappingError);
  });

  it("refuses a column that is not in the file", () => {
    expect(() => parsePlanningCsv(foreign, { mapping: { 0: "title", 40: "caption" } })).toThrow(/Column 41/);
  });

  it("finds the header row below a title block", () => {
    const parsed = parsePlanningCsv(["Q4 plan,,", ",,", "Headline,Date,Channel", "A post,2099-03-10,LinkedIn"].join("\n"));
    expect(parsed.header.headerRow).toBe(3);
    expect(parsed.columns.map((c) => c.label)).toEqual(["Headline", "Date", "Channel"]);
    expect(parsed.columns[1].field).toBe("postDate");
  });

  it("takes the header row, not the title line above it, when no header is a name it knows", () => {
    const parsed = parsePlanningCsv(["Q4 content plan,,", "Headline,When,Where", "A post,10-03-2099,LinkedIn"].join("\n"));
    expect(parsed.header.headerRow).toBe(2);
    expect(parsed.columns.map((c) => c.label)).toEqual(["Headline", "When", "Where"]);
    expect(parsed.columns.map((c) => c.sample)).toEqual(["A post", "10-03-2099", "LinkedIn"]);
  });

  it("only refuses an empty file", () => {
    expect(() => parsePlanningCsv("")).toThrow(/no rows/);
    expect(() => parsePlanningCsv("\n\n  \n")).toThrow(/no rows/);
  });
});

describe("a file with the importer's own headers", () => {
  it("lists every column with the field it is read as, and nothing is missing", () => {
    const parsed = parsePlanningCsv(csv);
    expect(parsed.missingFields).toEqual([]);
    expect(parsed.columns.map((c) => c.field)).toEqual(["title", "postDate", "platform", "category", "caption"]);
  });

  it("prefers the strict header over a loose one when a row of the file has both", () => {
    const parsed = parsePlanningCsv(["Plan,Owner,Status", "Content Title,Post Date,Platform", "A,2099-03-10,LinkedIn"].join("\n"));
    expect(parsed.header.headerRow).toBe(2);
    expect(parsed.missingFields).toEqual([]);
  });
});

describe("Website is on hold", () => {
  const parsed = parsePlanningCsv([
    "Content Title,Post Date,Platform,Content Category,Caption",
    "Only web,10-03-2099,Website,Case Study,Hello",
    "Both,11-03-2099,\"LinkedIn, Website\",Case Study,Hello",
    "Plain,12-03-2099,LinkedIn,Case Study,Hello",
  ].join("\n"));
  const [onlyWeb, both, plain] = parsed.drafts;

  it("a row that names only Website has no channel and starts on hold", () => {
    expect(onlyWeb.fields.platforms).toEqual([]);
    expect(onlyWeb.onHold).toBe("website");
    expect(onlyWeb.platformError).toBeUndefined();
  });

  it("a row that also names LinkedIn keeps LinkedIn and is not on hold", () => {
    expect(both.fields.platforms).toEqual(["linkedin"]);
    expect(both.onHold).toBeUndefined();
  });

  it("only a row that named Website keeps the key an older import gave it", () => {
    expect(both.legacyImportKey).toBe(makeImportKey("Both", "2099-03-11", ["linkedin", "website"]));
    expect(plain.legacyImportKey).toBeUndefined();
  });

  it("a row imported before Website was held is still found as already imported, unless the person edited it", () => {
    const existingKeys = new Set([both.legacyImportKey as string]);
    expect(reviewDrafts(parsed.drafts, { existingKeys })[1]).toMatchObject({ status: "duplicate", duplicateKind: "workspace" });
    expect(reviewDrafts(parsed.drafts, { existingKeys, edits: { 3: { title: "Both, renamed" } } })[1].status).toBe("valid");
  });

  it("Website never reaches a saved row", () => {
    const plan = commitFromDrafts(parsed.drafts, { include: [3, 4] });
    expect(plan.ok && plan.rows.map((r) => r.platforms)).toEqual([["linkedin"], ["linkedin"]]);
  });

  it("an on-hold row brought back needs a channel before it can be saved", () => {
    const plan = commitFromDrafts(parsed.drafts, { include: [2] });
    expect(!plan.ok && plan.rowErrors[0].errors[0]).toMatchObject({ field: "platforms", message: "Channel is required." });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Copywriting per slide: one post = the rows that share a Post Key.
// ---------------------------------------------------------------------------------------------------------------------
const COLS = ["pillar", "category", "title", "key", "format", "slide", "headline", "body", "desc", "caption", "asset", "date", "platform", "pic", "acc", "design", "progress", "link", "status"] as const;
type Cols = (typeof COLS)[number];
const quote = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** One CSV line of the approved two-row layout; a cell left out is blank (a merged cell comes out blank in a CSV). */
const line = (c: Partial<Record<Cols, string>>) => COLS.map((k) => quote(c[k] ?? "")).join(",");
const HEAD_TOP = "Category,,Content Title,Post Key,Content Format,Slide,Copywriting,,,Caption,Aset Pendukung,Post Date,Platform,PIC Content,Content Review,,,,Status";
const HEAD_SUB = "Content Pillar,Content Category,,,,,Headline,Body,Desc,,,,,,Acc by,PIC Design,Progress Content,Link Output,";
const file = (...rows: string[]) => [HEAD_TOP, HEAD_SUB, ...rows].join("\n");
const base = { title: "Launch", date: "10-03-2099", platform: "LinkedIn", caption: "Cap", category: "Case Study", pillar: "Promotional" };
const errorsOf = (parsed: ReturnType<typeof parsePlanningCsv>, i = 0) => reviewDrafts(parsed.drafts)[i].errors;

describe("Copywriting per slide: grouping by Post Key", () => {
  const parsed = parsePlanningCsv(
    file(
      line({ ...base, title: "Second", key: "B", format: "Single Image", slide: "1", headline: "hb" }), // row 3
      line({ ...base, key: "A", format: "Carousel", slide: "1", headline: "a1", body: "b1", desc: "d1", asset: "photos", pic: "Rina" }), // row 4
      line({ key: "A", slide: "3", headline: "a3" }), // row 5: every repeated cell is blank
      line({ slide: "2", headline: "a2" }), // row 6: no Post Key either: continuation of A
      "", // a formatted but empty row
      ",,,,,,,,,,,,,,,,,,",
    ),
  );

  it("reads the two-row header: group labels map nothing, the sub row names the columns", () => {
    expect(parsed.header).toMatchObject({ headerRow: 1, subHeaderRow: 2, dataStart: 2 });
    expect(parsed.missingFields).toEqual([]);
    const fieldOf = (label: string) => parsed.columns.find((c) => c.label.endsWith(label))?.field;
    expect([fieldOf("Headline"), fieldOf("Body"), fieldOf("Desc"), fieldOf("Post Key"), fieldOf("Content Format"), fieldOf("Slide")]).toEqual([
      "headline", "body", "description", "postKey", "contentFormat", "slide",
    ]);
    expect(parsed.columns.find((c) => c.label === "Copywriting / Headline")?.field).toBe("headline");
  });

  it("makes one draft per Post Key, in the order the keys first appear, skipping empty rows", () => {
    expect(parsed.drafts.map((d) => [d.extras.postKey, d.sourceRow, d.extras.sourceRows])).toEqual([
      ["B", 3, [3]],
      ["A", 4, [4, 5, 6]],
    ]);
    expect(parsed.totalDataRows).toBe(4);
    expect(reviewDrafts(parsed.drafts).map((r) => r.status)).toEqual(["valid", "valid"]);
  });

  it("sorts the slides by number and keeps each one's file row; the repeated post cells are filled forward", () => {
    const a = parsed.drafts[1];
    expect(a.extras.contentFormat).toBe("carousel");
    expect(a.extras.slides).toEqual([
      { slide: 1, headline: "a1", body: "b1", description: "d1", sourceRow: 4 },
      { slide: 2, headline: "a2", body: "", description: "", sourceRow: 6 },
      { slide: 3, headline: "a3", body: "", description: "", sourceRow: 5 },
    ]);
    expect(a.fields).toMatchObject({ title: "Launch", postDate: "2099-03-10", platforms: ["linkedin"], caption: "Cap", category: "Case Study" });
    expect(a.extras).toMatchObject({ assetNotes: "photos", picContent: "Rina", pillar: "Promotional" });
    expect(parsed.drafts[0].extras.contentFormat).toBe("single");
  });

  it("a file with no Post Key column is read row by row, with no Copywriting and no format", () => {
    const legacy = parsePlanningCsv("Content Title,Link Copywriting,Post Date,Platform,Format,Headline\nA,https://doc/1,10-03-2099,LinkedIn,Carousel,h\nA,https://doc/1,10-03-2099,Instagram,Carousel,h");
    expect(legacy.drafts).toHaveLength(2);
    expect(legacy.drafts[0].extras.designCopy).toBe("https://doc/1");
    for (const d of legacy.drafts) expect(d.extras).not.toHaveProperty("postKey");
    expect(legacy.drafts[0].extras.slides).toBeUndefined();
  });

  it("knows the new header names in other spellings, and the old Link Copywrite names", () => {
    const p = parsePlanningCsv("Post_Key,Format,Slide No,Content Title,Description,Link Copywrite,Post Date,Platform\nk,single,1,T,desc,https://x,10-03-2099,IG");
    expect(p.columns.map((c) => c.field)).toEqual(["postKey", "contentFormat", "slide", "title", "description", "designCopy", "postDate", "platform"]);
    expect(p.drafts[0].extras).toMatchObject({ postKey: "k", contentFormat: "single", designCopy: "https://x" });
    expect(p.drafts[0].extras.slides).toEqual([{ slide: 1, headline: "", body: "", description: "desc", sourceRow: 2 }]);
  });

  it("finds the header when the required names are split over the two header rows", () => {
    const p = parsePlanningCsv(["Content Title,,,Post Key,Slide,Format", ",Post Date,Platform,,,", "T,10-03-2099,LinkedIn,k,1,Single"].join("\n"));
    expect(p.header).toMatchObject({ headerRow: 1, subHeaderRow: 2, dataStart: 2 });
    expect(p.drafts).toHaveLength(1);
    expect(p.drafts[0].fields).toMatchObject({ title: "T", postDate: "2099-03-10" });
  });
});

describe("Copywriting per slide: the text is kept exactly", () => {
  it("keeps whitespace, line breaks and empty fields as written", () => {
    const p = parsePlanningCsv(file(line({ ...base, key: "K", format: "single", slide: "1", headline: "  Spaced\nout  ", body: "", desc: "line1\r\nline2\t" })));
    expect(p.drafts[0].extras.slides?.[0]).toEqual({ slide: 1, headline: "  Spaced\nout  ", body: "", description: "line1\r\nline2\t", sourceRow: 3 });
    expect(errorsOf(p)).toEqual([]);
  });

  it("refuses a field over 5000 characters and one that cannot be stored, naming the slide and the row", () => {
    const long = parsePlanningCsv(file(line({ ...base, key: "K", format: "single", slide: "1", body: "x".repeat(5001) })));
    expect(errorsOf(long)).toEqual([{ field: "copywriting", message: expect.stringMatching(/Post Key "K", slide 1 \(row 3\): Body has 5001 characters; the limit is 5000/) }]);
    const nul = parsePlanningCsv(file(line({ ...base, key: "K", format: "single", slide: "1", headline: "a\u0000b" })));
    expect(errorsOf(nul)[0]).toMatchObject({ field: "copywriting", message: expect.stringMatching(/Headline contains a character that cannot be stored/) });
    expect(parsePlanningCsv(file(line({ ...base, key: "K", format: "single", slide: "1", body: "x".repeat(5000) }))).drafts).toHaveLength(1);
    expect(errorsOf(parsePlanningCsv(file(line({ ...base, key: "K", format: "single", slide: "1", body: "x".repeat(5000) }))))).toEqual([]);
  });
});

describe("Copywriting per slide: formats and slide numbers", () => {
  const post = (format: string, slides: string[], key = "K") =>
    parsePlanningCsv(file(...slides.map((s, i) => line(i === 0 ? { ...base, key, format, slide: s } : { key, slide: s }))));
  const messages = (p: ReturnType<typeof parsePlanningCsv>) => errorsOf(p).map((e) => `${e.field}: ${e.message}`);

  it("accepts the format names case-insensitively", () => {
    for (const f of ["single", " SINGLE IMAGE ", "Single Image/Video", "Single image / video"]) expect(post(f, ["1"]).drafts[0].extras.contentFormat).toBe("single");
    expect(post("CAROUSEL", ["1", "2"]).drafts[0].extras.contentFormat).toBe("carousel");
  });

  it("a Single Image is exactly slide 1", () => {
    expect(errorsOf(post("Single Image", ["1"]))).toEqual([]);
    expect(messages(post("Single Image", ["2"]))[0]).toMatch(/^slide: Post Key "K": a Single Image post has exactly one row, with Slide 1/);
    expect(messages(post("Single Image", ["1", "2"]))[0]).toMatch(/^slide: .*exactly one row/);
  });

  it("a Carousel is slides 1 to N, 2 to 20 of them", () => {
    expect(errorsOf(post("Carousel", ["1", "2"]))).toEqual([]);
    expect(errorsOf(post("Carousel", Array.from({ length: 20 }, (_, i) => String(20 - i))))).toEqual([]);
    expect(messages(post("Carousel", ["1"]))[0]).toMatch(/needs 2 to 20 slides, found 1/);
    expect(messages(post("Carousel", ["1", "3"]))[0]).toMatch(/slide 2 is missing \(found 1, 3\)/);
    expect(messages(post("Carousel", ["2", "3"]))[0]).toMatch(/slide 1 is missing/);
    expect(messages(post("Carousel", Array.from({ length: 21 }, (_, i) => String(i + 1))))[0]).toMatch(/at most 20 slides/);
  });

  it("refuses a duplicate slide naming both rows, and a slide that is not a whole number from 1", () => {
    expect(messages(post("Carousel", ["1", "2", "2"]))[0]).toBe('slide: Post Key "K": slide 2 appears on rows 4 and 5. Each slide must appear once.');
    for (const bad of ["0", "-1", "1.5", "two", ""]) {
      const p = post("Carousel", ["1", "2", bad]);
      expect(errorsOf(p)).toHaveLength(1);
      expect(messages(p)[0]).toMatch(bad === "" ? /row 5: Slide is blank/ : /row 5: Slide ".+" isn't a whole number/);
    }
  });

  it("a post with no format or an unknown one is refused with the Post Key in the message", () => {
    expect(messages(post("", ["1"]))).toEqual(['contentFormat: Post Key "K": Content Format is required (Single Image or Carousel).']);
    expect(messages(post("Reel", ["1"]))).toEqual(['contentFormat: Post Key "K": Content Format "Reel" isn\'t recognised. Use Single Image or Carousel.']);
    expect(post("Reel", ["1"]).drafts[0].extras.contentFormat).toBeNull();
  });

  it("a row with no Post Key (and not slide 2 or later) is an error of its own", () => {
    const p = parsePlanningCsv(file(line({ ...base, key: "A", format: "Single", slide: "1" }), line({ ...base, title: "Orphan", format: "Single", slide: "1" })));
    expect(p.drafts.map((d) => d.sourceRow)).toEqual([3, 4]);
    expect(reviewDrafts(p.drafts).map((r) => r.status)).toEqual(["valid", "invalid"]);
    expect(errorsOf(p, 1)[0]).toMatchObject({ field: "postKey", message: expect.stringMatching(/^Row 4 has no Post Key/) });
    expect(p.invalidRows).toHaveLength(1);
  });
});

describe("Copywriting per slide: the rows of one post must agree", () => {
  it("names the Post Key, the field and the two rows when a repeated cell differs", () => {
    const p = parsePlanningCsv(
      file(
        line({ ...base, key: "K", format: "Carousel", slide: "1" }),
        line({ key: "K", slide: "2", title: "Another title", date: "11-03-2099", format: "single" }),
      ),
    );
    expect(p.drafts).toHaveLength(1);
    expect(reviewDrafts(p.drafts)[0].status).toBe("invalid");
    expect(errorsOf(p).map((e) => [e.field, e.message])).toEqual([
      ["title", 'Post Key "K": Content Title is "Launch" on row 3 but "Another title" on row 4. Make the rows of one post agree, or leave the repeated cells blank.'],
      ["contentFormat", expect.stringMatching(/Content Format is "Carousel" on row 3 but "single" on row 4/)],
      ["postDate", expect.stringMatching(/Post Date is "10-03-2099" on row 3 but "11-03-2099" on row 4/)],
    ]);
  });

  it("repeating the same value, in any case or format spelling, is fine", () => {
    const p = parsePlanningCsv(file(line({ ...base, key: "K", format: "Single Image", slide: "1" }), line({ ...base, key: "K", format: "single", slide: "2", platform: "LinkedIn" })));
    expect(errorsOf(p).map((e) => e.field)).toEqual(["slide"]); // only the slide rule of a single image
  });

  it("two groups with the same title, date and channel are still duplicates of each other", () => {
    const p = parsePlanningCsv(file(line({ ...base, key: "A", format: "Single", slide: "1" }), line({ ...base, key: "B", format: "Single", slide: "1" })));
    expect(reviewDrafts(p.drafts).map((r) => r.status)).toEqual(["valid", "duplicate"]);
  });
});

describe("Copywriting per slide: the review and the commit", () => {
  const parsed = parsePlanningCsv(
    file(
      line({ ...base, key: "A", format: "Carousel", slide: "1", headline: "a1" }), // 3
      line({ slide: "2", headline: "a2" }), // 4
      line({ ...base, title: "Bad", key: "B", format: "Carousel", slide: "1" }), // 5
      line({ ...base, title: "Third", key: "C", format: "Single", slide: "1", date: "12-03-2099" }), // 6
    ),
  );

  it("an invalid group stays in the preview as one invalid draft", () => {
    expect(reviewDrafts(parsed.drafts).map((r) => [r.sourceRow, r.status])).toEqual([[3, "valid"], [5, "invalid"], [6, "valid"]]);
  });

  it("include accepts any source row of a group and still saves the group once", () => {
    const plan = commitFromDrafts(parsed.drafts, { include: [4, 3, 6] });
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.rows.map((r) => [r.sourceRow, r.extras.postKey, r.extras.slides?.length])).toEqual([[3, "A", 2], [6, "C", 1]]);
  });

  it("an invalid group, or a row that is not in the file, refuses the whole batch", () => {
    const plan = commitFromDrafts(parsed.drafts, { include: [3, 5] });
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.rowErrors).toEqual([{ sourceRow: 5, errors: [expect.objectContaining({ field: "slide" })] }]);
    const missing = commitFromDrafts(parsed.drafts, { include: [3, 99] });
    expect(!missing.ok && missing.rowErrors[0]).toEqual({ sourceRow: 99, errors: [{ field: "row", message: "Row not found in the file." }] });
  });

  it("the review checks the Copywriting of the draft itself, not only what the parser said", () => {
    const draft = structuredClone(parsed.drafts[0]);
    draft.extras.slides![1].body = "x".repeat(5001);
    draft.extras.contentFormat = null;
    expect(reviewDrafts([draft])[0].errors.map((e) => e.field)).toEqual(["copywriting", "contentFormat"]);
  });
});