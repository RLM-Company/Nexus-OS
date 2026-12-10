"use client";
import { useState } from "react";
import {
  defaultPivot,
  PIVOT_AGGREGATES,
  type PivotConfig,
  type PivotAggregate
} from "@cosmora/contracts/data-pivot";
import type { DataSettings } from "./studio-data-core";
import { PIVOT_NAMES, pivotMeasureName, pivotCsv, type PivotResult } from "./studio-data-pivot";
import styles from "./studio-data-workbench.module.css";

export function PivotPanel({
  settings,
  headers,
  result,
  disabled,
  onChange
}: {
  settings: DataSettings;
  headers: string[];
  result: PivotResult | null;
  disabled: boolean;
  onChange: (pivot: PivotConfig | undefined) => void;
}) {
  const pivot = settings.pivot;
  const [page, setPage] = useState(0);
  if (!pivot)
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange(defaultPivot(headers.length))}
      >
        Создать сводную таблицу
      </button>
    );
  const patch = (part: Partial<PivotConfig>) => {
    setPage(0);
    onChange({ ...pivot, ...part });
  };
  const dims = settings.columns;
  const numbers = dims.filter((c) => settings.types[c] === "number");
  const option = (c: number) => (
    <option key={c} value={c}>
      {c + 1}. {headers[c]}
    </option>
  );
  const selectedPage = Math.min(page, Math.max(0, Math.ceil((result?.rows.length ?? 0) / 20) - 1));
  const names = pivot.measures.map((m) => pivotMeasureName(m, headers));
  const format = (n: number | null) =>
    n === null ? "—" : n.toLocaleString("ru-RU", { maximumFractionDigits: 6 });
  const save = () => {
    if (!result || result.error) return;
    const blob = new Blob(["\ufeff", pivotCsv(result, settings, headers)], {
      type: "text/csv;charset=utf-8"
    });
    const url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = "kosmora-pivot.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  return (
    <section className={styles.box} aria-label="Сводная таблица">
      <h3>Сводная таблица</h3>
      <fieldset disabled={disabled}>
        <legend>Поля и вычисления</legend>
        <div className={styles.controls}>
          <label>
            Строки
            <select
              value={pivot.rows[0]}
              onChange={(e) => {
                const c = Number(e.target.value);
                patch({
                  rows: [c, ...pivot.rows.slice(1).filter((x) => x !== c)],
                  column: pivot.column === c ? null : pivot.column
                });
              }}
            >
              {!dims.includes(pivot.rows[0]!) && option(pivot.rows[0]!)}
              {dims.map(option)}
            </select>
          </label>
          <label>
            Второй уровень строк
            <select
              value={pivot.rows[1] ?? ""}
              onChange={(e) => {
                const c = e.target.value === "" ? null : Number(e.target.value);
                patch({
                  rows: c === null ? [pivot.rows[0]!] : [pivot.rows[0]!, c],
                  column: pivot.column === c ? null : pivot.column
                });
              }}
            >
              <option value="">Нет</option>
              {dims.filter((c) => c !== pivot.rows[0]).map(option)}
            </select>
          </label>
          <label>
            Столбцы
            <select
              value={pivot.column ?? ""}
              onChange={(e) =>
                patch({ column: e.target.value === "" ? null : Number(e.target.value) })
              }
            >
              <option value="">Нет</option>
              {dims.filter((c) => !pivot.rows.includes(c)).map(option)}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={pivot.totals}
              onChange={(e) => patch({ totals: e.target.checked })}
            />
            Итоги
          </label>
        </div>
        {pivot.measures.map((m, i) => (
          <div className={styles.controls} key={i}>
            <label>
              Агрегат
              <select
                value={m.aggregate}
                onChange={(e) => {
                  const aggregate = e.target.value as PivotAggregate;
                  const column =
                    aggregate === "rows"
                      ? m.column
                      : numbers.includes(m.column)
                        ? m.column
                        : (numbers[0] ?? m.column);
                  const next = { column, aggregate };
                  if (
                    !pivot.measures.some(
                      (x, j) => j !== i && x.column === column && x.aggregate === aggregate
                    )
                  )
                    patch({ measures: pivot.measures.map((x, j) => (j === i ? next : x)) });
                }}
              >
                {PIVOT_AGGREGATES.map((a) => (
                  <option key={a} value={a} disabled={a !== "rows" && !numbers.length}>
                    {PIVOT_NAMES[a]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Значения
              <select
                value={m.column}
                disabled={m.aggregate === "rows"}
                onChange={(e) => {
                  const column = Number(e.target.value);
                  if (
                    !pivot.measures.some(
                      (x, j) => j !== i && x.column === column && x.aggregate === m.aggregate
                    )
                  )
                    patch({
                      measures: pivot.measures.map((x, j) => (j === i ? { ...x, column } : x))
                    });
                }}
              >
                {!(m.aggregate === "rows" ? dims : numbers).includes(m.column) && option(m.column)}
                {(m.aggregate === "rows" ? dims : numbers).map(option)}
              </select>
            </label>
            <button
              type="button"
              disabled={pivot.measures.length === 1}
              onClick={() => patch({ measures: pivot.measures.filter((_, j) => i !== j) })}
            >
              Убрать агрегат
            </button>
          </div>
        ))}
        <div className={styles.controls}>
          <button
            type="button"
            disabled={
              pivot.measures.length >= 3 ||
              !numbers.some((column) =>
                PIVOT_AGGREGATES.some(
                  (aggregate) =>
                    aggregate !== "rows" &&
                    !pivot.measures.some((m) => m.column === column && m.aggregate === aggregate)
                )
              )
            }
            onClick={() => {
              for (const column of numbers)
                for (const aggregate of PIVOT_AGGREGATES)
                  if (
                    aggregate !== "rows" &&
                    !pivot.measures.some((m) => m.column === column && m.aggregate === aggregate)
                  ) {
                    patch({ measures: [...pivot.measures, { column, aggregate }] });
                    return;
                  }
            }}
          >
            Добавить показатель
          </button>
          <button type="button" onClick={() => onChange(undefined)}>
            Закрыть сводную
          </button>
        </div>
      </fieldset>
      {result?.error ? (
        <p role="status">{result.error}</p>
      ) : result ? (
        <>
          <p>
            Обработано {result.sourceRows} строк после фильтров. Групп строк: {result.rows.length};
            столбцов: {result.columns.length}.
          </p>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  {pivot.rows.map((c) => (
                    <th key={c} scope="col">
                      {headers[c]}
                    </th>
                  ))}
                  {result.columns.flatMap((column, i) =>
                    names.map((name, j) => (
                      <th key={i + ":" + j} scope="col">
                        {pivot.column === null ? "" : (column || "(пусто)") + " / "}
                        {name}
                      </th>
                    ))
                  )}
                  {pivot.totals &&
                    pivot.column !== null &&
                    names.map((name, i) => (
                      <th key={"total" + i} scope="col">
                        Итого / {name}
                      </th>
                    ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.slice(selectedPage * 20, selectedPage * 20 + 20).map((row, i) => (
                  <tr key={selectedPage * 20 + i}>
                    {row.labels.map((label, j) => (
                      <th key={j} scope="row">
                        {label || "(пусто)"}
                      </th>
                    ))}
                    {row.values.map((n, j) => (
                      <td key={j}>{format(n)}</td>
                    ))}
                    {pivot.totals &&
                      pivot.column !== null &&
                      row.totals.map((n, j) => <td key={"total" + j}>{format(n)}</td>)}
                  </tr>
                ))}
              </tbody>
              {pivot.totals && (
                <tfoot>
                  <tr>
                    <th colSpan={pivot.rows.length}>Итого</th>
                    {result.columnTotals.map((n, i) => (
                      <td key={i}>{format(n)}</td>
                    ))}
                    {pivot.column !== null &&
                      result.grandTotals.map((n, i) => <td key={"total" + i}>{format(n)}</td>)}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          <div className={styles.controls}>
            <button
              type="button"
              disabled={selectedPage === 0}
              onClick={() => setPage(selectedPage - 1)}
            >
              Назад
            </button>
            <span>
              Страница {selectedPage + 1} / {Math.max(1, Math.ceil(result.rows.length / 20))}
            </span>
            <button
              type="button"
              disabled={(selectedPage + 1) * 20 >= result.rows.length}
              onClick={() => setPage(selectedPage + 1)}
            >
              Далее
            </button>
            <button type="button" disabled={disabled} onClick={save}>
              Скачать всю сводную CSV
            </button>
          </div>
          {result.coverage.map((c, i) => (
            <small key={i}>
              {names[i]}: пригодных {c.valid}; пустых {c.missing}; некорректных {c.invalid}.
            </small>
          ))}
          <small>
            Средние итогов рассчитаны по исходным числам, не как среднее средних. Пустая группа без
            чисел — прочерк, количество — 0. CSV содержит все группы, а не только текущую страницу.
          </small>
        </>
      ) : (
        <p role="status">Выполняется пересчёт.</p>
      )}
    </section>
  );
}
