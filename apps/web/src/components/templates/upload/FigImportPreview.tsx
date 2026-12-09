"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { CanvasDocument } from "posthive-canvas";
import { Spinner } from "@/components/Spinner";
import { assetIdsOf, loadEngine, type CanvasEngine } from "@/components/canvas/useCanvasBootstrap";
import { cn } from "@/lib/cn";
import { designDeck, documentFonts, editorFonts, ensureFonts, loadEditorFonts, loadImportAsset, thumbBox, type CanvasDeck } from "@/lib/canvas";

const MAIN_ART_PX = 512; // the old preview's max-h-[32rem], now the height of the artboard itself
const STAGE_MARGIN = 48; // CanvasStage insets the artboard by this much on every side when it fits it to its host

/** The decoded images of ONE import session. Dropped when the import changes or the preview unmounts. */
interface ImageCache {
  importId: string;
  images: Map<string, HTMLImageElement>;
  pending: Map<string, Promise<void>>;
}

interface Ready {
  art: CanvasDocument | CanvasDeck;
  images: ReadonlyMap<string, HTMLImageElement>;
}

/**
 * The Review screen's preview: what the import would save, drawn by the same Konva engine as Studio, read-only (no selection,
 * no handles, no zoom, pointer events off). `art` is the API's imported document (v1 for one frame, v2 deck for several);
 * `null` means the answer is still on its way. Stays mounted across selection changes so the decoded images (one fetch per
 * hash per import) are reused; they go when `importId` changes or on unmount.
 * Ready = engine loaded + every font of every slide loaded + every image of `art` settled (a failed one stays a grey box).
 */
