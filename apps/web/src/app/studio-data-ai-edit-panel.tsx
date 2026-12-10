"use client";
import { useEffect, useRef, useState } from "react";
import type { DataWorkbook } from "@cosmora/contracts/data-workbook";
import {
  verifyTableAiEditProposal,
  type TableAiEditInput,
  type TableAiEditProposal
} from "@cosmora/contracts/data-table-ai-edit";
import type { TableState } from "./studio-data-structure";
import { captureAiEdit } from "./studio-data-ai-edit";
import { spreadsheetAddress } from "@cosmora/contracts/data-formulas";
import styles from "./studio-data-workbench.module.css";

type Draft = {
  input: TableAiEditInput;
  proposal: TableAiEditProposal;
  table: TableState["table"];
  settings: TableState["settings"];
  book: DataWorkbook | null;
};
export function TableAiEditPanel({
  projectId,
  state,
  book,
  disabled,
  onApply
}: {
  projectId: string | null;
  state: TableState;
  book: DataWorkbook | null;
  disabled: boolean;
  onApply: (draft: Draft) => boolean;
}) {
  const [available, setAvailable] = useState(false),
    [busy, setBusy] = useState(false),
    [consent, setConsent] = useState(false),
    [allowFormulas, setAllow] = useState(false),
    [brief, setBrief] = useState(""),
    [row, setRow] = useState(2),
    [column, setColumn] = useState(1),
    [rows, setRows] = useState(3),
    [columns, setColumns] = useState(2),
    [draft, setDraft] = useState<Draft | null>(null),
    [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const base = projectId
    ? "/api/v1/projects/" + encodeURIComponent(projectId) + "/tables-v2/generation"
    : "";
  useEffect(() => {
    const controller = new AbortController();
    setAvailable(false);
    setDraft(null);
    setBusy(false);
    setConsent(false);
    setError("");
    setBrief("");
    if (base)
      void fetch(base, { cache: "no-store", signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) return;
          const data: unknown = await res.json();
          if (!controller.signal.aborted && data && typeof data === "object" && "available" in data)
            setAvailable(data.available === true);
        })
        .catch(() => undefined);
    return () => {
      controller.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [base]);
  const stale =
    !!draft &&
    (draft.table !== state.table || draft.settings !== state.settings || draft.book !== book);
  const capture = () =>
    captureAiEdit(state, { row: row - 2, column: column - 1, rows, columns }, brief, allowFormulas);
  const generate = async () => {
    if (!base || !available || !consent || busy || disabled) return;
    let input: TableAiEditInput;
    try {
      input = capture();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка диапазона.");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setDraft(null);
    setConsent(false);
    const snapshot = { table: state.table, settings: state.settings, book };
    try {
      const response = await fetch(base + "/edit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...input, consent: true }),
        signal: controller.signal,
        cache: "no-store"
      });
      if (!response.ok)
        throw Error(
          "Запрос отклонён (" + response.status + "). Проверьте права, бюджет и диапазон."
        );
      const raw: unknown = await response.json(),
        proposal = verifyTableAiEditProposal(raw, input);
      if (active.current === controller && !controller.signal.aborted)
        setDraft({ input, proposal, ...snapshot });
    } catch (cause) {
      if (active.current === controller && !controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Ошибка ИИ.");
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <details className={styles.box}>
      <summary>Редактирование выбранного диапазона через ИИ</summary>
      {!available ? (
        <p>Для ИИ-редактирования откройте проект с разрешённым модельным доступом.</p>
      ) : (
        <>
          <fieldset disabled={disabled || busy}>
            <legend>Область доступа и задание</legend>
            <div className={styles.controls}>
              <label>
                Строка Excel
                <input
                  type="number"
                  min={2}
                  max={state.table.rows.length + 1}
                  value={row}
                  onChange={(e) => {
                    setRow(Number(e.target.value));
                    setConsent(false);
                  }}
                />
              </label>
              <label>
                Столбец
                <input
                  type="number"
                  min={1}
                  max={state.table.headers.length}
                  value={column}
                  onChange={(e) => {
                    setColumn(Number(e.target.value));
                    setConsent(false);
                  }}
                />
              </label>
              <label>
                Строк
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={rows}
                  onChange={(e) => {
                    setRows(Number(e.target.value));
                    setConsent(false);
                  }}
                />
              </label>
              <label>
                Столбцов
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={columns}
                  onChange={(e) => {
                    setColumns(Number(e.target.value));
                    setConsent(false);
                  }}
                />
              </label>
            </div>
            <label>
              Что изменить
              <textarea
                value={brief}
                maxLength={2000}
                onChange={(e) => {
                  setBrief(e.target.value);
                  setConsent(false);
                }}
                placeholder="Приведи названия к единому формату"
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={allowFormulas}
                onChange={(e) => {
                  setAllow(e.target.checked);
                  setConsent(false);
                }}
              />
              Разрешить изменение и создание формул в числовых столбцах
            </label>
            <small>
              Модель получит только указанные ячейки, их заголовки, типы и исходные формулы, а также
              задание. Остальные листы и история не передаются. До 200 ячеек / 30 КБ и 100 правок.
              Строка 1 — заголовки; данные начинаются с A2.
            </small>
            <label>
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              Разрешаю передачу выбранных данных модели и использование бюджета
            </label>
            <button
              type="button"
              disabled={!consent || brief.trim().length < 5}
              onClick={() => void generate()}
            >
              Предложить правки
            </button>
          </fieldset>
          {busy && (
            <div role="status">
              ИИ готовит предложение…{" "}
              <button
                type="button"
                onClick={() => {
                  active.current?.abort();
                  active.current = null;
                  setBusy(false);
                  setError("Запрос отменён. Уже потраченные токены могут учитываться.");
                }}
              >
                Отменить
              </button>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          {draft && (
            <section aria-label="Предпросмотр правок ИИ">
              <h3>Предложение: {draft.proposal.changes.length} ячеек</h3>
              <p>Проверьте все изменения; фактическая корректность моделью не гарантируется.</p>
              {draft.proposal.notes.map((note, i) => (
                <p key={i}>{note}</p>
              ))}
              {stale && (
                <p role="alert">Таблица изменилась. Этот черновик устарел, запросите новый.</p>
              )}
              <div className={styles.tableWrap}>
                <table>
                  <thead>
                    <tr>
                      <th>Адрес</th>
                      <th>Было</th>
                      <th>Станет</th>
                    </tr>
                  </thead>
                  <tbody>
                    {draft.proposal.changes.map((change) => (
                      <tr key={change.row + ":" + change.column}>
                        <th scope="row">{spreadsheetAddress(change.row, change.column)}</th>
                        <td>
                          {change.before.formula ? "Формула: " : ""}
                          {change.before.value || "—"}
                        </td>
                        <td>
                          {change.after.formula ? "Формула: " : ""}
                          {change.after.value || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                disabled={stale || disabled || busy || !draft.proposal.changes.length}
                onClick={() => {
                  if (onApply(draft)) setDraft(null);
                }}
              >
                Применить все изменения
              </button>
              <button type="button" onClick={() => setDraft(null)}>
                Отклонить
              </button>
            </section>
          )}
        </>
      )}
    </details>
  );
}
