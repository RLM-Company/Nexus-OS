"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DocumentSelection } from "@cosmora/core/documents-browser";
import { DocumentFindPanel } from "./documents-v2-find-panel";
import { DocumentReviewPanel } from "./documents-v2-review-panel";
import { DocumentEvidencePanel } from "./documents-v2-evidence-panel";
import { DocumentSelectionPanel } from "./documents-v2-selection-panel";
import type { DocumentsV2, DocumentsV2Block } from "@cosmora/contracts";
import {
  editHistory,
  pushEdit,
  undoEdit,
  redoEdit,
  saveEditedDocument,
  readDocumentHistory,
  readDocumentRevision,
  restoreDocumentRevision,
  readRecoveryDraft,
  writeRecoveryDraft,
  discardRecoveryDraft,
  equalDocumentJson,
  type RecoveryDraft,
  type EditHistory,
  type RevisionSummary
} from "./documents-v2-editor-client";
import styles from "./documents-v2-editor.module.css";
import {
  buildDocumentDocx,
  collectDocumentExportImages,
  documentPlainText,
  downloadDocumentExport
} from "./documents-v2-export";
import { DocumentPrintPreview } from "./documents-v2-print-preview";
import { DocumentImageInsert, DocumentImageEditor } from "./documents-v2-image-panel";
import { StyledTextEditor, DocumentPageFormatting } from "./documents-v2-formatting-panel";

