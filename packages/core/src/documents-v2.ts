import type { DocumentsV2, DocumentsV2Anchor, DocumentsV2Coverage } from "@cosmora/contracts";

import { validTextSpans } from "./documents-v2-formatting.js";

/** Semantic checks after structural schema validation at a trusted boundary. */
export function validateDocumentsV2(document: DocumentsV2): string[] {
  const issues: string[] = [];
  const layout = document.page_layout;
  if (
    layout.margin_left_mm + layout.margin_right_mm >= layout.width_mm ||
    layout.margin_top_mm + layout.margin_bottom_mm >= layout.height_mm
  )
    issues.push("invalid_page_margins");
  const blockIds = new Set<string>();
  const styleIds = new Set<string>();
  const citationIds = new Set<string>();
  for (const style of document.styles) {
    if (styleIds.has(style.id)) issues.push("duplicate_style:" + style.id);
    styleIds.add(style.id);
  }
  for (const block of document.blocks) {
    if (blockIds.has(block.id)) issues.push("duplicate_block:" + block.id);
    blockIds.add(block.id);
    if (block.style_id !== undefined && !styleIds.has(block.style_id))
      issues.push("unknown_style:" + block.id);
    if (
      (block.kind === "paragraph" || block.kind === "heading") &&
      !validTextSpans(block.text, block.spans)
    )
      issues.push("invalid_text_spans:" + block.id);
    if (block.kind === "table" && block.rows.some((row) => row.length !== block.rows[0]?.length))
      issues.push("ragged_table:" + block.id);
  }
  for (const citation of document.citations) {
    if (citationIds.has(citation.id)) issues.push("duplicate_citation:" + citation.id);
    citationIds.add(citation.id);
    if (!blockIds.has(citation.block_id)) issues.push("unknown_citation_block:" + citation.id);
    if (citation.anchor.end_utf16 - citation.anchor.start_utf16 !== citation.anchor.quote.length)
      issues.push("invalid_quote_range:" + citation.id);
  }
  return issues;
}

export type DocumentsV2SourceFragment = {
  source_id: string;
  source_revision: number;
  page: number | null;
  fragment_id: string;
  fragment_sha256: string;
  text: string;
};

/** Fragment must be retrieved and hash verified by the authorized source store, not supplied by a model. */
export function verifyDocumentsV2Anchor(
  anchor: DocumentsV2Anchor,
  fragment: DocumentsV2SourceFragment
): boolean {
  return (
    anchor.source_id === fragment.source_id &&
    anchor.source_revision === fragment.source_revision &&
    anchor.page === fragment.page &&
    anchor.fragment_id === fragment.fragment_id &&
    anchor.fragment_sha256 === fragment.fragment_sha256 &&
    Number.isSafeInteger(anchor.start_utf16) &&
    Number.isSafeInteger(anchor.end_utf16) &&
    anchor.start_utf16 >= 0 &&
    anchor.end_utf16 > anchor.start_utf16 &&
    anchor.end_utf16 <= fragment.text.length &&
    fragment.text.slice(anchor.start_utf16, anchor.end_utf16) === anchor.quote
  );
}

/** Missing, duplicated or invalid pages can never be reported as fully reviewed. */
export function summarizeDocumentsV2Coverage(coverage: DocumentsV2Coverage) {
  if (
    !Number.isSafeInteger(coverage.total_pages) ||
    coverage.total_pages < 1 ||
    coverage.total_pages > 100_000
  ) {
    throw new Error("invalid_total_pages");
  }
  const seen = new Set<number>();
  let reviewed = 0,
    indexed = 0,
    unreadable = 0,
    failed = 0;
  for (const entry of coverage.pages) {
    if (
      !Number.isSafeInteger(entry.page) ||
      entry.page < 1 ||
      entry.page > coverage.total_pages ||
      seen.has(entry.page)
    ) {
      throw new Error("invalid_coverage_page");
    }
    seen.add(entry.page);
    if (entry.state === "reviewed") reviewed++;
    else if (entry.state === "indexed") indexed++;
    else if (entry.state === "unreadable") unreadable++;
    else if (entry.state === "failed") failed++;
  }
  return {
    total_pages: coverage.total_pages,
    reviewed,
    indexed,
    unreadable,
    failed,
    pending: coverage.total_pages - reviewed - indexed - unreadable - failed,
    complete: reviewed === coverage.total_pages
  };
}
