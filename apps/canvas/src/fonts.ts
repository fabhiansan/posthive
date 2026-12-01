/**
 * The one catalogue of text faces the Canvas engine can store and draw. The web reads it for the Inspector and
 * loads Google faces on demand; the API repeats the NAMES in its own strict schema (apps/api/src/lib/canvas.ts)
 * because it cannot import this package. Keep both lists identical.
 *
 * Built-ins (Inter, Barlow) are served by next/font in the web app; everything else comes from Google Fonts,
 * one stylesheet per family, only when a document actually uses it.
 */

export interface CanvasFont {
  name: string;
  weights: readonly string[];
  google: boolean;
}

export const CANVAS_FONT_WEIGHTS = ["400", "500", "600", "700"] as const;

/** Alphabetical by name so the Inspector and the API mirror stay in the same order. */
export const CANVAS_FONTS: readonly CanvasFont[] = [
  { name: "Anton", weights: ["400"], google: true },
  { name: "Archivo", weights: ["400", "500", "600", "700"], google: true },
  { name: "Barlow", weights: ["400", "500", "600"], google: false },
  { name: "Bebas Neue", weights: ["400"], google: true },
  { name: "Bitter", weights: ["400", "500", "600", "700"], google: true },
  { name: "Comfortaa", weights: ["400", "500", "600", "700"], google: true },
  { name: "Crimson Pro", weights: ["400", "500", "600", "700"], google: true },
  { name: "DM Sans", weights: ["400", "500", "600", "700"], google: true },
  { name: "Figtree", weights: ["400", "500", "600", "700"], google: true },
  { name: "Fira Code", weights: ["400", "500", "600", "700"], google: true },
  { name: "Fredoka", weights: ["400", "500", "600", "700"], google: true },
  { name: "IBM Plex Mono", weights: ["400", "500", "600", "700"], google: true },
  { name: "Inter", weights: ["400", "500", "600", "700"], google: false },
  { name: "JetBrains Mono", weights: ["400", "500", "600", "700"], google: true },
  // the old brand face: no longer built in, still offered, and loaded on demand like any Google family
  { name: "KoHo", weights: ["400", "500", "600"], google: true },
  { name: "Libre Baskerville", weights: ["400", "700"], google: true },
  { name: "Lora", weights: ["400", "500", "600", "700"], google: true },
  { name: "Manrope", weights: ["400", "500", "600", "700"], google: true },
  { name: "Merriweather", weights: ["400", "700"], google: true },
  { name: "Montserrat", weights: ["400", "500", "600", "700"], google: true },
  { name: "Outfit", weights: ["400", "500", "600", "700"], google: true },
  { name: "Playfair Display", weights: ["400", "500", "600", "700"], google: true },
  { name: "Plus Jakarta Sans", weights: ["400", "500", "600", "700"], google: true },
  { name: "Poppins", weights: ["400", "500", "600", "700"], google: true },
  { name: "Righteous", weights: ["400"], google: true },
  { name: "Roboto", weights: ["400", "500", "600", "700"], google: true },
  { name: "Rubik", weights: ["400", "500", "600", "700"], google: true },
  { name: "Sora", weights: ["400", "500", "600", "700"], google: true },
  { name: "Source Serif 4", weights: ["400", "500", "600", "700"], google: true },
  { name: "Space Grotesk", weights: ["400", "500", "600", "700"], google: true },
  { name: "Space Mono", weights: ["400", "700"], google: true },
  { name: "Work Sans", weights: ["400", "500", "600", "700"], google: true },
];

export const CANVAS_FONT_NAMES: readonly string[] = CANVAS_FONTS.map((font) => font.name);

/** The weights a family really ships (400 for a name we do not know). */
export function fontWeights(name: string): readonly string[] {
  return CANVAS_FONTS.find((font) => font.name === name)?.weights ?? ["400"];
}

/** The `family=` value of a Google Fonts CSS2 request, e.g. `DM+Sans:wght@400;500`. */
export function googleFontQuery(font: CanvasFont): string {
  return `${encodeURIComponent(font.name).replace(/%20/g, "+")}:wght@${font.weights.join(";")}`;
}
