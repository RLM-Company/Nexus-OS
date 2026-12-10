import type { DocumentsV2 } from "@cosmora/contracts";
import { documentRequest, jsonRequest } from "./documents-v2-template-client";
import { documentUrl, readDocument } from "./documents-v2-generation-client";

export type RevisionSummary = {
  revision: number;
  sha256: string;
  bytes: number;
  restored_from: number | null;
  created_at: string;
};
/** Resolve an uncertain response only when the exact candidate became the next server revision. */
export function confirmsDocumentSave(candidate: DocumentsV2, latest: DocumentsV2): boolean {
  return latest.id === candidate.id &&
    latest.revision === candidate.revision + 1 &&
    JSON.stringify(latest) === JSON.stringify({...candidate, revision: latest.revision});
}
export async function saveEditedDocument(projectId: string, document: DocumentsV2, signal: AbortSignal) {
  try {
    return await documentRequest<DocumentsV2>(
      documentUrl(projectId, document.id),
      jsonRequest("PUT", document, signal)
    );
  } catch (cause) {
    signal.throwIfAborted();
    // A disconnected request may have committed; never blindly overwrite a newer revision.
    const latest = await readDocument(projectId, document.id, signal).catch(() => null);
    signal.throwIfAborted();
    if (latest && confirmsDocumentSave(document, latest)) return latest;
    if (latest && latest.revision !== document.revision)
      throw Error("Конфликт версий: на сервере есть другая версия. Ваш черновик не перезаписан.");
    throw cause;
  }
}
export const readDocumentHistory = (projectId: string, id: string, signal: AbortSignal) =>
  documentRequest<{ revisions: RevisionSummary[] }>(documentUrl(projectId, id) + "/revisions", {
    signal
  });
export const readDocumentRevision = (
  projectId: string,
  id: string,
  revision: number,
  signal: AbortSignal
) =>
  documentRequest<DocumentsV2>(documentUrl(projectId, id) + "/revisions/" + revision, { signal });
export const restoreDocumentRevision = (
  projectId: string,
  document: DocumentsV2,
  revision: number,
  signal: AbortSignal
) =>
  documentRequest<DocumentsV2>(
    documentUrl(projectId, document.id) + "/restore",
    jsonRequest(
      "POST",
      {
        expected_revision: document.revision,
        target_revision: revision,
        approved: true
      },
      signal
    )
  );

export type EditHistory = { past: DocumentsV2[]; present: DocumentsV2; future: DocumentsV2[] };
export function editHistory(document: DocumentsV2): EditHistory {
  return { past: [], present: document, future: [] };
}
export function pushEdit(history: EditHistory, next: DocumentsV2): EditHistory {
  if (next === history.present) return history;
  // Bound memory use for large documents; unchanged blocks are shared, never mutated.
  return { past: [...history.past, history.present].slice(-30), present: next, future: [] };
}
export function undoEdit(history: EditHistory): EditHistory {
  if (!history.past.length) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past.at(-1)!,
    future: [history.present, ...history.future]
  };
}
export function redoEdit(history: EditHistory): EditHistory {
  if (!history.future.length) return history;
  return {
    past: [...history.past, history.present].slice(-30),
    present: history.future[0]!,
    future: history.future.slice(1)
  };
}