export function FigImportPreview({ importId, art, frameIds, nameOf }: {
  importId: string;
  art: CanvasDocument | CanvasDeck | null;
  /** Slide order of `art`. */
  frameIds?: readonly string[];
  nameOf?(frameId: string): string | undefined;
}) {
  const [engine, setEngine] = useState<CanvasEngine | null>(null);
  const [engineFailed, setEngineFailed] = useState(false);
  const [ready, setReady] = useState<Ready | null>(null);
  const [viewed, setViewed] = useState<string | null>(null);
  const cache = useRef<ImageCache | null>(null);

  useEffect(() => {
    let live = true;
    loadEngine().then((e) => live && setEngine(e), () => live && setEngineFailed(true));
    return () => { live = false; };
  }, []);

  // The cache lives exactly as long as the mounted preview of one import.
  useEffect(() => () => { cache.current = null; }, []);

  const deck = useMemo(() => (art ? designDeck(art, 1) : null), [art]);

  useEffect(() => {
    if (!engine || !art || !deck) return;
    if (cache.current?.importId !== importId) cache.current = { importId, images: new Map(), pending: new Map() };
    const mine = cache.current;
    let live = true;
    const image = (hash: string) => {
      if (mine.images.has(hash)) return Promise.resolve();
      let request = mine.pending.get(hash);
      if (!request) {
        request = loadImportAsset(importId, hash).then(
          (img) => { mine.images.set(hash, img); },
          () => { mine.pending.delete(hash); }, // a missing image is a grey box, never a blocked preview; a later response may try again
        );
        mine.pending.set(hash, request);
      }
      return request;
    };
    const fonts = [...new Set(deck.slides.flatMap(documentFonts))];
    void Promise.all([loadEditorFonts().catch(() => {}), ensureFonts(fonts).catch(() => {}), ...assetIdsOf(art).map(image)]).then(() => {
      if (live) setReady({ art, images: new Map(mine.images) });
    });
    return () => { live = false; };
  }, [engine, importId, art, deck]);

  const slideIds = deck && frameIds && frameIds.length === deck.slides.length ? frameIds : deck?.slideIds ?? [];
  const active = Math.max(0, viewed ? slideIds.indexOf(viewed) : 0);
  const showing = engine && deck && ready?.art === art ? { engine, deck, images: ready.images } : null;
  const fonts = useMemo(() => (engine ? editorFonts() : {}), [engine]);

  // The strip: a stable select, and thumbnails mounted lazily, one per animation frame, once seen near the strip's viewport. A mounted one stays
  // (the set only grows) so scrolling back never remounts; it is keyed by the deck and the import, so a new answer starts empty.
  const slideIdsRef = useRef(slideIds);
  slideIdsRef.current = slideIds;
  const select = useCallback((i: number) => setViewed(slideIdsRef.current[i] ?? null), []);
  const list = useRef<HTMLUListElement>(null);
  const [mounted, setMounted] = useState<{ deck: CanvasDeck; importId: string; set: ReadonlySet<number> } | null>(null);
  const stripDeck = showing && showing.deck.slides.length > 1 ? showing.deck : null;
  const mountedSet = mounted && mounted.deck === stripDeck && mounted.importId === importId ? mounted.set : NONE;

  useEffect(() => {
    const root = list.current;
    if (!stripDeck || !root) return;
    const count = stripDeck.slides.length;
    const seen = new Set<number>(); // queued or mounted by this run
    const queue: number[] = [];
    let frame = 0;
    const pump = () => {
      frame = 0;
      const i = queue.shift();
      if (i !== undefined) {
        setMounted((prev) => {
          const base = prev && prev.deck === stripDeck && prev.importId === importId ? prev.set : NONE;
          return base.has(i) ? prev : { deck: stripDeck, importId, set: new Set(base).add(i) };
        });
      }
      if (queue.length) frame = requestAnimationFrame(pump);
    };
    const enqueue = (i: number) => {
      if (seen.has(i)) return;
      seen.add(i);
      queue.push(i);
      if (!frame) frame = requestAnimationFrame(pump);
    };
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === "undefined") {
      for (let i = 0; i < count; i++) enqueue(i); // no observer (jsdom): every thumbnail, still one per frame
    } else {
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          enqueue(Number((entry.target as HTMLElement).dataset.index));
          observer?.unobserve(entry.target);
        }
      }, { root, rootMargin: "100px" });
      for (const li of root.children) observer.observe(li);
    }
    return () => {
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [stripDeck, importId]);

  if (engineFailed) return <div data-state="loading" role="alert" className="rounded-xl bg-neutral-50 p-4 type-body-r-s text-red-600">The preview could not be drawn.</div>;

  return (
    <div data-state={showing ? "ready" : "loading"} className="contents">
      <div aria-live="polite" className="flex min-h-80 items-center justify-center rounded-xl bg-neutral-50 p-4">
        {showing ? (
          <MainSlide showing={showing} index={active} label={`Preview of ${nameOf?.(slideIds[active] ?? "") ?? `slide ${active + 1}`}`} fonts={fonts} />
        ) : (
          <p role="status" className="flex items-center gap-2 type-body-r-s text-muted"><Spinner size="sm" label="Drawing the preview" /> Drawing the preview…</p>
        )}
      </div>
      {showing && stripDeck && (
        <ul ref={list} aria-label="Frames to import" className="flex gap-2 overflow-x-auto p-1">
          {showing.deck.slides.map((slide, i) => (
            <Thumb
              key={slideIds[i] ?? i}
              engine={showing.engine}
              slide={slide}
              images={showing.images}
              fonts={fonts}
              name={nameOf?.(slideIds[i] ?? "")}
              index={i}
              onSelect={select}
              selected={i === active}
              mounted={mountedSet.has(i)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** One strip entry. Every prop is stable across selection changes except `selected` (and `mounted` once), so a selection re-renders two of these. */
const Thumb = memo(function Thumb({ engine, slide, images, fonts, name, index, onSelect, selected, mounted }: {
  engine: CanvasEngine;
  slide: CanvasDocument;
  images: ReadonlyMap<string, HTMLImageElement>;
  fonts: Record<string, string>;
  name: string | undefined;
  index: number;
  onSelect(index: number): void;
  selected: boolean;
  /** False draws an empty host of the same size: the live stage is only paid for once the thumbnail has been near the viewport. */
  mounted: boolean;
}) {
  const { CanvasStage, MIN_ZOOM } = engine;
  const box = thumbBox(slide, MIN_ZOOM);
  return (
    <li data-index={index} className="shrink-0">
      <button
        type="button"
        aria-label={`Slide ${index + 1}`}
        title={name}
        aria-pressed={selected}
        onClick={() => onSelect(index)}
        className={cn("flex flex-col items-center gap-1 rounded-lg border bg-surface p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/40", selected ? "border-2 border-brand-500" : "border-border")}
      >
        {/* The stage always fits at its minimum zoom in a host this small, so a host of exactly doc * MIN_ZOOM shows the whole slide. */}
        <span className="block h-(--th) w-(--tw) overflow-hidden bg-neutral-100" style={{ "--tw": `${box.width}px`, "--th": `${box.height}px` } as CSSProperties}>
          {mounted && <CanvasStage mode="readonly" doc={slide} selectedId={null} images={images} fonts={fonts} loadFonts={ensureFonts} onSelect={noop} onChange={noop} className="pointer-events-none size-full" />}
        </span>
        <span className="type-body-r-xs text-muted">{index + 1}</span>
      </button>
    </li>
  );
});

const noop = () => {};
const NONE: ReadonlySet<number> = new Set();

function MainSlide({ showing, index, label, fonts }: { showing: { engine: CanvasEngine; deck: CanvasDeck; images: ReadonlyMap<string, HTMLImageElement> }; index: number; label: string; fonts: Record<string, string> }) {
  const { CanvasStage } = showing.engine;
  const doc = showing.deck.slides[Math.min(index, showing.deck.slides.length - 1)];
  // The stage fits the artboard inside its host minus a 48px margin, so the host is the artboard at MAIN_ART_PX tall plus that margin,
  // and keeps that aspect ratio when the column is narrower.
  const boxW = (MAIN_ART_PX * doc.width) / doc.height + STAGE_MARGIN * 2;
  const boxH = MAIN_ART_PX + STAGE_MARGIN * 2;
  return (
    <div
      role="img"
      aria-label={label}
      className="aspect-(--ar) w-full max-w-(--mw) overflow-hidden rounded-sm lg:max-h-[calc(100dvh-44rem)]" // keeps the thumbnail strip above the fold; the stage letterboxes
      style={{ "--ar": `${boxW} / ${boxH}`, "--mw": `${boxW}px` } as CSSProperties}
    >
      <CanvasStage mode="readonly" doc={doc} selectedId={null} images={showing.images} fonts={fonts} loadFonts={ensureFonts} onSelect={() => {}} onChange={() => {}} className="pointer-events-none size-full" />
    </div>
  );
}
