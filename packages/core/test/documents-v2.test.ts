import { describe, expect, it } from "vitest";
import type { DocumentsV2, DocumentsV2Anchor, DocumentsV2Coverage } from "@cosmora/contracts";
import {
  summarizeDocumentsV2Coverage,
  validateDocumentsV2,
  verifyDocumentsV2Anchor
} from "../src/documents-v2.js";

const anchor: DocumentsV2Anchor = {
  source_id: "book",
  source_revision: 1,
  page: 2901,
  fragment_id: "f1",
  fragment_sha256: "a".repeat(64),
  start_utf16: 2,
  end_utf16: 9,
  quote: "договор"
};
const fragment = { ...anchor, text: "😀договор" };
const document: DocumentsV2 = {
  format: "kosmora.document.v2",
  id: "doc",
  revision: 1,
  title: "Test",
  page_layout: {
    width_mm: 210,
    height_mm: 297,
    margin_top_mm: 20,
    margin_bottom_mm: 20,
    margin_left_mm: 20,
    margin_right_mm: 20
  },
  default_style: {
    font_family: "Times New Roman",
    font_pt: 14,
    line_spacing: 1.5,
    first_line_mm: 12.5,
    alignment: "justify"
  },
  formatting_locked: true,
  styles: [],
  blocks: [{ id: "p1", kind: "paragraph", text: "Test" }],
  citations: [{ id: "c1", block_id: "p1", anchor }]
};
describe("documents v2 foundation", () => {
  it("verifies exact UTF-16 quotes beyond 2000 pages and binds source revision", () => {
    expect(verifyDocumentsV2Anchor(anchor, fragment)).toBe(true);
    expect(verifyDocumentsV2Anchor(anchor, { ...fragment, source_revision: 2 })).toBe(false);
    expect(verifyDocumentsV2Anchor({ ...anchor, quote: "другой" }, fragment)).toBe(false);
    expect(verifyDocumentsV2Anchor(anchor, { ...fragment, page: 2902 })).toBe(false);
    expect(verifyDocumentsV2Anchor(anchor, { ...fragment, fragment_sha256: "b".repeat(64) })).toBe(
      false
    );
  });
  it("does not mistake indexing or failed pages for completed analysis", () => {
    const coverage: DocumentsV2Coverage = {
      source_id: "book",
      source_revision: 1,
      total_pages: 5000,
      pages: Array.from({ length: 5000 }, (_, i) => ({ page: i + 1, state: "reviewed" as const }))
    };
    expect(summarizeDocumentsV2Coverage(coverage).complete).toBe(true);
    coverage.pages[4999] = { page: 5000, state: "unreadable" };
    expect(summarizeDocumentsV2Coverage(coverage)).toMatchObject({
      reviewed: 4999,
      unreadable: 1,
      complete: false
    });
    expect(summarizeDocumentsV2Coverage({ ...coverage, pages: [] }).pending).toBe(5000);
    expect(() =>
      summarizeDocumentsV2Coverage({ ...coverage, pages: [coverage.pages[0]!, coverage.pages[0]!] })
    ).toThrow("invalid_coverage_page");
  });
  it("rejects orphan references and impossible page layouts", () => {
    expect(validateDocumentsV2(document)).toEqual([]);
    expect(validateDocumentsV2({ ...document, blocks: [] })).toContain("unknown_citation_block:c1");
    expect(
      validateDocumentsV2({
        ...document,
        page_layout: { ...document.page_layout, margin_left_mm: 210 }
      })
    ).toContain("invalid_page_margins");
  });
});
