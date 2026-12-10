import type { DocumentsV2 } from "@cosmora/contracts";
import { documentRequest, jsonRequest } from "./documents-v2-template-client";
import { documentUrl, readDocument } from "./documents-v2-generation-client";

export type RecoveryDraft = { token: string; updated_at: string; document: DocumentsV2 };
const recoveryUrl = (projectId: string, id: string) => documentUrl(projectId, id) + "/draft";
export const readRecoveryDraft = (projectId: string, id: string, signal: AbortSignal) =>
  documentRequest<{ draft: RecoveryDraft | null }>(recoveryUrl(projectId, id), { signal });
export const writeRecoveryDraft = (
  projectId: string,
  document: DocumentsV2,
  token: string | null,
  signal: AbortSignal
) =>
  documentRequest<RecoveryDraft>(
    recoveryUrl(projectId, document.id),
    jsonRequest("PUT", { document, expected_token: token }, signal)
  );
export const discardRecoveryDraft = (
  projectId: string,
  id: string,
  token: string,
  signal: AbortSignal
) =>
  documentRequest<{ discarded: true }>(
    recoveryUrl(projectId, id) + "?token=" + encodeURIComponent(token),
    { method: "DELETE", signal }
  );
/** Compare JSON objects independent of property insertion order. */
export function equalDocumentJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => equalDocumentJson(value, right[index]))
    );
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const a = left as Record<string, unknown>,
    b = right as Record<string, unknown>;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  return (
    keys.length === Object.keys(b).filter((key) => b[key] !== undefined).length &&
    keys.every((key) => Object.hasOwn(b, key) && equalDocumentJson(a[key], b[key]))
  );
}
export type RevisionSummary = {
  revision: number;
  sha256: string;
  bytes: number;
  restored_from: number | null;
  created_at: string;
};
/** Resolve an uncertain response only when the exact candidate became the next server revision. */
export function confirmsDocumentSave(candidate: DocumentsV2, latest: DocumentsV2): boolean {
  return (
    latest.id === candidate.id &&
    latest.revision === candidate.revision + 1 &&
    equalDocumentJson(latest, { ...candidate, revision: latest.revision })
  );
}
export async function saveEditedDocument(
  projectId: string,
  document: DocumentsV2,
  signal: AbortSignal,
  draftToken?: string
) {
  try {
    const init = jsonRequest("PUT", document, signal);
    const headers = new Headers(init.headers);
    if (draftToken) headers.set("x-kosmora-draft-token", draftToken);
    return await documentRequest<DocumentsV2>(documentUrl(projectId, document.id), {
      ...init,
      headers
    });
  } catch (cause) {
    signal.throwIfAborted();
    // A disconnected request may have committed; never blindly overwrite a newer revision.
    const latest = await readDocument(projectId, document.id, signal).catch(() => null);
    signal.throwIfAborted();
    if (latest && confirmsDocumentSave(document, latest)) return latest;
    if (latest && latest.revision !== document.revision)
      throw new Error(
        "Конфликт версий: на сервере есть другая версия. Ваш черновик не перезаписан.",
        { cause }
      );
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
