import type { DocumentsV2 } from "@cosmora/contracts";
import {
  anchorIngestionFragment,
  reviewDocumentBlocks,
  type ReviewContext,
  type ReviewRange,
  type ReviewMode
} from "@cosmora/core";
import { DocumentSourceError, type DocumentPageStore, type DocumentSourceScope } from "@cosmora/db";
import { readDocumentExtractionPage } from "./documents-v2-extraction.js";

export type ReviewInput = {
  mode: ReviewMode;
  brief: string;
  ranges: ReviewRange[];
  block_offset: number;
  block_count: number;
};
/** A bounded, explicit selection: no hidden sampling or implied full-document coverage. */
export function prepareDocumentReview(
  pages: DocumentPageStore,
  scope: DocumentSourceScope,
  doc: DocumentsV2,
  input: ReviewInput
): ReviewContext {
  if (
    !["compare", "critique"].includes(input.mode) ||
    input.ranges.length > 6 ||
    (input.mode === "compare" && new Set(input.ranges.map((r) => r.source_id)).size < 2) ||
    (input.mode === "critique" && input.block_count < 1)
  )
    throw new DocumentSourceError("INVALID_FILE");
  const result: ReviewContext = {
    mode: input.mode,
    brief: input.brief,
    coverage: [],
    evidence: [],
    block_offset: input.block_offset,
    block_count: input.block_count,
    total_blocks: doc.blocks.length,
    blocks: reviewDocumentBlocks(doc, input.block_offset, input.block_count)
  };
  let chars = 0,
    pageCount = 0;
  const seen = new Set<string>();
  for (const range of input.ranges) {
    const extraction = pages.get(scope, range.source_id);
    if (
      !Number.isSafeInteger(range.first_page) ||
      !Number.isSafeInteger(range.last_page) ||
      range.first_page < 1 ||
      range.last_page < range.first_page ||
      range.last_page > extraction.total_pages
    )
      throw new DocumentSourceError("INVALID_FILE");
    const coverage: ReviewContext["coverage"][number] = {
      ...range,
      total_pages: extraction.total_pages,
      pages: []
    };
    for (let page = range.first_page; page <= range.last_page; page++) {
      if (++pageCount > 12) throw new DocumentSourceError("LIMIT");
      const key = range.source_id + ":" + page;
      if (seen.has(key)) throw new DocumentSourceError("INVALID_FILE");
      seen.add(key);
      const data = readDocumentExtractionPage(pages, scope, range.source_id, page);
      coverage.pages.push({
        page,
        state: data?.state ?? "pending",
        supplied_fragments: data?.fragments.length ?? 0
      });
      for (const fragment of data?.fragments ?? []) {
        chars += fragment.text.length;
        if (chars > 24000 || result.evidence.length >= 24) throw new DocumentSourceError("LIMIT");
        result.evidence.push({
          key: "e" + (result.evidence.length + 1),
          anchor: anchorIngestionFragment(fragment, 0, fragment.text.length),
          extraction: fragment.extraction
        });
      }
    }
    result.coverage.push(coverage);
  }
  if (
    input.mode === "compare" &&
    new Set(result.evidence.map((item) => item.anchor.source_id)).size < 2
  )
    throw new DocumentSourceError("CONFLICT");
  return result;
}
