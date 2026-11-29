"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { CanvasDocument, CanvasStageHandle, ExportOptions, History, OverrideEntry } from "posthive-canvas";
import { DownloadIcon, SaveIcon } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/Toast";
import type { Saved } from "@/lib/autosave";
import {
  MAX_SLIDES,
  STORAGE_UNSUPPORTED_MESSAGE,
  canvasProblem,
  editorFonts,
  getInstance,
  liveReview,
  loadAsset,
  sameInstanceOverrides,
  saveInstance,
  slideIdsOf,
  uploadCanvasAsset,
  type InstanceDetail,
  type InstanceOverrides,
} from "@/lib/canvas";
import { attachDesignExport, designExportOf, discardDesignFile, formatFromMime, notifyDesignExportSaved, previewPlan, slideHash, uploadDesignFile, type DesignExportFile } from "@/lib/designExport";
import { fetchJob } from "@/lib/jobActions";
import { packExport, type ExportChoice } from "@/lib/exportFiles";
import type { CanvasEngine, LoadedImages } from "./useCanvasBootstrap";
import { download, isTyping, slugOf } from "./CanvasEditor";
import { packSubmission, reviewPlatforms, submissionRender, submitContent, type SubmissionArtifact } from "@/lib/submissions";
import { CanvasShell } from "./CanvasShell";
import { ExportDialog } from "./ExportDialog";
import { ExportMenu } from "./ExportMenu";
import { FieldInspector, type FieldView } from "./FieldInspector";
import { FieldsPanel, type FieldRow } from "./FieldsPanel";
import { ReviewAction } from "./ReviewAction";
import { SaveDraftAction } from "./SaveDraftAction";
import { needsBanner, SaveBanner, SaveStatus } from "./SaveStatus";
import { SlideNavigator } from "./SlideNavigator";
import { SlideRasterizer, type RasterHandle } from "./SlideRasterizer";
import { slideBases } from "./composeSlides";
import { Toolbar } from "./Toolbar";
import { useAutosave } from "./useAutosave";

const ZOOM_STEP = 1.25;

/** What the person has changed, as the stored deck. Read only: every edit makes a new deck (or returns this one). */
type Deck = InstanceOverrides;

/**
 * The editor for a Marketing design: a published revision plus a deck of changes. A Single Image has one slide; a
 * Carousel has N (cloned from the revision, each with its own changes). The person can change the text and replace
 * the images the design team opened up (the revision's manifest) and nothing else: no layer can be added, moved,
 * resized, restyled or deleted, and the server refuses the same things. The stage shows the active slide; the bottom
 * navigator switches it. Mount it once per design (key it by id).
 */
