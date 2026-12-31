"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { CanvasDocument, CanvasNode, CanvasStageHandle, CanvasStageView, ExportOptions, History, NodePatch, OverrideEntry } from "posthive-canvas";
import { CheckIcon, DownloadIcon, EyeIcon, EyeOffIcon, SaveIcon } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/Toast";
import type { Saved } from "@/lib/autosave";
import {
  MAX_SLIDES,
  STORAGE_UNSUPPORTED_MESSAGE,
  canvasProblem,
  documentFonts,
  editorFonts,
  ensureFonts,
  getInstance,
  liveReview,
  loadAsset,
  sameInstanceOverrides,
  saveInstance,
  saveRevisionStudio,
  slideIdsOf,
  supportingAssetToCanvasAsset,
  uploadCanvasAsset,
  type InstanceDetail,
  type InstanceOverrides,
} from "@/lib/canvas";
import { attachDesignExport, designExportOf, discardDesignFile, formatFromMime, notifyDesignExportSaved, previewPlan, slideHash, uploadDesignFile, type DesignExportFile } from "@/lib/designExport";
import { fetchJob } from "@/lib/jobActions";
import { SENT_FOR_APPROVAL } from "@/lib/post-editor";
import { aiTargetCheck, buildAiCapture, replaceRange, type AiApplyResult, type AiTarget, type MarketingAiContext } from "@/lib/aiGenerate";
import { marketingFromSnapshot, snapshotFromJob, subscribeBasicInfo, type BasicInfoSnapshot } from "@/lib/basicInfoContext";
import { findEligibleMarketingBackground, withBackgroundOverride } from "@/lib/aiBackground";
import { packExport, type ExportChoice } from "@/lib/exportFiles";
import { emptyMappedFields, pagesOf, type DesignShape } from "@/lib/copyMapping";
import { buildCopyApply, copyEntry, generateProblem, isStaleError, type CopyApply } from "@/lib/generateDesign";
import { applyCopyToFields } from "@/lib/candidateDeck";
import type { ChatScope, DesignChatSuggestion } from "@/lib/designChat";
import { CandidateStrip } from "./CandidateStrip";
import { DesignAssistantPanel } from "./DesignAssistantPanel";
import { useDesignChat } from "./useDesignChat";
import { EmptyFieldsBanner } from "./EmptyFieldsBanner";
import { FieldAssistantPanel } from "./FieldAssistantPanel";
import { FieldMiniToolbar } from "./FieldMiniToolbar";
import { GenerateDesignPanel, type StudioChecks } from "./GenerateDesignPanel";
import { useFieldAssistant, type FieldTarget } from "./useFieldAssistant";
import { useGenerateDesign } from "./useGenerateDesign";
import type { CanvasEngine, LoadedImages } from "./useCanvasBootstrap";
import { download, isTyping, slugOf } from "./CanvasEditor";
import { packSubmission, reviewPlatforms, submissionRender, submitContent, type SubmissionArtifact } from "@/lib/submissions";
import type { AiEditorBridge } from "./AiGeneratePanel";
import { useCanvasToast } from "./CanvasToast";
import { CanvasShell } from "./CanvasShell";
import { ExportDialog } from "./ExportDialog";
import { ExportMenu } from "./ExportMenu";
import { FieldsPanel, type FieldRow } from "./FieldsPanel";
import { Inspector } from "./Inspector";
import { ReviewAction } from "./ReviewAction";
import { SaveDraftAction } from "./SaveDraftAction";
import { needsBanner, SaveBanner, SaveStatus } from "./SaveStatus";
import { SlideNavigator } from "./SlideNavigator";
import { SlideRasterizer, type RasterHandle } from "./SlideRasterizer";
import { hasDesignComments, StudioComments, useStudioFeedback } from "./StudioComments";
import { StudioCommentPins } from "./StudioCommentPins";
import { hasMappablePins } from "./studioSpatial";
import { slideBases, composeSlides } from "./composeSlides";
import { Toolbar } from "./Toolbar";
import { useAutosave } from "./useAutosave";

const ZOOM_STEP = 1.25;

/** What the person has changed, as the stored deck. Read only: every edit makes a new deck (or returns this one). */
type Deck = InstanceOverrides;
/** What a "Use as background" save adds to the request (the server re-checks the target against the pinned revision). */
type SaveMeta = { backgroundApply?: { slide: number; nodeId: string }; /** What "Keep" of Generate Design adds: the server makes the text change itself. */ copyApply?: CopyApply };

/**
 * The editor for a Marketing design: a published revision plus a deck of changes. A Single Image has one slide; a
 * Carousel has N (cloned from the revision, each with its own changes). The person can change the layers the design
 * team opened up (the revision's manifest) â€” their text and every property the design team's own inspector offers â€”
 * and add text and images of its own to the active slide. A layer the design team kept protected can never be
 * selected, moved, resized or deleted, and Marketing access itself is never offered here; the server refuses the same
 * things. The person's own layers are stored with this design, never with the revision. The stage shows the active
 * slide; the bottom navigator switches it. Mount it once per design (key it by id).
 */
