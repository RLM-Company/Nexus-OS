import { describe, expect, it } from "vitest";
import { paginateMeasured } from "../src/documents-v2-pagination.js";
import { textBoundary } from "../src/documents-v2-formatting.js";

describe("measured document pagination", () => {
  it("preserves complete text and row ranges with explicit breaks", () => {
    const text = "A😀BCD";
    const pages = paginateMeasured(
      [
        {
          key: "text",
          length: text.length,
          split: true,
          boundary: (offset) => textBoundary(text, offset)
        },
        { key: "break", length: 0, split: false, breakBefore: true },
        { key: "table", length: 5, split: true }
      ],
      3,
      ({ start, end }) => end - start
    );
    expect(
      pages
        .flatMap((page) => page.fragments)
        .filter((f) => f.key === "text")
        .map((f) => text.slice(f.start, f.end))
        .join("")
    ).toBe(text);
    expect(
      pages
        .flatMap((page) => page.fragments)
        .filter((f) => f.key === "table")
        .reduce((n, f) => n + f.end - f.start, 0)
    ).toBe(5);
    expect(pages.every((p) => !p.overflow)).toBe(true);
    expect(pages.length).toBe(4);
  });
  it("flags oversized unsplittable items and rejects unbounded layouts", () => {
    const pages = paginateMeasured([{ key: "image", length: 1, split: false }], 10, () => 11);
    expect(pages[0]?.overflow).toBe(true);
    expect(pages[0]?.fragments).toEqual([{ key: "image", start: 0, end: 1 }]);
    expect(() => paginateMeasured([], 0, () => 0)).toThrow("LAYOUT_LIMIT");
    expect(() =>
      paginateMeasured(
        Array.from({ length: 201 }, (_, i) => ({
          key: String(i),
          length: 0,
          split: false,
          breakBefore: true
        })),
        10,
        () => 0
      )
    ).toThrow("LAYOUT_PAGE_LIMIT");
  });
});
