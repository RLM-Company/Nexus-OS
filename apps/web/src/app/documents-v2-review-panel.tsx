"use client";
import { useEffect, useRef, useState } from "react";
import type { DocumentsV2 } from "@cosmora/contracts";
import type { DocumentReview, ReviewMode, ReviewRange } from "@cosmora/core";
import { combineDocumentReviews } from "@cosmora/core/documents-browser";
import {
  activeGeneration,
  cancelGeneration,
  documentUrl,
  readGenerationJob,
  readGenerationStatus,
  submitGeneration,
  type GenerationStatus,
  type GenerationSubmission
} from "./documents-v2-generation-client";
import {
  DocumentRequestError,
  documentRequest,
  documentsBase
} from "./documents-v2-template-client";
import styles from "./documents-v2-editor.module.css";

type Source = { id: string; name: string; sealed: number };
export function DocumentReviewPanel({
  projectId,
  document: doc,
  disabled
}: {
  projectId: string;
  document: DocumentsV2;
  disabled: boolean;
}) {
  const url = documentUrl(projectId, doc.id) + "/generation";
  const [opened, setOpened] = useState(false);
  const [status, setStatus] = useState<GenerationStatus | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [ranges, setRanges] = useState<ReviewRange[]>([]);
  const [mode, setMode] = useState<ReviewMode>("critique");
  const [offset, setOffset] = useState(0);
  const [count, setCount] = useState(Math.min(20, doc.blocks.length));
  const [brief, setBrief] = useState(
    "Проверь аргументацию, структуру, грамотность и соответствие заданию."
  );
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState<GenerationSubmission | null>(null);
  const [result, setResult] = useState<DocumentReview | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [collection, setCollection] = useState<ReturnType<typeof combineDocumentReviews> | null>(
    null
  );
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    let loading = false;
    const refresh = async () => {
      if (loading || pending.current) return;
      loading = true;
      try {
        const data = await readGenerationStatus(url, controller.signal);
        if (!controller.signal.aborted && !pending.current) setStatus(data);
      } catch {
        if (!controller.signal.aborted) setStatus(null);
      } finally {
        loading = false;
      }
    };
    void refresh();
    void documentRequest<{ sources: Source[] }>(documentsBase(projectId) + "/sources", {
      signal: controller.signal
    })
      .then((data) => {
        if (!controller.signal.aborted)
          setSources(data.sources.filter((item) => item.sealed === 1));
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Не удалось получить источники.");
      });
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [opened, url, projectId]);
  useEffect(() => () => pending.current?.abort(), []);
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
        setError(cause instanceof Error ? cause.message : "Ошибка анализа.");
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const submit = (input: GenerationSubmission) =>
    run(async (signal) => {
      setUncertain(input);
      try {
        await submitGeneration(url, input, signal);
      } catch (cause) {
        // Definite pre-dispatch validation denials may be corrected. Unknown transport
        // failures retain the original idempotency key and explicit retry.
        if (
          cause instanceof DocumentRequestError &&
          [400, 403, 404, 413, 423].includes(cause.status)
        ) {
          setUncertain(null);
          setConsent(false);
        }
        throw cause;
      }
      signal.throwIfAborted();
      setUncertain(null);
      setConsent(false);
      const next = await readGenerationStatus(url, signal);
      signal.throwIfAborted();
      setStatus(next);
    });
  const active = status?.jobs.some(activeGeneration) ?? false;
  const waiting =
    uncertain && !status?.jobs.some((job) => job.id === uncertain.body.id) ? uncertain : null;
  const reviewJobs =
    status?.jobs.filter((job) => job.kind === "review" && job.revision === doc.revision) ?? [];
  const validRanges =
    ranges.every(
      (r) =>
        Number.isSafeInteger(r.first_page) &&
        Number.isSafeInteger(r.last_page) &&
        r.first_page > 0 &&
        r.last_page >= r.first_page &&
        r.last_page <= 10000
    ) &&
    ranges.reduce((n, r) => n + r.last_page - r.first_page + 1, 0) <=
      (mode === "search" || mode === "semantic" ? 100 : 12);
  const validBlocks =
    Number.isSafeInteger(offset) &&
    Number.isSafeInteger(count) &&
    offset >= 0 &&
    count >= 0 &&
    count <= 40 &&
    offset + count <= doc.blocks.length;
  const ready =
    !!status?.available &&
    !disabled &&
    !busy &&
    !active &&
    !waiting &&
    consent &&
    brief.trim() &&
    validRanges &&
    validBlocks &&
    (mode === "compare"
      ? new Set(ranges.map((r) => r.source_id)).size >= 2
      : mode === "search" || mode === "semantic"
        ? ranges.length > 0 && count === 0
        : count > 0);
  const updateRange = (i: number, patch: Partial<ReviewRange>) => {
    setRanges((old) => old.map((r, j) => (i === j ? { ...r, ...patch } : r)));
    setConsent(false);
  };
  return (
    <details
      aria-label="Рецензирование документа"
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary>Document Intelligence · сравнение источников и ИИ-критик</summary>
      {disabled && <p>Сначала сохраните документ.</p>}
      {error && <p role="alert">{error}</p>}
      <fieldset
        className={styles.toolbar}
        disabled={disabled || busy || active || Boolean(waiting)}
      >
        <legend>Область анализа</legend>
        <label>
          Режим
          <select
            value={mode}
            onChange={(event) => {
              const next = event.target.value as ReviewMode;
              setMode(next);
              if (next === "search" || next === "semantic") {
                setCount(0);
                setOffset(0);
                setBrief("");
              } else if (mode === "search" || mode === "semantic") {
                setCount(Math.min(20, doc.blocks.length));
                setBrief("");
              }
              setConsent(false);
            }}
          >
            <option value="critique">Проверить документ</option>
            <option value="compare">Сравнить источники</option>
            <option value="search">Поиск ответа по источникам с ИИ</option>
            <option value="semantic">Локальный семантический поиск</option>
          </select>
        </label>
        <label>
          Начальный индекс блока (с 0)
          <input
            type="number"
            min={0}
            max={doc.blocks.length}
            value={offset}
            onChange={(event) => {
              setOffset(Number(event.target.value));
              setConsent(false);
            }}
          />
        </label>
        <label>
          Количество блоков
          <input
            type="number"
            min={0}
            max={40}
            value={count}
            onChange={(event) => {
              setCount(Number(event.target.value));
              setConsent(false);
            }}
          />
        </label>
        <small>
          Всего блоков: {doc.blocks.length}. Изображения анализируются по описанию, вёрстка — по
          параметрам.
        </small>
        {ranges.map((range, i) => (
          <div key={i}>
            <label>
              Источник
              <select
                aria-label="Источник"
                value={range.source_id}
                onChange={(event) => updateRange(i, { source_id: event.target.value })}
              >
                {sources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              С страницы
              <input
                type="number"
                min={1}
                value={range.first_page}
                onChange={(event) => updateRange(i, { first_page: Number(event.target.value) })}
              />
            </label>
            <label>
              По страницу
              <input
                type="number"
                min={1}
                value={range.last_page}
                onChange={(event) => updateRange(i, { last_page: Number(event.target.value) })}
              />
            </label>
            <button
              type="button"
              onClick={() => {
                setRanges((old) => old.filter((_, j) => j !== i));
                setConsent(false);
              }}
            >
              Удалить диапазон
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={!sources.length || ranges.length >= 6}
          onClick={() => {
            setRanges((old) => [
              ...old,
              { source_id: sources[0]!.id, first_page: 1, last_page: 1 }
            ]);
            setConsent(false);
          }}
        >
          Добавить диапазон источника
        </button>
        <small>
          {mode === "semantic"
            ? "Семантический поиск: до 96 отрывков по 600 символов, с перекрытием. Если локальный энкодер недоступен, используется лексический отбор. Большой диапазон разбейте на части."
            : mode === "search"
              ? "До 100 страниц и 8 МБ текста: локальный поиск по словам, затем ИИ анализирует до 12 найденных фрагментов. Это не полный смысловой индекс. При отсутствии результатов измените запрос."
              : "До 12 страниц и 24 000 символов извлечённого текста за запрос. Если объём превышен, сузьте диапазон."}{" "}
          Неизвлечённые страницы явно отмечаются.
        </small>
        <label>
          Задание
          <textarea
            aria-label="Задание"
            value={brief}
            maxLength={3000}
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
          Разрешаю передачу выбранных фрагментов, параметров оформления и задания модели, а также
          расход токенов
        </label>
        <button
          type="button"
          disabled={!ready}
          onClick={() =>
            void submit({
              kind: "review",
              body: {
                id: crypto.randomUUID(),
                revision: doc.revision,
                brief,
                consent: true,
                mode,
                ranges,
                block_offset: offset,
                block_count: count
              }
            })
          }
        >
          Запустить анализ
        </button>
      </fieldset>
      {waiting && (
        <button
          type="button"
          disabled={disabled || busy || active || !status?.available}
          onClick={() => void submit(waiting)}
        >
          Повторить тот же запрос
        </button>
      )}
      {reviewJobs.some((job) => job.status === "succeeded") && (
        <fieldset disabled={busy}>
          <legend>Сводка нескольких порций анализа</legend>
          <small>
            Выберите до 20 готовых отчётов текущей версии. Объединение локальное, без нового запроса
            модели.
          </small>
          {reviewJobs
            .filter((job) => job.status === "succeeded")
            .map((job) => (
              <label key={job.id}>
                <input
                  type="checkbox"
                  checked={picked.includes(job.id)}
                  disabled={!picked.includes(job.id) && picked.length >= 20}
                  onChange={(event) => {
                    setPicked((old) =>
                      event.target.checked ? [...old, job.id] : old.filter((id) => id !== job.id)
                    );
                    setCollection(null);
                  }}
                />
                Отчёт {job.created_at.slice(0, 19)} UTC · {job.id.slice(0, 8)}
              </label>
            ))}
          <button
            type="button"
            disabled={!picked.length}
            onClick={() =>
              void run(async (signal) => {
                const batches = [];
                for (const id of picked) {
                  const detail = await readGenerationJob(url, id, signal);
                  signal.throwIfAborted();
                  if (detail.kind !== "review" || detail.status !== "succeeded" || !detail.result)
                    throw Error("Отчёт недоступен.");
                  batches.push({ job_id: id, report: detail.result as DocumentReview });
                }
                setCollection(combineDocumentReviews(doc.id, doc.revision, batches));
              })
            }
          >
            Собрать сводку
          </button>
          {collection && (
            <section aria-label="Сводка анализа">
              <p>
                Объединено отчётов: {collection.reports.length}. Уникальных блоков:{" "}
                {collection.block_count}.
              </p>
              {collection.sources.map((source) => (
                <p key={source.source_id}>
                  {sources.find((item) => item.id === source.source_id)?.name ?? source.source_id}:
                  охвачено диапазонами {source.encountered_pages} из {source.total_pages}, с
                  читаемым текстом {source.readable_pages}, фрагменты переданы модели с{" "}
                  {source.supplied_pages} страниц, вне диапазонов {source.unvisited_pages}.
                </p>
              ))}
              {collection.reports.map((batch) => (
                <details key={batch.job_id}>
                  <summary>Отчёт {batch.job_id.slice(0, 8)}</summary>
                  <p>{batch.report.summary}</p>
                  {batch.report.limitations.map((item, index) => (
                    <p key={index}>{item}</p>
                  ))}
                </details>
              ))}
              <small>
                Это объединение отдельных отчётов, не повторная проверка выводов и не полный анализ
                всех страниц.
              </small>
              <button
                type="button"
                onClick={() => {
                  const blob = new Blob([JSON.stringify(collection, null, 2)], {
                    type: "application/json"
                  });
                  const objectUrl = URL.createObjectURL(blob),
                    link = window.document.createElement("a");
                  link.href = objectUrl;
                  link.download = "kosmora-review-collection.json";
                  link.click();
                  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
                }}
              >
                Скачать сводку с цитатами JSON
              </button>
            </section>
          )}
        </fieldset>
      )}
      {reviewJobs.map((job) => (
        <div key={job.id} className={styles.toolbar}>
          <small>
            {job.created_at.slice(0, 19)} UTC · {job.status}
            {job.error_code === "GENERATION_SEMANTIC_UNAVAILABLE"
              ? " — локальная модель недоступна, лексических совпадений нет"
              : ""}
          </small>
          <button
            type="button"
            disabled={busy || job.status !== "succeeded"}
            onClick={() =>
              void run(async (signal) => {
                const detail = await readGenerationJob(url, job.id, signal);
                signal.throwIfAborted();
                if (detail.kind !== "review" || detail.revision !== doc.revision || !detail.result)
                  throw Error("Результат недоступен.");
                setResult(detail.result as DocumentReview);
              })
            }
          >
            Открыть отчёт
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
              Отменить анализ
            </button>
          )}
        </div>
      ))}
      {result && (
        <section aria-label="Отчёт рецензента">
          <strong>
            Отчёт по версии {result.revision} ·{" "}
            {result.mode === "compare"
              ? "сравнение"
              : result.mode === "search" || result.mode === "semantic"
                ? "поиск ответа"
                : "критика"}
          </strong>
          <p>{result.summary}</p>
          {result.retrieval && (
            <small>
              Просмотрено локальным поиском фрагментов: {result.retrieval.scanned_fragments};
              передано модели: {result.retrieval.selected_fragments}. Метод:{" "}
              {result.retrieval.method === "semantic_local"
                ? "локальная модель"
                : result.retrieval.method === "ranked_keywords_fallback"
                  ? "лексический резервный режим (семантическая модель недоступна)"
                  : "лексический поиск"}
              .{" "}
              {result.retrieval.method !== "semantic_local" &&
                "Смысловые совпадения без общих ключевых слов могут быть пропущены."}
            </small>
          )}
          <small>
            Передано блоков: {result.supplied_blocks.length} из {result.total_blocks}. Это область
            входных данных, не доказательство полного прочтения моделью.
          </small>
          {result.coverage.map((range, i) => (
            <p key={i}>
              {sources.find((s) => s.id === range.source_id)?.name ?? range.source_id} · страницы{" "}
              {range.first_page}–{range.last_page} из {range.total_pages}:{" "}
              {range.pages
                .map(
                  (page) =>
                    page.page + " (" + page.state + ", " + page.supplied_fragments + " фрагм.)"
                )
                .join(", ")}
            </p>
          ))}
          {result.findings.map((finding, i) => (
            <article key={i}>
              <strong>
                {finding.category} · {finding.severity}
                {finding.block_id ? " · " + finding.block_id : ""}
              </strong>
              <p>{finding.message}</p>
              <p>{finding.suggestion}</p>
              {finding.evidence.map((e, j) => (
                <blockquote key={j}>
                  «{e.anchor.quote}» —{" "}
                  {sources.find((s) => s.id === e.anchor.source_id)?.name ?? e.anchor.source_id},
                  стр. {e.anchor.page}
                  {e.extraction === "ocr" ? " (OCR, сверить оригинал)" : ""}
                </blockquote>
              ))}
            </article>
          ))}
          <strong>Ограничения</strong>
          {result.limitations.map((item, i) => (
            <p key={i}>{item}</p>
          ))}
          <small>
            Совпадение цитаты с извлечённым источником не доказывает истинность вывода. Документ не
            изменён.
          </small>
        </section>
      )}
    </details>
  );
}
