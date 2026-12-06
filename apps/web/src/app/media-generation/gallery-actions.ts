import type { GalleryImage } from "./image-gallery-response";

/**
 * A gallery record can outlive its backing file. Preview failure is the only
 * reliable signal available in the browser; while it is active, download and
 * reference actions must not be offered, because they would operate on a
 * missing or corrupted asset.
 */
export function galleryActionsAvailable(image: GalleryImage, previewOk: boolean): boolean {
  if (!previewOk) return false;
  return Boolean(image.asset && image.asset.bytes > 0 && image.asset.extension);
}
