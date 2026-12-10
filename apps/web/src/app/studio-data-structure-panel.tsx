"use client";
import { useState } from "react";
import type { TableStructureOperation } from "./studio-data-structure";
import type { CsvTable } from "./studio-csv";
import styles from "./studio-data-workbench.module.css";

export function TableCreatePanel({
  disabled,
  onCreate
}: {
  disabled: boolean;
  onCreate: (
    name: string,
    rows: number,
    columns: number,
    preset: "blank" | "budget" | "tasks"
  ) => void;
}) {
  const [name, setName] = useState("Новая таблица");
  const [rows, setRows] = useState(10);
  const [columns, setColumns] = useState(5);
  const [preset, setPreset] = useState<"blank" | "budget" | "tasks">("blank");
  return (
    <details className={styles.box}>
      <summary>Создать таблицу с нуля</summary>
      <fieldset disabled={disabled}>
        <legend>Новая таблица</legend>
        <div className={styles.controls}>
          <label>
            Название новой таблицы
            <input maxLength={160} value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <label>
            Шаблон
            <select
              value={preset}
              onChange={(event) => setPreset(event.target.value as typeof preset)}
            >
              <option value="blank">Пустая таблица</option>
              <option value="budget">Бюджет</option>
              <option value="tasks">План задач</option>
            </select>
          </label>
          <label>
            Строки
            <input
              type="number"
              min={1}
              max={80000}
              value={rows}
              onChange={(event) => setRows(Number(event.target.value))}
            />
          </label>
          <label>
            Столбцы
            <input
              type="number"
              min={1}
              max={100}
              disabled={preset !== "blank"}
              value={preset === "blank" ? columns : 5}
              onChange={(event) => setColumns(Number(event.target.value))}
            />
          </label>
        </div>
        <button
          type="button"
          disabled={!name.trim()}
          onClick={() => onCreate(name.trim(), rows, columns, preset)}
        >
          Создать таблицу
        </button>
      </fieldset>
    </details>
  );
}
export function TableStructurePanel({
  table,
  disabled,
  onChange
}: {
  table: CsvTable;
  disabled: boolean;
  onChange: (operation: TableStructureOperation) => void;
}) {
  const [row, setRow] = useState(1);
  const [column, setColumn] = useState(1);
  const [header, setHeader] = useState("");
  const [paste, setPaste] = useState("");
  const rowIndex = row - 1,
    columnIndex = column - 1;
  const rowValid = Number.isInteger(row) && row >= 1 && row <= table.rows.length;
  const columnValid = Number.isInteger(column) && column >= 1 && column <= table.headers.length;
  return (
    <details className={styles.box}>
      <summary>Структура и вставка диапазона</summary>
      <fieldset disabled={disabled}>
        <legend>Правки исходных координат</legend>
        <small>
          Номера относятся к исходным строкам и столбцам, не к результату фильтрации. Удаление
          столбца убирает связанные фильтры; отмена структурной правки восстанавливает прежние
          настройки.
        </small>
        <div className={styles.controls}>
          <label>
            Номер строки
            <input
              type="number"
              min={1}
              max={table.rows.length + 1}
              value={row}
              onChange={(event) => setRow(Number(event.target.value))}
            />
          </label>
          <button
            type="button"
            disabled={!rowValid && row !== table.rows.length + 1}
            onClick={() => onChange({ kind: "insert_row", index: rowIndex })}
          >
            Вставить строку перед номером
          </button>
          <button
            type="button"
            onClick={() => onChange({ kind: "insert_row", index: table.rows.length })}
          >
            Добавить строку в конец
          </button>
          <button
            type="button"
            disabled={!rowValid}
            onClick={() => {
              if (window.confirm("Удалить строку " + row + "?"))
                onChange({ kind: "delete_row", index: rowIndex });
            }}
          >
            Удалить строку
          </button>
        </div>
        <div className={styles.controls}>
          <label>
            Номер столбца
            <input
              type="number"
              min={1}
              max={table.headers.length + 1}
              value={column}
              onChange={(event) => setColumn(Number(event.target.value))}
            />
          </label>
          <button
            type="button"
            disabled={!columnValid && column !== table.headers.length + 1}
            onClick={() => onChange({ kind: "insert_column", index: columnIndex })}
          >
            Вставить столбец перед номером
          </button>
          <button
            type="button"
            onClick={() => onChange({ kind: "insert_column", index: table.headers.length })}
          >
            Добавить столбец в конец
          </button>
          <button
            type="button"
            disabled={!columnValid || table.headers.length === 1}
            onClick={() => {
              if (window.confirm("Удалить столбец " + column + " вместе с его значениями?"))
                onChange({ kind: "delete_column", index: columnIndex });
            }}
          >
            Удалить столбец
          </button>
        </div>
        <div className={styles.controls}>
          <label>
            Новое название столбца
            <input
              maxLength={200}
              value={header}
              onChange={(event) => setHeader(event.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={!columnValid || !header.trim()}
            onClick={() => onChange({ kind: "rename_column", index: columnIndex, name: header })}
          >
            Переименовать столбец
          </button>
        </div>
        <label>
          Вставка TSV (строки и табуляция)
          <textarea
            value={paste}
            maxLength={1000000}
            onChange={(event) => setPaste(event.target.value)}
          />
        </label>
        <small>
          До 100×100 ячеек и 1 МБ. Вставка заменяет значения от выбранных координат, не выполняет
          формулы и не расширяет таблицу.
        </small>
        <button
          type="button"
          disabled={!rowValid || !columnValid || !paste}
          onClick={() => {
            if (window.confirm("Заменить значения в выбранном диапазоне?"))
              onChange({
                kind: "paste",
                row: rowIndex,
                column: columnIndex,
                rows: paste
                  .replace(/\r\n/g, "\n")
                  .replace(/\n$/, "")
                  .split("\n")
                  .map((line) => line.split("\t"))
              });
          }}
        >
          Вставить диапазон
        </button>
      </fieldset>
    </details>
  );
}
