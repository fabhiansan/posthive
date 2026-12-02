import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canvasDocument } from "../canvas.js";
import { finalizeImportDocument } from "./convert.js";
import { __resetFigNativeForTests, convertImportFrame, listImportFrames, openFigImport, releaseFigImport } from "./session.js";

const fixtures = process.env.FIG_F3_FIXTURES_DIR;
const maybe = fixtures ? describe : describe.skip;

const scope = { userId: "user_1", workspaceId: "ws_1" };
let root = "";
let staged = "";
let importId: string | null = null;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "fig-native-real-"));
  process.env.FIG_IMPORT_STAGING_DIR = root;
  staged = path.join(root, `${Date.now()}-${crypto.randomUUID()}.fig`);
  await fs.copyFile(path.join(fixtures!, "demo.fig"), staged);
});

afterEach(async () => {
  if (importId) await releaseFigImport(importId, scope).catch(() => undefined);
  importId = null;
  await __resetFigNativeForTests();
  delete process.env.FIG_IMPORT_STAGING_DIR;
  await fs.rm(root, { recursive: true, force: true });
});

maybe("real .fig parser", () => {
  it(
    "opens, lists frames, converts a frame and passes the Canvas schema",
    async () => {
      const opened = await openFigImport({ ...scope, stagedPath: staged, fileName: "demo.fig", sha256: "", sizeBytes: 0 });
      importId = opened.importId;
      expect(opened.pages.length).toBeGreaterThan(0);

      let frames: Awaited<ReturnType<typeof listImportFrames>>["frames"] = [];
      let pageId = "";
      for (const page of opened.pages) {
        const listed = await listImportFrames(opened.importId, scope, page.id);
        if (listed.frames.length > 0) {
          frames = listed.frames;
          pageId = page.id;
          break;
        }
      }
      expect(pageId).not.toBe("");
      expect(frames.length).toBeGreaterThan(0);
      const chosen = frames.find((frame) => !frame.overCap && frame.nodeCount > 1);
      expect(chosen).toBeTruthy();

      const plan = await convertImportFrame(opened.importId, scope, chosen!.id);
      expect(plan.counts.sourceNodes).toBe(chosen!.nodeCount);
      expect(plan.document.nodes.length).toBeGreaterThan(0);
      expect(plan.document.width).toBeGreaterThan(0);
      expect(plan.document.height).toBeGreaterThan(0);

      const assetIds = new Map(plan.assets.map((asset, index) => [asset.hash, `asset_${index}`]));
      const finalized = finalizeImportDocument(plan, assetIds);
      const parsed = canvasDocument.safeParse(finalized.document);
      expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues.slice(0, 5))).toBe(true);
      expect(finalized.document.nodes.every((node) => node.permission === "protected")).toBe(true);

      const again = await convertImportFrame(opened.importId, scope, chosen!.id);
      expect(again.document.nodes.map((node) => node.id)).toEqual(plan.document.nodes.map((node) => node.id));

      await releaseFigImport(opened.importId, scope);
      importId = null;
      await expect(fs.stat(staged)).rejects.toBeTruthy();
    },
    120_000,
  );
});
