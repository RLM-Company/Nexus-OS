import { createHash } from "node:crypto";
import type { CreateSupplierWorkHandoff, SupplierDocumentEvidence } from "@cosmora/contracts";
import type { AnswerSource, DocumentAnswerStore, DocumentLibraryStore } from "@cosmora/db";
import { documentFragmentHash } from "./document-source-proof.js";
import { deliveryCondition, type PdfCondition } from "./supplier-pdf-evidence.js";

type RunReference = NonNullable<CreateSupplierWorkHandoff["document_run"]>;
type SavedBatch = {
  file_id: string;
  fragments: Array<
    Pick<AnswerSource, "ref" | "chunk_id" | "page" | "line_start" | "line_end"> & {
      sha256: string;
    }
  >;
  notes: { sources: AnswerSource[] } | null;
};

export function attachSupplierDocumentRun({
  library,
  answers,
  projectId,
  ownerId,
  reference,
  excluded,
  documents
}: {
  library?: DocumentLibraryStore | undefined;
  answers?: DocumentAnswerStore | undefined;
  projectId: string;
  ownerId: string;
  reference: RunReference;
  excluded: ReadonlySet<string>;
  documents: SupplierDocumentEvidence;
}): PdfCondition[] {
  const run = answers?.get(projectId, ownerId, reference.id);
  if (!library || !answers || !run || run.selected_file_ids.some((id) => excluded.has(id)))
    throw Error("SUPPLIER_DOCUMENT_NOT_FOUND");
  const coverage = run.coverage;
  if (
    !coverage ||
    coverage.files.length !== run.selected_file_ids.length ||
    run.status !== "done" ||
    coverage.phase !== "complete" ||
    coverage.failed_chunks !== 0 ||
    coverage.analyzed_chunks !== coverage.total_chunks ||
    run.updated_at !== reference.version ||
    coverage.sources_sha256 !== reference.sources_sha256
  )
    throw Error("SUPPLIER_DOCUMENT_STALE");

  const manifest: string[][] = [];
  const files = new Map<string, { pdf: boolean; chunks: number; read: number; found: boolean }>();
  for (const [index, saved] of coverage.files.entries()) {
    const id = run.selected_file_ids[index]!;
    if (documents.sources.some((source) => source.id === id))
      throw Error("INVALID_SUPPLIER_DOCUMENT");
    const file = library.get(projectId, ownerId, id);
    if (file?.status !== "ready") throw Error("SUPPLIER_DOCUMENT_NOT_FOUND");
    if (
      id !== saved.file_id ||
      !saved.sha256 ||
      saved.version !== file.updated_at ||
      saved.chunks !== saved.analyzed_chunks ||
      saved.chunks !== file.chunks
    )
      throw Error("SUPPLIER_DOCUMENT_STALE");
    manifest.push([id, saved.version, saved.sha256]);
    files.set(id, { pdf: saved.is_pdf, chunks: saved.chunks, read: 0, found: false });
    documents.sources.push({
      id,
      name: saved.name,
      version: saved.version,
      sha256: saved.sha256,
      bytes: file.bytes,
      coverage: {
        pages: saved.total_pages,
        indexed_pages: saved.indexed_pages ?? 0,
        ...(saved.unindexed_page_ranges
          ? { unindexed_page_ranges: saved.unindexed_page_ranges }
          : {}),
        chunks: saved.chunks,
        analyzed_chunks: saved.analyzed_chunks,
        ...(saved.analyzed_pages !== undefined ? { analyzed_pages: saved.analyzed_pages } : {})
      }
    });
  }
  if (
    createHash("sha256").update(JSON.stringify(manifest)).digest("hex") !== reference.sources_sha256
  )
    throw Error("SUPPLIER_DOCUMENT_STALE");

  const receiptHash = createHash("sha256");
  const conditions: PdfCondition[] = [];
  const seen = new Set<number>();
  let batches = 0;
  let previousFile = "";
  let previousPage: number | null = null;
  let supplier = "";
  for (const batch of answers.batches(run)) {
    if (!batch.verified || batch.ordinal !== batches++) throw Error("SUPPLIER_DOCUMENT_STALE");
    receiptHash.update(JSON.stringify([batch.ordinal, batch.input_hash, batch.notes]));
    const saved = JSON.parse(batch.notes) as SavedBatch;
    const file = files.get(saved.file_id);
    if (!file || !saved.fragments.length) throw Error("SUPPLIER_DOCUMENT_STALE");
    const sources = new Map(
      (saved.notes?.sources ?? []).map((source) => [source.chunk_id, source])
    );
    for (const fragment of saved.fragments) {
      if (seen.has(fragment.chunk_id) || ++file.read > file.chunks)
        throw Error("SUPPLIER_DOCUMENT_STALE");
      seen.add(fragment.chunk_id);
      const source = sources.get(fragment.chunk_id);
      if (
        source &&
        (source.file_id !== saved.file_id ||
          source.ref !== fragment.ref ||
          source.page !== fragment.page ||
          source.line_start !== fragment.line_start ||
          source.line_end !== fragment.line_end ||
          documentFragmentHash(source) !== fragment.sha256)
      )
        throw Error("SUPPLIER_DOCUMENT_STALE");
      if (saved.file_id !== previousFile || fragment.page !== previousPage) {
        previousFile = saved.file_id;
        previousPage = fragment.page;
        supplier = "";
      }
      if (!source) continue;
      for (const [index, line] of source.content.split("\n").entries()) {
        const quote = line.trim();
        supplier = /^поставщик\s*:\s*(.+)$/iu.exec(quote)?.[1]?.trim() ?? supplier;
        if (!deliveryCondition(quote) || quote.length > 500) continue;
        file.found = true;
        conditions.push({
          supplier,
          quote,
          location: file.pdf
            ? `стр. ${source.page ?? "?"}, строка ${source.line_start + index}`
            : `строка ${source.line_start + index}`,
          ...(file.pdf ? {} : { medium: "text" as const }),
          sourceId: saved.file_id
        });
        if (documents.fields.length + conditions.length > 300)
          throw Error("SUPPLIER_DOCUMENT_LIMIT");
      }
    }
  }
  for (const [id, file] of files) {
    if (file.read !== file.chunks) throw Error("SUPPLIER_DOCUMENT_STALE");
    const coverage = documents.sources.find((source) => source.id === id)?.coverage;
    if (file.pdf && coverage?.pages != null && coverage.indexed_pages < coverage.pages)
      documents.fields.push({
        source_id: id,
        field: "Покрытие PDF",
        location: "Индекс документа",
        value: `${coverage.indexed_pages} из ${coverage.pages} стр.`,
        status: "skipped",
        kind: "unconfirmed",
        reason_code: "missing_pdf_text",
        reason: "На части страниц нет извлечённого или распознанного текста."
      });
    if (file.pdf && !file.found)
      documents.fields.push({
        source_id: id,
        field: "Условие доставки в PDF",
        location: "Сохранённые партии анализа",
        value: "",
        status: "skipped",
        kind: "unconfirmed",
        reason_code: "missing_source_fact",
        reason: "В сохранённых цитатах условие доставки не подтверждено."
      });
  }
  documents.analysis = {
    ...reference,
    batches_sha256: receiptHash.digest("hex"),
    batches,
    analyzed_chunks: coverage.analyzed_chunks,
    reused_chunks: coverage.reused_chunks ?? 0
  };
  return conditions;
}
