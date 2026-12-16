// A phone stores a portrait photo as landscape pixels plus an EXIF "rotate me" tag. sharp drops the tag when it re-encodes, so
// without .rotate() the stored picture is sideways (and looks like a landscape one).
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { compressForPlatform } from "./compress.js";

describe("compressForPlatform", () => {
  it("turns a phone photo upright: 300x200 pixels tagged 'rotate 90°' is stored as 200x300", async () => {
    const tagged = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#c33" } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const { buffer, mimeType } = await compressForPlatform(tagged, "image/jpeg", "bluesky");
    const meta = await sharp(buffer).metadata();
    expect([mimeType, meta.width, meta.height]).toEqual(["image/jpeg", 200, 300]);
  });

  it("leaves a picture with no tag as it is", async () => {
    const plain = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#3c3" } }).jpeg().toBuffer();
    const meta = await sharp((await compressForPlatform(plain, "image/jpeg", "bluesky")).buffer).metadata();
    expect([meta.width, meta.height]).toEqual([300, 200]);
  });
});
