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
    "imports frame 31:34 'Grid 12 Column' as native paths with its masks and clipping as clip metadata",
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
      expect(gradientPath).toMatchObject({
        type: "path",
        fills: [
          {
            type: "linear-gradient",
            stops: [
              { position: 0, color: "#00FFFB", opacity: 0 },
              { position: 0.5, color: "#00A1DC", opacity: 1 },
            ],
            start: { x: 0.737548, y: 0 },
            end: { x: 0.324517, y: 0 },
          },
        ],
      });
      expect(gradientPath && "fill" in gradientPath ? gradientPath.fill : undefined).toBeUndefined();
      expect(paths.filter((n) => n.fills?.some((p) => p.type === "linear-gradient"))).toHaveLength(5);
      // The masks became clips: neither the mask nodes nor the consumed shape are layers, nothing is unsupported.
      for (const gone of ["31_37", "31_43", "0_6", "0_7"]) expect(ids.has(gone), gone).toBe(false);
      expect(plan.unsupported).toEqual([]);
      for (const id of ["31_36", "31_42", "0_5"]) expect(plan.document.nodes.find((n) => n.id === id)?.clip, id).toBeDefined();
      expect(plan.document.clip).toEqual({ x: 0, y: 0, width: 1140, height: 1140 });
      expect(plan.document.nodes.filter((n) => n.type === "image")).toHaveLength(1);

      const summary = listed.frames.find((f) => f.id === "31:34")!;
      expect(summary.unsupportedEstimate).toBe(0);
      expect(plan.counts).toMatchObject({ sourceNodes: 45, convertedNodes: 40, unsupportedNodes: 0, maskNodes: 4, clippedContainers: 4, gradientPaints: 6, warningCount: 2 });
      // The fixture's vertices carry only handleMirroring and default cap/join, so no vector warning may appear.
      expect(plan.warningSummary.countByCode).toEqual({
        "blend-mode-approximated": 1,
        "component-link": 1,
      });
      expect(plan.warnings.some((w) => w.code === "vector-vertex-props" || w.code === "stroke-dash")).toBe(false);
      const finalized = finalizeImportDocument(plan, new Map());
      const parsed = canvasDocument.safeParse(finalized.document);
      expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues.slice(0, 5))).toBe(true);
    },
    120_000,
  );
});