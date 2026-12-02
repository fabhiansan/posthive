import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canvasDocument } from "../canvas.js";
import { finalizeImportDocument } from "./convert.js";
import { __resetFigNativeForTests, convertImportFrame, listImportFrames, openFigImport, releaseFigImport } from "./session.js";

const scope = { userId: "user_1", workspaceId: "ws_1" };
let root = "";
let importId: string | null = null;

afterEach(async () => {
  if (importId) await releaseFigImport(importId, scope).catch(() => undefined);
  importId = null;
  await __resetFigNativeForTests();
  delete process.env.FIG_IMPORT_STAGING_DIR;
  if (root) await fs.rm(root, { recursive: true, force: true });
});

const sample = path.resolve(import.meta.dirname, "../../../../../docs/canvas/figma-import/references/designer-sample-01.fig");
const withSample = existsSync(sample) ? describe : describe.skip;

withSample("designer-sample-01.fig vectors", () => {
  it(
    "imports frame 31:34 'Grid 12 Column' as native paths and keeps the masked vector out",
    async () => {
      root = await fs.mkdtemp(path.join(os.tmpdir(), "fig-native-vector-"));
      process.env.FIG_IMPORT_STAGING_DIR = root;
      const copy = path.join(root, `${Date.now()}-${crypto.randomUUID()}.fig`);
      await fs.copyFile(sample, copy);
      const opened = await openFigImport({ ...scope, stagedPath: copy, fileName: "designer-sample-01.fig", sha256: "", sizeBytes: 0 });
      importId = opened.importId;
      expect(opened.pages.some((page) => page.id === "0:1")).toBe(true);
      const listed = await listImportFrames(opened.importId, scope, "0:1");
      expect(listed.frames.find((f) => f.id === "31:34")?.name).toBe("Grid 12 Column");

      const plan = await convertImportFrame(opened.importId, scope, "31:34");
      const paths = plan.document.nodes.filter((n) => n.type === "path");
      expect(paths).toHaveLength(21);
      expect(paths.every((n) => typeof n.path === "string" && n.path.length > 0 && n.path.length <= 20_000 && n.path.startsWith("M"))).toBe(true);
      expect(paths.every((n) => n.permission === "protected")).toBe(true);
      const ids = new Set(plan.document.nodes.map((n) => n.id));
      expect(ids.has("31_38")).toBe(true);
      expect(ids.has("31_44")).toBe(true);
      const gradientPath = plan.document.nodes.find((n) => n.id === "31_38");
      expect(gradientPath).toMatchObject({ type: "path", fill: "#00A1DC" });
      expect(ids.has("0_7")).toBe(false);
      expect(plan.unsupported.some((u) => u.nodeType === "VECTOR")).toBe(false);
      expect(plan.unsupported.some((u) => u.nodeId === "0:6" || u.nodeId === "0:7")).toBe(true);

      const summary = listed.frames.find((f) => f.id === "31:34")!;
      expect(summary.unsupportedEstimate).toBe(4);
      expect(plan.counts.unsupportedNodes).toBe(summary.unsupportedEstimate);
      // The fixture's vertices carry only handleMirroring and default cap/join, so no vector warning may appear.
      expect(plan.warningSummary.countByCode).toEqual({
        "blend-mode": 4,
        mask: 4,
        "unsupported-fill-fallback": 6,
        "component-link": 1,
        "frame-clipping-not-supported": 1,
      });
      expect(plan.warnings.some((w) => w.code === "vector-vertex-props" || w.code === "stroke-dash")).toBe(false);
      const finalized = finalizeImportDocument(plan, new Map());
      const parsed = canvasDocument.safeParse(finalized.document);
      expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues.slice(0, 5))).toBe(true);
    },
    120_000,
  );
});