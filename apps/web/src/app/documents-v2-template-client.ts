import type {
  DocumentsV2,
  DocumentTemplateInput,
  StoredDocumentTemplate
} from "@cosmora/contracts";
import type { DocumentTemplate } from "@cosmora/core";

export type TemplateCatalog = { built_in: DocumentTemplate[]; custom: StoredDocumentTemplate[] };
export type Reference = DocumentTemplateInput["references"][number] & { name: string };
export const documentsBase = (projectId: string) =>
  "/api/v1/projects/" + encodeURIComponent(projectId) + "/documents-v2";

export class DocumentRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null
  ) {
    super(
      code === "DOCUMENT_GENERATION_NO_MATCHES"
        ? "Совпадений не найдено. Измените запрос или диапазоны источников."
        : code === "DOCUMENT_GENERATION_REVIEW_QUERY"
          ? "Добавьте содержательные ключевые слова в вопрос."
          : status === 404
            ? "Documents 2.0 недоступен в этом проекте."
            : "Запрос отклонён (" + status + "). Проверьте права, параметры и квоты."
    );
  }
}
export async function documentRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store" });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const error = body && typeof body === "object" && "error" in body ? body.error : null;
    const code =
      error && typeof error === "object" && "code" in error && typeof error.code === "string"
        ? error.code
        : null;
    throw new DocumentRequestError(response.status, code);
  }
  return (await response.json()) as T;
}

export function jsonRequest(
  method: "POST" | "PUT",
  body: unknown,
  signal: AbortSignal
): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal
  };
}

export function templateInput(
  template: DocumentTemplate | StoredDocumentTemplate
): DocumentTemplateInput {
  return {
    name: template.name,
    description: template.description,
    category: template.category,
    page_layout: { ...template.page_layout },
    default_style: { ...template.default_style },
    sections: template.sections.map((section) => ({ ...section })),
    references:
      "references" in template ? template.references.map((reference) => ({ ...reference })) : []
  };
}
export function parseTemplateSections(text: string): DocumentTemplateInput["sections"] {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > 40 || lines.some((line) => line.length > 200))
    throw Error("Допустимо до 40 разделов по 200 символов.");
  return lines.map((heading, index) => ({ id: "section-" + (index + 1), heading }));
}
async function sha256(data: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

export async function uploadDocumentSource(
  projectId: string,
  file: File,
  signal: AbortSignal,
  progress: (fraction: number) => void
): Promise<Reference> {
  if (!/\.(pdf|docx|txt|csv)$/iu.test(file.name) || file.size < 1 || file.size > 20_000_000)
    throw Error("Источник: PDF, DOCX, TXT или CSV, до 20 МБ.");
  const data = await file.arrayBuffer();
  signal.throwIfAborted();
  const hash = await sha256(data);
  const id = crypto.randomUUID();
  const base = documentsBase(projectId) + "/sources";
  await documentRequest(
    base,
    jsonRequest("POST", { id, name: file.name, bytes: file.size, sha256: hash }, signal)
  );
  try {
    for (let offset = 0; offset < data.byteLength; offset += 1_000_000) {
      signal.throwIfAborted();
      const chunk = data.slice(offset, offset + 1_000_000);
      await documentRequest(base + "/" + id + "/chunks/" + offset, {
        method: "PUT",
        headers: {
          "content-type": "application/vnd.kosmora.document-chunk",
          "x-kosmora-chunk-sha256": await sha256(chunk)
        },
        body: chunk,
        signal
      });
      progress(Math.min(1, (offset + chunk.byteLength) / data.byteLength));
    }
    await documentRequest(base + "/" + id + "/seal", jsonRequest("POST", {}, signal));
    return { source_id: id, sha256: hash, name: file.name };
  } catch (error) {
    // Cleanup is best effort; never imply that an uncertain upload was deleted.
    await fetch(base + "/" + id + "/upload", {
      method: "DELETE",
      signal: AbortSignal.timeout(5000)
    }).catch(() => undefined);
    throw error;
  }
}

export function uploadTemplateReference(
  projectId: string,
  file: File,
  signal: AbortSignal,
  progress: (fraction: number) => void
) {
  if (!/\.(pdf|docx)$/iu.test(file.name))
    return Promise.reject(Error("Референс: PDF или DOCX, до 20 МБ."));
  return uploadDocumentSource(projectId, file, signal, progress);
}
export function createDocumentDraft(
  projectId: string,
  input: {
    template_id: string;
    template_revision: number;
    title: string;
    formatting_locked: boolean;
  },
  signal: AbortSignal
) {
  return documentRequest<DocumentsV2>(
    documentsBase(projectId) + "/documents",
    jsonRequest("POST", input, signal)
  );
}
