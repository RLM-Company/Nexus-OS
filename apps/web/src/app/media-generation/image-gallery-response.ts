import type { MediaJob } from "./media-panel";
import { parseMediaJobListResponse } from "./media-job-response";

export type GalleryImage = MediaJob & {
  gallery_title?: string;
  gallery_version?: number;
  gallery_favorite?: boolean;
  source_chat_id?: string;
  kind: "image";
  status: "done";
  asset: NonNullable<MediaJob["asset"]>;
};

/** Fail visibly on a broken response rather than pretending the library is empty. */
export function parseImageGallery(value: unknown): GalleryImage[] {
  const items = parseMediaJobListResponse(value);
  const seen = new Set<string>();
  for (const item of items) {
    const meta = item as GalleryImage;
    if (
      (meta.gallery_title !== undefined &&
        (typeof meta.gallery_title !== "string" || meta.gallery_title.length > 240)) ||
      (meta.gallery_favorite !== undefined && typeof meta.gallery_favorite !== "boolean") ||
      (meta.gallery_version !== undefined &&
        (!Number.isSafeInteger(meta.gallery_version) || meta.gallery_version < 0)) ||
      (meta.source_chat_id !== undefined &&
        (typeof meta.source_chat_id !== "string" ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(meta.source_chat_id)))
    )
      throw Error("Invalid gallery metadata");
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
