"use client";
import { useEffect, useRef, useState } from "react";
import type { DocumentsV2 } from "@cosmora/contracts";
import type { DocumentGenerationPlan, DocumentSectionProposal } from "@cosmora/core";
import {
  activeGeneration,
  applyGeneration,
  cancelGeneration,
  currentGenerationJobs,
  documentUrl,
  listDocuments,
  readDocument,
  readGenerationJob,
  readGenerationStatus,
  selectedGenerationJobs,
  submitGeneration,
  type DocumentSummary,
  type GenerationStatus,
  type JobDetail,
  type GenerationSubmission
} from "./documents-v2-generation-client";
import styles from "./documents-v2-generation-panel.module.css";
import { DocumentsV2Editor } from "./documents-v2-editor";

const statusNames = {
  running: "Генерация",
  cancelling: "Отмена",
  succeeded: "Готово",
  failed: "Ошибка",
  cancelled: "Отменено"
} as const;

function DocumentGenerator({
  projectId,
  document,
  onSaved
}: {
  projectId: string;
  document: DocumentsV2;
  onSaved: (document: DocumentsV2) => void;
}) {
  const url = documentUrl(projectId, document.id) + "/generation";
  const [status, setStatus] = useState<GenerationStatus | null>(null);
  const [brief, setBrief] = useState("");
  const [consent, setConsent] = useState(false);
  const [plan, setPlan] = useState<JobDetail | null>(null);
  const [approved, setApproved] = useState(false);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<JobDetail | null>(null);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [applyApproved, setApplyApproved] = useState(false);
  const [uncertain, setUncertain] = useState<GenerationSubmission | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    let loading = false;
    const refresh = async () => {
      if (loading || pending.current || controller.signal.aborted) return;
      loading = true;
      try {
        const next = await readGenerationStatus(url, controller.signal);
        if (!controller.signal.aborted && !pending.current) {
          setStatus(next);
          setPollError("");
        }
      } catch {
        if (!controller.signal.aborted)
          setPollError("Не удалось обновить статус. Повторяем только чтение, не генерацию.");
      } finally {
        loading = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2500);
    return () => {
      alive.current = false;
      clearInterval(timer);
      controller.abort();
      pending.current?.abort();
    };
  }, [url]);
  const all = status?.jobs ?? [];
  const jobs = currentGenerationJobs(document, all);
  const active = all.find(activeGeneration);
  const planValue = plan?.result as DocumentGenerationPlan | null | undefined;
  const targets = planValue?.sections ?? [];
  const chosen = selectedGenerationJobs(document, jobs, selected);
  const livePending =
    uncertain && !all.some((job) => job.id === uncertain.body.id) ? uncertain : null;
  const canSubmit = Boolean(
    status?.available && !active && !busy && !livePending && !pollError && brief.trim() && consent
  );
  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      await action(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted)
        setError(err instanceof Error ? err.message : "Ошибка запроса.");
    } finally {
      if (!controller.signal.aborted && alive.current) setBusy(false);
      if (pending.current === controller) pending.current = null;
    }
  };
  const submit = (submission: GenerationSubmission) =>
    run(async (signal) => {
      // Capture the exact request before dispatch. Retry only its existing id.
      setUncertain(submission);
      const accepted = await submitGeneration(url, submission, signal);
      signal.throwIfAborted();
      setStatus((old) =>
        old
          ? { ...old, jobs: [accepted, ...old.jobs.filter((job) => job.id !== accepted.id)] }
          : old
      );
      setUncertain(null);
    });
  const start = (kind: "plan" | "section", blockId?: string) => {
    if (!canSubmit || (kind === "section" && (!plan || !approved || !blockId))) return;
    const body: GenerationSubmission["body"] = {
      id: crypto.randomUUID(),
      revision: document.revision,
      brief,
      consent: true
    };
    if (kind === "section")
      Object.assign(body, { plan_id: plan!.id, block_id: blockId, approved: true });
    else {
      setPlan(null);
      setApproved(false);
      setSelected({});
      setPreview(null);
      setApplyApproved(false);
    }
    void submit({ kind, body });
  };
  const inspect = (id: string, kind: "plan" | "section") =>
    run(async (signal) => {
      const job = await readGenerationJob(url, id, signal);
      signal.throwIfAborted();
      if (
        job.status !== "succeeded" ||
        job.revision !== document.revision ||
        job.document_id !== document.id ||
        job.kind !== kind ||
        !job.result
      )
        throw Error("Результат недоступен для текущей версии.");
      if (kind === "plan") {
        setPlan(job);
        setApproved(false);
        setApplyApproved(false);
      } else setPreview(job);
    });
  const readyCount = targets.filter((target) =>
    jobs.some(
      (job) =>
        job.kind === "section" && job.block_id === target.block_id && job.status === "succeeded"
    )
  ).length;
  return (
    <section className={styles.generator} aria-label="ИИ-генератор документов">
      <header className={styles.row}>
        <div>
          <small>Documents 2.0 · ИИ-генерация</small>
          <h3>{document.title}</h3>
        </div>
        <span>Версия {document.revision}</span>
      </header>
      {status === null && !pollError && <p role="status">Загрузка состояния…</p>}
      {status && !status.available && (
        <p role="status">
          Генерация недоступна: проверьте настройки проекта, права и режим остановки.
        </p>
      )}
      {pollError && <p role="alert">{pollError}</p>}
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={busy || Boolean(active) || Boolean(livePending)}>
        <legend>1. Задание</legend>
        <label>
          Что нужно написать?
          <textarea
            value={brief}
            rows={5}
            maxLength={6000}
            onChange={(e) => {
              setBrief(e.target.value);
              setConsent(false);
              setApproved(false);
              setApplyApproved(false);
            }}
            placeholder="Цель, аудитория, содержание, требования к тексту"
          />
        </label>
        <small>
          {brief.length}/6000. Для продолжения существующего плана введите тот же запрос. Источники
          пока автоматически не подключаются.
        </small>
        <label className={styles.check}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          Разрешаю передачу этого задания модели и расход токенов на явно запускаемые запросы
        </label>
        <button type="button" disabled={!canSubmit} onClick={() => start("plan")}>
          Составить план
        </button>
      </fieldset>
      {livePending && (
        <section className={styles.notice}>
          <strong>Отправка не подтверждена</strong>
          <p>
            Проверяем историю. Можно повторить только тот же запрос с прежним идентификатором, без
            создания нового.
          </p>
          <button
            type="button"
            disabled={busy || !status?.available || Boolean(active)}
            onClick={() => void submit(livePending)}
          >
            Повторить тот же запрос
          </button>
        </section>
      )}
      {active && (
        <div className={styles.row} role="status">
          <span>
            {active.kind === "plan" ? "Подготовка плана" : "Генерация раздела"} ·{" "}
            {statusNames[active.status]}
          </span>
          <button
            type="button"
            disabled={busy || active.status === "cancelling"}
            onClick={() =>
              void run(async (signal) => {
                const job = await cancelGeneration(url, active.id, signal);
                signal.throwIfAborted();
                setStatus((old) =>
                  old
                    ? { ...old, jobs: old.jobs.map((item) => (item.id === job.id ? job : item)) }
                    : old
                );
              })
            }
          >
            Отменить генерацию
          </button>
        </div>
      )}
      <fieldset disabled={busy}>
        <legend>2. План и согласование</legend>
        {jobs
          .filter((job) => job.kind === "plan")
          .map((job) => (
            <div className={styles.row} key={job.id}>
              <small>
                {job.created_at.slice(0, 19).replace("T", " ")} UTC · {statusNames[job.status]}
              </small>
              <button
                type="button"
                disabled={job.status !== "succeeded"}
                aria-pressed={plan?.id === job.id}
                onClick={() => void inspect(job.id, "plan")}
              >
                Открыть план
              </button>
            </div>
          ))}
        {!jobs.some((job) => job.kind === "plan") && <small>План ещё не создан.</small>}
        {planValue && (
          <>
            <ol className={styles.outline}>
              {targets.map((target) => (
                <li key={target.block_id}>
                  <strong>{target.heading}</strong>
                  <p>{target.instruction}</p>
                </li>
              ))}
            </ol>
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={approved}
                disabled={Boolean(active) || !brief.trim()}
                onChange={(e) => setApproved(e.target.checked)}
              />
              Согласовать этот план для генерации разделов
            </label>
          </>
        )}
      </fieldset>
      <fieldset disabled={busy}>
        <legend>3. Разделы</legend>
        {targets.length > 0 && (
          <>
            <progress max={targets.length} value={readyCount} />
            <small>
              {readyCount} из {targets.length} разделов имеют готовое предложение
            </small>
          </>
        )}
        {document.blocks
          .filter((block) => block.kind === "paragraph")
          .map((block) => {
            const target = targets.find((item) => item.block_id === block.id);
            const versions = jobs.filter(
              (job) => job.kind === "section" && job.block_id === block.id
            );
            const cited = document.citations.some((citation) => citation.block_id === block.id);
            return (
              <article className={styles.section} key={block.id}>
                <div className={styles.row}>
                  <strong>{target?.heading ?? block.id}</strong>
                  <button
                    type="button"
                    disabled={!canSubmit || !approved || !target || cited}
                    onClick={() => start("section", block.id)}
                  >
                    {versions.length ? "Сгенерировать заново" : "Сгенерировать"}
                  </button>
                </div>
                {block.text.trim() && <small>Раздел содержит сохранённый текст.</small>}
                {cited && <small>Есть проверенные цитаты: замена пока заблокирована.</small>}
                {versions.map((job) => (
                  <div className={styles.row} key={job.id}>
                    <small>
                      {job.created_at.slice(11, 19)} UTC · {statusNames[job.status]}
                    </small>
                    <button
                      type="button"
                      disabled={job.status !== "succeeded"}
                      onClick={() => void inspect(job.id, "section")}
                    >
                      Предпросмотр
                    </button>
                  </div>
                ))}
                {preview?.block_id === block.id && preview.result && (
                  <div className={styles.proposal}>
                    <small>Черновик модели · факты требуют проверки</small>
                    {(preview.result as DocumentSectionProposal).paragraphs.map(
                      (paragraph, index) => (
                        <p key={index}>{paragraph}</p>
                      )
                    )}
                    <label className={styles.check}>
                      <input
                        type="checkbox"
                        checked={selected[block.id] === preview.id}
                        disabled={cited}
                        onChange={(e) => {
                          setSelected((old) => {
                            const next = { ...old };
                            if (e.target.checked) next[block.id] = preview.id;
                            else delete next[block.id];
                            return next;
                          });
                          setApplyApproved(false);
                        }}
                      />
                      Выбрать это предложение
                    </label>
                  </div>
                )}
                {selected[block.id] && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelected((old) => {
                        const next = { ...old };
                        delete next[block.id];
                        return next;
                      });
                      setApplyApproved(false);
                    }}
                  >
                    Снять выбор предложения
                  </button>
                )}
              </article>
            );
          })}
      </fieldset>
      <fieldset disabled={busy || Boolean(active)}>
        <legend>4. Применение</legend>
        <small>
          Выбрано разделов: {chosen.length}. Сохраняется одна новая версия документа, оформление не
          меняется.
        </small>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={replaceExisting}
            onChange={(e) => {
              setReplaceExisting(e.target.checked);
              setApplyApproved(false);
            }}
          />
          Разрешить замену существующего текста выбранных разделов
        </label>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={applyApproved}
            onChange={(e) => setApplyApproved(e.target.checked)}
          />
          Проверил выбранные черновики и согласен сохранить их
        </label>
        <button
          type="button"
          disabled={
            !status?.available ||
            !chosen.length ||
            !applyApproved ||
            Boolean(livePending) ||
            Boolean(pollError)
          }
          onClick={() =>
            void run(async (signal) => {
              const saved = await applyGeneration(
                url,
                document.revision,
                chosen,
                replaceExisting,
                signal
              );
              signal.throwIfAborted();
              onSaved(saved);
            })
          }
        >
          Применить выбранные разделы
        </button>
      </fieldset>
      {all.some((job) => job.revision !== document.revision) && (
        <small>
          В истории есть результаты старых версий. Они не применяются к текущему документу.
        </small>
      )}
      <details>
        <summary>Сохранённый текст документа</summary>
        {document.blocks.map((block) =>
          block.kind === "heading" ? (
            <h4 key={block.id}>{block.text}</h4>
          ) : block.kind === "paragraph" ? (
            <p className={styles.saved} key={block.id}>
              {block.text || "Пустой раздел"}
            </p>
          ) : (
            <small key={block.id}>Блок {block.kind}</small>
          )
        )}
      </details>
    </section>
  );
}

