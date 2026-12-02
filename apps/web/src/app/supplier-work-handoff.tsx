"use client";

import type { ChatBranchList, CreateSupplierWorkHandoff } from "@cosmora/contracts";
import type { ChatAttachment, ChatTextAttachment } from "@cosmora/contracts/chat-attachments";
import { useEffect, useRef, useState } from "react";

type Materials = {
  project_id: string;
  version: number;
  instructions: string;
  attachments: ChatTextAttachment[];
};
type Source = { id: string; content: string; attachments?: ChatAttachment[] };
type ProjectChoice = { id: string; title: string };
type OfficeInput = NonNullable<CreateSupplierWorkHandoff["office_documents"]>[number];
type SelectedOfficeFile = OfficeInput & { sha256: string };

async function readOfficeFile(file: File): Promise<SelectedOfficeFile> {
  const raw = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", raw);
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  const bytes = new Uint8Array(raw);
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192)
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  return { name: file.name, bytes: btoa(chunks.join("")), sha256 };
}
type Attempt = { signature: string; id: string };
type StoredHandoff = {
  project?: string | null;
  request?: Attempt | null;
  selection?: { projectId: string; indexes: number[] };
};

function savedHandoff(key: string): StoredHandoff {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? ((JSON.parse(raw) as StoredHandoff | null) ?? {}) : {};
  } catch {
    return {};
  }
}

function attemptedVersion(attempt: Attempt | null): number | undefined {
  if (!attempt) return;
  try {
    const [, selection] = JSON.parse(attempt.signature) as [unknown, { materials_version: number }];
    if (Number.isSafeInteger(selection.materials_version) && selection.materials_version >= 0)
      return selection.materials_version;
  } catch {
    // An unreadable attempt cannot identify the earlier version.
  }
}

export function supplierWorkUrl(projectId: string, workId: string): string {
  return (
    "/?" +
    new URLSearchParams({ project: projectId, view: "plan", mode: "work", work: workId }).toString()
  );
}

function jsonFiles(message: Source) {
  return (message.attachments ?? []).flatMap((file, index) =>
    "content" in file && /\.json$/i.test(file.name) ? [{ ...file, index }] : []
  );
}

function FileFingerprint({ content }: { content: string }) {
  const [result, setResult] = useState<{ content: string; hash: string | null } | null>(null);
  useEffect(() => {
    let active = true;
    const digest = async () => {
      try {
        const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
        const hash = Array.from(new Uint8Array(bytes), (byte) =>
          byte.toString(16).padStart(2, "0")
        ).join("");
        if (active) setResult({ content, hash });
      } catch {
        if (active) setResult({ content, hash: null });
      }
    };
    void digest();
    return () => {
      active = false;
    };
  }, [content]);
  if (result?.content !== content) return <small>Вычисляем SHA-256…</small>;
  return result.hash ? (
    <small style={{ overflowWrap: "anywhere" }}>
      SHA-256 <code>{result.hash}</code>
    </small>
  ) : (
    <small>SHA-256 недоступен в этом браузере.</small>
  );
}