export function InstanceEditor({ engine, instance, backHref }: { engine: CanvasEngine; instance: InstanceDetail & LoadedImages; backHref?: string }) {
  const { CanvasStage, applyOverrides, setOverride, clearOverride, sameOverrides, nodeById, textRoom, cleanName, createHistory, commit, seal, undo, redo, canUndo, canRedo, ExportError, LIMITS, newNodeId } = engine;
  const toast = useToast();
  const router = useRouter();
  // The compose draft that opened this design (Path A): Save exports and attaches there. Opened from /canvas, there is none.
  const postId = useSearchParams().get("post");

  const [history, setHistory] = useState<History<Deck>>(() => createHistory<Deck>(instance.overrides));
  const [active, setActive] = useState(0);
  const [name, setName] = useState(instance.name);
  const [selection, setSelection] = useState<string | null>(null);
  const [images, setImages] = useState<ReadonlyMap<string, HTMLImageElement>>(() => instance.images);
  const [zoom, setZoom] = useState(1);
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [savingExport, setSavingExport] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [saveDone, setSaveDone] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [platforms, setPlatforms] = useState<string[]>([]);
  const [textSignal, setTextSignal] = useState(0);
  const [leaving, setLeaving] = useState<((leave: boolean) => void) | null>(null);
  const stage = useRef<CanvasStageHandle>(null);
  const rasterizer = useRef<RasterHandle>(null);
  const fonts = useMemo(() => editorFonts(), []);

  const deck = history.present;
  // Undo can remove the slide that was added; the active index is clamped to the deck that is stored.
  const at = Math.min(active, Math.max(0, deck.slides - 1));
  // A cloned carousel has one base per published slide; a single image or an older instance has one shared base.
  const slideBasesOf = useMemo(() => slideBases(instance, deck), [instance, deck]);
  const base: CanvasDocument = (slideBasesOf[at] ?? slideBasesOf[0])?.document ?? instance.document;
  const manifest = (slideBasesOf[at] ?? slideBasesOf[0])?.manifest ?? instance.manifest;
  const overrides = deck.fields[at] ?? [];
  // The composed document of every slide: the stage, the thumbnails and the export all read these.
  const slideDocs = useMemo(() => slideBasesOf.map((b, i) => applyOverrides(b.document, b.manifest, deck.fields[i] ?? [])), [applyOverrides, slideBasesOf, deck]);
  const effective = slideDocs[at] ?? base;
  const selectable = useMemo(() => new Set(manifest.fields.map((f) => f.nodeId)), [manifest]);
  const selectedId = selection !== null && selectable.has(selection) ? selection : null;

  // The post's channels, for the Export dialog and the Save defaults.
  useEffect(() => {
    if (!postId) return;
    let live = true;
    fetchJob(postId).then(
      (job) => live && setPlatforms(job.targets.map((t) => t.account?.platform).filter((p): p is string => Boolean(p))),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [postId]);

  // ── Saving ────────────────────────────────────────────────────────────────
  /** Reload latest after a conflict: the server's deck replaces everything here, history included. */
  const onReload = useCallback(
    (next: Saved<Deck>) => {
      setHistory(createHistory<Deck>(next.doc));
      setName(next.name);
      setSelection(null);
      setActive(0);
    },
    [createHistory],
  );
  // Stable: the autosave makes its controller when this changes, so it is memoized on the loaded design (never rebuilt per render).
  const savedItem = useMemo(() => ({ id: instance.id, version: instance.version, name: instance.name, value: instance.overrides }), [instance]);
  const autosave = useAutosave<Deck>({
    item: savedItem,
    value: deck,
    name,
    // The WHOLE deck, every time (not a patch): what the server stores is exactly this, and a field left out is back to the revision's value.
    save: (id, version, snapshot) => saveInstance(id, { version, overrides: snapshot.doc, name: snapshot.name }),
    fetchLatest: async (id) => {
      const { instance: latest } = await getInstance(id);
      return { version: latest.version, doc: latest.overrides, name: latest.name };
    },
    onReload,
  });

  const sameDeck = useCallback((a: InstanceOverrides, b: InstanceOverrides) => sameInstanceOverrides(a, b, sameOverrides), [sameOverrides]);
  // Save is only for a design the autosave can currently persist: while it is busy, failed, rejected or in conflict, the
  // design is not ready, and the button says so instead of firing a save that would only toast an error.
  const saveBlocked = ["saving", "retrying", "failed", "rejected", "conflict", "deleted", "archived", "forbidden", "session"].includes(autosave.info.state);
  // The review facts as they are now: the newest answer is the server's, and "unsubmitted changes" follows what is on screen.
  const review = useMemo(() => liveReview(instance.review, instance.submitted, { name, overrides: deck }, sameDeck), [instance.review, instance.submitted, name, deck, sameDeck]);

  /** "Back to the dashboard": save first; if that cannot be done, ask before throwing the changes away. */
  const beforeLeave = async () => {
    if (await autosave.flush()) return true;
    return new Promise<boolean>((resolve) => setLeaving(() => resolve));
  };

  const rename = (raw: string) => {
    const next = cleanName(raw, LIMITS.designName.max);
    if (next) setName(next); // a blank name is refused: the field shows the old one again
  };

  // What the editor could not show when it opened.
  useEffect(() => {
    if (instance.badApiBase) toast.error("Images can't be loaded because the API address is not configured.");
    else if (instance.noStorage) toast.warning(STORAGE_UNSUPPORTED_MESSAGE);
    else if (instance.missing.length > 0) {
      toast.warning(`${instance.missing.length === 1 ? "An image" : `${instance.missing.length} images`} in this design could not be found and ${instance.missing.length === 1 ? "is" : "are"} shown as grey boxes.`);
    }
  }, [instance, toast]);

  // Images the design draws that are not loaded yet (after Reload latest, which can bring a different replacement).
  const tried = useRef(new Set<string>(instance.missing));
  useEffect(() => {
    for (const n of effective.nodes) {
      if (n.type !== "image" || images.has(n.assetId) || tried.current.has(n.assetId)) continue;
      const id = n.assetId;
      tried.current.add(id); // once each: a missing image is not asked for again on every edit
      loadAsset(id).then(
        (img) => setImages((m) => new Map(m).set(id, img)),
        () => toast.warning("An image in this design could not be loaded."),
      );
    }
  }, [effective, images, toast]);

  // ── Editing: the only two things a person can do, on the active slide ─────
  /** Types into a text field. Typing in one field is one undo step (merged by its key). */
  const onText = (nodeId: string, text: string) =>
    setHistory((h) => {
      const current = h.present;
      const next = setOverride(base, manifest, current.fields[at] ?? [], { nodeId, text });
      return commit(h, { ...current, fields: current.fields.map((f, i) => (i === at ? next : f)) }, `text:${at}:${nodeId}`);
    });

  /** Replaces an image on the active slide: the file is uploaded and decoded first, so the stage never shows a grey box for it. */
  const onImage = async (nodeId: string, file: File) => {
    setUploading(true);
    try {
      const asset = await uploadCanvasAsset(file);
      const image = await loadAsset(asset.id); // by id: an override names its image by id alone
      setImages((m) => new Map(m).set(asset.id, image));
      setHistory((h) => {
        const current = h.present;
        const next = setOverride(base, manifest, current.fields[at] ?? [], { nodeId, assetId: asset.id });
        return commit(h, { ...current, fields: current.fields.map((f, i) => (i === at ? next : f)) });
      });
    } catch (err) {
      toast.error(canvasProblem(err, "The image could not be replaced."));
    } finally {
      setUploading(false);
    }
  };

  const onReset = (nodeId: string) =>
    setHistory((h) => {
      const current = h.present;
      const next = clearOverride(current.fields[at] ?? [], nodeId);
      return commit(h, { ...current, fields: current.fields.map((f, i) => (i === at ? next : f)) });
    });

  /** Appends a slide that starts from the active slide's effective changes. Stops at MAX_SLIDES. */
  const addSlide = () => {
    if (deck.format !== "carousel" || deck.slides >= MAX_SLIDES) return;
    const added = deck.slides;
    setHistory((h) => {
      const current = h.present;
      if (current.slides >= MAX_SLIDES) return h;
      const currentBaseIds = slideBases(instance, current).map((b) => b.id);
      const currentSlideIds = current.slideIds ?? slideIdsOf(current, currentBaseIds);
      const baseSlideId = currentBaseIds[at] ?? currentBaseIds[0];
      let newSlideId = `slide-${newNodeId().slice(0, 50)}`;
      while (currentSlideIds.includes(newSlideId)) newSlideId = `slide-${newNodeId().slice(0, 50)}`;
      return commit(
        h,
        {
          ...current,
          slides: current.slides + 1,
          fields: [...current.fields, [...(current.fields[at] ?? [])]],
          baseSlideIds: [...currentBaseIds, baseSlideId],
          slideIds: [...currentSlideIds, newSlideId],
        },
        `add-slide:${added}`,
      );
    });
    setActive(added);
    setSelection(null);
  };

  const selectSlide = (index: number) => {
    setActive(index);
    setSelection(null);
  };

  // ── Drawing the slides for Save and Export ────────────────────────────────
  /** Draws only the slides at `indices`, keyed by their deck position, through the renderer both Save and Export use. */
  const exportSome = (indices: readonly number[], format: "png" | "jpeg"): Promise<Map<number, Blob>> => {
    const raster = rasterizer.current;
    if (!raster) return Promise.reject(new Error("The design could not be drawn."));
    return raster.draw(indices, format);
  };

  /** Draws every slide to a blob at its own size, in deck order (Export downloads what this returns). */
  const exportSlides = async (format: "png" | "jpeg"): Promise<Blob[]> => {
    const all = slideDocs.map((_, i) => i);
    const blobs = await exportSome(all, format);
    return all.map((i) => blobs.get(i)!);
  };

  /** Stores one blob through the upload route and returns the format the SERVER kept (the extension/MIME are checked there). */
  const store = async (blob: Blob, fileName: string) => {
    const { url, mimeType } = await uploadDesignFile(blob, fileName);
    const format = formatFromMime(mimeType);
    if (!format) throw new Error("The design was stored in a format this draft cannot use.");
    return { format, mediaUrl: url };
  };

  /**
   * Save (Path A): the design is already autosaved; this draws and attaches the draft's preview. Only a slide whose
   * content hash changed, or whose preview is not attached, is drawn and uploaded again; every other file is reused.
   * It never downloads, exports for publication, or submits the post. The success dialog chooses Stay/Back.
   */
  const saveToDraft = async () => {
    if (!postId || savingExport || exporting || saveBlocked) return;
    setSavingExport(true);
    const created: string[] = [];
    try {
      if (!(await autosave.flush())) {
        toast.error("Your latest changes could not be saved yet. Try again.");
        return;
      }
      // The version the preview is drawn from. If an edit autosaves while the PNGs are being made, the attach
      // refuses with VERSION_CONFLICT instead of storing a preview that claims to be newer than it is.
      const version = autosave.currentVersion() ?? instance.version;
      const job = await fetchJob(postId);
      if (job.status !== "draft" || job.approvalStatus === "pending") {
        toast.error("This post is not a plain draft any more. Open it and send it back to Draft first.");
        return;
      }
      const stored = (() => {
        try {
          return JSON.parse(job.content) as Record<string, unknown>;
        } catch {
          return {} as Record<string, unknown>;
        }
      })();
      const previous = designExportOf(stored.canvasExport);
      const expectedExportVersion = previous?.exportVersion ?? 0;
      // Preview identity is the Marketing slide's own id: a duplicated base is two different slides.
      const ids = slideIdsOf(deck, slideBasesOf.map((b) => b.id));
      const hashes = slideDocs.map(slideHash);
      const { reusable, render: missing } = previewPlan(previous, ids.map((slideId, i) => ({ slideId, hash: hashes[i] })));

      const drawn = missing.length > 0 ? await exportSome(missing, "png") : new Map<number, Blob>();
      const uploaded = new Map<number, DesignExportFile>();
      for (const i of missing) {
        const blob = drawn.get(i)!;
        const file = await store(blob, `preview-${i + 1}.png`);
        created.push(file.mediaUrl);
        uploaded.set(i, { format: "png", mediaUrl: file.mediaUrl, slide: i + 1, slideId: ids[i], hash: hashes[i] });
      }
      // One entry per current slide, in the Canvas's order. A reorder reuses every file and only renumbers its `slide`.
      const files: DesignExportFile[] = ids.map((id, i) => uploaded.get(i) ?? { ...reusable.get(id)!, slide: i + 1 });

      await attachDesignExport(postId, { instanceId: instance.id, version, format: deck.format, slides: deck.slides, files, expectedExportVersion });
      notifyDesignExportSaved(postId);
      toast.success("Design saved to your draft.");
      setSaveDone(true);
    } catch (err) {
      // The server rolled back, so nothing references these bytes: do not leave them behind.
      void Promise.all(created.map(discardDesignFile));
      toast.error(err instanceof ExportError ? err.message : canvasProblem(err, "The design could not be saved to the draft."));
    } finally {
      setSavingExport(false);
    }
  };

  /**
   * Submit for Review (Step 5): draws each platform's package from the latest saved deck, uploads it, and sends the post
   * with the snapshot. These files belong to the submission, so a later preview detach or redraw cannot touch them.
   * Only reachable through the post's page, which hands over with `?submit=1`: Content Detail is the one place a
   * person sends a post, so the Studio never shows a second button for it.
   */
  const submitToReview = async () => {
    if (!postId || submitting || savingExport || exporting || saveBlocked) return;
    setSubmitting(true);
    const created: string[] = [];
    try {
      if (!(await autosave.flush())) {
        toast.error("Your latest changes could not be saved yet. Try again.");
        return;
      }
      const version = autosave.currentVersion() ?? instance.version;
      const job = await fetchJob(postId);
      if (job.status !== "draft" || job.approvalStatus === "pending" || job.approvalStatus === "approved") {
        toast.error("This post is not a plain draft any more. Open it to see where it is.");
        return;
      }
      const channels = reviewPlatforms(job.targets.map((t) => t.account?.platform).filter((p): p is string => Boolean(p)));
      if (!channels.length) {
        toast.error("This draft has no LinkedIn or Instagram account, so there is no design to send.");
        return;
      }
      const baseName = slugOf(name);
      const artifacts: SubmissionArtifact[] = [];
      for (const platform of channels) {
        const blobs = await exportSlides(submissionRender(platform, deck.format));
        const images = blobs.map((blob, i) => ({ blob, width: slideDocs[i].width, height: slideDocs[i].height }));
        const pack = await packSubmission(platform, deck.format, images, baseName);
        const urls: string[] = [];
        for (const file of pack.files) {
          const saved = await uploadDesignFile(file.blob, file.name);
          created.push(saved.url);
          urls.push(saved.url);
        }
        artifacts.push({ ...pack.artifact, files: urls });
      }
      await submitContent(postId, { instanceVersion: version, artifacts });
      toast.success("Sent for review.");
      router.push("/jobs");
    } catch (err) {
      // Nothing points at these bytes: the server rolled the whole submission back, so they must not be left behind.
      void Promise.all(created.map(discardDesignFile));
      toast.error(err instanceof ExportError ? err.message : canvasProblem(err, "The design could not be sent for review."));
    } finally {
      setSubmitting(false);
    }
  };

  // The post's page hands over here with ?submit=1: this IS the Submit for Review, so it runs once on arrival.
  const submitRef = useRef(submitToReview);
  submitRef.current = submitToReview;
  const autoSubmitted = useRef(false);
  const wantsSubmit = useSearchParams().get("submit") === "1";
  useEffect(() => {
    if (!wantsSubmit || !postId || autoSubmitted.current) return;
    autoSubmitted.current = true;
    void submitRef.current();
  }, [wantsSubmit, postId]);

  /** Export: downloads the selected outputs for every target card. Never attaches or changes the draft. */
  const runExport = async (choices: ExportChoice[]) => {
    if (exporting || savingExport) return;
    setExporting(true);
    try {
      const baseName = slugOf(name);
      for (const choice of choices) {
        // A PDF page wraps a JPEG, so that choice draws JPEGs whatever the dialog says.
        const blobs = await exportSlides(choice.format === "pdf" ? "jpeg" : choice.format);
        const images = blobs.map((blob, i) => ({ blob, width: slideDocs[i].width, height: slideDocs[i].height }));
        const file = await packExport(choice, images, baseName);
        download(file.blob, file.name);
      }
      toast.success("Design exported.");
    } catch (err) {
      toast.error(err instanceof ExportError ? err.message : canvasProblem(err, "The design could not be exported."));
      throw err;
    } finally {
      setExporting(false);
    }
  };

  /** The simple single-file menu, for a design opened from /canvas (no compose draft to target). */
  const onExportMenu = async (options: ExportOptions) => {
    if (!stage.current) return;
    setExporting(true);
    try {
      const blob = await stage.current.exportImage(options);
      download(blob, `${slugOf(name)}${options.multiplier === 2 ? "@2x" : ""}.${options.format === "png" ? "png" : "jpg"}`);
    } catch (err) {
      toast.error(err instanceof ExportError ? err.message : "The image could not be exported.");
    } finally {
      setExporting(false);
    }
  };

  // Keyboard: undo and redo, and Escape. Nothing here moves or deletes a layer. Typing in a field keeps its own keys.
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
      } else if (!mod && e.key === "Escape") {
        setSelection(null);
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [redo, undo]);

  // ── What the side panels show ─────────────────────────────────────────────
  const rows = useMemo<FieldRow[]>(
    () =>
      manifest.fields.map((f) => ({
        nodeId: f.nodeId,
        kind: f.kind,
        name: nodeById(base, f.nodeId)?.name ?? f.nodeId,
        changed: overrides.some((o) => o.nodeId === f.nodeId),
      })),
    [manifest, base, overrides, nodeById],
  );

  const field: FieldView | null = useMemo(() => {
    if (!selectedId) return null;
    const spec = manifest.fields.find((f) => f.nodeId === selectedId);
    const shown = nodeById(effective, selectedId);
    const original = nodeById(base, selectedId);
    if (!spec || !shown || !original) return null;
    const changed = overrides.some((o) => o.nodeId === selectedId);
    if (spec.kind === "text" && shown.type === "text" && original.type === "text") {
      return { nodeId: selectedId, kind: "text", name: shown.name, text: shown.text, original: original.text, changed, room: textRoom(effective, selectedId) };
    }
    return spec.kind === "image" ? { nodeId: selectedId, kind: "image", name: shown.name, changed } : null;
  }, [selectedId, manifest, effective, base, overrides, nodeById, textRoom]);

  return (
    <>
      <CanvasShell
        title={name}
        backHref={backHref}
        onRename={rename}
        nameMaxLength={LIMITS.designName.max}
        status={<SaveStatus info={autosave.info} onRetry={autosave.retry} />}
        banner={needsBanner(autosave.info.state) ? <SaveBanner state={autosave.info.state} onReload={autosave.reload} onRetry={autosave.retry} /> : undefined}
        onBeforeLeave={beforeLeave}
        propertiesSignal={textSignal}
        toolbar={
          <Toolbar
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
          <>
            <span className="hidden type-body-r-xs text-muted xl:inline">Based on revision {instance.baseRevision.number}</span>
            {postId ? (
              <Button
                size="sm"
                onClick={() => void saveToDraft()}
                disabled={savingExport || submitting || exporting || saveBlocked}
                aria-busy={savingExport}
                title="Save the design and attach it to the post"
              >
                <SaveIcon /> <span className="max-sm:sr-only">{savingExport ? "Saving…" : "Save"}</span>
              </Button>
            ) : (
              <SaveDraftAction flush={autosave.flush} disabled={saveBlocked} />
            )}
            {!postId && <ReviewAction designId={instance.id} review={review} flush={autosave.flush} />}
            {postId ? (
              <Button variant="secondary" size="sm" onClick={() => setExportOpen(true)} disabled={exporting || savingExport} aria-busy={exporting}>
                <DownloadIcon /> <span className="max-sm:sr-only">Export</span>
              </Button>
            ) : (
              <ExportMenu width={effective.width} height={effective.height} busy={exporting} onExport={onExportMenu} />
            )}
          </>
        }
        layers={<FieldsPanel fields={rows} lockedCount={Math.max(0, base.nodes.length - manifest.fields.length)} selectedId={selectedId} onSelect={setSelection} />}
        properties={<FieldInspector field={field} onText={onText} onImage={(id, file) => void onImage(id, file)} onReset={onReset} onSeal={() => setHistory(seal)} uploading={uploading} focusSignal={textSignal} />}
      >
        <div className="flex h-full min-h-0 flex-col">
          <div className="relative min-h-0 flex-1">
            <CanvasStage
              ref={stage}
              mode="marketing"
              selectable={selectable}
              doc={effective}
              selectedId={selectedId}
              images={images}
              fonts={fonts}
              onSelect={(id) => setSelection(id !== null && selectable.has(id) ? id : null)}
              onChange={() => {}} // nothing can be dragged or resized in this mode
              onEditText={(id) => {
                setSelection(id);
                setTextSignal((n) => n + 1);
              }}
              onZoomChange={setZoom}
              className="absolute inset-0 touch-none overflow-hidden outline-none data-[panning]:cursor-grab"
            />
          </div>
          {deck.format === "carousel" && (
            <SlideNavigator engine={engine} slides={slideDocs} active={at} images={images} max={MAX_SLIDES} onSelect={selectSlide} onAdd={addSlide} />
          )}
        </div>
      </CanvasShell>

      {/* The stages that draw the slides for Save and Export; both use the same renderer as the visible stage. */}
      <SlideRasterizer ref={rasterizer} engine={engine} docs={slideDocs} images={images} fonts={fonts} />

      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} platforms={platforms} slides={deck.slides} width={effective.width} height={effective.height} onExport={runExport} />

      <ConfirmDialog
        open={saveDone}
        onOpenChange={setSaveDone}
        tone="default"
        title="Design saved"
        description="The draft now shows this design as its preview."
        confirmLabel="Back to Content"
        cancelLabel="Stay in Studio"
        onConfirm={() => {
          setSaveDone(false);
          if (backHref) router.push(backHref);
          else if (postId) router.push(`/jobs/${encodeURIComponent(postId)}/edit`);
        }}
      />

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
    </>
  );
}