export function DocumentsV2GenerationWorkspace({
  projectId,
  created
}: {
  projectId: string;
  created: DocumentsV2 | null;
}) {
  const [documents, setDocuments] = useState<DocumentSummary[] | null>(null);
  const [opened, setOpened] = useState<DocumentsV2 | null>(null);
  const [mode, setMode] = useState<"editor" | "generator">("editor");
  const [dirty, setDirty] = useState(false);
  const [openEpoch, setOpenEpoch] = useState(0);
  const [autosave, setAutosave] = useState(false);
  const [editorBusy, setEditorBusy] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      await action(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted)
        setError(err instanceof Error ? err.message : "Ошибка открытия документа.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (pending.current === controller) pending.current = null;
    }
  };
  const open = (id: string) =>
    run(async (signal) => {
      if (
        dirty &&
        !window.confirm(
          "Закрыть локальные изменения? Восстановится только подтверждённый сервером черновик."
        )
      )
        return;
      const document = await readDocument(projectId, id, signal);
      signal.throwIfAborted();
      setDirty(false);
      setOpened(document);
      setMode("editor");
      setOpenEpoch((old) => old + 1);
    });
  return (
    <section className={styles.workspace} aria-label="Документы проекта">
      <header className={styles.row}>
        <h3>Мои документы</h3>
        <button
          type="button"
          disabled={busy || editorBusy}
          onClick={() =>
            void run(async (signal) => {
              const list = await listDocuments(projectId, signal);
              signal.throwIfAborted();
              setDocuments(list.documents);
            })
          }
        >
          {documents ? "Обновить список" : "Открыть документы"}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {created && (
        <button type="button" disabled={busy || editorBusy} onClick={() => void open(created.id)}>
          Открыть созданный черновик «{created.title}»
        </button>
      )}
      {documents && (
        <div className={styles.library}>
          {documents.length === 0 && <small>Нет сохранённых документов.</small>}
          {documents.map((item) => (
            <button
              type="button"
              key={item.id}
              disabled={busy || editorBusy}
              aria-pressed={opened?.id === item.id}
              onClick={() => void open(item.id)}
            >
              {item.title} · v{item.revision}
            </button>
          ))}
          <small>Последние 100 документов проекта.</small>
        </div>
      )}
      {opened && (
        <>
          <div className={styles.row}>
            <button
              type="button"
              disabled={busy || editorBusy}
              onClick={() => void open(opened.id)}
            >
              Обновить документ
            </button>
            <button
              type="button"
              disabled={busy || editorBusy}
              onClick={() => {
                if (
                  !dirty ||
                  window.confirm(
                    "Закрыть локальные изменения? Восстановится только подтверждённый сервером черновик."
                  )
                ) {
                  setDirty(false);
                  setOpened(null);
                }
              }}
            >
              Закрыть документ
            </button>
          </div>
          <div className={styles.row}>
            <button
              type="button"
              aria-pressed={mode === "editor"}
              onClick={() => setMode("editor")}
            >
              Редактор
            </button>
            <button
              type="button"
              aria-pressed={mode === "generator"}
              disabled={dirty || editorBusy}
              onClick={() => setMode("generator")}
            >
              ИИ-генератор
            </button>
            {dirty && <small>Сохраните изменения перед переходом к генератору.</small>}
          </div>
          {mode === "editor" ? (
            <DocumentsV2Editor
              key={opened.id + ":" + opened.revision + ":" + openEpoch}
              projectId={projectId}
              document={opened}
              onDirty={setDirty}
              autosave={autosave}
              onAutosave={setAutosave}
              onBusy={setEditorBusy}
              onSaved={(saved) => {
                setEditorBusy(false);
                setDirty(false);
                setOpened(saved);
                setDocuments(
                  (old) =>
                    old?.map((item) =>
                      item.id === saved.id
                        ? { ...item, title: saved.title, revision: saved.revision }
                        : item
                    ) ?? null
                );
              }}
            />
          ) : (
            <DocumentGenerator
              key={opened.id + ":" + opened.revision + ":" + openEpoch}
              projectId={projectId}
              document={opened}
              onSaved={(saved) => {
                setOpened(saved);
                setDocuments(
                  (old) =>
                    old?.map((item) =>
                      item.id === saved.id
                        ? { ...item, title: saved.title, revision: saved.revision }
                        : item
                    ) ?? null
                );
              }}
            />
          )}
        </>
      )}
    </section>
  );
}
