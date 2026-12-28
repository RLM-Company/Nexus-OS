import {
  validateCanvasContent,
  type CanvasArtifact,
  type CanvasFormat,
  type CanvasRevision
} from "@cosmora/contracts/canvas-artifacts";
import { endpoint, request } from "./canvas-editor/canvas-request";

export type ProjectDocument = { artifact: CanvasArtifact; revision: CanvasRevision };
export type DocumentAttempt = {
  id: string;
  project: string;
  baseVersion: number;
  title: string;
  format: CanvasFormat;
  content: string;
};
const conflict = "Версия изменилась. Ваш текст остался во вкладке. Сравните его с версией проекта.";
export class DocumentConflict extends Error {
  constructor() {
    super(conflict);
  }
}
export class DocumentUnconfirmed extends Error {
  constructor() {
    super("Сохранение не подтверждено. Сверьте результат с проектом перед повтором.");
  }
}
const validId = (id: string) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
function checkMetadata(project: string, value: CanvasArtifact) {
  if (
    !value ||
    value.project_id !== project ||
    !validId(value.id) ||
    !Number.isSafeInteger(value.version) ||
    value.version < 1
  )
    throw Error("Получен документ другого проекта или неверная версия.");
  validateCanvasContent(value.title, value.format, "");
}
function checkDocument(project: string, id: string, value: ProjectDocument) {
  const { artifact, revision } = value;
  checkMetadata(project, artifact);
  if (
    artifact.id !== id ||
    revision?.artifact_id !== id ||
    revision.version !== artifact.version ||
    revision.format !== artifact.format ||
    revision.title !== artifact.title ||
    !["manual", "work", "chat", "project_chat", "restore"].includes(revision.source?.kind)
  )
    throw Error("Не удалось проверить источник и версию документа.");
  validateCanvasContent(artifact.title, artifact.format, revision.content);
  return value;
}
export async function listDocuments(project: string, signal: AbortSignal) {
  const docs = new Map<string, CanvasArtifact>();
  // Canvas allows 200 items per project, at most 100 per response.
  for (const offset of [0, 100]) {
    const { items } = await request<{ items: CanvasArtifact[] }>(
      endpoint(project) + "?limit=100&offset=" + offset,
      { signal }
    );
    if (!Array.isArray(items) || items.length > 100) throw Error("Некорректный список документов.");
    for (const item of items) {
      checkMetadata(project, item);
      docs.set(item.id, item);
    }
    if (items.length < 100) break;
  }
  return [...docs.values()];
}
export async function openDocument(project: string, id: string, signal: AbortSignal) {
  if (!validId(id)) throw Error("Некорректный идентификатор документа.");
  const value = await request<ProjectDocument>(endpoint(project) + "/" + encodeURIComponent(id), {
    signal
  });
  return checkDocument(project, id, value);
}
export function documentAttempt(
  project: string,
  name: string,
  content: string,
  previous?: CanvasArtifact
): DocumentAttempt {
  if (previous) checkMetadata(project, previous);
  const title = previous?.title ?? name;
  const format =
    previous?.format ??
    (/\.(md|markdown)$/i.test(name)
      ? "markdown"
      : /\.html?$/i.test(name)
        ? "html"
        : /\.(js|tsx?|jsx|mjs|py|json|css|sql|rs|go|java|cpp|sh)$/i.test(name)
          ? "code"
          : "text");
  try {
    validateCanvasContent(title, format, content);
  } catch {
    throw Error(
      "Проверьте название и текст. Допустимо до 240 байт в названии и 512 КиБ в документе."
    );
  }
  return {
    project,
    id: previous?.id ?? crypto.randomUUID(),
    baseVersion: previous?.version ?? 0,
    title,
    format,
    content
  };
}

export function matchesDocument(attempt: DocumentAttempt, result: ProjectDocument) {
  const { artifact, revision } = result;
  return (
    artifact.project_id === attempt.project &&
    artifact.id === attempt.id &&
    artifact.version === attempt.baseVersion + 1 &&
    artifact.title === attempt.title &&
    artifact.format === attempt.format &&
    revision.content === attempt.content
  );
}
const statusOf = (e: unknown) =>
  e instanceof Error ? (e as Error & { status?: number }).status : undefined;
// A lost write response is reconciled by reading only. A matching title alone is never sufficient.
export async function reconcileDocument(attempt: DocumentAttempt, signal: AbortSignal) {
  let latest: ProjectDocument;
  try {
    latest = await openDocument(attempt.project, attempt.id, signal);
  } catch (e) {
    if (signal.aborted) throw e;
    if (!attempt.baseVersion && statusOf(e) === 404) return null;
    throw new DocumentUnconfirmed();
  }
  if (matchesDocument(attempt, latest)) return latest;
  if (latest.artifact.version === attempt.baseVersion) return null;
  throw new DocumentConflict();
}
export async function saveDocument(attempt: DocumentAttempt, signal: AbortSignal) {
  const { project, id, baseVersion, title, format, content } = attempt;
  const url = endpoint(project) + (baseVersion ? "/" + encodeURIComponent(id) : "");
  try {
    const result = checkDocument(
      project,
      id,
      await request<ProjectDocument>(url, {
        method: baseVersion ? "PUT" : "POST",
        signal,
        body: JSON.stringify({
          title,
          format,
          content,
          ...(baseVersion ? { baseVersion } : { client_request_id: id })
        })
      })
    );
    if (matchesDocument(attempt, result)) return result;
  } catch (e) {
    if (signal.aborted) throw e;
    const status = statusOf(e);
    if (status && status < 500 && status !== 408) {
      if (
        e instanceof Error &&
        (e.message === "CANVAS_VERSION_CONFLICT" || e.message === "CANVAS_REQUEST_CONFLICT")
      )
        throw new DocumentConflict();
      if (status === 413)
        throw Error("Достигнут лимит документов, версий или размера файла. Скачайте копию.", {
          cause: e
        });
      if (status === 404 || status === 403 || status === 401)
        throw Error("Документ или проект недоступен. Проверьте доступ.", { cause: e });
      throw Error("Проект отклонил сохранение. Ваш текст остался во вкладке.", { cause: e });
    }
  }
  const recovered = await reconcileDocument(attempt, signal);
  if (!recovered) throw new DocumentUnconfirmed();
  return recovered;
}
