import type { DocumentReview } from "./documents-v2-review.js";

export type ReviewBatch = { job_id: string; report: DocumentReview };
/** Read-only union of previously saved reports, not a new inference or fact verification. */
export function combineDocumentReviews(
  documentId: string,
  revision: number,
  batches: ReviewBatch[]
) {
  if (
    !batches.length ||
    batches.length > 20 ||
    new Set(batches.map((batch) => batch.job_id)).size !== batches.length
  )
    throw Error("DOCUMENT_REVIEW_BATCH_LIMIT");
  const sources = new Map<
    string,
    { total_pages: number; pages: Map<number, { readable: boolean; supplied: boolean }> }
  >();
  const blocks = new Set<string>();
  for (const { report } of batches) {
    if (report.document_id !== documentId || report.revision !== revision)
      throw Error("DOCUMENT_GENERATION_STALE");
    for (const id of report.supplied_blocks) blocks.add(id);
    for (const range of report.coverage) {
      let source = sources.get(range.source_id);
      if (!source) {
        source = { total_pages: range.total_pages, pages: new Map() };
        sources.set(range.source_id, source);
      }
      if (source.total_pages !== range.total_pages) throw Error("DOCUMENT_REVIEW_SOURCE_MISMATCH");
      for (const page of range.pages) {
        const previous = source.pages.get(page.page);
        source.pages.set(page.page, {
          readable: !!previous?.readable || page.state === "text" || page.state === "ocr",
          supplied: !!previous?.supplied || page.supplied_fragments > 0
        });
      }
    }
  }
  return {
    document_id: documentId,
    revision,
    kind: "collected_reports" as const,
    block_count: blocks.size,
    sources: [...sources].map(([source_id, source]) => ({
      source_id,
      total_pages: source.total_pages,
      encountered_pages: source.pages.size,
      readable_pages: [...source.pages.values()].filter((page) => page.readable).length,
      supplied_pages: [...source.pages.values()].filter((page) => page.supplied).length,
      unvisited_pages: source.total_pages - source.pages.size
    })),
    reports: batches
  };
}
