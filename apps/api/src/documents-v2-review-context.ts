import type { DocumentsV2 } from "@cosmora/contracts";
import {
  anchorIngestionFragment,
  textBoundary,
  documentRetrievalTerms,
  rankDocumentFragment,
  retainRankedDocumentCandidate,
  type ReviewEvidence,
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
    !["compare", "critique", "search", "semantic"].includes(input.mode) ||
    input.ranges.length > 6 ||
    (input.mode === "compare" && new Set(input.ranges.map((r) => r.source_id)).size < 2) ||
    (input.mode === "critique" && input.block_count < 1) ||
    ((input.mode === "search" || input.mode === "semantic") &&
      (input.ranges.length < 1 || input.block_count !== 0))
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
  const semantic = input.mode === "semantic";
  const terms = input.mode === "search" || semantic ? documentRetrievalTerms(input.brief) : null;
  const candidates: ReviewEvidence[] = [];
  const ranked: { score: number; order: number; evidence: ReviewEvidence }[] = [];
  let scanned = 0,
    bytes = 0;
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
      if (++pageCount > (terms ? 100 : 12)) throw new DocumentSourceError("LIMIT");
      const key = range.source_id + ":" + page;
      if (seen.has(key)) throw new DocumentSourceError("INVALID_FILE");
      seen.add(key);
      const data = readDocumentExtractionPage(pages, scope, range.source_id, page);
      if (terms) {
        bytes += data?.text_bytes ?? 0;
        if (bytes > 8_000_000) throw new DocumentSourceError("LIMIT");
      }
      coverage.pages.push({
        page,
        state: data?.state ?? "pending",
        supplied_fragments: terms ? 0 : (data?.fragments.length ?? 0)
      });
      for (const fragment of data?.fragments ?? []) {
        if (terms) {
          const order = scanned++;
          if (semantic) {
            for (let start = 0; start < fragment.text.length;) {
              let end = Math.min(start + 600, fragment.text.length);
              if (!textBoundary(fragment.text, end)) end--;
              if (candidates.length >= 96) throw new DocumentSourceError("LIMIT");
              candidates.push({
                key: "s" + (candidates.length + 1),
                anchor: anchorIngestionFragment(fragment, start, end),
                extraction: fragment.extraction
              });
              if (end === fragment.text.length) break;
              start = end - 60;
              if (!textBoundary(fragment.text, start)) start++;
            }
          }
          const match = rankDocumentFragment(fragment.text, terms);
          if (match)
            retainRankedDocumentCandidate(
              ranked,
              {
                score: match.score,
                order,
                evidence: {
                  key: "e" + (order + 1),
                  anchor: anchorIngestionFragment(fragment, match.start, match.end),
                  extraction: fragment.extraction
                }
              },
              12
            );
          continue;
        }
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
  if (terms) {
    if (!ranked.length && !semantic) throw Error("DOCUMENT_GENERATION_NO_MATCHES");
    if (semantic && !candidates.length) throw Error("DOCUMENT_GENERATION_NO_MATCHES");
    result.evidence = ranked.map((item) => item.evidence);
    for (const evidence of result.evidence) {
      const page = result.coverage
        .find(
          (range) =>
            range.source_id === evidence.anchor.source_id &&
            range.first_page <= evidence.anchor.page! &&
            range.last_page >= evidence.anchor.page!
        )
        ?.pages.find((p) => p.page === evidence.anchor.page);
      if (page) page.supplied_fragments++;
    }
    result.retrieval = {
      method: semantic ? "ranked_keywords_fallback" : "ranked_keywords",
      scanned_fragments: scanned,
      selected_fragments: result.evidence.length,
      ...(semantic ? { candidates: candidates.length } : {})
    };
  }
  if (semantic) result.semantic_candidates = candidates;
  if (
    input.mode === "compare" &&
    new Set(result.evidence.map((item) => item.anchor.source_id)).size < 2
  )
    throw new DocumentSourceError("CONFLICT");
  return result;
}
