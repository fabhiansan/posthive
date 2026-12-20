"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CanvasDocument, CanvasNode, CanvasStageHandle, ExportOptions, History, MoveTo, NodePatch } from "posthive-canvas";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useToast } from "@/components/Toast";
import { InlineAlert } from "@/components/InlineAlert";
import { FigWorkflowGuard } from "@/components/templates/upload/FigWorkflowGuard";
import type { Saved } from "@/lib/autosave";
import { useCapabilities } from "@/lib/capabilities";
import { STORAGE_UNSUPPORTED_MESSAGE, addSlideCopy, canvasProblem, deleteSlideAt, designDeck, documentFonts, editorFonts, ensureFonts, getDesign, isCanvasDeck, loadAsset, moveSlideBy, saveDesign, storedArt, uploadCanvasAsset, type CanvasDeck } from "@/lib/canvas";
import { figRestore } from "@/lib/figRestore";
import type { CanvasEngine, LoadedDesign } from "./useCanvasBootstrap";
import { aiTargetCheck, buildAiCapture } from "@/lib/aiGenerate";
import type { AiEditorBridge } from "./AiGeneratePanel";
import { CanvasShell } from "./CanvasShell";
import { ExportMenu } from "./ExportMenu";
import { Inspector } from "./Inspector";
import { LayersPanel } from "./LayersPanel";
import { PublishAction } from "./PublishAction";
import { SlideRasterizer, type RasterHandle } from "./SlideRasterizer";
import { DraftSaveStatus } from "./DraftSaveStatus";
import { SaveDraftAction } from "./SaveDraftAction";
import { needsBanner, SaveBanner } from "./SaveStatus";
import { FigImportReport } from "./FigImportReport";
import { SlideNavigator } from "./SlideNavigator";
import { Toolbar } from "./Toolbar";
import { useAutosave } from "./useAutosave";
import { useFigReviewHeartbeat } from "./useFigReviewHeartbeat";

const TITLE = "Untitled design";
const ZOOM_STEP = 1.25;

/** Keys that must keep working inside a text field, a menu or a dialog instead of editing the design. */
export const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || !!t.closest('[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"],[role="tablist"]'));

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A file name from a design name: letters and digits, words joined by dashes. */
export const slugOf = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "design";

/**
 * The Canvas editor. With a saved `design` (a designer's, opened at /canvas/<id>) it autosaves; without one it is a local, unsaved
 * design. Nothing in the app opens it that way any more (Marketing has its own editor, InstanceEditor, and the page always passes a
 * design); the no-design branches are kept for now and can be removed. It owns the document and its undo history,
 * the selection, the decoded images, and the keyboard. The Konva engine comes in as a prop because it loads in the
 * browser only; everything runtime is taken from it, never imported. Mount it once per design (key it by id).
 */
