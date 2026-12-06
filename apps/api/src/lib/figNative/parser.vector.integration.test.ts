import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { groupBounds, moveSubtree, subtreeHasRotation, subtreeIds, transformSubtree } from "../../../../canvas/src/groups";
import { round2, type CanvasDocument as EngineDocument, type CanvasNode as EngineNode, type ClipShape as EngineClip } from "../../../../canvas/src/document";
import { canvasDocument, type CanvasDocumentJson } from "../canvas.js";
import { renderCanvasPreviews } from "../canvasPreview.js";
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

  // ── F4.4: the ENGINE's group transforms on the real converted document (a test is the one place the API may
  // reach into apps/canvas: the parser emits groups, groups.ts moves them). Everything below works on the
  // strict-schema-parsed document, so the transform is proven against exactly what would be stored.
  const OUTER = "31_51"; // "Logo-BW": contains the nested chain 0_4 > 0_5 > 0_8, a path clip and 45°-turned paths

  /** The gesture's point map, computed here independently of groups.ts: p' = pivot + t + R(30°)·S(1.25)·(p − pivot). */
  let pivot = { x: 0, y: 0 };
  const R = Math.PI / 6;
  const at = (x: number, y: number) => {
    const dx = 1.25 * (x - pivot.x);
    const dy = 1.25 * (y - pivot.y);
    return { x: round2(pivot.x + 37 + Math.cos(R) * dx - Math.sin(R) * dy), y: round2(pivot.y - 21 + Math.sin(R) * dx + Math.cos(R) * dy) };
  };
  const expectedClip = (c: EngineClip): EngineClip => {
    const centre = at(c.x + c.width / 2, c.y + c.height / 2);
    const width = round2(c.width * 1.25);
    const height = round2(c.height * 1.25);
    return {
      ...c,
      x: round2(centre.x - width / 2),
      y: round2(centre.y - height / 2),
      width,
      height,
      rotation: round2((c.rotation ?? 0) + 30),
      ...(c.radius !== undefined && { radius: round2(c.radius * 1.25) }),
    };
  };
  /** What ONE application of the gesture must produce, node for node (equal to it twice over would prove a double application). */
  const expectedNode = (b: EngineNode): EngineNode => {
    const next = { ...b, ...at(b.x, b.y), rotation: round2(b.rotation + 30), width: round2(b.width * 1.25), height: round2(b.height * 1.25) } as EngineNode;
    if (next.type === "text") next.fontSize = round2(next.fontSize * 1.25);
    if (next.strokeWidth !== undefined) next.strokeWidth = round2(next.strokeWidth * Math.sqrt(1.25 * 1.25));
    if (next.strokes) next.strokes = next.strokes.map((s) => ({ ...s, width: round2(s.width * 1.25) }));
    if (next.cornerRadius !== undefined) next.cornerRadius = round2(next.cornerRadius * 1.25);
    if (next.type === "group" && next.clip) next.clip = expectedClip(next.clip);
    return next;
  };
  /** Deep equality with numbers allowed one hundredth apart: a move's clip centre passes through round2 twice. */
  const closeEnough = (a: unknown, b: unknown): boolean => {
    if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 0.0100001;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => closeEnough(v, b[i]));
    if (a && b && typeof a === "object" && typeof b === "object") {
      const ka = Object.keys(a), kb = Object.keys(b);
      return ka.length === kb.length && ka.every((k) => closeEnough(a[k as never], b[k as never]));
    }
    return a === b;
  };

  it(
    "survives an F4.4 group transform: one affine over the Logo-BW subtree, reversible by the inverse move, and refuses a shear",
    async () => {
      root = await fs.mkdtemp(path.join(os.tmpdir(), "fig-native-groups-"));
      process.env.FIG_IMPORT_STAGING_DIR = root;
      const copy = path.join(root, `${Date.now()}-${crypto.randomUUID()}.fig`);
      await fs.copyFile(sample, copy);
      const opened = await openFigImport({ ...scope, stagedPath: copy, fileName: "designer-sample-01.fig", sha256: "", sizeBytes: 0 });
      importId = opened.importId;
      await listImportFrames(opened.importId, scope, "0:1");
      const plan = await convertImportFrame(opened.importId, scope, "31:34");
      const finalized = finalizeImportDocument(plan, new Map());

      // The converted document is what would be stored: validate it with the API's strict schema BEFORE transforming.
      const pre = canvasDocument.safeParse(finalized.document);
      expect(pre.success, pre.success ? "" : JSON.stringify(pre.error.issues.slice(0, 5))).toBe(true);
      const before = pre.data as unknown as EngineDocument;
      const beforeById = new Map(before.nodes.map((n) => [n.id, n]));

      // The fixture really has nested groups: a group whose parent is another group.
      const groups = before.nodes.filter((n) => n.type === "group");
      const groupIds = new Set(groups.map((g) => g.id));
      const nested = groups.filter((g) => g.parentId !== null && groupIds.has(g.parentId));
      expect(nested.length).toBeGreaterThan(0);
      expect(beforeById.get("0_5")!.parentId).toBe("0_4");
      const depthOf = (id: string): number => {
        let d = 0;
        let parent = beforeById.get(id)!.parentId;
        while (parent && groupIds.has(parent)) {
          d++;
          parent = beforeById.get(parent)!.parentId;
        }
        return d;
      };
      // Deepest chain in the fixture: 31_51 "Logo-BW" > 0_4 > 0_5 "Clip path group" > 0_8 — three nested levels.
      expect(depthOf("0_8")).toBe(3);
      expect(Math.max(...groups.map((g) => depthOf(g.id)))).toBe(3);

      // The gesture: rotate + UNIFORM scale (turned content may only scale uniformly) about the group-bounds centre.
      const box = groupBounds(before, OUTER);
      expect(box).not.toBeNull();
      pivot = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
      const tree = subtreeIds(before, OUTER);
      const treeSet = new Set(tree);
      expect(treeSet.has("0_8")).toBe(true); // the nested group is inside the outer group's subtree
      expect(subtreeHasRotation(before, OUTER)).toBe(true); // teeth for the shear refusal below

      const moved = transformSubtree(before, OUTER, { pivot, translateX: 37, translateY: -21, rotate: 30, scaleX: 1.25, scaleY: 1.25 });
      if ("error" in moved) throw new Error(`transformSubtree refused the gesture: ${moved.error}`);
      const after = moved;
      const afterById = new Map(after.nodes.map((n) => [n.id, n]));

      // Every descendant present exactly once, in the same order; identity fields untouched; nothing outside moved.
      expect(after.nodes.map((n) => n.id)).toEqual(before.nodes.map((n) => n.id));
      expect(new Set(after.nodes.map((n) => n.id)).size).toBe(after.nodes.length);
      for (const id of tree) expect(after.nodes.filter((n) => n.id === id), id).toHaveLength(1);
      for (const n of after.nodes) {
        const b = beforeById.get(n.id)!;
        expect(n.parentId, `${n.id}.parentId`).toBe(b.parentId);
        expect(n.visible, `${n.id}.visible`).toBe(b.visible);
        expect(n.opacity, `${n.id}.opacity`).toBe(b.opacity);
        expect(n.permission, `${n.id}.permission`).toBe(b.permission);
        expect(n.name, `${n.id}.name`).toBe(b.name);
        if (!treeSet.has(n.id)) expect(n, `${n.id} (outside the subtree)`) // the transform only touches its own subtree
          .toEqual(b);
      }

      // Geometry: each descendant equals ONE application of the affine, exactly (a double application would differ).
      for (const id of tree) expect(afterById.get(id), id).toEqual(expectedNode(beforeById.get(id)!));
      // The check has teeth: a second application would NOT match.
      expect(afterById.get("0_13")).not.toEqual(expectedNode(expectedNode(beforeById.get("0_13")!)));
      // Spot-check exact numbers on a 45°-turned path child (0_9) — rotation adds, position follows the affine.
      expect(afterById.get("0_9")).toMatchObject({ rotation: 75, x: 101.15, y: -45.04, width: 68.59, height: 14.61 });
      // A group clip inside the subtree moved, rotated and scaled with its group; its path data is box-relative and stays.
      const clipBefore = (beforeById.get("0_5") as EngineNode & { type: "group" }).clip!;
      const clipAfter = (afterById.get("0_5") as EngineNode & { type: "group" }).clip!;
      expect(clipAfter).toEqual(expectedClip(clipBefore));
      expect(clipAfter).toMatchObject({ x: 65.94, y: -36.27, width: 57.14, height: 57.18, rotation: 30 });
      expect(clipAfter.path).toBe(clipBefore.path);
      // The artboard clip is not part of any group: untouched.
      expect(after.clip).toEqual(before.clip);

      // Limits still hold: the transformed document parses with the same strict schema.
      const post = canvasDocument.safeParse(after);
      expect(post.success, post.success ? "" : JSON.stringify(post.error.issues.slice(0, 5))).toBe(true);

      // Second op: the inverse move. Every subtree node shifts by exactly (−37, +21) — once, nothing else changes.
      const back = moveSubtree(after, OUTER, -37, 21);
      if ("error" in back) throw new Error(`moveSubtree refused the inverse move: ${back.error}`);
      for (const n of back.nodes) {
        const a = afterById.get(n.id)!;
        if (!treeSet.has(n.id)) {
          expect(n).toEqual(a);
          continue;
        }
        expect(n.x, `${n.id}.x`).toBe(round2(a.x - 37));
        expect(n.y, `${n.id}.y`).toBe(round2(a.y + 21));
        const { x: _ax, y: _ay, clip: aClip, ...aRest } = a as EngineNode & { clip?: EngineClip };
        const { x: _nx, y: _ny, clip: nClip, ...nRest } = n as EngineNode & { clip?: EngineClip };
        expect(nRest, `${n.id} (everything but position)`).toEqual(aRest);
        if (aClip) {
          const { x: _ax2, y: _ay2, ...aClipRest } = aClip;
          const { x: _nx2, y: _ny2, ...nClipRest } = nClip!;
          expect(nClipRest, `${n.id}.clip (everything but position)`).toEqual(aClipRest);
        }
      }
      // A pure move round-trips to the same document within round2 (the one clip centre drifts at most a hundredth).
      const away = moveSubtree(before, OUTER, 37, -21);
      if ("error" in away) throw new Error(`moveSubtree refused the move: ${away.error}`);
      const home = moveSubtree(away, OUTER, -37, 21);
      if ("error" in home) throw new Error(`moveSubtree refused the return move: ${home.error}`);
      expect(closeEnough(home, before)).toBe(true);

      // Non-uniform scale over turned content is a shear and is refused whole: the document comes back unchanged.
      expect(transformSubtree(before, OUTER, { pivot, scaleX: 1.25, scaleY: 1 })).toEqual({ error: "GROUP_SHEAR" });

      // Render smoke: the SVG/PNG preview builds before and after, with the same number of drawable layers.
      const drawable = (d: EngineDocument) => d.nodes.filter((n) => n.type !== "group").length;
      const [pngBefore] = await renderCanvasPreviews([before as unknown as CanvasDocumentJson], new Map());
      const [pngAfter] = await renderCanvasPreviews([after as unknown as CanvasDocumentJson], new Map());
      expect(pngBefore.length).toBeGreaterThan(0);
      expect(pngAfter.length).toBeGreaterThan(0);
      expect(drawable(after)).toBe(drawable(before));

      // F4.1–F4.3 survive untouched: same path count, and the gradient path (outside the subtree) is identical.
      const paths = (d: EngineDocument) => d.nodes.filter((n) => n.type === "path");
      expect(paths(after)).toHaveLength(paths(before).length);
      expect(afterById.get("31_38")).toEqual(beforeById.get("31_38"));
      expect(afterById.get("31_38")).toMatchObject({
        type: "path",
        fills: [{ type: "linear-gradient", start: { x: 0.737548, y: 0 }, end: { x: 0.324517, y: 0 } }],
      });
    },
    120_000,
  );
});