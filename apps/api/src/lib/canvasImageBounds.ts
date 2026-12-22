// Shared raster bounds for Canvas uploads and header-only Figma asset inspection.
export const MAX_IMAGE_SIDE = 8192;
export const MAX_IMAGE_PIXELS = 40_000_000;

/** True for whole-number dimensions >= 1 within the side and total-pixel caps. */
export function withinImageBounds(width: unknown, height: unknown): boolean {
  return (
    typeof width === "number" && typeof height === "number" &&
    Number.isInteger(width) && Number.isInteger(height) &&
    width >= 1 && height >= 1 &&
    width <= MAX_IMAGE_SIDE && height <= MAX_IMAGE_SIDE &&
    width * height <= MAX_IMAGE_PIXELS
  );
}
