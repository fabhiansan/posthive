import { describe, expect, it } from "vitest";
import { eligiblePhotos, legacyPdfProblem, newSupportingAssetsSchema, readSupportingAssets, supportingAssetsSchema, supportingAssetsVersion, withoutSupportingAsset } from "./supportingAssets.js";

const a = (over: Record<string, unknown> = {}) => ({ url: "/uploads/s1.jpg", name: "port_crane.jpg", size: 2_400_000, type: "image/jpeg", ...over });

describe("supportingAssetsSchema", () => {
  it("still parses a legacy PDF: PNG, JPEG and PDF up to 10 MB, keeps the order, trims the name and has no count limit", () => {
    const list = [a({ type: "application/pdf", size: 10_000_000 }), a({ type: "image/png", size: 0 }), a({ name: "  x.jpg  " })];
    const out = supportingAssetsSchema.parse(list);
    expect(out.map((f) => f.type)).toEqual(["application/pdf", "image/png", "image/jpeg"]);
    expect(out[2].name).toBe("x.jpg");
    expect(supportingAssetsSchema.safeParse(Array.from({ length: 200 }, () => a())).success).toBe(true);
  });
  it("refuses a wrong type, size, name, url or an unknown key", () => {
    for (const bad of [{ type: "image/gif" }, { size: 10_000_001 }, { size: -1 }, { size: 1.5 }, { name: " " }, { name: "n".repeat(256) }, { url: "" }, { url: "u".repeat(2049) }, { extra: 1 }]) {
      expect(supportingAssetsSchema.safeParse([a(bad)]).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("readSupportingAssets", () => {
  it("keeps the valid entries in order and drops the rest; never throws", () => {
    const good = a();
    expect(readSupportingAssets([good, null, 4, a({ type: "x" }), a({ url: "javascript:alert(1)" }), a({ url: "/uploads/../x" }), a({ url: "https://cdn.example/f.pdf", type: "application/pdf" })]))
      .toEqual([good, a({ url: "https://cdn.example/f.pdf", type: "application/pdf" })]);
    for (const raw of [undefined, null, "x", {}, 5]) expect(readSupportingAssets(raw)).toEqual([]);
  });
});

describe("withoutSupportingAsset", () => {
  const pdf = a({ url: "/uploads/old.pdf", type: "application/pdf" });
  const odd = { broken: true, url: "/uploads/s1.jpg" };
  it("drops every readable entry of the url, keeps the order, the legacy PDF, unreadable entries and the very same objects", () => {
    const keep = a({ url: "/uploads/s2.png", type: "image/png" });
    const raw = [pdf, a(), odd, keep, a(), null, 4];
    const out = withoutSupportingAsset(raw, "/uploads/s1.jpg");
    expect(out.removed).toBe(2);
    expect(out.list).toEqual([pdf, odd, keep, null, 4]);
    expect(out.list[1]).toBe(odd);
    expect(raw).toHaveLength(7); // the input is not changed
  });
  it("matches an API-origin spelling stored in the list (the stored address is normalized when read)", () => {
    const was = process.env.PUBLIC_API_URL;
    process.env.PUBLIC_API_URL = "http://localhost:3001";
    try {
      expect(withoutSupportingAsset([a({ url: "http://localhost:3001/uploads/s1.jpg" })], "/uploads/s1.jpg")).toEqual({ list: [], removed: 1 });
    } finally {
      if (was === undefined) delete process.env.PUBLIC_API_URL;
      else process.env.PUBLIC_API_URL = was;
    }
  });
  it("removes a legacy PDF by its url; an absent url or a non-list changes nothing", () => {
    expect(withoutSupportingAsset([pdf, a()], "/uploads/old.pdf").list).toEqual([a()]);
    expect(withoutSupportingAsset([pdf], "/uploads/none.jpg")).toEqual({ list: [pdf], removed: 0 });
    for (const raw of [undefined, null, "x", {}, 5]) expect(withoutSupportingAsset(raw, "/uploads/s1.jpg")).toEqual({ list: [], removed: 0 });
  });
});

describe("newSupportingAssetsSchema", () => {
  it("takes PNG and JPEG only: a PDF is refused", () => {
    expect(newSupportingAssetsSchema.safeParse([a({ type: "image/png" }), a()]).success).toBe(true);
    expect(newSupportingAssetsSchema.safeParse([a({ type: "application/pdf" })]).success).toBe(false);
  });
});

describe("legacyPdfProblem", () => {
  const pdf = a({ url: "/uploads/old.pdf", name: "old.pdf", type: "application/pdf" });
  const code = (sent: unknown[], stored: unknown) => legacyPdfProblem(supportingAssetsSchema.parse(sent), stored)?.code ?? null;
  it("lets a stored PDF stay exactly as it is, next to new PNG or JPG files", () => {
    expect(code([pdf, a({ type: "image/png" })], [pdf])).toBeNull();
    expect(code([a()], [pdf])).toBeNull();
  });
  it("refuses a new, changed or relabelled PDF, and any PDF when none is stored", () => {
    expect(code([pdf], [])).toBe("SUPPORTING_ASSET_PDF");
    expect(code([pdf], undefined)).toBe("SUPPORTING_ASSET_PDF");
    for (const over of [{ name: "x.pdf" }, { size: 1 }, { url: "/uploads/other.pdf" }]) expect(code([{ ...pdf, ...over }], [pdf]), JSON.stringify(over)).toBe("SUPPORTING_ASSET_PDF");
    expect(code([{ ...pdf, type: "image/png" }, a({ type: "application/pdf" })], [pdf])).toBe("SUPPORTING_ASSET_PDF");
  });
});

describe("eligiblePhotos and supportingAssetsVersion", () => {
  const photo = (n: string, over: Record<string, unknown> = {}) => a({ url: `/uploads/${n}.png`, name: `${n}.png`, type: "image/png", ...over });
  it("keeps stored PNG and JPG in order; a legacy PDF, an external address and junk are not photos", () => {
    const list = [photo("one"), a({ url: "/uploads/old.pdf", type: "application/pdf" }), a({ url: "https://cdn.example/x.png", type: "image/png" }), photo("two", { type: "image/jpeg" }), null];
    expect(eligiblePhotos(list).map((x) => x.name)).toEqual(["one.png", "two.png"]);
    expect(eligiblePhotos(undefined)).toEqual([]);
  });
  it("the version is stable, and changes with the order, a name, a size, a type or an added photo", () => {
    const base = eligiblePhotos([photo("one"), photo("two")]);
    const v = supportingAssetsVersion(base);
    expect(supportingAssetsVersion(eligiblePhotos([photo("one"), photo("two")]))).toBe(v);
    for (const other of [[photo("two"), photo("one")], [photo("one")], [photo("one"), photo("two", { name: "renamed.png" })], [photo("one"), photo("two", { size: 999 })], [photo("one"), photo("two", { type: "image/jpeg" })], [photo("one"), photo("two"), photo("three")]]) {
      expect(supportingAssetsVersion(eligiblePhotos(other))).not.toBe(v);
    }
    expect(supportingAssetsVersion([])).toMatch(/^[0-9a-f]{64}$/);
  });
  it("a legacy PDF added or removed does not change the version (it is not a photo)", () => {
    const pdf = a({ url: "/uploads/old.pdf", type: "application/pdf" });
    expect(supportingAssetsVersion(eligiblePhotos([photo("one"), pdf]))).toBe(supportingAssetsVersion(eligiblePhotos([photo("one")])));
  });
});
