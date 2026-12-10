import { describe, expect, it } from "vitest";
import { inflateSync, unzipSync } from "fflate";
import { parseSchema } from "kiwi-schema";
import { MINIMAL_SCHEMA, canvasFromRaw, openFigCanvas, prefixedZip, zerosDeflate, zipFig, zstdDeflatePolyglot } from "../../../test/figImportFixtures.js";
import { inflateBounded, zstdBounded } from "./inflate.js";
import { FIG_LIMITS, FigError } from "./limits.js";
import { preflightCanvas } from "./worker.js";
import { parseZipDirectory } from "./zip.js";

const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof FigError ? error.code : String(error);
  }
  return "no error";
};

describe("F6 hostile shapes", () => {
  const schema = parseSchema(MINIMAL_SCHEMA);

  it("a schema chunk that is zstd by its magic and a deflate bomb by its bytes is refused as FIG_LIMIT", () => {
    const chunk = zstdDeflatePolyglot();
    expect([...chunk.subarray(0, 4)]).toEqual([0x28, 0xb5, 0x2f, 0xfd]);
    expect(() => zstdBounded(chunk, FIG_LIMITS.schemaBytes)).not.toThrow(); // the old code's check passed
    expect(code(() => inflateBounded(chunk, FIG_LIMITS.schemaBytes))).toBe("FIG_LIMIT"); // what the parser's own inflate would expand
    expect(inflateSync(chunk).length).toBeGreaterThan(FIG_LIMITS.schemaBytes); // control: it really is a deflate bomb

    const canvas = canvasFromRaw(schema, new Uint8Array(), { schemaBytes: chunk, messageBytes: zerosDeflate(16) });
    expect(code(() => preflightCanvas(parseZipDirectory(zipFig({ "canvas.fig": canvas }))))).toBe("FIG_LIMIT");
  }, 30_000);

  it("a fig-kiwi canvas glued before a valid ZIP is refused as FIG_INVALID, and only by the leading-magic rule", () => {
    const prefix = canvasFromRaw(schema, new Uint8Array(), { messageBytes: zerosDeflate(41_900_000) });
    expect(Buffer.from(prefix.subarray(0, 8)).toString("latin1")).toBe("fig-kiwi");
    const zip = zipFig({ "canvas.fig": openFigCanvas() });
    expect(Object.keys(unzipSync(zip))).toEqual(["canvas.fig"]);

    const polyglot = prefixedZip(prefix, zip);
    const view = Buffer.from(polyglot);
    expect(view.readUInt32LE(polyglot.length - 22 + 16)).toBe(Buffer.from(zip).readUInt32LE(zip.length - 22 + 16) + prefix.length);
    expect(code(() => parseZipDirectory(polyglot))).toBe("FIG_INVALID");

    const unmasked = Buffer.from(polyglot);
    unmasked.set([0x50, 0x4b, 0x03, 0x04], 0); // same shifted offsets, a local-header magic: the old parser's view
    expect(parseZipDirectory(unmasked).entries.map((entry) => entry.name)).toEqual(["canvas.fig"]);
  }, 30_000);

  it("refuses bytes shorter than a local header or without one", () => {
    expect(code(() => parseZipDirectory(new Uint8Array(3)))).toBe("FIG_INVALID");
    expect(code(() => parseZipDirectory(Buffer.alloc(64, 1)))).toBe("FIG_INVALID");
  });
});
