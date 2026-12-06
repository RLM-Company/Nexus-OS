import type { MediaJob } from "./media-panel";
import { parseMediaJobListResponse } from "./media-job-response";

export type GalleryImage = MediaJob & {
  kind: "image";
  status: "done";
  asset: NonNullable<MediaJob["asset"]>;
};

/** Fail visibly on a broken response rather than pretending the library is empty. */
export function parseImageGallery(value: unknown): GalleryImage[] {
  const items = parseMediaJobListResponse(value);
  const seen = new Set<string>();
  for (const item of items) {
    const asset = item.asset;
    if (
      item.kind !== "image" ||
      item.status !== "done" ||
      typeof item.created_at !== "string" ||
      !Number.isFinite(Date.parse(item.created_at)) ||
      !asset ||
      !Number.isSafeInteger(asset.bytes) ||
      asset.bytes <= 0 ||
      !(
        (asset.mime === "image/png" && asset.extension === "png") ||
        (asset.mime === "image/jpeg" && asset.extension === "jpg") ||
        (asset.mime === "image/webp" && asset.extension === "webp")
      ) ||
      [asset.width, asset.height].some(
        (size) => size !== undefined && (!Number.isSafeInteger(size) || size <= 0)
      ) ||
      seen.has(item.id)
    )
      throw new Error("Invalid image gallery response");
    seen.add(item.id);
  }
  return items as GalleryImage[];
}
