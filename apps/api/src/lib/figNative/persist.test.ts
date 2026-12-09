import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StorageAdapter } from "../storage.js";
import type { ConversionPlan } from "./types.js";

const h = vi.hoisted(() => ({
  assets: [] as Array<{ id: string }>,
  designs: [] as Array<{ data: Record<string, unknown> }>,
  deleted: [] as string[][],
  rows: [] as Array<Record<string, unknown>>,
  failCreate: false,
  failDesign: false,
  prepared: true,
  upload: vi.fn(async () => "/uploads/private/asset.png"),
  remove: vi.fn(async () => {}),
}));

vi.mock("../prisma.js", () => ({
  prisma: {
    designAsset: {
      create: async ({ data, select }: { data: Record<string, unknown>; select: unknown }) => {
        if (h.failCreate) throw new Error("db down");
        h.rows.push(data);
        return select ? { id: `asset-${h.rows.length}` } : { id: `asset-${h.rows.length}` };
      },
      deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        h.deleted.push(where.id.in);
      },
    },
    design: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (h.failDesign) throw new Error("design insert failed");
        h.designs.push({ data });
        return { id: "design-1" };
      },
    },
  },
}));

vi.mock("./assets.js", () => ({
  prepareExtractedAsset: async () => {
    if (!h.prepared) throw new Error("sharp refused");
    return { png: Buffer.from("png"), width: 10, height: 10, bytes: 3, sourceFormat: "png" };
  },
}));

import { persistImportedDesign } from "./persist.js";
import { buildImportArt } from "./art.js";

const storage = {
  upload: h.upload,
  delete: h.remove,
  getBuffer: async () => Buffer.alloc(0),
  listFolder: async () => [],
  ownsUrl: () => true,
} satisfies StorageAdapter;

function plan(overrides: Partial<ConversionPlan> = {}): ConversionPlan {
  return {
    frame: { id: "1:1", name: "Landing page", width: 100, height: 100, nodeCount: 1, textChars: 0 },
    document: {
      schemaVersion: 1,
      width: 100,
      height: 100,
      background: { color: "#FFFFFF" },
      nodes: [
        {
          id: "image_1",
          name: "Photo",
          type: "image",
          parentId: null,
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          rotation: 0,
          opacity: 1,
          visible: true,
          permission: "protected",
          fit: "cover",
          assetId: "",
          imageHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        },
      ],
      source: { kind: "fig", ref: "Landing page", importedAt: "2026-01-01T00:00:00.000Z" },
    },
    assets: [
      {
        hash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        format: "image/png",
        width: 10,
        height: 10,
        bytes: 3,
        tempPath: "C:/private/temp.png",
        nodeIds: ["image_1"],
      },
    ],
    warnings: [],
    warningSummary: { countByCode: {}, omittedWarnings: 0 },
    unsupported: [],
    counts: { sourceNodes: 1, convertedNodes: 1, unsupportedNodes: 0, textNodes: 0, imageNodes: 1, groupNodes: 0, maskNodes: 0, clippedContainers: 0, warningCount: 0 },
    timings: { loadPageMs: 1, buildIrMs: 1, convertMs: 1 },
    sha256: "sha",
    ...overrides,
  };
}

beforeEach(() => {
  h.rows = [];
  h.designs = [];
  h.deleted = [];
  h.failCreate = false;
  h.failDesign = false;
  h.prepared = true;
  h.upload.mockClear();
  h.remove.mockClear();
});

