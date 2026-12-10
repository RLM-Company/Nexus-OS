"use client";
import { useEffect, useRef, useState } from "react";
import { validateDataWorkbook, type DataWorkbook } from "@cosmora/contracts/data-workbook";
import type { TableGenerationProposal } from "@cosmora/contracts/data-table-generation";
import styles from "./studio-data-workbench.module.css";

export function TableGenerationPanel({
  projectId,
  disabled,
  onApply
}: {
  projectId: string | null;
  disabled: boolean;
  onApply: (book: DataWorkbook) => void;
}) {
  const [available, setAvailable] = useState(false),
    [brief, setBrief] = useState(""),
    [maxSheets, setSheets] = useState(1),
    [maxRows, setRows] = useState(12),
    [maxColumns, setColumns] = useState(6),
    [allowExamples, setExamples] = useState(false),
    [consent, setConsent] = useState(false),
    [proposal, setProposal] = useState<TableGenerationProposal | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const base = projectId
    ? "/api/v1/projects/" + encodeURIComponent(projectId) + "/tables-v2/generation"
    : "";
  useEffect(() => {
    const controller = new AbortController();
    active.current?.abort();
    active.current = null;
    setAvailable(false);
    setProposal(null);
    setBusy(false);
    setConsent(false);
    setError("");
    setBrief("");
    if (base)
      void fetch(base, { cache: "no-store", signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) return;
          const value: unknown = await res.json();
          if (
            !controller.signal.aborted &&
            value &&
            typeof value === "object" &&
            "available" in value
          )
            setAvailable(value.available === true);
        })
        .catch(() => undefined);
    return () => {
      controller.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [base]);
  const generate = async () => {
    if (!available || disabled || busy || !consent || brief.trim().length < 5 || !base) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setProposal(null);
    setConsent(false);
    try {
      const response = await fetch(base, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          brief,
          maxSheets,
          maxRows,
          maxColumns,
          allowExamples,
          consent: true
        }),
        signal: controller.signal,
        cache: "no-store"
      });
      if (!response.ok)
        throw Error(
          "Генерация не завершена (" +
            response.status +
            "). Проверьте права, бюджет и доступность модели. Повтор — только новым подтверждённым запросом."
        );
      const value: unknown = await response.json();
      if (
        !value ||
        typeof value !== "object" ||
        !("workbook" in value) ||
        !("notes" in value) ||
        !Array.isArray(value.notes) ||
        !value.notes.every((note) => typeof note === "string") ||
        !("exampleData" in value) ||
        typeof value.exampleData !== "boolean"
      )
        throw Error("Некорректный ответ.");
      validateDataWorkbook(value.workbook);
      if (active.current === controller && !controller.signal.aborted)
        setProposal({
          workbook: value.workbook,
          notes: value.notes as string[],
          exampleData: value.exampleData
        });
    } catch (cause) {
      if (active.current === controller && !controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Ошибка генерации.");
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <details className={styles.box}>
      <summary>Создать таблицу через ИИ</summary>
      {!available ? (
        <p>
          Для генерации откройте проект с разрешённым модельным доступом. Если функция отключена на
          сервере, генерация недоступна.
        </p>
      ) : (
        <>
          <fieldset disabled={disabled || busy}>
            <legend>Задание</legend>
            <label>
              Опишите таблицу
              <textarea
                value={brief}
                maxLength={2000}
                onChange={(event) => setBrief(event.target.value)}
                placeholder="Месячный бюджет с планом, фактом и итогом"
              />
            </label>
            <div className={styles.controls}>
              <label>
                Максимум листов
                <select value={maxSheets} onChange={(e) => setSheets(Number(e.target.value))}>
                  {[1, 2, 3].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <label>
                Строк на лист
                <select value={maxRows} onChange={(e) => setRows(Number(e.target.value))}>
                  {[5, 12, 20, 40].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <label>
                Столбцов
                <select value={maxColumns} onChange={(e) => setColumns(Number(e.target.value))}>
                  {[3, 6, 9, 12].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              <input
                type="checkbox"
                checked={allowExamples}
                onChange={(e) => setExamples(e.target.checked)}
              />
              Разрешить вымышленные примеры (будут помечены)
            </label>
            <label>
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              Разрешаю отправить только этот запрос выбранной модели и использовать мой бюджет
            </label>
            <button
              type="button"
              disabled={!consent || brief.trim().length < 5}
              onClick={() => void generate()}
            >
              Сгенерировать черновик
            </button>
          </fieldset>
          {busy && (
            <div role="status">
              Генерирую черновик…{" "}
              <button
                type="button"
                onClick={() => {
                  active.current?.abort();
                  active.current = null;
                  setBusy(false);
                  setError("Запрос отменён. Уже использованные токены могут учитываться.");
                }}
              >
                Отменить
              </button>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          {proposal && (
            <section aria-label="Предпросмотр черновика">
              <h3>{proposal.workbook.name}</h3>
              <p>
                Черновик модели — данные не проверены.{" "}
                {proposal.exampleData
                  ? "Содержит вымышленные примеры."
                  : "Примеры не заявлены моделью; всё равно проверьте данные."}
              </p>
              {proposal.notes.map((note, i) => (
                <p key={i}>{note}</p>
              ))}
              {proposal.workbook.sheets.map((sheet) => (
                <div key={sheet.id}>
                  <h4>
                    {sheet.name} · {sheet.table.rows.length} строк, {sheet.table.headers.length}{" "}
                    столбцов, {sheet.settings.formula_cells?.length ?? 0} формул
                  </h4>
                  <div className={styles.tableWrap}>
                    <table>
                      <thead>
                        <tr>
                          {sheet.table.headers.map((header, i) => (
                            <th key={i}>{header}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {sheet.table.rows.slice(0, 8).map((row, i) => (
                          <tr key={i}>
                            {row.map((cell, j) => (
                              <td key={j}>{cell}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <small>Показано до 8 строк; в книгу попадут все строки черновика.</small>
                </div>
              ))}
              <div className={styles.controls}>
                <button
                  type="button"
                  disabled={disabled || busy}
                  onClick={() => onApply(proposal.workbook)}
                >
                  Открыть черновик как новую книгу
                </button>
                <button type="button" onClick={() => setProposal(null)}>
                  Отклонить
                </button>
              </div>
            </section>
          )}
        </>
      )}
      <small>
        Генерация не получает текущую таблицу, файлы и историю проекта. Ничего не изменяется без
        подтверждения. До 3 листов, 40 строк и 12 столбцов на лист; при превышении токенов запрос
        может быть отклонён.
      </small>
    </details>
  );
}
