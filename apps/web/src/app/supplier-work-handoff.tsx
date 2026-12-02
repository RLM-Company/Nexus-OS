"use client";

import type { ChatBranchList, CreateSupplierWorkHandoff, ManagerWork } from "@cosmora/contracts";
import type { ChatAttachment, ChatTextAttachment } from "@cosmora/contracts/chat-attachments";
import { useEffect, useRef, useState } from "react";
import {
  clearAcceptedSupplierOfficeDraft,
  loadSupplierOfficeDraft,
  readSupplierOfficeFile,
  saveSupplierOfficeDraft,
  SUPPLIER_OFFICE_FILE_LIMIT,
  supplierFileHash,
  type SupplierOfficeDraft
} from "./supplier-office-draft";
import { SupplierPdfPicker, type SupplierPdfSelection } from "./supplier-pdf-selection";

type Materials = {
  project_id: string;
  version: number;
  instructions: string;
  attachments: ChatTextAttachment[];
};
type Source = { id: string; content: string; attachments?: ChatAttachment[] };
type ProjectChoice = { id: string; title: string };
type Attempt = { signature: string; id: string };
type PdfDraft = { projectId: string; files: SupplierPdfSelection[] };
type DocumentRun = NonNullable<CreateSupplierWorkHandoff["document_run"]> & {
  question: string;
  files: { id: string; name: string; version: string; sha256: string; bytes: number }[];
};
type DocumentRunDraft = { projectId: string; run: DocumentRun };
type StoredHandoff = {
  project?: string | null;
  request?: Attempt | null;
  selection?: { projectId: string; indexes: number[] };
  pdf?: PdfDraft | null;
  documentRun?: DocumentRunDraft | null;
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
        const hash = await supplierFileHash(new TextEncoder().encode(content));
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
  ownerScope,
  onClose,
  disabled
}: {
  chatId: string;
  message: Source;
  projects: ProjectChoice[];
  restrictedProjectId: string | null;
  ownerScope: string | null;
  onClose: () => void;
  disabled: boolean;
}) {
  const files = jsonFiles(message);
  const storageKey = "cosmora:supplier-handoff:" + chatId + ":" + message.id;
  const officeDraftKey = ownerScope ? `${ownerScope}:${chatId}:${message.id}` : null;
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
  const [officeDraft, setOfficeDraft] = useState<SupplierOfficeDraft[]>([]);
  const [officeReady, setOfficeReady] = useState(!officeDraftKey);
  const [officeBusy, setOfficeBusy] = useState(false);
  const [pdfDraft, setPdfDraft] = useState(initial.pdf ?? null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [runDraft, setRunDraft] = useState(initial.documentRun ?? null);
  const [availableRuns, setAvailableRuns] = useState<{ projectId: string; runs: DocumentRun[] }>();
  const [runLoadFailed, setRunLoadFailed] = useState<string>();
  const [offlineNotice, setOfflineNotice] = useState("");
  const lock = useRef(false);
  const newProject = useRef(initial.project ?? null);
  const [attempt, setAttempt] = useState(initial.request ?? null);
  const submission = useRef<AbortController | null>(null);

  useEffect(() => () => submission.current?.abort(), []);
  useEffect(() => {
    if (!officeDraftKey) return;
    let active = true;
    void loadSupplierOfficeDraft(officeDraftKey)
      .then((draft) => {
        if (active) setOfficeDraft(draft);
      })
      .catch(() => {
        if (active) setOfflineNotice("Черновик оригиналов не удалось прочитать в этом браузере.");
      })
      .finally(() => {
        if (active) setOfficeReady(true);
      });
    return () => {
      active = false;
    };
  }, [officeDraftKey]);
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

  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    const url = "/api/v1/projects/" + encodeURIComponent(projectId) + "/document-library/answers";
    void fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const { answers } = (await response.json()) as {
          answers: {
            id: string;
            question: string;
            updated_at: string;
            status: string;
            coverage: {
              sources_sha256?: string;
              phase: string;
              failed_chunks: number;
              files: {
                file_id: string;
                name: string;
                version: string;
                sha256: string;
                bytes: number;
              }[];
            } | null;
          }[];
        };
        const runs = answers.flatMap((answer): DocumentRun[] => {
          const coverage = answer.coverage;
          if (
            answer.status !== "done" ||
            coverage?.phase !== "complete" ||
            coverage.failed_chunks ||
            !coverage.sources_sha256
          )
            return [];
          return [
            {
              id: answer.id,
              version: answer.updated_at,
              question: answer.question,
              sources_sha256: coverage.sources_sha256,
              files: coverage.files.map(({ file_id, ...file }) => ({ id: file_id, ...file }))
            }
          ];
        });
        if (!controller.signal.aborted) {
          setAvailableRuns({ projectId, runs });
          setRunLoadFailed(undefined);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setRunLoadFailed(projectId);
      });
    return () => controller.abort();
  }, [projectId]);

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
  const hasInput = indexes.length > 0 || officeDraft.length > 0 || /^\s*\{/.test(message.content);
  const selectedRun = runDraft?.projectId === projectId ? runDraft.run : null;
  const documentRun = selectedRun
    ? {
        id: selectedRun.id,
        version: selectedRun.version,
        sources_sha256: selectedRun.sources_sha256
      }
    : null;
  const pdfFiles = pdfDraft?.projectId === projectId ? pdfDraft.files : [];
  const pdfSources = pdfFiles.map(({ file_id, version, sha256 }) => ({ file_id, version, sha256 }));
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
      ...(officeDraft.length > 0 ? [officeDraft.map(({ name, sha256 }) => [name, sha256])] : []),
      ...(pdfSources.length > 0 ? [{ pdfSources }] : []),
      ...(documentRun ? [{ documentRun }] : [])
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
    savedAttempt = attempt,
    savedPdf = pdfDraft,
    savedRun = runDraft
  ) => {
    try {
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          project: newProject.current,
          request: savedAttempt,
          selection: { projectId: selectedProject, indexes: selectedIndexes },
          pdf: savedPdf,
          documentRun: savedRun
        } satisfies StoredHandoff)
      );
    } catch {
      // The current view keeps its selection and retry identity.
    }
  };
  const setOfficeFiles = async (
    read: () => SupplierOfficeDraft[] | Promise<SupplierOfficeDraft[]>
  ) => {
    setOfficeBusy(true);
    setError("");
    try {
      const selected = await read();
      setOfficeDraft(selected);
      setOfflineNotice("");
      if (officeDraftKey) {
        await saveSupplierOfficeDraft(officeDraftKey, selected).catch(() => {
          setOfflineNotice("Черновик оригиналов доступен, пока эта форма открыта.");
        });
      } else if (selected.length > 0) {
        setOfflineNotice("Черновик оригиналов доступен, пока эта форма открыта.");
      }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Не удалось прочитать оригиналы.");
    } finally {
      setOfficeBusy(false);
    }
  };
  const submit = async () => {
    if (lock.current || disabled || officeBusy || pdfBusy || !officeReady || !preview || !hasInput)
      return;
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
        ...(officeDraft.length > 0
          ? { office_documents: officeDraft.map(({ name, bytes }) => ({ name, bytes })) }
          : {}),
        ...(pdfSources.length > 0 ? { pdf_sources: pdfSources } : {}),
        ...(documentRun ? { document_run: documentRun } : {})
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
      const work = (await response.json()) as Partial<
        Pick<ManagerWork, "id" | "supplier_handoff">
      > & { error?: string };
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
      if (work.error === "INVALID_SUPPLIER_SOURCE") {
        setAttempt(null);
        remember(projectId, indexes, null);
        throw Error(
          "Выберите входные JSON-файлы со спецификацией и предложениями. Общий ввод — до 8 000 символов."
        );
      }
      if (work.error === "INVALID_SUPPLIER_DOCUMENT" || work.error === "SUPPLIER_DOCUMENT_LIMIT") {
        setAttempt(null);
        remember(projectId, indexes, null);
        throw Error(
          work.error === "SUPPLIER_DOCUMENT_LIMIT"
            ? "Комплект оригиналов превышает лимит. Измените выбор и проверьте его снова."
            : "Koswork не смог разобрать оригиналы. Проверьте файлы и структуру требований и предложений."
        );
      }
      if (work.error === "SUPPLIER_SOURCE_NOT_FOUND")
        throw Error(
          "Исходное сообщение или проект недоступны. Сверьте доступ и повторите с тем же выбором."
        );
      if (work.error === "SUPPLIER_DOCUMENT_NOT_FOUND" || work.error === "SUPPLIER_DOCUMENT_STALE")
        throw Error(
          work.error === "SUPPLIER_DOCUMENT_NOT_FOUND"
            ? "Один из источников больше недоступен. Сверьте доступ или замените источник."
            : "Снимок источников устарел. Проверьте версии и выберите источники снова."
        );
      if (!response.ok || !work.id) throw Error("Не удалось перенести сообщение в Koswork.");
      const expectedDocuments = [
        ...officeDraft.map(({ name, sha256, size }) => ({
          name,
          sha256,
          version: `sha256:${sha256}`,
          bytes: size,
          id: `office:${sha256}`
        })),
        ...pdfFiles.map(({ file_id, name, sha256, version, bytes }) => ({
          name,
          sha256,
          version,
          bytes,
          id: file_id
        })),
        ...(selectedRun?.files ?? [])
      ];
      const accepted = work.supplier_handoff?.documents?.sources;
      const analysis = work.supplier_handoff?.documents?.analysis;
      if (
        documentRun &&
        (analysis?.id !== documentRun.id ||
          analysis.version !== documentRun.version ||
          analysis.sources_sha256 !== documentRun.sources_sha256)
      )
        throw Error("Сохранённый анализ не подтверждён. Повторите отправку с тем же выбором.");
      if (
        expectedDocuments.length > 0 &&
        (accepted?.length !== expectedDocuments.length ||
          expectedDocuments.some((file, index) => {
            const actual = accepted[index];
            return (
              actual?.id !== file.id ||
              actual.name !== file.name ||
              actual.sha256 !== file.sha256 ||
              actual.version !== file.version ||
              actual.bytes !== file.bytes
            );
          }))
      )
        throw Error("Версии оригиналов не подтверждены. Повторите отправку с тем же выбором.");
      if (!controller.signal.aborted) {
        if (officeDraftKey && officeDraft.length > 0)
          await clearAcceptedSupplierOfficeDraft(officeDraftKey, officeDraft).catch(
            () => undefined
          );
        if (controller.signal.aborted) return;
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
            disabled={busy || pdfBusy || Boolean(restrictedProjectId)}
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
        {excludedAttachments.length > 0 && (
          <p>Вложения вне расчёта — {excludedAttachments.map((file) => file.name).join(", ")}.</p>
        )}
        <fieldset disabled={busy || officeBusy || !officeReady}>
          <legend>Оригиналы требований и предложений</legend>
          <label>
            Выбрать DOCX и XLSX
            <input
              type="file"
              accept=".docx,.xlsx"
              multiple
              onChange={(event) => {
                const selected = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                if (!selected.length) return;
                void setOfficeFiles(async () => {
                  if (selected.length > SUPPLIER_OFFICE_FILE_LIMIT)
                    throw Error("За один раз можно выбрать до четырёх оригиналов.");
                  return Promise.all(selected.map(readSupplierOfficeFile));
                });
              }}
            />
          </label>
          <p>До четырёх файлов, до 2 МиБ каждый.</p>
          {officeDraft.length > 0 && (
            <ul aria-label="Выбранные оригиналы DOCX и XLSX">
              {officeDraft.map((file, index) => (
                <li key={`${file.sha256}:${index}`}>
                  {file.name} · {file.size} байт · версия SHA-256{" "}
                  <code style={{ overflowWrap: "anywhere" }}>{file.sha256}</code>{" "}
                  <button
                    type="button"
                    aria-label={`Убрать ${file.name}`}
                    onClick={() =>
                      void setOfficeFiles(() => officeDraft.filter((_, n) => n !== index))
                    }
                  >
                    Убрать
                  </button>
                </li>
              ))}
            </ul>
          )}
          {offlineNotice && <p role="status">{offlineNotice}</p>}
        </fieldset>
        {projectId && (
          <SupplierPdfPicker
            key={projectId}
            projectId={projectId}
            disabled={busy || pdfBusy}
            selected={pdfFiles}
            onBusy={setPdfBusy}
            onChange={(files) => {
              const next = { projectId, files };
              setPdfDraft(next);
              remember(projectId, indexes, attempt, next);
              setError("");
            }}
          />
        )}
        {projectId && (
          <fieldset disabled={busy}>
            <legend>Сохранённый анализ документов</legend>
            <label>
              Завершённый анализ
              <select
                value={selectedRun?.id ?? ""}
                onChange={(event) => {
                  const run =
                    availableRuns?.projectId === projectId
                      ? availableRuns.runs.find(({ id }) => id === event.target.value)
                      : undefined;
                  const next = run ? { projectId, run } : null;
                  setRunDraft(next);
                  remember(projectId, indexes, attempt, pdfDraft, next);
                  setError("");
                }}
              >
                <option value="">Не использовать</option>
                {availableRuns?.projectId === projectId &&
                  availableRuns.runs.map((run) => (
                    <option key={run.id} value={run.id}>
                      {run.question} · {run.version}
                    </option>
                  ))}
                {selectedRun && !availableRuns?.runs.some(({ id }) => id === selectedRun.id) && (
                  <option value={selectedRun.id}>{selectedRun.question} · сохранённый выбор</option>
                )}
              </select>
            </label>
            {runLoadFailed === projectId && <p role="status">Список анализов недоступен.</p>}
            {selectedRun && (
              <ul aria-label="Источники сохранённого анализа">
                {selectedRun.files.map((file) => (
                  <li key={file.id}>
                    {file.name} · версия {file.version} · <code>{file.sha256}</code>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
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
              выбранные входные файлы или JSON в сообщении.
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
            disabled={
              busy || officeBusy || pdfBusy || !officeReady || disabled || !preview || !hasInput
            }
            onClick={() => void submit()}
          >
            Создать задачу сравнения
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy || officeBusy || pdfBusy}
            onClick={onClose}
          >
            Отмена
          </button>
        </div>
      </div>
    </section>
  );
}
