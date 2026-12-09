import { canvasDeck, canvasDocument, firstIssue } from "../canvas.js";
import type { CanvasDeckJson, CanvasDocumentJson } from "../canvas.js";
import { finalizeImportDocument } from "./convert.js";
import { FigNativeError } from "./types.js";
import type { ConversionPlan, ImportWarning } from "./types.js";

/** A saved design travels in a PUT body capped at 1 MB; a deck bigger than this could be imported but never saved again. */
export const MAX_DECK_BYTES = 900_000;

export interface ImportArt {
  /** Exactly what convert stores: a v1 document for one plan, a v2 carousel deck for two or more. */
  art: CanvasDocumentJson | CanvasDeckJson;
  /** The finalized slides (or the one document), in plan order. */
  documents: CanvasDocumentJson[];
  /** Every warning, slide-labelled for a deck, store failures last. Not capped. */
  warnings: ImportWarning[];
  /** The rows made after each plan's own warnings (an image left out), plus the store failures. */
  added: ImportWarning[];
  nodeCount: number;
  /** The deck's slide ids, in order. Empty for a single frame. */
  slideIds: string[];
}

export const imageStoreFailed = (hash: string): ImportWarning => ({
  code: "image-store-failed",
  message: `Image ${hash.slice(0, 8)} could not be stored and was left out.`,
});

/**
 * The one place that turns plans into the stored document: swap image hashes for `assetIds`, label warnings, validate the v1
 * document or v2 deck, apply the deck size cap. Convert calls it with real asset ids, preview with each hash as its own id.
 * Throws FigNativeError (FIG_CONVERT_FAILED, DECK_TOO_LARGE); the caller owns any cleanup.
 */
export function buildImportArt(plans: ConversionPlan[], assetIds: ReadonlyMap<string, string>, storeWarnings: ImportWarning[] = []): ImportArt {
  if (plans.length === 0) throw new FigNativeError("FIG_CONVERT_FAILED", 422, "There is no frame to import.");
  const multi = plans.length > 1;
  const finalized = plans.map((plan) => finalizeImportDocument(plan, assetIds));
  const label = (list: ImportWarning[], i: number) => (multi ? list.map((w) => ({ ...w, message: `Slide ${i + 1}: ${w.message}` })) : list);
  const documents = finalized.map((item) => item.document);
  const warnings = [...finalized.flatMap((item, i) => label(item.warnings, i)), ...storeWarnings];
  const added = [...finalized.flatMap((item, i) => item.warnings.slice(plans[i].warnings.length)), ...storeWarnings];

  if (multi) {
    // Figma ids hold ":" and are not valid Canvas ids, so the slides get server-made ids in order.
    const slideIds = plans.map((_, i) => `slide-${i + 1}`);
    const parsed = canvasDeck.safeParse({ schemaVersion: 2, format: "carousel", slides: documents, slideIds });
    if (!parsed.success) throw new FigNativeError("FIG_CONVERT_FAILED", 422, `The converted design is not valid: ${firstIssue(parsed.error).message}`);
    if (Buffer.byteLength(JSON.stringify(parsed.data)) > MAX_DECK_BYTES) {
      throw new FigNativeError("DECK_TOO_LARGE", 422, `These ${plans.length} frames make a design that is too large to save. Import fewer frames.`);
    }
    const nodeCount = parsed.data.slides.reduce((sum, slide) => sum + slide.nodes.length, 0);
    return { art: parsed.data, documents: parsed.data.slides, warnings, added, nodeCount, slideIds };
  }
  const parsed = canvasDocument.safeParse(documents[0]);
  if (!parsed.success) throw new FigNativeError("FIG_CONVERT_FAILED", 422, `The converted design is not valid: ${firstIssue(parsed.error).message}`);
  return { art: parsed.data, documents: [parsed.data], warnings, added, nodeCount: parsed.data.nodes.length, slideIds: [] };
}
