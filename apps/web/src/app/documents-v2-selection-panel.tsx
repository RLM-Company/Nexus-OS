"use client";
import { useEffect, useRef, useState } from "react";
import type { DocumentsV2 } from "@cosmora/contracts";
import {
  applyDocumentSelectionProposal,
  type DocumentSelection,
  type DocumentSelectionProposal
} from "@cosmora/core/documents-browser";
import {
  documentUrl,
  readGenerationStatus,
  readGenerationJob,
  submitGeneration,
  cancelGeneration,
  activeGeneration,
  type GenerationStatus,
  type GenerationSubmission,
  type JobDetail
} from "./documents-v2-generation-client";
import styles from "./documents-v2-editor.module.css";
export function DocumentSelectionPanel({
  projectId,
  document,
  selection,
  disabled,
  onAccept
}: {
  projectId: string;
  document: DocumentsV2;
  selection: DocumentSelection | null;
  disabled: boolean;
  onAccept: (document: DocumentsV2) => void;
}) {
  const url = documentUrl(projectId, document.id) + "/generation";
  const [opened, setOpened] = useState(false);
  const [status, setStatus] = useState<GenerationStatus | null>(null);
  const [brief, setBrief] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState<GenerationSubmission | null>(null);
  const [preview, setPreview] = useState<JobDetail | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    let loading = false;
    const refresh = async () => {
      if (loading || pending.current) return;
      loading = true;
      try {
        const result = await readGenerationStatus(url, controller.signal);
        if (!controller.signal.aborted && !pending.current) setStatus(result);
      } catch {
        if (!controller.signal.aborted) setStatus(null);
      } finally {
        loading = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => {
      window.clearInterval(timer);
      controller.abort();
      pending.current?.abort();
    };
  }, [url, opened]);
  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      await action(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Ошибка запроса.");
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const submit = (input: GenerationSubmission) =>
    run(async (signal) => {
      setUncertain(input);
      await submitGeneration(url, input, signal);
      signal.throwIfAborted();
      setUncertain(null);
      setConsent(false);
      const latest = await readGenerationStatus(url, signal);
      signal.throwIfAborted();
      setStatus(latest);
    });
  const jobs =
    status?.jobs.filter((job) => job.kind === "selection" && job.revision === document.revision) ??
    [];
  const active = status?.jobs.some(activeGeneration) ?? false;
  const waiting =
    uncertain && !status?.jobs.some((job) => job.id === uncertain.body.id) ? uncertain : null;
  const block = selection
    ? document.blocks.find((item) => item.id === selection.block_id)
    : undefined;
  const text =
    block && (block.kind === "paragraph" || block.kind === "heading") && selection
      ? block.text.slice(selection.start_utf16, selection.end_utf16)
      : "";
  const proposal = preview?.result as DocumentSelectionProposal | null | undefined;
  return (
    <details onToggle={(event) => setOpened(event.currentTarget.open)}>
      <summary>Редактирование выделенного текста с ИИ</summary>
      {disabled && <p>Сначала сохраните текущие изменения документа.</p>}
      <fieldset
        className={styles.toolbar}
        disabled={disabled || busy || active || Boolean(waiting)}
      >
        <legend>Выделите фрагмент в редакторе и опишите правку</legend>
        <p>{text ? text.slice(0, 500) : "Нет выделенного фрагмента."}</p>
        <label>
          Запрос
          <textarea
            value={brief}
            maxLength={6000}
            onChange={(event) => {
              setBrief(event.target.value);
              setConsent(false);
            }}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={consent}
            onChange={(event) => setConsent(event.target.checked)}
          />
          Разрешаю передачу выделенного текста и запроса модели и расход токенов
        </label>
        <button
          type="button"
          disabled={
            !status?.available ||
            !selection ||
            !text ||
            text.length > 12000 ||
            !brief.trim() ||
            !consent
          }
          onClick={() => {
            if (!selection) return;
            void submit({
              kind: "selection",
              body: {
                ...selection,
                id: crypto.randomUUID(),
                revision: document.revision,
                brief,
                consent: true
              }
            });
          }}
        >
          Предложить правку
        </button>
      </fieldset>
      {waiting && (
        <button
          type="button"
          disabled={disabled || busy || active || !status?.available}
          onClick={() => void submit(waiting)}
        >
          Повторить тот же неподтверждённый запрос
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {jobs.map((job) => (
        <div key={job.id} className={styles.toolbar}>
          <small>
            {job.created_at.slice(11, 19)} UTC · {job.status}
          </small>
          <button
            type="button"
            disabled={busy || job.status !== "succeeded"}
            onClick={() =>
              void run(async (signal) => {
                const result = await readGenerationJob(url, job.id, signal);
                signal.throwIfAborted();
                setPreview(result);
              })
            }
          >
            Посмотреть правку
          </button>
          {activeGeneration(job) && (
            <button
              type="button"
              disabled={busy || job.status === "cancelling"}
              onClick={() =>
                void run(async (signal) => {
                  await cancelGeneration(url, job.id, signal);
                })
              }
            >
              Отменить запрос
            </button>
          )}
        </div>
      ))}
      {proposal && (
        <section aria-label="Сравнение правки">
          <strong>Исходный фрагмент</strong>
          <pre>{proposal.original}</pre>
          <strong>Предложение модели</strong>
          <pre>{proposal.replacement || "(удаление фрагмента)"}</pre>
          <small>Факты и формулировки требуют проверки. Версия не меняется автоматически.</small>
          <button
            type="button"
            disabled={busy || disabled}
            onClick={() => {
              try {
                const next = applyDocumentSelectionProposal(document, proposal);
                onAccept({ ...next, id: document.id, revision: document.revision });
                setPreview(null);
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : "Правка недоступна.");
              }
            }}
          >
            Принять в редактор (без сохранения)
          </button>
          <button type="button" onClick={() => setPreview(null)}>
            Отклонить
          </button>
        </section>
      )}
    </details>
  );
}
