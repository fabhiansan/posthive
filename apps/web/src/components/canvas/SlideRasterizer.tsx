"use client";

import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import type { CanvasDocument, CanvasStageHandle } from "posthive-canvas";
import { documentFonts, ensureFonts } from "@/lib/canvas";
import type { CanvasEngine } from "./useCanvasBootstrap";

export type RasterHandle = {
  /** Draws the named slides, at their own size, and returns one blob per index. */
  draw(indices: readonly number[], format: "png" | "jpeg"): Promise<Map<number, Blob>>;
};

// The stages mount a frame or two after the indices are set; drawing before that has no handle to draw from.
const waitForStages = () => new Promise<void>((resolve) => setTimeout(resolve, 120));

/**
 * The one place a composed slide becomes a PNG or JPEG: the Studio's preview Save, its Export, and the background
 * submission all draw here, so they produce the same files. The staging area is moved off the viewport rather than
 * hidden with `display: none`, which would give the canvas no size and draw it blank.
 */
export const SlideRasterizer = forwardRef<RasterHandle, { engine: CanvasEngine; docs: readonly CanvasDocument[]; images: ReadonlyMap<string, HTMLImageElement>; fonts: Readonly<Record<string, string>> }>(
  function SlideRasterizer({ engine, docs, images, fonts }, ref) {
    const { CanvasStage } = engine;
    const [render, setRender] = useState<readonly number[] | null>(null);
    const stages = useRef<Array<CanvasStageHandle | null>>([]);

    useImperativeHandle(ref, () => ({
      async draw(indices, format) {
        // The stages mount only now, so their own loader starts too late for exportStage's fonts.ready.
        const families = new Set<string>();
        for (const i of indices) for (const family of documentFonts(docs[i])) families.add(family);
        await ensureFonts([...families]).catch(() => {});
        stages.current = [];
        setRender([...indices]);
        await waitForStages();
        const out = new Map<number, Blob>();
        try {
          for (const i of indices) {
            const handle = stages.current[i];
            if (!handle) throw new Error("The design could not be drawn.");
            out.set(i, await handle.exportImage({ format, multiplier: 1 }));
          }
          return out;
        } finally {
          setRender(null);
        }
      },
    }));

    if (!render) return null;
    return (
      <div aria-hidden className="pointer-events-none fixed top-0 left-[-10000px]">
        {render.map((i) => {
          const doc = docs[i];
          return (
            <div key={i} style={{ width: doc.width, height: doc.height }}>
              <CanvasStage
                ref={(handle) => {
                  stages.current[i] = handle;
                }}
                mode="readonly"
                doc={doc}
                selectedId={null}
                images={images}
                fonts={fonts}
                loadFonts={ensureFonts}
                onSelect={() => {}}
                onChange={() => {}}
                className="size-full"
              />
            </div>
          );
        })}
      </div>
    );
  },
);
