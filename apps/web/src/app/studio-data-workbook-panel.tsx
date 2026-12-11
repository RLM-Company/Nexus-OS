"use client";
import { useState } from "react";
import {
  WORKBOOK_SHEETS,
  type DataWorkbook,
  workbookHasFormulas
} from "@cosmora/contracts/data-workbook";
import styles from "./studio-data-workbench.module.css";

export function WorkbookPanel({
  book,
  disabled,
  onAction
}: {
  book: DataWorkbook | null;
  disabled: boolean;
  onAction: (
    action:
      "start" | "add" | "select" | "rename" | "delete" | "save" | "xlsx-values" | "xlsx-formulas",
    value?: string
  ) => void;
}) {
  const [name, setName] = useState("Лист 2");
  return (
    <section className={styles.box} aria-label="Листы книги">
      <h3>Листы книги</h3>
      {!book ? (
        <button type="button" disabled={disabled} onClick={() => onAction("start")}>
          Преобразовать в книгу
        </button>
      ) : (
        <>
          <div className={styles.controls}>
            {book.sheets.map((sheet) => (
              <button
                key={sheet.id}
                type="button"
                aria-pressed={sheet.id === book.active_sheet}
                disabled={disabled}
                onClick={() => onAction("select", sheet.id)}
              >
                {sheet.name}
              </button>
            ))}
          </div>
          <fieldset disabled={disabled}>
            <legend>Управление листами</legend>
            <label>
              Имя листа
              <input
                value={name}
                maxLength={31}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <div className={styles.controls}>
              <button
                type="button"
                disabled={!name.trim() || book.sheets.length >= WORKBOOK_SHEETS}
                onClick={() => onAction("add", name.trim())}
              >
                Добавить лист
              </button>
              <button
                type="button"
                disabled={!name.trim() || workbookHasFormulas(book)}
                onClick={() => onAction("rename", name.trim())}
              >
                Переименовать активный лист
              </button>
              <button
                type="button"
                disabled={book.sheets.length === 1 || workbookHasFormulas(book)}
                onClick={() => onAction("delete")}
              >
                Удалить активный лист
              </button>
              <button type="button" onClick={() => onAction("save")}>
                Скачать всю книгу JSON
              </button>
              <button type="button" onClick={() => onAction("xlsx-values")}>
                Скачать всю книгу XLSX (значения)
              </button>
              <button type="button" onClick={() => onAction("xlsx-formulas")}>
                Скачать всю книгу XLSX (формулы)
              </button>
            </div>
          </fieldset>
          <small>
            XLSX всей книги включает все строки и столбцы, независимо от фильтров. Формулы Excel
            могут пересчитываться иначе; JSON сохраняет исходные данные и настройки без потерь. До
            12 листов, 1 млн ячеек и 16 МБ на книгу. Ссылки: ='Лист 2'!A2 и =SUM('Лист 2'!A2:A10).
            История правок текущего листа сбрасывается при переключении; данные сохраняются в книге.
            При активных формулах удаление и переименование листов заблокированы.
          </small>
        </>
      )}
    </section>
  );
}
