"use client";
import { useState, type CSSProperties } from "react";
import { STYLE_FONTS, type CellStyle, type StyleRange } from "@cosmora/contracts/data-cell-styles";
import styles from "./studio-data-workbench.module.css";

export function cellCss(style: CellStyle | undefined): CSSProperties | undefined {
  if (!style) return undefined;
  return {
    fontWeight: style.bold === undefined ? undefined : style.bold ? 700 : 400,
    fontStyle: style.italic === undefined ? undefined : style.italic ? "italic" : "normal",
    textDecoration:
      style.underline === undefined ? undefined : style.underline ? "underline" : "none",
    fontFamily: style.font,
    fontSize: style.size ? style.size + "pt" : undefined,
    color: style.foreground,
    backgroundColor: style.background,
    textAlign: style.alignment,
    border: style.border ? "1px solid currentColor" : undefined,
    whiteSpace: style.wrap ? "normal" : undefined,
    overflowWrap: style.wrap ? "anywhere" : undefined
  };
}
export function TableFormatPanel({
  height,
  width,
  disabled,
  onApply
}: {
  height: number;
  width: number;
  disabled: boolean;
  onApply: (range: StyleRange, style: CellStyle | null) => void;
}) {
  const [row, setRow] = useState(1),
    [col, setCol] = useState(1),
    [rows, setRows] = useState(1),
    [cols, setCols] = useState(1);
  const [draft, setDraft] = useState<CellStyle>({});
  const range = { row: row - 2, column: col - 1, rows, columns: cols };
  const valid =
    [row, col, rows, cols].every(Number.isInteger) &&
    row >= 1 &&
    col >= 1 &&
    rows >= 1 &&
    cols >= 1 &&
    row + rows - 1 <= height + 1 &&
    col + cols - 1 <= width &&
    rows * cols <= 10000;
  const toggle = (key: "bold" | "italic" | "underline" | "border" | "wrap") =>
    setDraft((old) => ({ ...old, [key]: !old[key] }));
  return (
    <details className={styles.box}>
      <summary>Оформление ячеек и диапазонов</summary>
      <fieldset disabled={disabled}>
        <legend>Форматирование</legend>
        <small>
          Координаты как в Excel: строка 1 — заголовки, A2 — первая ячейка данных. Форматирование не
          меняет исходные значения.
        </small>
        <div className={styles.controls}>
          <label>
            Строка
            <input
              type="number"
              min={1}
              max={height + 1}
              value={row}
              onChange={(event) => setRow(Number(event.target.value))}
            />
          </label>
          <label>
            Столбец
            <input
              type="number"
              min={1}
              max={width}
              value={col}
              onChange={(event) => setCol(Number(event.target.value))}
            />
          </label>
          <label>
            Количество строк
            <input
              type="number"
              min={1}
              max={height + 1}
              value={rows}
              onChange={(event) => setRows(Number(event.target.value))}
            />
          </label>
          <label>
            Количество столбцов
            <input
              type="number"
              min={1}
              max={width}
              value={cols}
              onChange={(event) => setCols(Number(event.target.value))}
            />
          </label>
        </div>
        <div className={styles.controls}>
          {(["bold", "italic", "underline", "border", "wrap"] as const).map((key, i) => (
            <button
              type="button"
              key={key}
              aria-pressed={draft[key] === true}
              onClick={() => toggle(key)}
            >
              {["Жирный", "Курсив", "Подчёркнутый", "Граница", "Перенос текста"][i]}:{" "}
              {draft[key] === undefined ? "—" : draft[key] ? "вкл" : "выкл"}
            </button>
          ))}
        </div>
        <div className={styles.controls}>
          <label>
            Шрифт
            <select
              value={draft.font ?? ""}
              onChange={(event) =>
                setDraft((old) => ({
                  ...old,
                  font: event.target.value as NonNullable<CellStyle["font"]>
                }))
              }
            >
              <option value="" disabled>
                Не менять
              </option>
              {STYLE_FONTS.map((font) => (
                <option key={font}>{font}</option>
              ))}
            </select>
          </label>
          <label>
            Размер шрифта
            <input
              type="number"
              min={8}
              max={36}
              value={draft.size ?? 11}
              onChange={(event) =>
                setDraft((old) => ({ ...old, size: Number(event.target.value) }))
              }
            />
          </label>
          <label>
            Цвет текста
            <input
              type="color"
              value={draft.foreground ?? "#000000"}
              onChange={(event) => setDraft((old) => ({ ...old, foreground: event.target.value }))}
            />
          </label>
          <label>
            Заливка
            <input
              type="color"
              value={draft.background ?? "#ffffff"}
              onChange={(event) => setDraft((old) => ({ ...old, background: event.target.value }))}
            />
          </label>
          <label>
            Выравнивание
            <select
              value={draft.alignment ?? ""}
              onChange={(event) =>
                setDraft((old) => ({
                  ...old,
                  alignment: event.target.value as NonNullable<CellStyle["alignment"]>
                }))
              }
            >
              <option value="" disabled>
                Не менять
              </option>
              <option value="left">Слева</option>
              <option value="center">По центру</option>
              <option value="right">Справа</option>
            </select>
          </label>
          <label>
            Числовой формат
            <select
              value={draft.numberFormat ?? ""}
              onChange={(event) =>
                setDraft((old) => ({
                  ...old,
                  numberFormat: event.target.value as NonNullable<CellStyle["numberFormat"]>
                }))
              }
            >
              <option value="" disabled>
                Не менять
              </option>
              <option value="general">Общий</option>
              <option value="integer">Целое</option>
              <option value="decimal">Два знака</option>
              <option value="percent">Проценты (0,25 = 25%)</option>
              <option value="rub">Рубли</option>
            </select>
          </label>
        </div>
        <p style={cellCss(draft)}>Предпросмотр оформления · 123,45</p>
        <div className={styles.controls}>
          <button
            type="button"
            disabled={!valid || !Object.keys(draft).length}
            onClick={() => onApply(range, draft)}
          >
            Применить форматирование
          </button>
          <button type="button" disabled={!valid} onClick={() => onApply(range, null)}>
            Очистить оформление диапазона
          </button>
          <button type="button" onClick={() => setDraft({})}>
            Сбросить настройки панели
          </button>
        </div>
        <small>
          Числовой формат применяется только к числовым столбцам. CSV не сохраняет оформление.
        </small>
      </fieldset>
    </details>
  );
}