type Props = {
  projectId: string;
  document: DocumentsV2;
  onSaved: (document: DocumentsV2) => void;
  onDirty: (dirty: boolean) => void;
  autosave: boolean;
  onAutosave: (enabled: boolean) => void;
  onBusy: (busy: boolean) => void;
};
export function DocumentsV2Editor({
  projectId,
  document,
  onSaved,
  onDirty,
  autosave,
  onAutosave,
  onBusy
}: Props) {
  const [selection, setSelection] = useState<DocumentSelection | null>(null);
  const [history, setHistory] = useState(() => editHistory(document));
  const [printSnapshot, setPrintSnapshot] = useState<DocumentsV2 | null>(null);
  const [versions, setVersions] = useState<RevisionSummary[] | null>(null);
  const [preview, setPreview] = useState<DocumentsV2 | null>(null);
  const [editorBusy, setBusy] = useState(false);
  const [evidenceBusy, setEvidenceBusy] = useState(false);
  const busy = editorBusy || evidenceBusy;
  const [error, setError] = useState("");
  const [saveBlocked, setSaveBlocked] = useState(false);
  const [recovery, setRecovery] = useState<RecoveryDraft | null | undefined>(undefined);
  const [recoveryAccepted, setRecoveryAccepted] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [checkpointed, setCheckpointed] = useState<DocumentsV2 | null>(null);
  const pending = useRef<AbortController | null>(null);
  const draft = history.present;
  const dirty = draft !== document;
  const citedIds = useMemo(
    () => new Set(draft.citations.map((citation) => citation.block_id)),
    [draft.citations]
  );
  const listNumbers = useMemo(() => {
    let number = 0;
    return draft.blocks.map((block) =>
      block.kind === "paragraph" && block.list_kind === "number" ? ++number : (number = 0)
    );
  }, [draft.blocks]);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    void readRecoveryDraft(projectId, document.id, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setRecovery(result.draft);
          setRecoveryAccepted(result.draft === null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setRecoveryError("Не удалось проверить сохранённые черновики.");
      });
    return () => controller.abort();
  }, [projectId, document.id]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const update = (next: EditHistory) => {
    setHistory(next);
    setSelection(null);
    setPrintSnapshot(null);
    onDirty(next.present !== document);
    setError("");
  };
  const change = (next: DocumentsV2) => update(pushEdit(history, next));
  const changeBlock = (index: number, block: DocumentsV2Block) =>
    change({
      ...draft,
      blocks: draft.blocks.map((old, i) => (i === index ? block : old))
    });
  const insert = (kind: "paragraph" | "heading" | "table" | "page_break") => {
    const id = crypto.randomUUID();
    const block: DocumentsV2Block =
      kind === "heading"
        ? { id, kind, level: 1, text: "" }
        : kind === "paragraph"
          ? { id, kind, text: "" }
          : kind === "table"
            ? {
                id,
                kind,
                rows: [
                  ["", ""],
                  ["", ""]
                ]
              }
            : { id, kind };
    change({ ...draft, blocks: [...draft.blocks, block] });
  };
  const move = (index: number, delta: number) => {
    const blocks = [...draft.blocks],
      target = index + delta;
    if (target < 0 || target >= blocks.length) return;
    const item = blocks[index]!;
    blocks[index] = blocks[target]!;
    blocks[target] = item;
    change({ ...draft, blocks });
  };
  const run = useCallback(
    async (action: (signal: AbortSignal) => Promise<void>) => {
      if (pending.current || evidenceBusy) return;
      const controller = new AbortController();
      pending.current = controller;
      setBusy(true);
      onBusy(true);
      setError("");
      try {
        await action(controller.signal);
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Ошибка сохранения.");
      } finally {
        if (!controller.signal.aborted) {
          setBusy(false);
          onBusy(false);
        }
        if (pending.current === controller) pending.current = null;
      }
    },
    [onBusy, evidenceBusy]
  );
  const save = useCallback(
    () =>
      run(async (signal) => {
        try {
          const saved = await saveEditedDocument(
            projectId,
            draft,
            signal,
            recoveryAccepted ? recovery?.token : undefined
          );
          signal.throwIfAborted();
          setSaveBlocked(false);
          onDirty(false);
          onSaved(saved);
        } catch (cause) {
          if (!signal.aborted) setSaveBlocked(true);
          throw cause;
        }
      }),
    [run, projectId, draft, onDirty, onSaved, recoveryAccepted, recovery?.token]
  );
  const checkpoint = useCallback(
    () =>
      run(async (signal) => {
        try {
          const result = await writeRecoveryDraft(
            projectId,
            draft,
            recovery?.token ?? null,
            signal
          );
          signal.throwIfAborted();
          setRecovery(result);
          setCheckpointed(draft);
          setRecoveryError("");
        } catch (cause) {
          if (!signal.aborted)
            setRecoveryError(
              "Черновик не подтверждён: проверьте связь или изменения в другой вкладке."
            );
          throw cause;
        }
      }),
    [run, projectId, draft, recovery?.token]
  );
  useEffect(() => {
    if (
      !autosave ||
      !dirty ||
      busy ||
      saveBlocked ||
      recoveryError ||
      !recoveryAccepted ||
      recovery === undefined ||
      checkpointed === draft ||
      !draft.title.trim()
    )
      return;
    const timer = window.setTimeout(() => {
      void checkpoint();
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [
    autosave,
    dirty,
    busy,
    saveBlocked,
    recoveryError,
    recoveryAccepted,
    recovery,
    checkpointed,
    draft,
    checkpoint
  ]);
  const reloadRecovery = () =>
    run(async (signal) => {
      const result = await readRecoveryDraft(projectId, document.id, signal);
      signal.throwIfAborted();
      if (result.draft && equalDocumentJson(result.draft.document, draft)) {
        setRecoveryAccepted(true);
        setCheckpointed(draft);
      } else {
        setRecoveryAccepted(result.draft === null);
        setCheckpointed(null);
      }
      setRecovery(result.draft);
      setRecoveryError("");
    });
  return (
    <section className={styles.editor} aria-label="Редактор Documents 2.0">
      <header className={styles.toolbar}>
        <strong>Редактор · версия {document.revision}</strong>
        <span role="status">
          {busy
            ? "Выполняется операция"
            : saveBlocked
              ? "Автосохранение приостановлено"
              : dirty
                ? "Есть несохранённые изменения"
                : "Все изменения сохранены"}
        </span>
        <label>
          <input
            type="checkbox"
            checked={autosave}
            onChange={(event) => onAutosave(event.target.checked)}
          />
          Автосохранение черновика после 5 секунд без изменений
        </label>
        <button
          type="button"
          disabled={busy || !history.past.length}
          onClick={() => update(undoEdit(history))}
        >
          Отменить
        </button>
        <button
          type="button"
          disabled={busy || !history.future.length}
          onClick={() => update(redoEdit(history))}
        >
          Повторить
        </button>
        <button
          type="button"
          disabled={busy || !dirty || !draft.title.trim()}
          onClick={() => void save()}
        >
          Сохранить версию
        </button>
      </header>
      {error && (
        <p role="alert">
          {error} Локальные изменения остаются в открытом редакторе; обновление версии не
          подтверждено.
        </p>
      )}
      {saveBlocked && (
        <p role="status">
          Повторите сохранение версии вручную после восстановления связи. Не закрывайте
          неподтверждённые изменения без копии.
        </p>
      )}
      <div className={styles.toolbar}>
        <button type="button" disabled={busy} onClick={() => void reloadRecovery()}>
          Проверить черновик на сервере
        </button>
        <button
          type="button"
          disabled={
            busy ||
            !dirty ||
            !recoveryAccepted ||
            recovery === undefined ||
            !draft.title.trim() ||
            checkpointed === draft
          }
          onClick={() => void checkpoint()}
        >
          Сохранить черновик
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob([JSON.stringify(draft, null, 2)], { type: "application/json" })
            );
            const link = window.document.createElement("a");
            link.href = url;
            link.download = "kosmora-local-draft.json";
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 2000);
          }}
        >
          Скачать локальную копию черновика
        </button>
        {checkpointed === draft && (
          <small role="status">Черновик сохранён на сервере, версия ещё не создана.</small>
        )}
      </div>
      {recoveryError && <p role="alert">{recoveryError}</p>}
      {recovery && !recoveryAccepted && (
        <section aria-label="Восстановление черновика">
          <p>
            Найден черновик версии {recovery.document.revision} ·{" "}
            {recovery.updated_at.slice(0, 19).replace("T", " ")} UTC.
          </p>
          {recovery.document.revision !== document.revision && (
            <p>На сервере уже другая версия. Автоматическое объединение отключено.</p>
          )}
          <button
            type="button"
            disabled={busy || dirty || recovery.document.revision !== document.revision}
            onClick={() => {
              update(pushEdit(history, recovery.document));
              setRecoveryAccepted(true);
              setCheckpointed(recovery.document);
            }}
          >
            Восстановить в редакторе
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([JSON.stringify(recovery.document, null, 2)], { type: "application/json" })
              );
              const link = window.document.createElement("a");
              link.href = url;
              link.download = "kosmora-recovery.json";
              link.click();
              window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            Скачать копию JSON
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async (signal) => {
                if (!window.confirm("Удалить сохранённый черновик с сервера?")) return;
                await discardRecoveryDraft(projectId, document.id, recovery.token, signal);
                signal.throwIfAborted();
                setRecovery(null);
                setRecoveryAccepted(true);
                setRecoveryError("");
                setCheckpointed(null);
              })
            }
          >
            Удалить черновик
          </button>
        </section>
      )}
      <DocumentFindPanel document={draft} disabled={busy} onChange={change} onError={setError} />
      <DocumentEvidencePanel
        projectId={projectId}
        document={document}
        disabled={busy || dirty}
        onBusy={(value) => {
          setEvidenceBusy(value);
          onBusy(value);
        }}
        onSaved={onSaved}
      />
      <DocumentReviewPanel projectId={projectId} document={document} disabled={busy || dirty} />
      <DocumentSelectionPanel
        projectId={projectId}
        document={document}
        selection={selection}
        disabled={busy || dirty}
        onAccept={(next) => change(next)}
      />
      <fieldset className={styles.toolbar} disabled={busy}>
        <legend>Добавить блок в конец документа</legend>
        <button type="button" onClick={() => insert("heading")}>
          Заголовок
        </button>
        <button type="button" onClick={() => insert("paragraph")}>
          Абзац
        </button>
        <button type="button" onClick={() => insert("table")}>
          Таблица
        </button>
        <button type="button" onClick={() => insert("page_break")}>
          Разрыв страницы
        </button>
      </fieldset>
      <DocumentImageInsert
        projectId={projectId}
        documentId={draft.id}
        disabled={busy}
        run={run}
        onInsert={(block) => change({ ...draft, blocks: [...draft.blocks, block] })}
      />
      <DocumentPageFormatting document={draft} disabled={busy} onChange={change} />
      <fieldset className={styles.toolbar} disabled={busy || draft.formatting_locked}>
        <legend>Колонтитулы и нумерация</legend>
        <label>
          Верхний колонтитул
          <input
            maxLength={120}
            value={draft.page_chrome?.header ?? ""}
            onChange={(event) =>
              change({
                ...draft,
                page_chrome: {
                  header: event.target.value,
                  footer: draft.page_chrome?.footer ?? "",
                  page_numbers: draft.page_chrome?.page_numbers ?? false
                }
              })
            }
          />
        </label>
        <label>
          Нижний колонтитул
          <input
            maxLength={120}
            value={draft.page_chrome?.footer ?? ""}
            onChange={(event) =>
              change({
                ...draft,
                page_chrome: {
                  header: draft.page_chrome?.header ?? "",
                  footer: event.target.value,
                  page_numbers: draft.page_chrome?.page_numbers ?? false
                }
              })
            }
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={draft.page_chrome?.page_numbers ?? false}
            onChange={(event) =>
              change({
                ...draft,
                page_chrome: {
                  header: draft.page_chrome?.header ?? "",
                  footer: draft.page_chrome?.footer ?? "",
                  page_numbers: event.target.checked
                }
              })
            }
          />
          Номера страниц
        </label>
      </fieldset>
      <div className={styles.toolbar}>
        <button
          type="button"
          disabled={busy}
          onClick={() => setPrintSnapshot(structuredClone(draft))}
        >
          Сформировать печатный предпросмотр
        </button>
        {printSnapshot && (
          <button type="button" onClick={() => setPrintSnapshot(null)}>
            Закрыть предпросмотр
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run(async (signal) => {
              const images = await collectDocumentExportImages(projectId, draft, signal);
              signal.throwIfAborted();
              downloadDocumentExport(draft, buildDocumentDocx(draft, images), "docx");
            })
          }
        >
          Скачать DOCX
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run(() => {
              downloadDocumentExport(
                draft,
                new TextEncoder().encode(documentPlainText(draft)),
                "txt"
              );
              return Promise.resolve();
            })
          }
        >
          Скачать TXT
        </button>
        <small>
          Экспорт текущего черновика. DOCX сохраняет редактируемый текст, таблицы и изображения;
          обтекание поддерживается для боковых изображений без подписи перед обычным абзацем; в
          других случаях используется отдельный блок.
        </small>
      </div>
      {printSnapshot && (
        <DocumentPrintPreview
          key={
            JSON.stringify(printSnapshot.page_layout) +
            ":" +
            printSnapshot.revision +
            ":" +
            printSnapshot.blocks.length
          }
          projectId={projectId}
          document={printSnapshot}
        />
      )}

      <div
        className={styles.paper}
        style={{
          fontFamily: draft.default_style.font_family,
          fontSize: Math.min(28, Math.max(10, draft.default_style.font_pt)) + "px",
          lineHeight: draft.default_style.line_spacing,
          textAlign: draft.default_style.alignment
        }}
      >
        <label className={styles.label}>
          Название документа
          <input
            aria-label="Название редактируемого документа"
            value={draft.title}
            maxLength={500}
            disabled={busy}
            onChange={(e) => change({ ...draft, title: e.target.value })}
          />
        </label>
        {draft.blocks.map((block, index) => {
          const cited = citedIds.has(block.id);
          const protectedBlock = cited;
          const listNumber = listNumbers[index] || 1;
          return (
            <article className={styles.block} key={block.id} id={"doc-block-" + block.id}>
              <div className={styles.toolbar}>
                <small>
                  {block.kind === "heading"
                    ? "Заголовок"
                    : block.kind === "paragraph"
                      ? "Абзац"
                      : block.kind === "table"
                        ? "Таблица"
                        : block.kind === "image"
                          ? "Изображение"
                          : "Разрыв страницы"}{" "}
                  · {index + 1}
                </small>
                <button
                  type="button"
                  aria-label={"Переместить блок " + (index + 1) + " вверх"}
                  disabled={busy || index === 0}
                  onClick={() => move(index, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={"Переместить блок " + (index + 1) + " вниз"}
                  disabled={busy || index === draft.blocks.length - 1}
                  onClick={() => move(index, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  disabled={busy || protectedBlock}
                  onClick={() =>
                    change({
                      ...draft,
                      blocks: draft.blocks.filter((item) => item.id !== block.id)
                    })
                  }
                >
                  Удалить блок
                </button>
              </div>
              {cited && (
                <small>Текст с цитатами защищён до подключения редактора источников.</small>
              )}
              {block.kind === "heading" && (
                <label className={styles.label}>
                  Уровень заголовка
                  <select
                    disabled={busy || cited}
                    value={block.level}
                    onChange={(e) =>
                      changeBlock(index, { ...block, level: Number(e.target.value) })
                    }
                  >
                    {[1, 2, 3, 4, 5, 6].map((level) => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {block.kind === "paragraph" && (
                <label className={styles.label}>
                  Список
                  <select
                    value={block.list_kind ?? ""}
                    disabled={busy || cited || draft.formatting_locked}
                    onChange={(event) => {
                      const { list_kind: previous, ...rest } = block;
                      void previous;
                      const value = event.target.value;
                      changeBlock(
                        index,
                        value === "bullet" || value === "number"
                          ? { ...rest, list_kind: value }
                          : rest
                      );
                    }}
                  >
                    <option value="">Обычный абзац</option>
                    <option value="bullet">Маркированный</option>
                    <option value="number">Нумерованный</option>
                  </select>
                </label>
              )}
              {(block.kind === "heading" || block.kind === "paragraph") && (
                <StyledTextEditor
                  block={block}
                  listNumber={listNumber}
                  label={(block.kind === "heading" ? "Заголовок " : "Абзац ") + (index + 1)}
                  disabled={busy || cited}
                  locked={draft.formatting_locked}
                  onChange={(next) => changeBlock(index, next)}
                  onError={setError}
                  onSelection={cited ? undefined : setSelection}
                />
              )}

              {block.kind === "table" &&
                (block.rows.length * (block.rows[0]?.length ?? 0) <= 1000 ? (
                  <>
                    <div className={styles.table}>
                      <table>
                        <tbody>
                          {block.rows.map((row, ri) => (
                            <tr key={ri}>
                              {row.map((cell, ci) => (
                                <td key={ci}>
                                  <textarea
                                    aria-label={
                                      "Таблица " +
                                      (index + 1) +
                                      ", строка " +
                                      (ri + 1) +
                                      ", столбец " +
                                      (ci + 1)
                                    }
                                    rows={2}
                                    value={cell}
                                    maxLength={100000}
                                    disabled={busy || cited}
                                    onChange={(e) =>
                                      changeBlock(index, {
                                        ...block,
                                        rows: block.rows.map((r, rIndex) =>
                                          rIndex === ri
                                            ? r.map((v, cIndex) =>
                                                cIndex === ci ? e.target.value : v
                                              )
                                            : r
                                        )
                                      })
                                    }
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className={styles.toolbar}>
                      <button
                        type="button"
                        disabled={busy || cited || block.rows.length >= 20}
                        onClick={() =>
                          changeBlock(index, {
                            ...block,
                            rows: [...block.rows, Array(block.rows[0]!.length).fill("") as string[]]
                          })
                        }
                      >
                        Добавить строку
                      </button>
                      <button
                        type="button"
                        disabled={busy || cited || (block.rows[0]?.length ?? 0) >= 20}
                        onClick={() =>
                          changeBlock(index, {
                            ...block,
                            rows: block.rows.map((row) => [...row, ""])
                          })
                        }
                      >
                        Добавить столбец
                      </button>
                    </div>
                  </>
                ) : (
                  <small>
                    Большая таблица сохранена без изменений. Расширенный редактор будет подключён
                    отдельно.
                  </small>
                ))}
              {block.kind === "image" && (
                <DocumentImageEditor
                  projectId={projectId}
                  documentId={draft.id}
                  block={block}
                  disabled={busy || cited}
                  locked={draft.formatting_locked}
                  onChange={(next) => changeBlock(index, next)}
                />
              )}
              {block.kind === "page_break" && <hr />}
            </article>
          );
        })}
      </div>
      <section className={styles.history} aria-label="История версий">
        <div className={styles.toolbar}>
          <strong>История версий</strong>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async (signal) => {
                const result = await readDocumentHistory(projectId, document.id, signal);
                signal.throwIfAborted();
                setVersions(result.revisions);
              })
            }
          >
            Показать историю
          </button>
        </div>
        {versions?.map((version) => (
          <div className={styles.toolbar} key={version.revision}>
            <small>
              Версия {version.revision} · {version.created_at.slice(0, 19).replace("T", " ")} UTC
            </small>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async (signal) => {
                  const result = await readDocumentRevision(
                    projectId,
                    document.id,
                    version.revision,
                    signal
                  );
                  signal.throwIfAborted();
                  setPreview(result);
                })
              }
            >
              Предпросмотр версии {version.revision}
            </button>
          </div>
        ))}
        {preview && (
          <div className={styles.revisionPreview}>
            <strong>
              {preview.title} · версия {preview.revision}
            </strong>
            <p>Блоков: {preview.blocks.length}. Предпросмотр первых 4000 символов текста.</p>
            <pre>
              {preview.blocks
                .map((block) =>
                  block.kind === "heading" || block.kind === "paragraph"
                    ? block.text
                    : "[" + block.kind + "]"
                )
                .join("\n\n")
                .slice(0, 4000)}
            </pre>
            <button
              type="button"
              disabled={busy || dirty || preview.revision === document.revision}
              onClick={() =>
                void run(async (signal) => {
                  if (
                    !window.confirm(
                      "Восстановить эту версию как новую? Текущая версия останется в истории."
                    )
                  )
                    return;
                  const saved = await restoreDocumentRevision(
                    projectId,
                    document,
                    preview.revision,
                    signal
                  );
                  signal.throwIfAborted();
                  onDirty(false);
                  onSaved(saved);
                })
              }
            >
              Восстановить как новую версию
            </button>
            {dirty && <small>Сначала сохраните или отмените локальные изменения.</small>}
          </div>
        )}
      </section>
    </section>
  );
}
