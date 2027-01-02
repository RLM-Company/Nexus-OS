import { describe, expect, it } from "vitest";
import { parseImageGallery } from "./image-gallery-response";

const image = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "image",
  status: "done",
  created_at: "2026-12-06T09:00:00Z",
  error_code: null,
  asset: { mime: "image/png", extension: "png", bytes: 120, width: 40, height: 30 }
};
describe("image gallery response boundary", () => {
  it("accepts an empty library and older images without geometry", () => {
    expect(parseImageGallery({ items: [] })).toEqual([]);
    expect(
      parseImageGallery({
        items: [
          image,
          {
            ...image,
            id: "00000000-0000-4000-8000-000000000002",
            asset: { mime: "image/jpeg", extension: "jpg", bytes: 50 }
          }
        ]
      })
    ).toHaveLength(2);
  });
  it("does not turn a malformed, partial, duplicated or non-image response into an empty library", () => {
    for (const value of [
      null,
      {},
      { items: null },
      { items: [null] },
      { items: [image, image] },
      { items: [{ ...image, status: "running" }] },
      { items: [{ ...image, kind: "video" }] },
      { items: [{ ...image, created_at: "invalid" }] }
    ])
      expect(() => parseImageGallery(value)).toThrow();
  });
  it("rejects unsafe or inconsistent asset metadata", () => {
    for (const asset of [
      null,
      {},
      { ...image.asset, bytes: 0 },
      { ...image.asset, bytes: Infinity },
      { ...image.asset, width: -1 },
      { ...image.asset, extension: "html" },
      { ...image.asset, mime: "image/svg+xml" }
    ])
      expect(() => parseImageGallery({ items: [{ ...image, asset }] })).toThrow();
  });
});

it("rejects malformed links and metadata from gallery responses", () => {
  for (const fields of [
    { source_chat_id: "x&project=y" },
    { gallery_favorite: "false" },
    { gallery_title: 12 },
    { gallery_version: -1 }
  ]) {
    expect(() => parseImageGallery({ items: [{ ...image, ...fields }] })).toThrow();
  }
});
