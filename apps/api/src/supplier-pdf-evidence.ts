import { createHash } from "node:crypto";
import type { SupplierDocumentEvidence } from "@cosmora/contracts";
import type { SupplierComparisonInput } from "@cosmora/core";
import type { DocumentLibraryStore } from "@cosmora/db";

type PdfReference = { file_id: string; version: string; sha256: string };
export type PdfCondition = {
  supplier: string;
  quote: string;
  location: string;
  sourceId: string;
  medium?: "text";
};

export function deliveryCondition(value: string) {
  if (/(?:кроме|без)\s+доставк|доставк[ауы]\s+не\s+включен[ао]?/iu.test(value)) return "excluded";
  if (/(?:включая|включена|включено)[\s:]+доставк|доставк[ауы]\s+включена/iu.test(value))
    return "included";
}

export function readSupplierPdfEvidence(
  library: DocumentLibraryStore | undefined,
  projectId: string,
  ownerId: string,
  references: readonly PdfReference[],
  documents: SupplierDocumentEvidence,
  offers: readonly SupplierComparisonInput["offers"][number][]
): SupplierComparisonInput["offers"][number][] {
  const conditions: PdfCondition[] = [];
  for (const ref of references) {
    if (documents.sources.some((source) => source.id === ref.file_id))
      throw Error("INVALID_SUPPLIER_DOCUMENT");
    const file = library?.get(projectId, ownerId, ref.file_id);
    const original = library?.original(projectId, ownerId, ref.file_id);
    if (!library || !file || !original || file.status !== "ready" || file.format !== "pdf")
      throw Error("SUPPLIER_DOCUMENT_NOT_FOUND");
    const sha256 = createHash("sha256").update(original.bytes).digest("hex");
    if (sha256 !== ref.sha256 || file.updated_at !== ref.version)
      throw Error("SUPPLIER_DOCUMENT_STALE");
    const coverage = {
      pages: file.pdf_pages,
      ...library.pdfIndexCoverage(projectId, ownerId, file.id, file.pdf_pages),
      chunks: file.chunks
    };
    documents.sources.push({
      id: file.id,
      version: file.updated_at,
      name: file.name,
      sha256,
      bytes: original.bytes.length,
      coverage
    });
    let cursor = -1;
    let page: number | null = null;
    let supplier = "";
    let inspected = 0;
    let recognized = 0;
    for (;;) {
      const batch = library.indexedChunks(projectId, ownerId, file.id, cursor);
      if (!batch.length) break;
      for (const chunk of batch) {
        if (inspected++ >= file.chunks || chunk.ordinal <= cursor)
          throw Error("SUPPLIER_DOCUMENT_STALE");
        cursor = chunk.ordinal;
        if (chunk.page !== page) {
          page = chunk.page;
          supplier = "";
        }
        for (const line of chunk.content.split("\n")) {
          const quote = line.trim();
          if (!quote) continue;
          const name = /^поставщик\s*:\s*(.+)$/iu.exec(quote)?.[1]?.trim();
          if (name) supplier = name;
          const location = `стр. ${page ?? "?"}, строки ${chunk.line_start}–${chunk.line_end}`;
          if (deliveryCondition(quote) && quote.length <= 500) {
            recognized++;
            conditions.push({ supplier, quote, location, sourceId: file.id });
          }
          if (documents.fields.length + conditions.length > 300)
            throw Error("SUPPLIER_DOCUMENT_LIMIT");
        }
      }
    }
    if (inspected !== coverage.chunks) throw Error("SUPPLIER_DOCUMENT_STALE");
    if (!recognized || (coverage.pages !== null && coverage.indexed_pages < coverage.pages))
      documents.fields.push({
        source_id: file.id,
        field: "Покрытие PDF",
        location: "Индекс документа",
        status: "skipped",
        value: `${coverage.indexed_pages} из ${coverage.pages ?? "?"} стр., ${inspected} фрагм.`,
        reason: !recognized
          ? "В индексированных фрагментах не найдены поддерживаемые условия доставки."
          : "Часть страниц не содержит индексированного текста."
      });
  }
  return applySupplierPdfConditions(conditions, documents, offers);
}

export function applySupplierPdfConditions(
  conditions: readonly PdfCondition[],
  documents: SupplierDocumentEvidence,
  offers: readonly SupplierComparisonInput["offers"][number][]
): SupplierComparisonInput["offers"][number][] {
  for (const condition of conditions) {
    const quoteCondition = deliveryCondition(condition.quote);
    const supplier = offers.find((offer) => offer.supplier === condition.supplier);
    const disagreement = supplier?.additionalCosts?.some(({ label }) => {
      const officeCondition = deliveryCondition(label);
      return officeCondition && officeCondition !== quoteCondition;
    });
    documents.fields.push({
      source_id: condition.sourceId,
      location: condition.location,
      field:
        condition.medium === "text" ? "Условие доставки в документе" : "Условие доставки в PDF",
      value: condition.quote,
      status: "review",
      kind: "unconfirmed",
      reason_code: disagreement ? "delivery_conflict" : "unverified_pdf_quote",
      reason: disagreement
        ? `Конфликт с предложением поставщика «${supplier?.supplier ?? ""}». Нужна сверка с оригиналом.`
        : condition.medium === "text"
          ? "Цитата из индекса документа. Требуется подтверждение по оригиналу."
          : "Цитата из текстового индекса PDF. Требуется подтверждение по оригиналу."
    });
  }
  return offers.map((offer) =>
    conditions.some((condition) => condition.supplier === offer.supplier) &&
    !offer.additionalCosts?.some((cost) => cost.amount === null)
      ? {
          ...offer,
          additionalCosts: [
            ...(offer.additionalCosts ?? []),
            {
              label: conditions.some(
                ({ supplier, medium }) => supplier === offer.supplier && !medium
              )
                ? "Неподтверждённое условие доставки из PDF"
                : "Неподтверждённое условие доставки из документа",
              amount: null
            }
          ]
        }
      : offer
  );
}
