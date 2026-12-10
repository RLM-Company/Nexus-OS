"use client";
import { useEffect, useRef, useState } from "react";
import type { DocumentsV2, DocumentsV2Anchor, DocumentsV2Coverage } from "@cosmora/contracts";
import {
  documentRequest,
  documentsBase,
  jsonRequest,
  uploadDocumentSource
} from "./documents-v2-template-client";
import { documentUrl } from "./documents-v2-generation-client";
import styles from "./documents-v2-editor.module.css";
type Source = {
  id: string;
  name: string;
  format: string;
  bytes: number;
  received: number;
  sealed: number;
};
type Cursor = { page: number; fragment: number; offset: number };
type Hit = { anchor: DocumentsV2Anchor; extraction: "text" | "ocr"; context: string };
type Search = {
  hits: Hit[];
  examined: Record<string, number>;
  next: Cursor | null;
  total_pages: number;
};
type Page = { page: number; state: string; fragments: { fragment_id: string; text: string }[] };
type Check = { id: string; verified: boolean; extraction: "text" | "ocr" | null };
type Props = {
  projectId: string;
  document?: DocumentsV2;
  disabled?: boolean;
  onSaved?: (doc: DocumentsV2) => void;
  onBusy?: (busy: boolean) => void;
};
export function DocumentEvidencePanel({
  projectId,
  document: doc,
  disabled = false,
  onSaved,
  onBusy
}: Props) {
  const base = documentsBase(projectId) + "/sources";
  const [sources, setSources] = useState<Source[] | null>(null);
  const [id, setId] = useState("");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<Search | null>(null);
  const [coverage, setCoverage] = useState<DocumentsV2Coverage | null>(null);
  const [page, setPage] = useState("1");
  const [reading, setReading] = useState<Page | null>(null);
  const [job, setJob] = useState("");
  const [target, setTarget] = useState("");
  const [chosen, setChosen] = useState<Hit | null>(null);
  const [approved, setApproved] = useState(false);
  const [ocr, setOcr] = useState(false);
  const [checks, setChecks] = useState<Check[]>([]);
  const [verifyNext, setVerifyNext] = useState<number | null>(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    onBusy?.(true);
    setError("");
    try {
      await action(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Ошибка источника.");
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        onBusy?.(false);
        setProgress(null);
      }
    }
  };
  const refresh = async (signal: AbortSignal) => {
    const data = await documentRequest<{ sources: Source[] }>(base, { signal });
    signal.throwIfAborted();
    setSources(data.sources);
  };
  const select = (value: string) => {
    setId(value);
    setCoverage(null);
    setReading(null);
    setSearch(null);
    setChosen(null);
    setApproved(false);
    setOcr(false);
    setJob("");
  };
  const source = sources?.find((item) => item.id === id);
  const url = base + "/" + encodeURIComponent(id);
  const doSearch = (cursor: Cursor) =>
    run(async (signal) => {
      const result = await documentRequest<Search>(
        url + "/search",
        jsonRequest("POST", { query, cursor, page_limit: 10 }, signal)
      );
      signal.throwIfAborted();
      setSearch(result);
      setChosen(null);
      setApproved(false);
      setOcr(false);
    });
  const docUrl = doc ? documentUrl(projectId, doc.id) : "";
  return (
    <details>
      <summary>
        {doc
          ? "Источники и проверяемые цитаты"
          : "Document Intelligence · чтение и поиск по источникам"}
      </summary>
      {error && <p role="alert">{error}</p>}
      <fieldset className={styles.toolbar} disabled={disabled || busy}>
        <legend>Библиотека источников проекта</legend>
        <button type="button" onClick={() => void run(refresh)}>
          Обновить список
        </button>
        <label>
          Загрузить PDF, DOCX, TXT или CSV (до 20 МБ)
          <input
            type="file"
            accept=".pdf,.docx,.txt,.csv"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (!file) return;
              void run(async (signal) => {
                const uploaded = await uploadDocumentSource(projectId, file, signal, setProgress);
                signal.throwIfAborted();
                select(uploaded.source_id);
                await refresh(signal);
              });
            }}
          />
        </label>
        {progress !== null && <progress value={progress} max={1} />}
        <label>
          Источник
          <select value={id} onChange={(event) => select(event.target.value)}>
            <option value="">Выбрать</option>
            {sources?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {item.sealed ? "загружен" : "не завершён"}
              </option>
            ))}
          </select>
        </label>
        {source?.sealed === 1 && (
          <>
            <button
              type="button"
              onClick={() =>
                void run(async (signal) => {
                  const result = await documentRequest<unknown>(
                    url + "/extract",
                    jsonRequest("POST", {}, signal)
                  );
                  signal.throwIfAborted();
                  setJob(JSON.stringify(result).slice(0, 300));
                })
              }
            >
              Запустить извлечение текста / OCR
            </button>
            <button
              type="button"
              onClick={() =>
                void run(async (signal) => {
                  const result = await documentRequest<unknown>(url + "/job", { signal });
                  signal.throwIfAborted();
                  setJob(JSON.stringify(result).slice(0, 300));
                })
              }
            >
              Проверить задачу извлечения
            </button>
            <a href={url + "/download"} download>
              Оригинал файла
            </a>
          </>
        )}
      </fieldset>
      {job && <p role="status">{job}</p>}
      {source?.sealed === 1 && (
        <fieldset className={styles.toolbar} disabled={disabled || busy}>
          <legend>Страницы и покрытие</legend>
          <button
            type="button"
            onClick={() =>
              void run(async (signal) => {
                const result = await documentRequest<DocumentsV2Coverage>(url + "/coverage", {
                  signal
                });
                signal.throwIfAborted();
                setCoverage(result);
              })
            }
          >
            Проверить покрытие
          </button>
          {coverage && (
            <small>
              Страниц: {coverage.total_pages}; индексировано:{" "}
              {coverage.pages.filter((p) => p.state === "indexed").length}; не прочитано:{" "}
              {
                coverage.pages.filter(
                  (p) => p.state === "unreadable" || p.state === "failed" || p.state === "pending"
                ).length
              }
              . Индексация не равна анализу.
            </small>
          )}
          <label>
            Номер страницы
            <input
              value={page}
              type="number"
              min={1}
              max={coverage?.total_pages ?? 10000}
              onChange={(event) => setPage(event.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={
              !Number.isSafeInteger(Number(page)) || Number(page) < 1 || Number(page) > 10000
            }
            onClick={() =>
              void run(async (signal) => {
                const result = await documentRequest<Page>(url + "/pages/" + Number(page), {
                  signal
                });
                signal.throwIfAborted();
                setReading(result);
              })
            }
          >
            Открыть текст страницы
          </button>
        </fieldset>
      )}
      {reading && (
        <details>
          <summary>
            Страница {reading.page} · {reading.state}
          </summary>
          {reading.fragments.slice(0, 50).map((fragment) => (
            <pre key={fragment.fragment_id}>{fragment.text}</pre>
          ))}
          {reading.fragments.length > 50 && (
            <p>Показаны первые 50 фрагментов; поиск работает по всей извлечённой странице.</p>
          )}
        </details>
      )}
      {source?.sealed === 1 && (
        <fieldset className={styles.toolbar} disabled={disabled || busy}>
          <legend>Точный поиск по извлечённому тексту</legend>
          <label>
            Фраза с учётом регистра
            <input
              value={query}
              maxLength={300}
              onChange={(event) => {
                setQuery(event.target.value);
                setSearch(null);
                setChosen(null);
                setApproved(false);
              }}
            />
          </label>
          <button
            type="button"
            disabled={!query.trim()}
            onClick={() => void doSearch({ page: 1, fragment: 0, offset: 0 })}
          >
            Искать
          </button>
          {search?.next && (
            <button type="button" onClick={() => void doSearch(search.next!)}>
              Следующая порция
            </button>
          )}
          <small>
            Ищет точные совпадения внутри неизменяемых фрагментов. Совпадения на стыках и смысловые
            совпадения не гарантируются.
          </small>
        </fieldset>
      )}
      {search && (
        <section aria-label="Результаты поиска">
          <small>
            Совпадений в этой порции: {search.hits.length}. Полностью просмотрено страниц в порции:{" "}
            {Object.values(search.examined).reduce((a, b) => a + b, 0)}.{" "}
            {search.next ? "Есть продолжение." : "Конец источника."}
          </small>
          {search.hits.map((hit) => (
            <article key={hit.anchor.fragment_id + ":" + hit.anchor.start_utf16}>
              <strong>
                Страница {hit.anchor.page} ·{" "}
                {hit.extraction === "ocr" ? "OCR, сверить с оригиналом" : "Извлечённый текст"}
              </strong>
              <p>{hit.context}</p>
              <small>{hit.anchor.quote}</small>
              {doc && (
                <button
                  type="button"
                  disabled={disabled || busy}
                  onClick={() => {
                    setChosen(hit);
                    setApproved(false);
                    setOcr(false);
                  }}
                >
                  Использовать цитату
                </button>
              )}
            </article>
          ))}
        </section>
      )}
      {doc && chosen && (
        <fieldset className={styles.toolbar} disabled={disabled || busy}>
          <legend>Добавить проверяемую привязку к блоку</legend>
          <p>«{chosen.anchor.quote}»</p>
          <label>
            Блок
            <select
              value={target}
              onChange={(event) => {
                setTarget(event.target.value);
                setApproved(false);
              }}
            >
              <option value="">Выбрать</option>
              {doc.blocks
                .filter((block) => block.kind === "heading" || block.kind === "paragraph")
                .map((block) => (
                  <option key={block.id} value={block.id}>
                    {block.text.slice(0, 80) || block.id}
                  </option>
                ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={approved}
              onChange={(event) => setApproved(event.target.checked)}
            />
            Согласен сохранить новую версию с этой привязкой
          </label>
          {chosen.extraction === "ocr" && (
            <label>
              <input
                type="checkbox"
                checked={ocr}
                onChange={(event) => setOcr(event.target.checked)}
              />
              Я сверил OCR с оригиналом
            </label>
          )}
          <button
            type="button"
            disabled={!onSaved || !target || !approved || (chosen.extraction === "ocr" && !ocr)}
            onClick={() =>
              void run(async (signal) => {
                const next = await documentRequest<DocumentsV2>(
                  docUrl + "/citations",
                  jsonRequest(
                    "POST",
                    {
                      revision: doc.revision,
                      block_id: target,
                      anchor: chosen.anchor,
                      approved: true,
                      acknowledge_ocr: ocr
                    },
                    signal
                  )
                );
                signal.throwIfAborted();
                onSaved?.(next);
              })
            }
          >
            Добавить цитату
          </button>
        </fieldset>
      )}
      {doc && doc.citations.length > 0 && (
        <section aria-label="Цитаты документа">
          <button
            type="button"
            disabled={busy || verifyNext === null}
            onClick={() =>
              void run(async (signal) => {
                const result = await documentRequest<{ checks: Check[]; next: number | null }>(
                  docUrl + "/citations/verify?revision=" + doc.revision + "&offset=" + verifyNext,
                  { signal }
                );
                signal.throwIfAborted();
                setChecks((old) => [...old, ...result.checks]);
                setVerifyNext(result.next);
              })
            }
          >
            Проверить следующую порцию цитат
          </button>
          {doc.citations.slice(0, 1000).map((citation) => {
            const check = checks.find((item) => item.id === citation.id);
            return (
              <article key={citation.id}>
                <p>
                  «{citation.anchor.quote}» · стр. {citation.anchor.page ?? "?"}
                </p>
                <small>
                  {check
                    ? check.verified
                      ? check.extraction === "ocr"
                        ? "Совпадает с OCR, требуется сверка оригинала"
                        : "Совпадает с извлечённым источником"
                      : "Не подтверждено"
                    : "Не проверено в текущем сеансе"}
                </small>
                <button
                  type="button"
                  disabled={disabled || busy || !onSaved}
                  onClick={() =>
                    void run(async (signal) => {
                      if (!window.confirm("Удалить привязку в новой версии?")) return;
                      const next = await documentRequest<DocumentsV2>(
                        docUrl +
                          "/citations/" +
                          encodeURIComponent(citation.id) +
                          "?revision=" +
                          doc.revision +
                          "&approved=true",
                        { method: "DELETE", signal }
                      );
                      signal.throwIfAborted();
                      onSaved?.(next);
                    })
                  }
                >
                  Удалить привязку
                </button>
              </article>
            );
          })}
        </section>
      )}
      {disabled && (
        <small>Сохраните изменения редактора перед операциями с источниками и привязками.</small>
      )}
    </details>
  );
}
