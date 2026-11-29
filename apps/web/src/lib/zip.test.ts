// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { zipStore } from "./zip";

const data = (s: string) => new TextEncoder().encode(s);

describe("zipStore", () => {
  it("writes a store-only ZIP with ordered entries that a parser can read back", async () => {
    const files = [
      { name: "slide-1.png", data: data("one") },
      { name: "slide-2.png", data: data("two") },
    ];
    const blob = zipStore(files);
    expect(blob.type).toBe("application/zip");

    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    let at = 0;
    for (const file of files) {
      expect(view.getUint32(at, true)).toBe(0x04034b50); // local header
      expect(view.getUint16(at + 8, true)).toBe(0); // store
      const nameLen = view.getUint16(at + 26, true);
      const extraLen = view.getUint16(at + 28, true);
      expect(new TextDecoder().decode(bytes.slice(at + 30, at + 30 + nameLen))).toBe(file.name);
      const dataAt = at + 30 + nameLen + extraLen;
      expect([...bytes.slice(dataAt, dataAt + file.data.length)]).toEqual([...file.data]);
      at = dataAt + file.data.length;
    }
    expect(view.getUint32(at, true)).toBe(0x02014b50); // central directory
    const endAt = bytes.length - 22;
    expect(view.getUint32(endAt, true)).toBe(0x06054b50); // end record
    expect(view.getUint16(endAt + 10, true)).toBe(files.length);
  });
});
