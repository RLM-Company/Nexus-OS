import { fragmentIngestionPage, type ExtractedPage, type IngestionPage } from "@cosmora/core";
import { DocumentPageStore, type DocumentSourceScope, type SourceExtraction } from "@cosmora/db";

/** Only a trusted, authorized reader may supply extraction results. No public text-ingest endpoint. */
export async function persistDocumentExtraction(
  store: DocumentPageStore,
  scope: DocumentSourceScope,
  binding: SourceExtraction,
  readPage: (page: number, signal?: AbortSignal) => Promise<ExtractedPage>,
  signal?: AbortSignal
) {
  signal?.throwIfAborted();
  const extraction = store.begin(scope, binding);
  for (const entry of store.coverage(scope, extraction.source_id).pages) {
    signal?.throwIfAborted();
    if (entry.state !== "pending") continue;
    const result = await readPage(entry.page, signal);
    signal?.throwIfAborted();
    if (result.page !== entry.page) throw Error("EXTRACTION_PAGE_MISMATCH");
    store.put(scope, extraction, result);
  }
  return store.coverage(scope, extraction.source_id);
}

/** Regenerate exact stable UTF-16 fragments from the immutable, hash-checked page. */
export function readDocumentExtractionPage(
  store: DocumentPageStore,
  scope: DocumentSourceScope,
  id: string,
  page: number
): IngestionPage | null {
  const extraction = store.get(scope, id);
  const row = store.read(scope, id, page);
  if (!row) return null;
  const input: ExtractedPage =
    row.state === "text" || row.state === "ocr"
      ? { page, state: row.state, text: row.text! }
      : { page, state: row.state };
  return fragmentIngestionPage(
    { source_id: id, source_revision: 1, total_pages: extraction.total_pages },
    input
  );
}
