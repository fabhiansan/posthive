"use client";

import type { DesignTemplate } from "@/lib/templates";
import { TemplateCover } from "./TemplateCover";

const PLACEHOLDER = "aspect-8/7"; // the tile every template has, so an empty or loading cover looks like the rest of the grid

/**
 * The cover of a library card, always the same 8/7 rectangle. The persisted Studio snapshot of the latest revision fills it; a
 * template with no snapshot yet keeps the usual padded tile. There is no second renderer: a draft only gets a picture once a
 * revision has been published from Canvas Studio.
 */
export function TemplateCardCover({ template }: { template: DesignTemplate }) {
  if (template.canvasPreviewUrls?.[0]) return <TemplateCover template={template} className={PLACEHOLDER} fill />;
  return <TemplateCover template={template} className={PLACEHOLDER} />;
}