export function InstanceEditor({ engine, instance, backHref }: { engine: CanvasEngine; instance: InstanceDetail & LoadedImages; backHref?: string }) {
  const { CanvasStage, applyOverrides, setOverride, clearOverride, sameOverrides, nodeById, textRoom, cleanName, cleanText, createHistory, commit, seal, undo, redo, canUndo, canRedo, ExportError, LIMITS, newNodeId, createText, createImage, canAdd, updateNode } = engine;
  const toast = useToast();
  const canvasToast = useCanvasToast();
  const router = useRouter();
  // The compose draft that opened this design (Path A): Save exports and attaches there. Opened from /canvas, there is none.
  const postId = useSearchParams().get("post");
  // Reopened from the post's revision page (the page validated the return path): Finish Editing saves, then goes back there.
  const finishHref = postId && backHref === `/jobs/${postId}/revision` ? backHref : null;
  const { feedback, retry: retryFeedback } = useStudioFeedback(postId, instance.revisionStudio);

  const [history, setHistory] = useState<History<Deck>>(() => createHistory<Deck>(instance.overrides));
  const [active, setActive] = useState(0);
  const [name, setName] = useState(instance.name);
  const [selection, setSelection] = useState<string | null>(null);
  const [images, setImages] = useState<ReadonlyMap<string, HTMLImageElement>>(() => instance.images);
  const [zoom, setZoom] = useState(1);
  const [stageView, setStageView] = useState<CanvasStageView | null>(null);
  const [panel, setPanel] = useState("properties");
  /** What the Assistant tab shows: the design chat (Step 9, the idle view), the Generate workspace (Steps 5–7) or the selected field's own assistant (Step 8). */
  const [assistantView, setAssistantView] = useState<"chat" | "generate" | "field">("chat");
  /** The field the chat is narrowed to (null: the whole design). Only a canvas pick while the chat is showing sets it. */
  const [chatField, setChatField] = useState<{ slide: number; nodeId: string } | null>(null);
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null);
  const [commentFocusSignal, setCommentFocusSignal] = useState(0);
  const [handledCommentFocusSignal, setHandledCommentFocusSignal] = useState(0);
  const [openRightPanelSignal, setOpenRightPanelSignal] = useState(0);
  const [commentsHidden, setCommentsHidden] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [savingExport, setSavingExport] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [saveDone, setSaveDone] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [platforms, setPlatforms] = useState<string[]>([]);
  const [textSignal, setTextSignal] = useState(0);
  /** The openRightPanelSignal that Fill manually raised (the sheet asks for text focus only for that one). */
  const fillSheetSignal = useRef(0);
  const [leaving, setLeaving] = useState<((leave: boolean) => void) | null>(null);
  // "Use as background" holds the editor still until its save settles (Â§7.2). The ref is the lock (set before anything async); the state redraws.
  const applyingRef = useRef(false);
  /** Revision Studio: the slide hashes the post last saved this session (null: none yet, so only a changed deck is written). */
  const revisionSaved = useRef<string | null>(null);
  /** The error the server gave the last Generate Design save (its code tells whether the variants are out of date). */
  const copyRefusal = useRef<unknown>(null);
  const [applying, setApplying] = useState(false);
  const stage = useRef<CanvasStageHandle>(null);
  const rasterizer = useRef<RasterHandle>(null);
  const fonts = useMemo(() => editorFonts(), []);
  const fontNames = useMemo(() => Object.keys(fonts), [fonts]);

  const deck = history.present;
  // Undo can remove the slide that was added; the active index is clamped to the deck that is stored.
  const at = Math.min(active, Math.max(0, deck.slides - 1));
  // What an apply reads at the moment it starts: the exact history object, and the slide, selection and name it was made from.
  const historyRef = useRef(history);
  historyRef.current = history;
  // A cloned carousel has one base per published slide; a single image or an older instance has one shared base.
  const slideBasesOf = useMemo(() => slideBases(instance, deck), [instance, deck]);
  const base: CanvasDocument = (slideBasesOf[at] ?? slideBasesOf[0])?.document ?? instance.document;
  const manifest = (slideBasesOf[at] ?? slideBasesOf[0])?.manifest ?? instance.manifest;
  const overrides = deck.fields[at] ?? [];
  /** The layers this design's own person added to the active slide (never the revision's). */
  const added = deck.added?.[at] ?? [];
  // The composed document of every slide: the stage, the thumbnails and the export all read these.
  const slideDocs = useMemo(() => composeSlides(instance, deck, applyOverrides), [instance, deck, applyOverrides]);
  const effective = slideDocs[at] ?? base;
  // Reopened after a saved Revision Studio session: what loads is already what the post shows, so it is the saved baseline (once, at mount).
  const savedBaseline = useRef(false);
  if (!savedBaseline.current) {
    savedBaseline.current = true;
    if (postId && instance.revisionStudio?.postJobId === postId && instance.revisionStudio.saved === true) revisionSaved.current = slideDocs.map(slideHash).join(",");
  }
  const slideIds = useMemo(() => slideIdsOf(deck, slideBasesOf.map((b) => b.id)), [deck, slideBasesOf]);
  const slideSizes = useMemo(() => slideDocs.map((d) => ({ width: d.width, height: d.height })), [slideDocs]);
  const selectable = useMemo(() => new Set(manifest.fields.map((f) => f.nodeId)), [manifest]);
  /** Everything the person may move on the stage: the layers of its own and the revision's open ones. A protected layer is in neither set. */
  const movable = useMemo(() => new Set([...added.map((n) => n.id), ...manifest.fields.map((f) => f.nodeId)]), [added, manifest]);
  const selectedId = selection !== null && (selectable.has(selection) || movable.has(selection)) ? selection : null;
  const live = useRef({ at, base, manifest, selection, name });
  live.current = { at, base, manifest, selection, name };

  // The post's channels, for the Export dialog and the Save defaults.
  useEffect(() => {
    // Another post (or none): nothing of the previous one may survive, and a late answer for it is ignored (`live`).
    savedInfo.current = null;
    setPlatforms([]);
    if (!postId) return;
    let live = true;
    fetchJob(postId).then(
      (job) => {
        if (!live) return;
        setPlatforms(job.targets.map((t) => t.account?.platform).filter((p): p is string => Boolean(p)));
        savedInfo.current = snapshotFromJob(postId, job);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [postId]);

  // The post's Basic Information for AI Generate: the Edit Content tab's UNSAVED form when it is open (it answers at once and then pushes
  // every change), else the saved post. A live snapshot always wins over the saved one, so a stale saved value never overrides what
  // the person has typed.
  const savedInfo = useRef<BasicInfoSnapshot | null>(null);
  const liveInfo = useRef<BasicInfoSnapshot | null>(null);
  useEffect(() => {
    liveInfo.current = null;
    if (!postId) return;
    // A closed Edit Content tab (its unsaved edits may be discarded) takes its snapshot back: the saved post speaks again.
    return subscribeBasicInfo(
      postId,
      (s) => {
        liveInfo.current = s;
      },
      () => {
        liveInfo.current = null;
      },
    );
  }, [postId]);
  // Only a snapshot OF this post is ever used (marketingFromSnapshot refuses any other), the live one first, the saved one behind it.
  const postWords = (): MarketingAiContext =>
    marketingFromSnapshot(instance.id, postId, liveInfo.current?.postId === postId ? liveInfo.current : savedInfo.current);
  const hasWords = (m: MarketingAiContext) => Object.keys(m).some((k) => k !== "instanceId" && k !== "postId");
  // The highlighted part of the selected text layer (Inspector reports it). Cleared when the layer or the slide changes; the layout effect
  // runs before the Inspector's own effect, so a new text layer's "select all" is not lost.
  const textRange = useRef<{ layerId: string; start: number; end: number; text: string } | null>(null);
  useLayoutEffect(() => {
    textRange.current = null;
  }, [selectedId, at]);

  // â”€â”€ Saving â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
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
  const autosave = useAutosave<Deck, SaveMeta>({
    item: savedItem,
    value: deck,
    name,
    // The WHOLE deck, every time (not a patch): what the server stores is exactly this, and a field left out is back to the revision's value.
    // `backgroundApply` rides only on the one save that "Use as background" asks for; every other save omits it.
    save: async (id, version, snapshot, meta) => {
      try {
        return await saveInstance(id, { version, overrides: snapshot.doc, name: snapshot.name, ...(meta?.backgroundApply && { backgroundApply: meta.backgroundApply }), ...(meta?.copyApply && { copyApply: meta.copyApply }) });
      } catch (err) {
        // The autosave turns a refusal into a message; Generate Design also needs the API's code to know the candidates are out of date.
        if (meta?.copyApply) copyRefusal.current = err;
        throw err;
      }
    },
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
    if (applyingRef.current) return;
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

  // â”€â”€ Editing: the revision's open fields, and the person's own layers, on the active slide â”€â”€
  /** Replaces the active slide's added layers (a missing list counts as none). One undo step per `key`. */
  const setAdded = (next: CanvasNode[] | ((current: CanvasNode[]) => CanvasNode[]), key?: string) => {
    if (applyingRef.current) return;
    setHistory((h) => {
      const current = h.present;
      const layers = current.added ?? current.fields.map(() => []);
      const list = typeof next === "function" ? next(layers[at] ?? []) : next;
      return commit(h, { ...current, added: layers.map((l, i) => (i === at ? list : l)) }, key);
    });
  };
  // Selection and history moves that hold still while a background apply is being saved.
  const select = (id: string | null) => {
    if (!applyingRef.current) setSelection(id);
  };
  const undoStep = () => {
    if (!applyingRef.current) setHistory(undo);
  };
  const redoStep = () => {
    if (!applyingRef.current) setHistory(redo);
  };
  const sealStep = () => {
    if (!applyingRef.current) setHistory(seal);
  };

  const isAdded = (nodeId: string) => added.some((n) => n.id === nodeId);

  /**
   * Changes one layer through the engine's own rules (a text layer's height, the limits, unknown keys), wherever it
   * lives: a layer of the person's own, or a revision layer the design team opened up. A revision layer's whole new
   * shape becomes its override, so the revision itself is never touched.
   */
  const patchLayer = (nodeId: string, patch: NodePatch, key?: string) => {
    if (applyingRef.current) return;
    const next = updateNode(effective, nodeId, patch).nodes.find((n) => n.id === nodeId);
    if (!next) return;
    if (isAdded(nodeId)) {
      setAdded((cur) => cur.map((n) => (n.id === nodeId ? next : n)), key);
      return;
    }
    setHistory((h) => {
      const current = h.present;
      const list = setOverride(base, manifest, current.fields[at] ?? [], { nodeId, node: next });
      return commit(h, { ...current, fields: current.fields.map((f, i) => (i === at ? list : f)) }, key);
    });
  };

  /**
   * A property change from the inspector. Marketing access is not the person's to set: the key is dropped here, and
   * the server refuses the same change in an override.
   */
  const onPatch = (patch: NodePatch, key: string) => {
    if (!selectedId) return;
    // The design team's metadata (access, Marketing variable, character limit) is never Marketing's to set; the server refuses it too.
    const { permission: _permission, marketingBinding: _binding, maxChars: _max, ...allowed } = patch;
    if (Object.keys(allowed).length === 0) return;
    patchLayer(selectedId, allowed, key);
  };

  /** Replaces an image on the active slide: the file is uploaded and decoded first, so the stage never shows a grey box for it. */
  const onImage = async (nodeId: string, file: File) => {
    if (applyingRef.current) return;
    setUploading(true);
    try {
      const asset = await uploadCanvasAsset(file);
      const image = await loadAsset(asset.id); // by id: an override names its image by id alone
      setImages((m) => new Map(m).set(asset.id, image));
      patchLayer(nodeId, { assetId: asset.id });
    } catch (err) {
      toast.error(canvasProblem(err, "The image could not be replaced."));
    } finally {
      setUploading(false);
    }
  };

  const onReset = (nodeId: string) => {
    if (applyingRef.current) return;
    setHistory((h) => {
      const current = h.present;
      const next = clearOverride(current.fields[at] ?? [], nodeId);
      return commit(h, { ...current, fields: current.fields.map((f, i) => (i === at ? next : f)) });
    });
  };

  const onDelete = (nodeId: string) => {
    if (applyingRef.current || !isAdded(nodeId)) return;
    setAdded((cur) => cur.filter((n) => n.id !== nodeId));
    setSelection(null);
  };

  /** Adds a text layer of the person's own to the active slide. It is drawn over the revision's layers and is not part of it. */
  const addText = () => {
    if (applyingRef.current) return;
    const node = createText(effective);
    const problem = canAdd(effective, node);
    if (problem) return toast.warning(problem);
    setAdded((cur) => [...cur, node]);
    setSelection(node.id);
    setTextSignal((n) => n + 1); // the new text is ready to type over
  };

  // â”€â”€ AI Generate: what the tab reads and writes (always the live slide, never a copy) â”€â”€
  const slideId = slideIds[at];
  const aiCurrent = (t: AiTarget) => {
    const node = nodeById(effective, t.layerId ?? null);
    return { slideId, node, editable: !!node && (isAdded(node.id) || selectable.has(node.id) || movable.has(node.id)) };
  };
  const textOf = (id: string) => {
    const n = nodeById(effective, id);
    return n?.type === "text" ? n.text : undefined;
  };
  const BUSY: AiApplyResult = { ok: false, message: "A background change is being saved. Try again in a moment." };
  const NO_BACKGROUND = "This template has no replaceable background image layer.";

  /**
   * "Use as background" (spec Â§7.2, Â§8.3): the target is only ever the PINNED revision's own eligible image layer (never what was added or
   * changed). Upload, one keyless history step that sets only that layer's assetId, then the save, which tells the server which layer.
   * A save that did not happen puts the exact pre-apply History and selection back (never undo(): commit() cleared the redo list).
   */
  const applyBackground = async (png: Blob): Promise<AiApplyResult> => {
    if (applyingRef.current) return BUSY;
    if (uploading) return { ok: false, message: "An image is still uploading. Try again in a moment." };
    applyingRef.current = true;
    setApplying(true);
    try {
      const before = historyRef.current;
      const { at: slide, base: pinned, manifest: pinnedManifest, selection: priorSelection, name: applyName } = live.current;
      const nodeId = findEligibleMarketingBackground(pinned, pinnedManifest);
      if (!nodeId) return { ok: false, message: NO_BACKGROUND };

      // Pending ordinary edits are saved first through the autosave (its version and its failure/conflict feedback stay as they are), so the
      // apply save only ever adds the background. Any non-true answer (failed, conflict, retrying, throw) stops before an asset is made.
      let flushed = false;
      try {
        flushed = await autosave.flush();
      } catch {
        flushed = false;
      }
      if (!flushed) return { ok: false, message: "Your pending changes couldn't be saved, so the background wasn't changed. Check the save message and try again." };

      let assetId: string;
      try {
        const asset = await uploadCanvasAsset(new File([png], "ai-image.png", { type: "image/png" }));
        const image = await loadAsset(asset.id); // decoded before the override exists, so the stage never draws a grey box
        setImages((m) => new Map(m).set(asset.id, image));
        assetId = asset.id;
      } catch (err) {
        return { ok: false, message: canvasProblem(err, "The image could not be added.") };
      }

      const list = withBackgroundOverride(before.present.fields[slide] ?? [], nodeId, assetId);
      if (!list) return { ok: false, message: "The background can't be changed here." };
      const nextDeck: Deck = { ...before.present, fields: before.present.fields.map((f, i) => (i === slide ? list : f)) };
      const next = commit(before, nextDeck, null);
      historyRef.current = next;
      setHistory(next);

      const outcome = await autosave.saveNow(nextDeck, applyName, { backgroundApply: { slide: slide + 1, nodeId } });
      if (outcome.status === "saved") {
        setSelection(nodeId);
        return { ok: true, message: "Background updated" };
      }
      if (outcome.status === "failed") {
        historyRef.current = before;
        setHistory(before);
        setSelection(priorSelection);
        return { ok: false, message: outcome.message };
      }
      // unknown: the server may hold it, so nothing is rolled back or claimed; the autosave keeps trying.
      return { ok: false, message: "The background was applied here but couldn't be confirmed. Check your connection, then try again or reload the latest version." };
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  };

  /**
   * Generate Design, Keep: the same lock, flush, one keyless history step and save as applyBackground. The step sets ONLY the text of the
   * bound layers (exact values, an empty one included); the save carries `copyApply`, and the server re-checks the post's current
   * Copywriting, the template's layers and every layer's text before it writes. A save that did not happen puts the exact pre-apply History back.
   */
  const applyCopy = async ({ deck: expected, apply, variant }: { deck: unknown; apply: CopyApply; variant: number }): Promise<{ ok: true } | { ok: false; message: string; stale?: boolean }> => {
    if (applyingRef.current) return { ok: false, message: "A change is being saved. Try again in a moment." };
    if (uploading) return { ok: false, message: "An image is still uploading. Try again in a moment." };
    applyingRef.current = true;
    setApplying(true);
    try {
      const before = historyRef.current;
      copyRefusal.current = null;
      if (before.present !== expected) return { ok: false, message: "The design changed after these candidates were made. Generate again." };
      let flushed = false;
      try {
        flushed = await autosave.flush();
      } catch {
        flushed = false;
      }
      if (!flushed) return { ok: false, message: "Your pending changes couldn't be saved, so the text wasn't applied. Check the save message and try again." };

      // Text AND photo come from ONE list of overrides built from the current deck; nothing is committed until every part is ready.
      const fields = applyCopyToFields(slideBasesOf, before.present.fields, apply, { applyOverrides, setOverride });
      if (!fields) return { ok: false, message: "A layer or slide of this design could not be found. Generate again." };
      // The photos are decoded before the step exists, so the stage never draws a grey box for them (and a photo that cannot load stops Keep whole).
      const loaded = new Map<string, HTMLImageElement>();
      for (const p of apply.photos ?? []) {
        if (images.has(p.toAssetId) || loaded.has(p.toAssetId)) continue;
        try {
          loaded.set(p.toAssetId, await loadAsset(p.toAssetId));
        } catch {
          return { ok: false, message: "A photo of this variant could not be loaded, so nothing was applied. Try again." };
        }
      }
      if (loaded.size > 0) setImages((m) => new Map([...m, ...loaded]));
      if (historyRef.current !== before) return { ok: false, message: "The design changed after these candidates were made. Generate again." };
      const nextDeck: Deck = { ...before.present, fields };
      if (sameDeck(nextDeck, before.present)) return { ok: true }; // the layers already show this text and photo
      const next = commit(before, nextDeck, null);
      historyRef.current = next;
      setHistory(next);

      const outcome = await autosave.saveNow(nextDeck, live.current.name, { copyApply: apply });
      if (outcome.status === "saved") {
        toast.success(`Variant ${variant} was applied to the design.`);
        return { ok: true };
      }
      if (outcome.status === "failed") {
        historyRef.current = before;
        setHistory(before);
        const refusal = copyRefusal.current;
        return isStaleError(refusal) ? { ok: false, message: generateProblem(refusal, outcome.message), stale: true } : { ok: false, message: outcome.message };
      }
      // unknown: the server may hold it, so nothing is rolled back or claimed; the autosave keeps trying.
      return { ok: false, message: "The text was applied here but couldn't be confirmed. Check your connection, then reload the latest version." };
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  };

  // What Generate Design checks the saved Copywriting against: the template's pages and how this design's slides map onto them.
  const copyDesign = useMemo<DesignShape>(
    () => ({ format: deck.format, slides: deck.slides, baseSlideIds: deck.baseSlideIds, ...pagesOf(instance, deck.slides) }),
    [instance, deck],
  );
  /** Saves pending changes (changing nothing) and answers the version the server holds: what every AI request of the Studio is made against. */
  const prepareAi = async (): Promise<{ ok: true; version: number; deck: Deck } | { ok: false; message: string }> => {
    if (applyingRef.current) return { ok: false, message: "A change is being saved. Try again in a moment." };
    let flushed = false;
    try {
      flushed = await autosave.flush();
    } catch {
      flushed = false;
    }
    if (!flushed) return { ok: false, message: "Your pending changes couldn't be saved, so no text was generated. Check the save message and try again." };
    return { ok: true, version: autosave.currentVersion() ?? instance.version, deck: historyRef.current.present };
  };
  const generateDesign = useGenerateDesign({
    instanceId: instance.id,
    postId,
    design: copyDesign,
    activeSlide: at + 1,
    currentDeck: () => historyRef.current.present,
    prepare: prepareAi,
    textOf: (slide, nodeId) => {
      const n = nodeById(slideDocs[slide - 1] ?? effective, nodeId);
      return n?.type === "text" ? n.text : undefined;
    },
    imageOf: (slide, nodeId) => {
      const n = nodeById(slideDocs[slide - 1] ?? effective, nodeId);
      return n?.type === "image" ? n.assetId : undefined;
    },
    basicInfo: () => {
      const { instanceId: _i, postId: _p, ...rest } = postWords();
      return Object.keys(rest).length > 0 ? rest : undefined;
    },
    applyCopy,
  });

  // Step 7: every candidate composed from the CURRENT deck (never stored, never in history or autosave): the same text and photo overrides Keep would
  // make, so a thumbnail is exactly what Keep applies. Null for a candidate that cannot be placed on this design.
  const variantsResult = generateDesign.result ?? null;
  const candidateDocs = useMemo<Array<CanvasDocument[] | null>>(() => {
    if (!variantsResult) return [];
    const on = (slide: number) => slideDocs[slide - 1] ?? slideDocs[at];
    const textAt = (slide: number, id: string) => {
      const n = nodeById(on(slide), id);
      return n?.type === "text" ? n.text : undefined;
    };
    const imageAt = (slide: number, id: string) => {
      const n = nodeById(on(slide), id);
      return n?.type === "image" ? n.assetId : undefined;
    };
    return variantsResult.variants.map((_, i) => {
      const apply = buildCopyApply(variantsResult, i, textAt, imageAt);
      const fields = apply && applyCopyToFields(slideBasesOf, deck.fields, apply, { applyOverrides, setOverride });
      return fields ? composeSlides(instance, { ...deck, fields }, applyOverrides) : null;
    });
  }, [variantsResult, slideDocs, slideBasesOf, deck, instance, at, nodeById, applyOverrides, setOverride]);
  const pickedVariant = generateDesign.picked ?? 0;
  const candidateThumbs = useMemo(() => (variantsResult ? variantsResult.variants.map((v, i) => ({ index: v.index, doc: candidateDocs[i]?.[at] ?? null })) : []), [variantsResult, candidateDocs, at]);
  // What the panel's Studio checks say about the chosen candidate: measured on its composed design, locked layers compared with the revision's own.
  const studioChecks = useMemo<StudioChecks | null>(() => {
    const docs = candidateDocs[pickedVariant];
    if (!docs) return null;
    let lockedTotal = 0;
    let lockedUnchanged = 0;
    slideBasesOf.forEach((page, i) => {
      const open = new Set(page.manifest.fields.map((f) => f.nodeId));
      const composed = new Map((docs[i]?.nodes ?? []).map((n) => [n.id, n]));
      for (const n of page.document.nodes) {
        if (open.has(n.id)) continue;
        lockedTotal++;
        if (composed.get(n.id) === n) lockedUnchanged++;
      }
    });
    const size = docs[at] ?? docs[0];
    return size ? { lockedTotal, lockedUnchanged, width: size.width, height: size.height } : null;
  }, [candidateDocs, pickedVariant, slideBasesOf, at]);
  // The candidates' photos are decoded ahead (by id, once each), so a thumbnail never shows a grey box for them.
  useEffect(() => {
    for (const v of variantsResult?.variants ?? []) {
      for (const s of v.slides) {
        const id = s.photo?.assetId;
        if (!id || images.has(id) || tried.current.has(id)) continue;
        tried.current.add(id);
        loadAsset(id).then(
          (img) => setImages((m) => new Map(m).set(id, img)),
          () => toast.warning("A photo of a variant could not be loaded."),
        );
      }
    }
  }, [variantsResult, images, toast]);

  // The bound text fields that are still empty on the design (Step 5's banner). Read from the composed slides, so a manual edit or Keep updates it.
  const readiness = generateDesign.readiness;
  const emptyFields = useMemo(
    () => (readiness && readiness.problems.length === 0 ? emptyMappedFields(readiness, (slide, nodeId) => {
      const n = slideDocs[slide - 1] ? nodeById(slideDocs[slide - 1], nodeId) : undefined;
      return n?.type === "text" ? n.text : undefined;
    }) : []),
    [readiness, slideDocs, nodeById],
  );
  /** Opens the Generate panel (the narrow-screen sheet too). Nothing is asked of the AI until Generate is pressed there. */
  const openGenerate = () => {
    setAssistantView("generate");
    setPanel("assistant");
    setOpenRightPanelSignal((n) => n + 1);
  };

  // ── Fix a field with AI (Step 8) ──
  // The selected field the Assistant may work on: a text layer or the Photo layer the design team opened to Marketing (never a layer of the person's own).
  const fieldNode = selectedId && !isAdded(selectedId) && manifest.fields.some((f) => f.nodeId === selectedId) ? nodeById(effective, selectedId) : undefined;
  const fieldTarget = useMemo<FieldTarget | null>(() => {
    const n = fieldNode;
    if (!n || (n.type !== "text" && !(n.type === "image" && n.marketingBinding === "field_photo"))) return null;
    const label = n.marketingBinding ?? (n.name || n.id);
    if (n.type === "image") return { key: `${at + 1}:${n.id}`, slide: at + 1, nodeId: n.id, kind: "image", label, text: "", limit: null, asWritten: false, assetId: n.assetId };
    // "As written": the layer shows exactly what the saved Copywriting says for it on this slide.
    const written = generateDesign.readiness?.problems.length === 0 ? generateDesign.readiness.slides.find((s) => s.slide === at + 1)?.fields.find((f) => f.layers.some((l) => l.nodeId === n.id))?.value : undefined;
    return { key: `${at + 1}:${n.id}`, slide: at + 1, nodeId: n.id, kind: "text", label, text: n.text, limit: n.maxChars ?? null, asWritten: written !== undefined && written === n.text, assetId: null };
  }, [fieldNode, at, generateDesign.readiness]);
  /** The post's photo each Canvas asset was made from (loaded with the design, or picked in this session). */
  const photoSources = useRef(new Map<string, string>(Object.entries(instance.assetSources ?? {})));
  const noteUsage = generateDesign.noteUsage;
  const fieldAssistant = useFieldAssistant({
    instanceId: instance.id,
    postId: postId ?? null,
    target: fieldTarget,
    currentDeck: () => historyRef.current.present,
    prepare: prepareAi,
    applyText: (text) => {
      const id = fieldTarget?.nodeId;
      if (applyingRef.current || !id) return { ok: false, message: "A change is being saved. Try again in a moment." };
      // The engine decides what a layer may hold (its room); a text it would cut or refuse is never applied half.
      const after = updateNode(effective, id, { text }).nodes.find((n) => n.id === id);
      if (!after || after.type !== "text" || after.text !== text) return { ok: false, message: "The engine can't put this text on the field. Your text is unchanged." };
      patchLayer(id, { text });
      return { ok: true };
    },
    loadPhoto: async (url) => {
      const asset = await supportingAssetToCanvasAsset(postId!, url);
      const image = await loadAsset(asset.id); // by id: an override names its image by id alone
      setImages((m) => new Map(m).set(asset.id, image));
      photoSources.current.set(asset.id, url);
      return asset.id;
    },
    applyPhoto: (assetId) => {
      const id = fieldTarget?.nodeId;
      if (applyingRef.current || !id) return { ok: false, message: "A change is being saved. Try again in a moment." };
      // Only the picture changes (one Undo step): the frame, layout and binding stay. A manual pick has no AI focal point, so the whole photo is shown.
      patchLayer(id, { assetId, fit: "contain", focalPoint: null });
      return { ok: true };
    },
    onUsage: (u) => noteUsage?.(u),
  });
  const openField = () => {
    setAssistantView("field");
    setPanel("assistant");
    setOpenRightPanelSignal((n) => n + 1);
  };
  const openChat = () => {
    setAssistantView("chat");
    setPanel("assistant");
    setOpenRightPanelSignal((n) => n + 1);
  };

  // ── Ask the Assistant (Step 9) ──
  /**
   * Apply / Apply all: the same lock, flush, ONE keyless history step and save as Keep, for text only. Every change is checked first against
   * the design as it is NOW (still the text the suggestion was made from, an open text layer, within its limit, accepted by the engine as written);
   * any failure, or a save that did not happen, leaves the design exactly as it was (the pre-apply History is put back, never undo()).
   */
  const applyChatChanges = async (changes: DesignChatSuggestion[]): Promise<{ ok: true } | { ok: false; message: string }> => {
    if (applyingRef.current) return { ok: false, message: "A change is being saved. Try again in a moment." };
    if (uploading) return { ok: false, message: "An image is still uploading. Try again in a moment." };
    applyingRef.current = true;
    setApplying(true);
    try {
      let flushed = false;
      try {
        flushed = await autosave.flush();
      } catch {
        flushed = false;
      }
      if (!flushed) return { ok: false, message: "Your pending changes couldn't be saved, so nothing was applied. Check the save message and try again." };
      const before = historyRef.current;
      const pages = slideBases(instance, before.present);
      const docs = composeSlides(instance, before.present, applyOverrides);
      let fields = before.present.fields;
      const seen = new Set<string>();
      for (const c of changes) {
        const i = c.slide - 1;
        const page = pages[i];
        const node = docs[i] ? nodeById(docs[i], c.nodeId) : undefined;
        const key = `${c.slide}:${c.nodeId}`;
        if (!page || seen.has(key) || !page.manifest.fields.some((f) => f.nodeId === c.nodeId && f.kind === "text") || node?.type !== "text") return { ok: false, message: `${c.field} can't be changed by the assistant. Nothing was applied.` };
        seen.add(key);
        if (node.text !== c.before) return { ok: false, message: `${c.field} changed after this suggestion was made. Nothing was applied. Ask again.` };
        if ((node.maxChars != null && c.after.length > node.maxChars) || (c.limit !== null && c.after.length > c.limit)) return { ok: false, message: `The new text is over the limit of ${c.field}. Nothing was applied.` };
        const list = fields[i] ?? [];
        const next = setOverride(page.document, page.manifest, list, copyEntry(list.find((o) => o.nodeId === c.nodeId), c.nodeId, c.after));
        // The engine cuts a text to what the design has room for: what it keeps must be exactly what was suggested.
        const shown = nodeById(applyOverrides(page.document, page.manifest, next), c.nodeId);
        if (shown?.type !== "text" || shown.text !== c.after) return { ok: false, message: `The design has no room for this text in ${c.field}. Nothing was applied.` };
        fields = fields.map((f, j) => (j === i ? next : f));
      }
      const nextDeck: Deck = { ...before.present, fields };
      if (sameDeck(nextDeck, before.present)) return { ok: true };
      const next = commit(before, nextDeck, null);
      historyRef.current = next;
      setHistory(next);

      const outcome = await autosave.saveNow(nextDeck, live.current.name);
      if (outcome.status === "saved") {
        toast.success(changes.length === 1 ? `Assistant changed ${changes[0].field}.` : `Assistant changed ${changes.length} fields.`);
        return { ok: true };
      }
      if (outcome.status === "failed") {
        historyRef.current = before;
        setHistory(before);
        return { ok: false, message: outcome.message };
      }
      // unknown: the server may hold it, so nothing is rolled back or claimed; the autosave keeps trying.
      return { ok: false, message: "The change was applied here but couldn't be confirmed. Check your connection, then reload the latest version." };
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  };
  // The field the chat is narrowed to, only while it is still an open text layer of its slide (else the question is about the whole design).
  const chatNode = chatField && slideBasesOf[chatField.slide - 1]?.manifest.fields.some((f) => f.nodeId === chatField.nodeId && f.kind === "text") ? nodeById(slideDocs[chatField.slide - 1], chatField.nodeId) : undefined;
  const chatScope: ChatScope = chatField && chatNode?.type === "text" ? { kind: "field", slide: chatField.slide, nodeId: chatField.nodeId } : { kind: "design" };
  const designChat = useDesignChat({
    instanceId: instance.id,
    postId: postId ?? null,
    scope: chatScope,
    prepare: prepareAi,
    applyChanges: applyChatChanges,
    onUsage: (u) => noteUsage?.(u),
  });
  const photosOf = generateDesign.post?.supportingAssets ?? null;
  const currentPhoto = fieldTarget?.assetId ? (photosOf?.find((a) => a.url === photoSources.current.get(fieldTarget.assetId!)) ?? null) : null;
  const usageExhausted = generateDesign.usage != null && generateDesign.usage.used >= generateDesign.usage.limit;
  /** The toolbar's own short failure: only while the panel is not showing this field (so a quick Shorten from the canvas is never silent). */
  const fieldPanelOpen = panel === "assistant" && assistantView === "field";
  /** Selects the first empty field on its own slide and brings Properties forward with the text box focused. No AI call. */
  const fillManually = () => {
    if (applyingRef.current) return;
    const first = emptyFields[0];
    const fallback = first ? null : manifest.fields.find((f) => f.kind === "text");
    if (!first && !fallback) return;
    if (first) setActive(first.slide - 1);
    setSelection(first ? first.nodeId : fallback!.nodeId);
    setPanel("properties");
    setTextSignal((n) => n + 1);
    fillSheetSignal.current = openRightPanelSignal + 1;
    setOpenRightPanelSignal((n) => n + 1);
  };
  // The narrow-screen sheet mounts its Inspector after the signal above, and a new Inspector ignores an old one: ask again once it is there.
  const onRightSheetReady = (signal: number) => {
    if (signal === fillSheetSignal.current) setTextSignal((n) => n + 1);
  };

  const aiBridge: AiEditorBridge = {
    capture: () => {
      // The highlight counts only for the text it was made on (a layer's text may have changed since).
      const r = textRange.current;
      const selection = r && r.layerId === selectedId && r.text === textOf(r.layerId) ? { start: r.start, end: r.end } : null;
      const words = postWords();
      // Always sent with a selection too: the server only takes a selection from the owner of this design.
      return buildAiCapture({ slideId, nodes: effective.nodes, selectedId, designTitle: name, marketing: hasWords(words) || selection ? words : undefined, selection });
    },
    imageContext: () => {
      const words = postWords();
      return hasWords(words) ? words : undefined;
    },
    checkTarget: (t) => aiTargetCheck(t, aiCurrent(t)),
    checkImageBackground: () => (findEligibleMarketingBackground(base, manifest) ? { valid: true } : { valid: false, reason: NO_BACKGROUND }),
    onApplyImageBackground: async (png) => {
      const result = await applyBackground(png);
      if (result.ok) canvasToast.show(result.message ?? "Background updated");
      return result;
    },
    onApplyToLayer: (t, text) => {
      if (applyingRef.current) return BUSY;
      const check = aiTargetCheck(t, aiCurrent(t));
      if (!check.valid || !t.layerId) return { ok: false, message: check.reason ?? "This layer can't be changed." };
      // A selection replaces only its range of the layer's text (aiTargetCheck just proved the text is still the one it was made on).
      const current = textOf(t.layerId) ?? "";
      const raw = t.selection ? replaceRange(current, t.selection, text) : null;
      // The whole composed text is measured BEFORE cleanText, which cuts at 5000: it would silently drop the text after the selection.
      if (raw !== null && raw.length > textRoom(effective, t.layerId)) return { ok: false, message: "This design has reached its text limit." };
      const clean = cleanText(raw ?? text);
      if (clean.length > textRoom(effective, t.layerId)) return { ok: false, message: "This design has reached its text limit." };
      patchLayer(t.layerId, { text: clean }); // one undo step, wherever the layer lives; the selection is left as it is
      return { ok: true };
    },
    onAddTextLayer: (_t, text) => {
      if (applyingRef.current) return BUSY;
      const clean = cleanText(text);
      const node = createText(effective);
      const problem = canAdd(effective, { ...node, text: clean });
      if (problem) return { ok: false, message: problem };
      // Sized by the engine for this text (updateNode), then added as one undo step; Properties is not brought forward.
      const sized = updateNode({ ...effective, nodes: [...effective.nodes, { ...node, text: "" }] }, node.id, { text: clean }).nodes.find((n) => n.id === node.id) ?? node;
      setAdded((cur) => [...cur, sized]);
      setSelection(node.id);
      return { ok: true };
    },
  };

  /** Adds an imported PNG or SVG as a layer of the person's own: uploaded and decoded first, so it never shows as a grey box. */
  const addImage = async (file: File) => {
    if (applyingRef.current) return;
    const problem = canAdd(effective, createImage(effective, { id: "pending", width: 1, height: 1 }));
    if (problem) return toast.warning(problem);
    setUploading(true);
    try {
      const asset = await uploadCanvasAsset(file);
      const image = await loadAsset(asset.id);
      setImages((m) => new Map(m).set(asset.id, image));
      const node = createImage(effective, { id: asset.id, width: asset.width, height: asset.height, name: file.name.replace(/\.[^.]+$/, "") });
      setAdded((cur) => [...cur, node]);
      setSelection(node.id);
    } catch (err) {
      toast.error(canvasProblem(err, "The image could not be added."));
    } finally {
      setUploading(false);
    }
  };

  /** A finished drag or resize on the stage: a layer of the person's own or a revision layer the design team opened up. */
  const onMove = (nodeId: string, patch: NodePatch) => {
    patchLayer(nodeId, patch);
  };

  /** Appends a slide that starts from the active slide's effective changes. Stops at MAX_SLIDES. */
  const addSlide = () => {
    if (applyingRef.current || deck.format !== "carousel" || deck.slides >= MAX_SLIDES) return;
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
          // The new slide starts with the same layers of the person's own as the one it was cloned from.
          ...(current.added ? { added: [...current.added, [...(current.added[at] ?? [])]] } : {}),
        },
        `add-slide:${added}`,
      );
    });
    setActive(added);
    setSelection(null);
  };

  const selectSlide = (index: number) => {
    if (applyingRef.current) return;
    setActive(index);
    setSelection(null);
  };

  // Stable: CanvasStage reports its live view from a layout effect; identical values keep the previous state object.
  const onViewChange = useCallback((next: CanvasStageView) => {
    setStageView((prev) => (prev && prev.scale === next.scale && prev.x === next.x && prev.y === next.y ? prev : next));
  }, []);

  const hasComments = Boolean(postId) && hasDesignComments(feedback);
  const feedbackComments = feedback.state === "ready" ? feedback.comments : [];
  const pinsAvailable = hasComments && hasMappablePins(feedbackComments, slideIds, slideSizes);

  /** A pin click selects its comment, opens the Comments panel (or narrow sheet) and brings the comment into view. */
  const selectCommentFromPin = (commentId: string) => {
    setSelectedCommentId(commentId);
    setPanel("comments");
    setCommentFocusSignal((n) => n + 1);
    setOpenRightPanelSignal((n) => n + 1);
  };

  /** A list click selects the comment and, when its slide still exists, navigates to it by verified slide id. */
  const selectCommentFromList = (commentId: string) => {
    if (applyingRef.current) return;
    setSelectedCommentId(commentId);
    const comment = feedback.state === "ready" ? feedback.comments.find((c) => c.id === commentId) : undefined;
    const index = comment && comment.slideId !== null ? slideIds.indexOf(comment.slideId) : -1;
    if (index >= 0 && index !== at) {
      setActive(index);
      setSelection(null);
    }
  };

  // â”€â”€ Drawing the slides for Save and Export â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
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
  const saveToDraft = async (finishTo?: string): Promise<boolean> => {
    if (!postId || savingExport || exporting || saveBlocked) return false;
    setSavingExport(true);
    const created: string[] = [];
    try {
      if (!(await autosave.flush())) {
        toast.error("Your latest changes could not be saved yet. Try again.");
        return false;
      }
      // The version the preview is drawn from. If an edit autosaves while the PNGs are being made, the attach
      // refuses with VERSION_CONFLICT instead of storing a preview that claims to be newer than it is.
      const version = autosave.currentVersion() ?? instance.version;
      if (instance.revisionStudio?.postJobId === postId) {
        // A direct-upload revision: the slides ARE the post's uploaded images. Untouched slides write nothing; the server owns the checks.
        const hashes = slideDocs.map(slideHash).join(",");
        const bases = instance.slides?.length ? instance.slides : [{ id: "base", document: instance.document }];
        const pristine = slideDocs.length === bases.length && slideDocs.every((d, i) => slideBasesOf[i].id === bases[i].id && slideHash(d) === slideHash(bases[i].document));
        if (revisionSaved.current === null ? !pristine : hashes !== revisionSaved.current) {
          const drawn = await exportSome(slideDocs.map((_, i) => i), "png");
          const mediaUrls: string[] = [];
          for (let i = 0; i < slideDocs.length; i++) {
            const file = await store(drawn.get(i)!, `revision-${i + 1}.png`);
            created.push(file.mediaUrl);
            mediaUrls.push(file.mediaUrl);
          }
          await saveRevisionStudio(postId, { instanceId: instance.id, mediaUrls });
          revisionSaved.current = hashes;
          toast.success("Design saved to your draft.");
        }
        if (finishTo) router.push(finishTo);
        else setSaveDone(true);
        return true;
      }
      const job = await fetchJob(postId);
      if (job.status !== "draft" || job.approvalStatus === "pending") {
        toast.error("This post is not a plain draft any more. Open it and send it back to Draft first.");
        return false;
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
      // Finish Editing goes straight back to the revision page (it never submits); Save asks Stay / Back.
      if (finishTo) router.push(finishTo);
      else setSaveDone(true);
      return true;
    } catch (err) {
      // The server rolled back, so nothing references these bytes: do not leave them behind.
      void Promise.all(created.map(discardDesignFile));
      toast.error(err instanceof ExportError ? err.message : canvasProblem(err, "The design could not be saved to the draft."));
      return false;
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
      toast.success(SENT_FOR_APPROVAL);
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
      await ensureFonts(documentFonts(effective)).catch(() => {});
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
      if (isTyping(e.target) || applyingRef.current) return; // held still while a background apply is saved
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

  // â”€â”€ What the side panels show â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const rows = useMemo<FieldRow[]>(
    () => [
      // The person's own layers are drawn over the revision's, so they come first (the panel shows the front-most first).
      ...added
        .filter((n) => n.type === "text" || n.type === "image")
        .map((n) => ({ nodeId: n.id, kind: n.type as "text" | "image", name: n.name, changed: false })),
      ...manifest.fields.map((f) => ({
        nodeId: f.nodeId,
        kind: f.kind,
        name: nodeById(base, f.nodeId)?.name ?? f.nodeId,
        changed: overrides.some((o) => o.nodeId === f.nodeId),
      })),
    ],
    [added, manifest, base, overrides, nodeById],
  );

  return (
    <>
      <CanvasShell
        title={name}
        backHref={backHref}
        onRename={rename}
        nameMaxLength={LIMITS.designName.max}
        status={<SaveStatus info={autosave.info} onRetry={autosave.retry} />}
        banner={needsBanner(autosave.info.state) ? <SaveBanner state={autosave.info.state} message={autosave.info.message} onReload={autosave.reload} onRetry={autosave.retry} /> : undefined}
        onBeforeLeave={beforeLeave}
        propertiesSignal={textSignal}
        aiGenerate={aiBridge}
        assistant={
          assistantView === "field" && fieldTarget ? (
            <FieldAssistantPanel
              state={fieldAssistant}
              photos={photosOf}
              photosError={generateDesign.postError ?? null}
              currentPhoto={currentPhoto}
              exhausted={usageExhausted}
              onWholeDesign={() => {
                setChatField(null);
                openChat();
              }}
            />
          ) : assistantView !== "chat" ? (
            <GenerateDesignPanel state={generateDesign} studio={studioChecks} onChat={() => setAssistantView("chat")} />
          ) : (
            <DesignAssistantPanel
              state={designChat}
              scope={chatScope.kind === "field" && chatNode?.type === "text" ? { kind: "field", label: chatNode.marketingBinding ?? (chatNode.name || chatNode.id) } : { kind: "design" }}
              onWholeDesign={() => setChatField(null)}
              onGenerate={() => setAssistantView("generate")}
              usage={generateDesign.usage ?? null}
              multiSlide={deck.slides > 1}
            />
          )
        }
        panel={panel}
        onPanelChange={setPanel}
        openRightPanelSignal={openRightPanelSignal}
        onRightSheetReady={onRightSheetReady}
        comments={
          hasComments ? (
            <StudioComments
              feedback={feedback}
              slideIds={slideIds}
              slideSizes={slideSizes}
              activeSlide={at}
              onSelectSlide={selectSlide}
              onRetry={retryFeedback}
              selectedCommentId={selectedCommentId}
              onSelectComment={selectCommentFromList}
              focusCommentSignal={commentFocusSignal}
              handledFocusSignal={handledCommentFocusSignal}
              onFocusHandled={setHandledCommentFocusSignal}
            />
          ) : undefined
        }
        toolbar={
          <Toolbar
            canUndo={canUndo(history) && !applying}
            canRedo={canRedo(history) && !applying}
            onUndo={undoStep}
            onRedo={redoStep}
            onAdd={(type) => {
              if (type === "text") addText();
            }}
            tools={["text"]}
            onImage={(file) => void addImage(file)}
            uploading={uploading || applying}
            onDeselect={() => select(null)}
            zoom={zoom}
            onZoomIn={() => stage.current?.zoomBy(ZOOM_STEP)}
            onZoomOut={() => stage.current?.zoomBy(1 / ZOOM_STEP)}
            onFit={() => stage.current?.fit()}
          />
        }
        actions={
          <>
            <span className="hidden type-body-r-xs text-muted xl:inline">Based on revision {instance.baseRevision.number}</span>
            {pinsAvailable && (
              <Button
                variant="secondary"
                size="sm"
                title={commentsHidden ? "Show comment pins on the slide" : "Hide comment pins on the slide"}
                onClick={() => setCommentsHidden((hidden) => !hidden)}
                className="focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
              >
                {commentsHidden ? <EyeIcon /> : <EyeOffIcon />}
                <span className="max-sm:sr-only">{commentsHidden ? "Show Comments" : "Hide Comments"}</span>
              </Button>
            )}
            {finishHref && (
              <Button
                size="sm"
                onClick={() => void saveToDraft(finishHref)}
                disabled={savingExport || submitting || exporting || saveBlocked || applying}
                aria-busy={savingExport}
                title="Save the design, attach it to the post and go back to the revision"
              >
                <CheckIcon /> <span className="max-sm:sr-only">Finish Editing</span>
              </Button>
            )}
            {postId ? (
              <Button
                size="sm"
                variant={finishHref ? "secondary" : undefined}
                onClick={() => void saveToDraft()}
                disabled={savingExport || submitting || exporting || saveBlocked || applying}
                aria-busy={savingExport}
                title="Save the design and attach it to the post"
              >
                <SaveIcon /> <span className="max-sm:sr-only">{savingExport ? "Savingâ€¦" : "Save"}</span>
              </Button>
            ) : (
              <SaveDraftAction flush={autosave.flush} disabled={saveBlocked || applying} />
            )}
            {!postId && <ReviewAction designId={instance.id} review={review} flush={autosave.flush} disabled={applying} />}
            {postId ? (
              <Button variant="secondary" size="sm" onClick={() => setExportOpen(true)} disabled={exporting || savingExport || applying} aria-busy={exporting}>
                <DownloadIcon /> <span className="max-sm:sr-only">Export</span>
              </Button>
            ) : (
              <ExportMenu width={effective.width} height={effective.height} busy={exporting || applying} onExport={onExportMenu} />
            )}
          </>
        }
        layers={<FieldsPanel fields={rows} lockedCount={Math.max(0, base.nodes.length - manifest.fields.length)} selectedId={selectedId} onSelect={select} />}
        properties={
          <Inspector
            doc={effective}
            selected={selectedId ? nodeById(effective, selectedId) : undefined}
            onPatch={onPatch}
            onSeal={sealStep}
            onDelete={selectedId && isAdded(selectedId) ? () => onDelete(selectedId) : undefined}
            onReset={selectedId && !isAdded(selectedId) && overrides.some((o) => o.nodeId === selectedId) ? () => onReset(selectedId) : undefined}
            onReplaceImage={selectedId ? (file) => void onImage(selectedId, file) : undefined}
            uploading={uploading}
            focusTextSignal={textSignal}
            fonts={fontNames}
            limits={LIMITS}
            textRoom={selectedId ? textRoom(effective, selectedId) : 0}
            onTextSelection={(r) => {
              textRange.current = r;
            }}
            showPermission={false}
          />
        }
      >
        <div className="flex h-full min-h-0 flex-col">
          {emptyFields.length > 0 && <EmptyFieldsBanner count={emptyFields.length} onGenerate={openGenerate} onFillManually={fillManually} disabled={applying} />}
          <div className="relative min-h-0 flex-1">
            <CanvasStage
              ref={stage}
              mode={applying ? "readonly" : "marketing"}
              selectable={selectable}
              movable={movable}
              doc={effective}
              selectedId={selectedId}
              images={images}
              fonts={fonts}
              loadFonts={ensureFonts}
              onSelect={(id) => {
                select(id !== null && (selectable.has(id) || movable.has(id)) ? id : null);
                // The Assistant tab is open and a field is picked on the canvas: the chat is narrowed to a text field (it stays the chat), the
                // Generate view shows that field's assistant (Step 8; the toolbar's Ask AI does the same).
                const picked = id !== null && panel === "assistant" && !applyingRef.current ? manifest.fields.find((f) => f.nodeId === id) : undefined;
                if (picked) {
                  if (assistantView !== "chat") setAssistantView("field");
                  else if (picked.kind === "text") setChatField({ slide: at + 1, nodeId: picked.nodeId });
                }
              }}
              onChange={onMove} // a layer the person may edit moves; a protected layer is never draggable
              onEditText={(id) => {
                if (applyingRef.current) return;
                setSelection(id);
                setTextSignal((n) => n + 1);
              }}
              onZoomChange={setZoom}
              onViewChange={onViewChange}
              className="absolute inset-0 touch-none overflow-hidden outline-none data-[panning]:cursor-grab"
            />
            {canvasToast.toast}
            {fieldTarget && fieldNode && !applying && !uploading && (
              <FieldMiniToolbar
                target={fieldTarget}
                box={fieldNode}
                view={stageView}
                busy={fieldAssistant.busy !== null}
                exhausted={usageExhausted}
                error={fieldPanelOpen ? null : fieldAssistant.error}
                onAsk={() => openField()}
                onShorten={() => void fieldAssistant.run("shorten_fit")}
                onRewrite={() => {
                  openField();
                  void fieldAssistant.run("alternatives");
                }}
                onPhoto={() => openField()}
              />
            )}
            {hasComments && !commentsHidden && (
              <StudioCommentPins
                comments={feedbackComments}
                slideId={slideIds[at] ?? null}
                doc={effective}
                slideNumber={at + 1}
                view={stageView}
                selectedCommentId={selectedCommentId}
                onSelect={selectCommentFromPin}
              />
            )}
          </div>
          {candidateThumbs.length > 0 && <CandidateStrip engine={engine} candidates={candidateThumbs} picked={pickedVariant} slide={at + 1} images={images} onPick={generateDesign.setPicked} />}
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