describe("persistImportedDesign", () => {
  it("stores private assets, finalizes their ids and creates a draft template design", async () => {
    const result = await persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: [plan()], storage });

    expect(result.designId).toBe("design-1");
    expect(result.assets).toEqual({ saved: 1, failed: 0 });
    expect(result.documentNodeCount).toBe(1);
    expect(h.rows[0]).toMatchObject({ workspaceId: "ws-1", createdByUserId: "user-1", storageRef: "/uploads/private/asset.png" });
    expect(h.designs[0].data).toMatchObject({ workspaceId: "ws-1", kind: "template", name: "Landing page", createdByUserId: "user-1" });
    const document = h.designs[0].data.document as { nodes: Array<Record<string, unknown>> };
    expect(document.nodes[0]).toMatchObject({ assetId: "asset-1" });
    expect(document.nodes[0]).not.toHaveProperty("imageHash");
  });

  it("drops an image that cannot be prepared, warns, and still imports the design", async () => {
    h.prepared = false;
    const result = await persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: [plan()], storage });

    expect(result.assets).toEqual({ saved: 0, failed: 1 });
    expect(result.warnings.map((warning) => warning.code)).toEqual(expect.arrayContaining(["image-store-failed", "image-missing-asset"]));
    expect(result.documentNodeCount).toBe(0);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.designs).toHaveLength(1);
  });

  it("removes the uploaded file when the asset row cannot be written", async () => {
    h.failCreate = true;
    const result = await persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: [plan()], storage });

    expect(h.upload).toHaveBeenCalledOnce();
    expect(h.remove).toHaveBeenCalledWith("/uploads/private/asset.png");
    expect(result.assets).toEqual({ saved: 0, failed: 1 });
    expect(h.designs).toHaveLength(1);
  });

  it("rolls back rows and files when the converted document is invalid", async () => {
    const bad = plan();
    bad.document.width = 0;
    await expect(persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: [bad], storage })).rejects.toMatchObject({
      code: "FIG_CONVERT_FAILED",
      status: 422,
    });
    expect(h.deleted).toEqual([["asset-1"]]);
    expect(h.remove).toHaveBeenCalledWith("/uploads/private/asset.png");
    expect(h.designs).toHaveLength(0);
  });

  it("rolls back rows and files when the design insert fails", async () => {
    h.failDesign = true;
    await expect(persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: [plan()], storage })).rejects.toThrow("design insert failed");
    expect(h.deleted).toEqual([["asset-1"]]);
    expect(h.remove).toHaveBeenCalledWith("/uploads/private/asset.png");
  });

  it("totals warnings by their counts, including omitted ones and image failures", async () => {
    h.prepared = false;
    const counted = plan({
      warnings: [
        { code: "mask", message: "m", count: 2 },
        { code: "blend-mode", message: "b" },
      ],
      warningSummary: { countByCode: { mask: 2, "blend-mode": 1, "unsupported-fill-fallback": 5 }, omittedWarnings: 5 },
    });
    const result = await persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: [counted], storage });

    expect(result.warningSummary.countByCode).toEqual({
      mask: 2,
      "blend-mode": 1,
      "unsupported-fill-fallback": 5,
      "image-store-failed": 1,
      "image-missing-asset": 1,
    });
    expect(result.warningSummary.omittedWarnings).toBe(5);
    expect(result.counts.warningCount).toBe(10);
    expect(result.warnings).toHaveLength(4);
  });

  it("counts rows dropped from the returned slice as omitted", async () => {
    h.prepared = false;
    const rows = Array.from({ length: 200 }, () => ({ code: "x", message: "x" }));
    const full = plan({ warnings: rows, warningSummary: { countByCode: { x: 200 }, omittedWarnings: 0 } });
    const result = await persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: [full], storage });

    expect(result.warnings).toHaveLength(200);
    expect(result.warningSummary.omittedWarnings).toBe(2);
    expect(result.counts.warningCount).toBe(202);
  });

  describe("several plans: one carousel deck", () => {
    const named = (n: number, overrides: Partial<ConversionPlan> = {}) => {
      const p = plan(overrides);
      p.frame = { ...p.frame, id: `${n}:1`, name: `Slide frame ${n}` };
      p.document = { ...p.document, source: { kind: "fig", ref: `Slide frame ${n}`, importedAt: "2026-01-01T00:00:00.000Z" } };
      return p;
    };
    const many = (n: number) => Array.from({ length: n }, (_, i) => named(i + 1));

    it("one plan stays a v1 document, with no slide ids", async () => {
      const result = await persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: [named(1)], storage });
      expect(result.slideIds).toEqual([]);
      expect(h.designs[0].data.document).toMatchObject({ schemaVersion: 1 });
    });

    for (const count of [2, 20]) {
      it(`${count} plans make a schema-valid deck with slide-1..slide-${count}, in order, each keeping its frame name`, async () => {
        const result = await persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: many(count), storage });
        const deck = h.designs[0].data.document as { schemaVersion: number; format: string; slides: Array<{ source: { ref: string } }>; slideIds: string[] };
        expect(deck).toMatchObject({ schemaVersion: 2, format: "carousel" });
        expect(deck.slideIds).toEqual(Array.from({ length: count }, (_, i) => `slide-${i + 1}`));
        expect(result.slideIds).toEqual(deck.slideIds);
        expect(deck.slides.map((s) => s.source.ref)).toEqual(Array.from({ length: count }, (_, i) => `Slide frame ${i + 1}`));
        expect(h.designs[0].data.name).toBe("Slide frame 1");
        expect(result.documentNodeCount).toBe(count);
        expect(result.counts).toMatchObject({ sourceNodes: count, convertedNodes: count, imageNodes: count });
      });
    }

    it("stores an image used on several slides once, and points every slide at the same asset", async () => {
      const result = await persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: many(3), storage });
      expect(h.upload).toHaveBeenCalledOnce();
      expect(h.rows).toHaveLength(1);
      expect(result.assets).toEqual({ saved: 1, failed: 0 });
      const deck = h.designs[0].data.document as { slides: Array<{ nodes: Array<{ assetId: string }> }> };
      expect(deck.slides.map((s) => s.nodes[0].assetId)).toEqual(["asset-1", "asset-1", "asset-1"]);
    });

    it("prefixes each slide's warnings with its number and totals them across slides", async () => {
      const a = named(1, { warnings: [{ code: "mask", message: "m" }], warningSummary: { countByCode: { mask: 1 }, omittedWarnings: 0 } });
      const b = named(2, { warnings: [{ code: "mask", message: "m2" }], warningSummary: { countByCode: { mask: 1 }, omittedWarnings: 0 } });
      const result = await persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: [a, b], storage });
      expect(result.warnings.map((w) => w.message)).toEqual(["Slide 1: m", "Slide 2: m2"]);
      expect(result.warningSummary.countByCode).toEqual({ mask: 2 });
      expect(result.counts.warningCount).toBe(2);
    });

    it("rolls back every asset and creates no design when the deck is invalid (slides of different sizes)", async () => {
      const odd = named(2);
      odd.document = { ...odd.document, width: 200 };
      await expect(persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: [named(1), odd], storage })).rejects.toMatchObject({ code: "FIG_CONVERT_FAILED", status: 422 });
      expect(h.deleted).toEqual([["asset-1"]]);
      expect(h.remove).toHaveBeenCalledWith("/uploads/private/asset.png");
      expect(h.designs).toHaveLength(0);
    });

    it("rolls back everything when the design insert fails", async () => {
      h.failDesign = true;
      await expect(persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: many(3), storage })).rejects.toThrow("design insert failed");
      expect(h.deleted).toEqual([["asset-1"]]);
      expect(h.remove).toHaveBeenCalledWith("/uploads/private/asset.png");
    });

    it("refuses a deck over 900 000 bytes as DECK_TOO_LARGE, and rolls back", async () => {
      const heavy = (n: number) => {
        const p = named(n);
        p.document = {
          ...p.document,
          nodes: Array.from({ length: 16 }, (_, i) => ({
            id: `text_${i}`, name: `Text ${i}`, type: "text" as const, parentId: null, x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, visible: true,
            permission: "protected" as const, text: "x".repeat(5000), fontFamily: "Inter", fontSize: 24, fontStyle: "400" as const, align: "left" as const, lineHeight: 1.2, letterSpacing: 0,
          })),
        };
        return p;
      };
      await expect(persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: Array.from({ length: 12 }, (_, i) => heavy(i + 1)), storage })).rejects.toMatchObject({
        code: "DECK_TOO_LARGE",
        status: 422,
      });
      expect(h.designs).toHaveLength(0);
      expect(h.deleted).toEqual([["asset-1"]]);
    });
  });

  describe("buildImportArt parity: the preview's art is what convert stores", () => {
    const HASH = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const frame = (n: number) => {
      const p = plan();
      p.frame = { ...p.frame, id: `${n}:1`, name: `Slide frame ${n}` };
      p.document = { ...p.document, source: { kind: "fig", ref: `Slide frame ${n}`, importedAt: `2026-01-0${n}T00:00:00.000Z` } };
      return p;
    };
    // importedAt is the one field that differs between two builds of the same plans.
    const withoutImportedAt = (art: unknown) => JSON.parse(JSON.stringify(art, (key, value) => (key === "importedAt" ? undefined : value)));
    const swapIds = (art: unknown) => JSON.parse(JSON.stringify(art).replaceAll(`"${HASH}"`, '"asset-1"'));

    for (const count of [1, 3]) {
      it(`${count === 1 ? "a single frame (v1 document)" : "a deck of 3 slides (v2)"} deep-equals the stored document once hashes become real asset ids`, async () => {
        const plans = Array.from({ length: count }, (_, i) => frame(i + 1));
        const preview = buildImportArt(plans, new Map([[HASH, HASH]]));
        await persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans, storage });
        expect(JSON.stringify(preview.art)).toContain(HASH);
        expect(preview.art).toMatchObject(count === 1 ? { schemaVersion: 1 } : { schemaVersion: 2, slideIds: ["slide-1", "slide-2", "slide-3"] });
        expect(withoutImportedAt(swapIds(preview.art))).toEqual(withoutImportedAt(h.designs[0].data.document));
        expect(preview.slideIds).toEqual(count === 1 ? [] : ["slide-1", "slide-2", "slide-3"]);
      });
    }

    it("still enforces the 900 000 byte deck cap and the schema", () => {
      const heavy = (n: number) => {
        const p = frame(n);
        p.document = {
          ...p.document,
          nodes: Array.from({ length: 16 }, (_, i) => ({
            id: `text_${i}`, name: `Text ${i}`, type: "text" as const, parentId: null, x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, visible: true,
            permission: "protected" as const, text: "x".repeat(5000), fontFamily: "Inter", fontSize: 24, fontStyle: "400" as const, align: "left" as const, lineHeight: 1.2, letterSpacing: 0,
          })),
        };
        return p;
      };
      expect(() => buildImportArt(Array.from({ length: 12 }, (_, i) => heavy(i + 1)), new Map())).toThrowError(expect.objectContaining({ code: "DECK_TOO_LARGE" }));
      const odd = frame(2);
      odd.document = { ...odd.document, width: 200 };
      expect(() => buildImportArt([frame(1), odd], new Map())).toThrowError(expect.objectContaining({ code: "FIG_CONVERT_FAILED" }));
    });
  });

  it("falls back to the default name for an unusable frame name", async () => {
    const blank = plan();
    blank.frame.name = "   ";
    const result = await persistImportedDesign({ workspaceId: "ws-1", userId: "user-1", plans: [blank], storage });
    expect(result.designId).toBe("design-1");
    expect(h.designs[0].data.name).toBe("Untitled design");
  });
});