export function canStartSupplierWork(message: Source): boolean {
  return jsonFiles(message).length > 0 || /^\s*\{/.test(message.content);
}

export function SupplierWorkHandoff({
  chatId,
  message,
  projects,
  restrictedProjectId,
  onClose,
  disabled
}: {
  chatId: string;
  message: Source;
  projects: ProjectChoice[];
  restrictedProjectId: string | null;
  onClose: () => void;
  disabled: boolean;
}) {
  const files = jsonFiles(message);
  const storageKey = "cosmora:supplier-handoff:" + chatId + ":" + message.id;
  const [initial] = useState(() => savedHandoff(storageKey));
  const [projectId, setProjectId] = useState(() => {
    const stored = initial.selection?.projectId;
    return restrictedProjectId ?? (typeof stored === "string" ? stored : "");
  });
  const [indexes, setIndexes] = useState(() => {
    const stored = initial.selection?.indexes;
    return files
      .map((file) => file.index)
      .filter((index) => !Array.isArray(stored) || stored.includes(index));
  });
  const [materials, setMaterials] = useState<Materials | null>(null);
  const [origin, setOrigin] = useState<ChatBranchList["fork_origin"]>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [readingOffice, setReadingOffice] = useState(false);
  const [officeFiles, setOfficeFiles] = useState<SelectedOfficeFile[]>([]);
  const lock = useRef(false);
  const newProject = useRef(initial.project ?? null);
  const [attempt, setAttempt] = useState(initial.request ?? null);
  const submission = useRef<AbortController | null>(null);

  useEffect(() => () => submission.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/v1/chats/${encodeURIComponent(chatId)}/branches`, {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
    })
      .then(async (response) => {
        if (!response.ok) return;
        const family = (await response.json()) as ChatBranchList;
        if (!controller.signal.aborted) setOrigin(family.fork_origin);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [chatId]);

  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    void fetch("/api/v1/projects/" + encodeURIComponent(projectId) + "/materials", {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    })
      .then(async (response) => {
        if (!response.ok) throw Error("Не удалось загрузить инструкции проекта.");
        const value = (await response.json()) as Materials;
        if (value.project_id !== projectId) throw Error("Не удалось проверить проект.");
        if (!controller.signal.aborted) setMaterials(value);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Не удалось загрузить инструкции.");
      });
    return () => controller.abort();
  }, [projectId, revision]);

  const preview = projectId
    ? materials?.project_id === projectId
      ? materials
      : null
    : {
        version: 0,
        instructions: "",
        attachments: []
      };
  const excludedAttachments = (message.attachments ?? []).filter(
    (_, index) => !indexes.includes(index)
  );
  const hasInput = indexes.length > 0 || officeFiles.length > 0 || /^\s*\{/.test(message.content);
  const selection = (version: number) => ({
    chat_id: chatId,
    message_id: message.id,
    attachment_indexes: indexes.slice().sort((a, b) => a - b),
    materials_version: version
  });
  const signature = (destination: string, version: number) =>
    JSON.stringify([
      destination,
      selection(version),
      ...(officeFiles.length ? [officeFiles.map(({ name, sha256 }) => ({ name, sha256 }))] : [])
    ]);
  const priorVersion = attemptedVersion(attempt);
  const retryVersion = (destination: string) =>
    priorVersion !== undefined && attempt?.signature === signature(destination, priorVersion)
      ? priorVersion
      : undefined;
  const pendingVersion = retryVersion(projectId);
  const recoveringEarlierVersion =
    preview && pendingVersion !== undefined && pendingVersion !== preview.version;
  const remember = (
    selectedProject = projectId,
    selectedIndexes = indexes,
    savedAttempt = attempt
  ) => {
    try {
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          project: newProject.current,
          request: savedAttempt,
          selection: { projectId: selectedProject, indexes: selectedIndexes }
        } satisfies StoredHandoff)
      );
    } catch {
      // The current view keeps its selection and retry identity.
    }
  };
  const selectOfficeFiles = async (files: File[]) => {
    setOfficeFiles([]);
    setError("");
    if (!files.length) return;
    if (
      files.length > 4 ||
      files.some(
        (file) =>
          !/\.(docx|xlsx)$/i.test(file.name) ||
          file.name.length > 160 ||
          file.size === 0 ||
          file.size > 2 * 1024 * 1024
      )
    ) {
      setError("Выберите до четырёх файлов DOCX или XLSX, каждый до 2 МиБ.");
      return;
    }
    setReadingOffice(true);
    try {
      setOfficeFiles(await Promise.all(files.map(readOfficeFile)));
    } catch {
      setError("Не удалось прочитать оригиналы Office и вычислить их SHA-256.");
    } finally {
      setReadingOffice(false);
    }
  };
  const submit = async () => {
    if (lock.current || readingOffice || disabled || !preview || !hasInput) return;
    const controller = new AbortController();
    submission.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      let destination = projectId;
      if (!destination) {
        newProject.current ??= crypto.randomUUID();
        remember();
        const response = await fetch("/api/v1/projects/empty", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Сравнение поставщиков",
            client_project_id: newProject.current
          }),
          signal
        });
        if (!response.ok) throw Error("Не удалось подготовить проект.");
        const body = (await response.json()) as { project: { id: string } };
        destination = body.project.id;
      }

      const version = retryVersion(destination) ?? preview.version;
      const requestSignature = signature(destination, version);
      const outgoing =
        attempt?.signature === requestSignature
          ? attempt
          : { signature: requestSignature, id: crypto.randomUUID() };
      setAttempt(outgoing);
      remember(projectId, indexes, outgoing);
      const body: CreateSupplierWorkHandoff = {
        ...selection(version),
        client_request_id: outgoing.id,
        ...(officeFiles.length
          ? { office_documents: officeFiles.map(({ name, bytes }) => ({ name, bytes })) }
          : {})
      };
      const response = await fetch(
        "/api/v1/projects/" + encodeURIComponent(destination) + "/work/supplier-handoff",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal
        }
      );
      const work = (await response.json()) as { id?: string; error?: string };
      if (work.error === "STALE_SUPPLIER_MATERIALS") {
        setAttempt(null);
        setProjectId(destination);
        remember(destination, indexes, null);
        setMaterials(null);
        setRevision((current) => current + 1);
        throw Error(
          "Материалы проекта изменились. Проверьте обновлённые инструкции перед повторным переносом."
        );
      }
      if (work.error === "INVALID_SUPPLIER_DOCUMENT" || work.error === "SUPPLIER_DOCUMENT_LIMIT") {
        setAttempt(null);
        remember(projectId, indexes, null);
        throw Error(
          work.error === "SUPPLIER_DOCUMENT_LIMIT"
            ? "Оригиналы превышают допустимый размер обработки."
            : "Не удалось извлечь требования и предложения. Проверьте шаблон и содержимое DOCX/XLSX."
        );
      }
      if (work.error === "INVALID_SUPPLIER_SOURCE") {
        setAttempt(null);
        remember(projectId, indexes, null);
        throw Error(
          "Выберите входные JSON-файлы со спецификацией и предложениями. Общий ввод — до 8 000 символов."
        );
      }
      if (!response.ok || !work.id) throw Error("Не удалось перенести сообщение в Koswork.");
      if (!controller.signal.aborted) {
        try {
          sessionStorage.removeItem(storageKey);
        } catch {
          // Navigation can proceed after acknowledgement.
        }
        window.location.assign(supplierWorkUrl(destination, work.id));
      }
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          signal.aborted || cause instanceof TypeError
            ? "Ответ не получен. Повторите с тем же выбором, чтобы найти созданную задачу."
            : cause instanceof Error
              ? cause.message
              : "Не удалось создать задачу."
        );
    } finally {
      lock.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <section className="project-proposal" aria-label="Передача в Koswork">
      <div>
        <strong>Сравнение поставщиков в Koswork</strong>
        <label className="proposal-history">
          Проект
          <select
            value={projectId}
            disabled={busy || Boolean(restrictedProjectId)}
            onChange={(event) => {
              const selected = event.target.value;
              if (selected === projectId) return;
              setProjectId(selected);
              remember(selected);
              setMaterials(null);
              setError("");
            }}
          >
            {!restrictedProjectId && <option value="">Новый проект «Сравнение поставщиков»</option>}
            {projects
              .filter((project) => !restrictedProjectId || project.id === restrictedProjectId)
              .map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            {projectId && !projects.some((project) => project.id === projectId) && (
              <option value={projectId}>
                {restrictedProjectId ? "Проект исходного чата" : "Сохранённый проект"}
              </option>
            )}
          </select>
        </label>
        <details open>
          <summary>Исходное сообщение</summary>
          <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{message.content}</p>
          {origin && (
            <a
              href={
                "/?" +
                new URLSearchParams({ chat: origin.chat_id, message: origin.message_id }).toString()
              }
            >
              Ответ, из которого начат чат
            </a>
          )}
        </details>
        {files.length > 0 && (
          <fieldset disabled={busy}>
            <legend>Входные JSON-файлы</legend>
            {files.map((file) => (
              <label key={file.index} className="proposal-history">
                <input
                  type="checkbox"
                  checked={indexes.includes(file.index)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    const next = checked
                      ? [...indexes, file.index]
                      : indexes.filter((index) => index !== file.index);
                    setIndexes(next);
                    remember(projectId, next);
                  }}
                />
                {file.name}
              </label>
            ))}
          </fieldset>
        )}
        {files.some((file) => indexes.includes(file.index)) && (
          <ul aria-label="Выбранные вложения сообщения">
            {files
              .filter((file) => indexes.includes(file.index))
              .map((file) => (
                <li key={file.index}>
                  {file.name} · <FileFingerprint content={file.content} />
                </li>
              ))}
          </ul>
        )}
        <label className="proposal-history">
          Оригиналы DOCX и XLSX
          <input
            type="file"
            accept=".docx,.xlsx"
            multiple
            disabled={busy || readingOffice}
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              if (files.length) void selectOfficeFiles(files);
            }}
          />
        </label>
        {readingOffice && <p role="status">Читаем офисные оригиналы…</p>}
        {officeFiles.length > 0 && (
          <>
            <ul aria-label="Выбранные оригиналы Office">
              {officeFiles.map((file, index) => (
                <li key={index}>
                  {file.name} ·{" "}
                  <code style={{ overflowWrap: "anywhere" }}>SHA-256 {file.sha256}</code>
                </li>
              ))}
            </ul>
            <button type="button" disabled={busy} onClick={() => setOfficeFiles([])}>
              Убрать оригиналы Office
            </button>
          </>
        )}
        {excludedAttachments.length > 0 && (
          <p>Вложения вне расчёта — {excludedAttachments.map((file) => file.name).join(", ")}.</p>
        )}
        <details open>
          <summary>
            {recoveringEarlierVersion
              ? "Текущие инструкции и материалы проекта"
              : "Инструкции и материалы проекта"}
          </summary>
          {preview ? (
            <>
              <p>Версия материалов проекта {preview.version}.</p>
              <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {preview.instructions || "Сохранённых инструкций нет."}
              </p>
              {preview.attachments.length > 0 && (
                <>
                  <p>
                    Материалы проекта — {preview.attachments.map((file) => file.name).join(", ")}.
                  </p>
                  <ul aria-label="Файлы версии материалов проекта">
                    {preview.attachments.map((file, index) => (
                      <li key={index}>
                        {file.name} · <FileFingerprint content={file.content} />
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          ) : (
            <p>Инструкции пока недоступны.</p>
          )}
          {recoveringEarlierVersion ? (
            <p>
              При повторе проверяется прежняя отправка с версией материалов {pendingVersion}.
              Показанная редакция доступна для новой отправки после проверки прежней.
            </p>
          ) : (
            <p>
              Инструкции и материалы сохраняются в состоянии задачи. Расчёт использует только
              выбранные JSON-данные и оригиналы Office.
            </p>
          )}
        </details>
        <p>
          Переносится одно сообщение. Другие сообщения, память чата и его разрешения остаются в
          чате.
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="proposal-actions">
          <button
            type="button"
            disabled={busy || readingOffice || disabled || !preview || !hasInput}
            onClick={() => void submit()}
          >
            Создать задачу сравнения
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Отмена
          </button>
        </div>
      </div>
    </section>
  );
}