export function CanvasEditor({ engine, design, backHref }: { engine: CanvasEngine; design?: LoadedDesign; backHref?: string }) {
  const { CanvasStage, createDocument, createShape, createText, createImage, addNode, updateNode, removeNode, moveNode, nodeById, canAdd, cleanName, cleanText, textRoom, editableLayers, groupBounds, moveSubtree, reorderSubtree, LIMITS } = engine;
  const { createHistory, commit, seal, undo, redo, canUndo, canRedo, ExportError } = engine;
  const toast = useToast();
  // The paint capability of this tab's first /health answer: it never flips mid-session, so the editor keeps
  // whatever it started with until the person reloads (the API gate is the authority either way).
  const paintEditable = useCapabilities().paintWrite !== false;

  // A carousel by its document (a .fig import has no template yet) or by its template (a legacy v1 carousel).
  const carousel = design ? isCanvasDeck(design.document) || design.template?.format === "carousel" : false;
  // A v1 design is one slide; a legacy carousel repeats that document for its template's slide count until it is edited.
  const [history, setHistory] = useState<History<CanvasDeck>>(() => createHistory(designDeck(design?.document ?? createDocument(), carousel ? (design?.template?.slides ?? 2) : 1)));
  const initialDeck = useRef(history.present).current;
  const [at, setAt] = useState(0);
  const [name, setName] = useState(design?.name ?? TITLE);
  const [selection, setSelection] = useState<string | null>(null);
  const [images, setImages] = useState<ReadonlyMap<string, HTMLImageElement>>(() => design?.images ?? new Map());
  const [zoom, setZoom] = useState(1);
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [textSignal, setTextSignal] = useState(0);
  const [leaving, setLeaving] = useState<((leave: boolean) => void) | null>(null);
  const stage = useRef<CanvasStageHandle>(null);
  const fonts = useMemo(() => editorFonts(), []);

  const deck = history.present;
  const raster = useRef<RasterHandle>(null);
  // Publish's previews: drawn from this editor's own scene, one PNG per slide in order.
  const exportPreviews = useCallback(async () => {
    if (!raster.current) throw new Error("The design preview could not be drawn.");
    const docs = deck.slides;
    const blobs = await raster.current.draw(docs.map((_, i) => i), "png");
    return docs.map((_, i) => {
      const b = blobs.get(i);
      if (!b) throw new Error("The design preview could not be drawn.");
      return b;
    });
  }, [deck]);
  const active = Math.min(at, deck.slides.length - 1);
  const doc = deck.slides[active];
  // Undo can remove the selected layer; then nothing is selected.
  const selected: CanvasNode | undefined = nodeById(doc, selection);
  const selectedId = selected?.id ?? null;

  // ── Saving (a saved design only) ──────────────────────────────────────────
  // Reached from the wizard's Review step: Back to review wins over Stay in Studio's template Back.
  const reviewBack = !!backHref?.startsWith("/templates/upload?design=") && backHref.includes("step=review");
  // Studio opened from Figma Review keeps the import alive: only a tab unload is guarded here (Back to Review is internal).
  const figImportId = reviewBack && design ? figRestore.read(design.id)?.importId ?? null : null;
  /** Reload latest after a conflict: the server's version replaces everything here, history included. */
  const onReload = useCallback(
    (next: Saved<CanvasDeck>) => {
      setHistory(createHistory(next.doc));
      setName(next.name);
      setSelection(null);
      setAt(0);
    },
    [createHistory],
  );
  // Stable: the autosave makes its controller when this changes, so it is memoized on the loaded design (never rebuilt per render).
  const savedItem = useMemo(() => {
    if (!design) return undefined;
    const storedAt = design.updatedAt ? Date.parse(design.updatedAt) : NaN;
    return { id: design.id, version: design.version, name: design.name, value: initialDeck, savedAt: Number.isNaN(storedAt) ? undefined : storedAt };
  }, [design, initialDeck]);
  const autosave = useAutosave<CanvasDeck>({
    item: savedItem,
    value: deck,
    name,
    save: (id, version, snapshot) => saveDesign(id, { version, document: storedArt(snapshot.doc, carousel), name: snapshot.name }),
    fetchLatest: async (id) => {
      const { design: latest } = await getDesign(id);
      return { version: latest.version, doc: designDeck(latest.document, carousel ? (latest.template?.slides ?? 2) : 1), name: latest.name };
    },
    onReload,
    auto: !reviewBack, // from Figma Review: edits wait for Save as Draft / Publish, and Back discards them
  });
  const saveBlocked = ["saving", "retrying", "failed", "rejected", "conflict", "deleted", "archived", "forbidden", "session"].includes(autosave.info.state);
  // The latest published revision, which a Publish in this editor replaces. Reload latest does not change it: revisions only grow.
  const [revision, setRevision] = useState(design?.latestRevision ?? null);
  // After Stay in Studio, Back goes to the template's page, or the library when there is none (not kept across reloads).
  const [templateBack, setTemplateBack] = useState<string | null>(null);
  useFigReviewHeartbeat(design?.id, !!design && !design.template && reviewBack);

  /** "Back to the dashboard": save first; if that cannot be done, ask before throwing the changes away. From Figma Review, Back discards unsaved edits by design. */
  const beforeLeave = async () => {
    if (reviewBack) return true;
    if (await autosave.flush()) return true;
    return new Promise<boolean>((resolve) => setLeaving(() => resolve));
  };

  const rename = (raw: string) => {
    const next = cleanName(raw, LIMITS.designName.max);
    if (next) setName(next); // a blank name is refused: the field shows the old one again
  };

  // What the editor could not show when it opened.
  useEffect(() => {
    if (design?.badApiBase) toast.error("Images can't be loaded because the API address is not configured.");
    else if (design?.noStorage) toast.warning(STORAGE_UNSUPPORTED_MESSAGE);
    else if (design && design.missing.length > 0) {
      toast.warning(`${design.missing.length === 1 ? "An image" : `${design.missing.length} images`} in this design could not be found and ${design.missing.length === 1 ? "is" : "are"} shown as grey boxes.`);
    }
  }, [design, toast]);

  // Images a document names that are not loaded yet (after Reload latest, which can bring layers with new images).
  const tried = useRef(new Set<string>(design?.missing ?? []));
  useEffect(() => {
    for (const n of doc.nodes) {
      if (n.type !== "image" || images.has(n.assetId) || tried.current.has(n.assetId)) continue;
      const id = n.assetId;
      tried.current.add(id); // once each: a missing image is not asked for again on every edit
      loadAsset(id).then(
        (img) => setImages((m) => new Map(m).set(id, img)),
        () => toast.warning("An image in this design could not be loaded."),
      );
    }
  }, [doc, images, toast]);

  // ── Editing ───────────────────────────────────────────────────────────────
  /** Applies a change to the ACTIVE slide as one undo step (or merges into the last one when `key` repeats). */
  const edit = useCallback(
    (change: (d: CanvasDocument) => CanvasDocument, key: string | null = null) =>
      setHistory((h) => {
        const i = Math.min(at, h.present.slides.length - 1);
        const next = change(h.present.slides[i]);
        if (next === h.present.slides[i]) return h;
        const slides = h.present.slides.slice();
        slides[i] = next;
        return commit(h, { ...h.present, slides }, key);
      }),
    [at, commit],
  );
  const changeDeck = useCallback(
    (change: (d: CanvasDeck) => CanvasDeck) =>
      setHistory((h) => {
        const next = change(h.present);
        return next === h.present ? h : commit(h, next);
      }),
    [commit],
  );

  const selectSlide = (i: number) => {
    setAt(i);
    setSelection(null);
  };

  /** Appends a copy of the active slide's CURRENT state, at the end: its own id, so later edits and reordering stay apart. */
  const addSlide = () => {
    if (deck.slides.length >= 20) {
      toast.warning("A carousel has at most 20 slides.");
      return;
    }
    const id = engine.newNodeId();
    changeDeck((d) => addSlideCopy(d, at, id));
    setAt(deck.slides.length);
    setSelection(null);
  };

  const deleteSlide = () => {
    if (deck.slides.length <= 2) {
      toast.warning("A carousel needs at least 2 slides.");
      return;
    }
    changeDeck((d) => deleteSlideAt(d, at));
    setAt(Math.max(0, Math.min(at, deck.slides.length - 2)));
    setSelection(null);
  };

  /** Moves the active slide one place; its id (and its content) travels with it, so the number is only the new position. */
  const moveSlide = (by: -1 | 1) => {
    const to = at + by;
    if (to < 0 || to >= deck.slides.length) return;
    changeDeck((d) => moveSlideBy(d, at, by));
    setAt(to);
    setSelection(null);
  };

  const patch = useCallback((id: string, p: NodePatch, key: string | null = null) => edit((d) => updateNode(d, id, p), key), [edit, updateNode]);

  const add = (node: CanvasNode) => {
    const why = canAdd(doc, node);
    if (why) {
      toast.warning(why);
      return;
    }
    edit((d) => addNode(d, node));
    setSelection(node.id);
  };

  // ── AI Generate: what the tab reads and writes (always the live deck, never a copy) ──
  const slideId = deck.slideIds[active];
  const aiBridge: AiEditorBridge = {
    capture: () => buildAiCapture({ slideId, nodes: doc.nodes, selectedId, designTitle: name }),
    checkTarget: (t) => aiTargetCheck(t, { slideId, node: nodeById(doc, t.layerId ?? null), editable: true }),
    onApplyToLayer: (t, text) => {
      const check = aiTargetCheck(t, { slideId, node: nodeById(doc, t.layerId ?? null), editable: true });
      if (!check.valid || !t.layerId) return { ok: false, message: check.reason ?? "This layer can't be changed." };
      const clean = cleanText(text);
      if (clean.length > textRoom(doc, t.layerId)) return { ok: false, message: "This design has reached its text limit." };
      patch(t.layerId, { text: clean }, null); // one undo step; the selection is left as it is
      return { ok: true };
    },
    onAddTextLayer: (_t, text) => {
      const clean = cleanText(text);
      const node = createText(doc);
      const why = canAdd(doc, { ...node, text: clean });
      if (why) return { ok: false, message: why };
      // Added empty, then filled: updateNode sizes the box to the text, all in the same undo step.
      edit((d) => updateNode(addNode(d, { ...node, text: "" }), node.id, { text: clean }));
      setSelection(node.id);
      return { ok: true };
    },
  };

  const remove = useCallback(() => {
    if (!selectedId) return;
    edit((d) => removeNode(d, selectedId));
    setSelection(null);
  }, [edit, removeNode, selectedId]);

  const onImage = async (file: File) => {
    // Asked before uploading: an upload for a layer that cannot be added would leave a file nothing points to.
    const why = canAdd(doc, createImage(doc, { id: "pending", width: 1, height: 1 }));
    if (why) {
      toast.warning(why);
      return;
    }
    setUploading(true);
    try {
      const asset = await uploadCanvasAsset(file);
      const image = await loadAsset(asset.id); // by id: a layer names its image by id alone
      setImages((m) => new Map(m).set(asset.id, image));
      add(createImage(doc, { ...asset, name: file.name.replace(/\.[^.]+$/, "") }));
    } catch (err) {
      toast.error(canvasProblem(err, "The image could not be added."));
    } finally {
      setUploading(false);
    }
  };

  const onExport = async (options: ExportOptions) => {
    if (!stage.current) return;
    setExporting(true);
    try {
      // fonts.ready can resolve before a Google stylesheet arrives; load the faces this slide uses first.
      await ensureFonts(documentFonts(doc)).catch(() => {});
      const blob = await stage.current.exportImage(options);
      download(blob, `${slugOf(name)}${options.multiplier === 2 ? "@2x" : ""}.${options.format === "png" ? "png" : "jpg"}`);
    } catch (err) {
      toast.error(err instanceof ExportError ? err.message : "The image could not be exported.");
    } finally {
      setExporting(false);
    }
  };

  // Keyboard. Typing in a field, a menu or a dialog keeps its own keys.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === "z") {
        e.preventDefault();
        setHistory((h) => (e.shiftKey ? redo(h) : undo(h)));
      } else if (mod && key === "y") {
        e.preventDefault();
        setHistory(redo);
      } else if (!mod && (e.key === "Delete" || e.key === "Backspace") && selectedId) {
        e.preventDefault();
        remove();
      } else if (!mod && e.key === "Escape") {
        setSelection(null);
      } else if (!mod && selected && e.key.startsWith("Arrow")) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        // Holding a key repeats it; the run is one undo step, sealed when the key comes up.
        if (selected.type === "group") {
          // A group is nudged as one subtree (engine moveSubtree), one commit per run.
          edit((d) => {
            const out = moveSubtree(d, selected.id, dx, dy);
            return "error" in out ? d : out;
          }, `nudge:${selected.id}`);
        } else {
          patch(selected.id, { x: selected.x + dx, y: selected.y + dy }, `nudge:${selected.id}`);
        }
      }
    };
    const up = (e: KeyboardEvent) => e.key.startsWith("Arrow") && setHistory(seal);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [selected, selectedId, remove, patch, redo, undo, seal]);

  return (
    <>
      <CanvasShell
        title={name}
        backHref={reviewBack ? backHref : templateBack ?? backHref}
        backLabel={reviewBack ? "Back to review" : templateBack ? "Back to template" : backHref?.startsWith("/templates/upload") ? "Back to template upload" : undefined}
        onRename={design ? rename : undefined}
        nameMaxLength={LIMITS.designName.max}
        banner={design ? (
          <>
            <FigImportReport designId={design.id} />
            {!paintEditable && (
              <InlineAlert tone="warning" role="status">
                Paint editing is temporarily read-only while the new version rolls out.
              </InlineAlert>
            )}
            {needsBanner(autosave.info.state) && <SaveBanner state={autosave.info.state} message={autosave.info.message} onReload={autosave.reload} onRetry={autosave.retry} />}
          </>
        ) : undefined}
        onBeforeLeave={design ? beforeLeave : undefined}
        propertiesSignal={textSignal}
        aiGenerate={aiBridge}
        toolbar={
          <Toolbar
            onAdd={(type) => add(type === "text" ? createText(doc) : createShape(doc, type))}
            onImage={onImage}
            uploading={uploading}
            onDeselect={() => setSelection(null)}
            canUndo={canUndo(history)}
            canRedo={canRedo(history)}
            onUndo={() => setHistory(undo)}
            onRedo={() => setHistory(redo)}
            zoom={zoom}
            onZoomIn={() => stage.current?.zoomBy(ZOOM_STEP)}
            onZoomOut={() => stage.current?.zoomBy(1 / ZOOM_STEP)}
            onFit={() => stage.current?.fit()}
          />
        }
        actions={
          <ExportMenu width={doc.width} height={doc.height} busy={exporting} onExport={onExport} />
        }
        footer={
          design ? (
            <div className="card flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-5 py-3">
              <DraftSaveStatus info={autosave.info} />
              <div className="flex flex-wrap items-center gap-2">
                <SaveDraftAction flush={autosave.flush} disabled={saveBlocked} stay showIcon={false} className="h-9 border-neutral-600 px-3 type-body-m-s text-neutral-600" />
                <PublishAction
                  designId={design.id}
                  template={design.template}
                  revision={revision}
                  version={autosave.version}
                  dirty={autosave.info.dirty}
                  deck={deck}
                  analyse={editableLayers}
                  flush={autosave.flush}
                  currentVersion={autosave.currentVersion}
                  exportPreviews={exportPreviews}
                  onPublished={setRevision}
                  onBackTemplate={reviewBack ? () => setTemplateBack(null) : setTemplateBack}
                  label="Next Step"
                  variant="default"
                  icon={false}
                  hideRevision
                  className="h-5 p-5 type-body-m-s"
                />
              </div>
            </div>
          ) : undefined
        }
        layers={
          <LayersPanel
            nodes={doc.nodes}
            selectedId={selectedId}
            onSelect={setSelection}
            onToggleVisible={(id) => edit((d) => updateNode(d, id, { visible: !nodeById(d, id)?.visible }))}
            onMove={(id: string, to: MoveTo) =>
              // A group is reordered with its descendants as one block (up/down only; top/bottom stay per-layer).
              edit((d) => (to === "up" || to === "down" ? reorderSubtree(d, id, to) : moveNode(d, id, to)))
            }
            onRename={(id, layerName) => patch(id, { name: layerName })}
            nameMaxLength={LIMITS.nodeName.max}
          />
        }
        properties={
          <Inspector
            doc={doc}
            selected={selected}
            groupBounds={selected?.type === "group" ? groupBounds(doc, selected.id) : undefined}
            onPatch={(p, key) => selected && patch(selected.id, p, key)}
            onBackground={(color) => edit((d) => ({ ...d, background: { color } }), "background")}
            onSeal={() => setHistory(seal)}
            onDelete={remove}
            paintEditable={paintEditable}
            focusTextSignal={textSignal}
            fonts={Object.keys(fonts)}
            limits={LIMITS}
            textRoom={selected?.type === "text" ? textRoom(doc, selected.id) : 0}
          />
        }
      >
        <div className="flex h-full min-h-0 flex-col">
          <div className="relative min-h-0 flex-1">
            <CanvasStage
              ref={stage}
              doc={doc}
              selectedId={selectedId}
              images={images}
              fonts={fonts}
              loadFonts={ensureFonts}
              onSelect={setSelection}
              onChange={(id, p) => patch(id, p)}
              onDocumentChange={(next) => edit(() => next)}
              onEditText={(id) => {
                setSelection(id);
                setTextSignal((n) => n + 1);
              }}
              onZoomChange={setZoom}
              className="absolute inset-0 touch-none overflow-hidden outline-none data-[panning]:cursor-grab"
            />
          </div>
          <SlideRasterizer ref={raster} engine={engine} docs={deck.slides} images={images} fonts={fonts} />
          {carousel && (
            <SlideNavigator
              engine={engine}
              slides={deck.slides}
              active={active}
              images={images}
              max={20}
              onSelect={selectSlide}
              onAdd={addSlide}
              onDelete={deleteSlide}
              onMove={moveSlide}
            />
          )}
        </div>
      </CanvasShell>

      <ConfirmDialog
        open={leaving !== null}
        onOpenChange={(open) => {
          if (open) return;
          leaving?.(false); // closed any other way (Esc, Cancel): stay
          setLeaving(null);
        }}
        tone="default"
        title="Leave without saving?"
        description="Your latest changes could not be saved yet. If you leave now they are lost."
        confirmLabel="Leave"
        cancelLabel="Stay"
        onConfirm={() => {
          leaving?.(true);
          setLeaving(null);
        }}
      />

      {design && (
        <FigWorkflowGuard
          active={figImportId !== null}
          designId={design.id}
          templateId={design.template?.id ?? null}
          importId={figImportId}
          onReleased={() => {}}
        />
      )}
    </>
  );
}
