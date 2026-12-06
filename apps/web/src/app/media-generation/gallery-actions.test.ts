import { describe, expect, it } from "vitest";
import { galleryActionsAvailable } from "./gallery-actions";
import type { GalleryImage } from "./image-gallery-response";

const image = {
  id: "job-1",
  kind: "image",
  status: "done",
  created_at: "2026-12-06T10:00:00Z",
  asset: { mime: "image/png", extension: "png", bytes: 2048 }
} as GalleryImage;

describe("gallery action availability", () => {
  it("disables download and reference when the backing preview failed", () => {
    expect(galleryActionsAvailable(image, false)).toBe(false);
  });
  it("enables actions for a healthy record with a loaded preview", () => {
    expect(galleryActionsAvailable(image, true)).toBe(true);
  });
  it("never enables actions for metadata without an asset", () => {
    expect(
      galleryActionsAvailable({ ...image, asset: undefined } as unknown as GalleryImage, true)
    ).toBe(false);
  });
});
