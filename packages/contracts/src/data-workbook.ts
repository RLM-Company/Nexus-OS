import {
  DATA_LIMITS,
  parseDataWorkspace,
  type DataWorkspace,
  validateDataTable,
  validateDataSettings,
  type CsvTable,
  type DataSettings
} from "./data-workspace.js";
import { validateStyleCells, CELL_STYLE_LIMIT } from "./data-cell-styles.js";
import { FORMULA_LIMIT, validateFormulaCells } from "./data-formulas.js";

export const WORKBOOK_SHEETS = 12;
export type WorkbookSheet = { id: string; name: string; table: CsvTable; settings: DataSettings };
export type DataWorkbook = {
  schema: "kosmora.studio.workbook";
  version: 1;
  name: string;
  active_sheet: string;
  sheets: WorkbookSheet[];
};
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export function sheetNameKey(name: string) {
  return name.normalize("NFC").toUpperCase();
}
export function validSheetName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length >= 1 &&
    name.length <= 31 &&
    name === name.trim() &&
    name.isWellFormed() &&
    ![...name].some((char) => char.charCodeAt(0) < 32 || "[]:*?/\\'".includes(char))
  );
}
export function validateDataWorkbook(value: unknown): asserts value is DataWorkbook {
  if (
    !record(value) ||
    value.schema !== "kosmora.studio.workbook" ||
    value.version !== 1 ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    value.name.length > 160 ||
    !Array.isArray(value.sheets) ||
    value.sheets.length < 1 ||
    value.sheets.length > WORKBOOK_SHEETS
  )
    throw Error("Некорректная книга или превышен лимит 12 листов.");
  const ids = new Set<string>(),
    names = new Set<string>();
  let cells = 0,
    formulas = 0,
    styled = 0;
  for (const sheet of value.sheets) {
    if (
      !record(sheet) ||
      typeof sheet.id !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/u.test(sheet.id) ||
      ids.has(sheet.id) ||
      !validSheetName(sheet.name) ||
      names.has(sheetNameKey(sheet.name))
    )
      throw Error("Некорректные или повторяющиеся имена/идентификаторы листов.");
    validateDataTable(sheet.table);
    validateDataSettings(sheet.settings, sheet.table.headers.length);
    validateFormulaCells(sheet.table, sheet.settings);
    validateStyleCells(
      sheet.settings.cell_styles,
      sheet.table.headers.length,
      sheet.table.rows.length
    );
    styled += sheet.settings.cell_styles?.length ?? 0;
    if (styled > CELL_STYLE_LIMIT) throw Error("Книга превышает 10 000 оформленных ячеек.");
    cells += (sheet.table.rows.length + 1) * sheet.table.headers.length;
    formulas += sheet.settings.formula_cells?.length ?? 0;
    if (cells > DATA_LIMITS.cells || formulas > FORMULA_LIMIT)
      throw Error("Книга превышает 1 млн ячеек или 2000 формул.");
    ids.add(sheet.id);
    names.add(sheetNameKey(sheet.name));
  }
  if (typeof value.active_sheet !== "string" || !ids.has(value.active_sheet))
    throw Error("Активный лист отсутствует.");
}
export function serializeDataWorkbook(value: DataWorkbook): string {
  validateDataWorkbook(value);
  const json = JSON.stringify(value);
  if (new TextEncoder().encode(json).byteLength > DATA_LIMITS.workspaceBytes)
    throw Error("Книга превышает 16 МБ.");
  return json;
}
export function parseDataWorkbook(source: string): DataWorkbook {
  if (new TextEncoder().encode(source).byteLength > DATA_LIMITS.workspaceBytes)
    throw Error("Книга превышает 16 МБ.");
  const value: unknown = JSON.parse(source);
  validateDataWorkbook(value);
  return value;
}
export function replaceWorkbookSheet(
  book: DataWorkbook,
  table: CsvTable,
  settings: DataSettings
): DataWorkbook {
  return {
    ...book,
    sheets: book.sheets.map((sheet) =>
      sheet.id === book.active_sheet ? { ...sheet, table, settings } : sheet
    )
  };
}
export function workbookHasFormulas(book: DataWorkbook) {
  return book.sheets.some((sheet) => !!sheet.settings.formula_cells?.length);
}
export function changeWorkbookSheet(
  book: DataWorkbook,
  operation:
    | { kind: "add"; sheet: WorkbookSheet }
    | { kind: "rename"; id: string; name: string }
    | { kind: "delete"; id: string }
    | { kind: "select"; id: string }
): DataWorkbook {
  let next: DataWorkbook;
  if (operation.kind === "add")
    next = { ...book, active_sheet: operation.sheet.id, sheets: [...book.sheets, operation.sheet] };
  else {
    if (!book.sheets.some((sheet) => sheet.id === operation.id)) throw Error("Лист не найден.");
    if (operation.kind === "select") next = { ...book, active_sheet: operation.id };
    else {
      if (workbookHasFormulas(book))
        throw Error("Отключите формулы перед переименованием или удалением листов.");
      if (operation.kind === "rename")
        next = {
          ...book,
          sheets: book.sheets.map((sheet) =>
            sheet.id === operation.id ? { ...sheet, name: operation.name } : sheet
          )
        };
      else {
        const sheets = book.sheets.filter((sheet) => sheet.id !== operation.id);
        if (!sheets.length) throw Error("Нельзя удалить последний лист.");
        next = {
          ...book,
          sheets,
          active_sheet: book.active_sheet === operation.id ? sheets[0]!.id : book.active_sheet
        };
      }
    }
  }
  serializeDataWorkbook(next);
  return next;
}

/** The versioned project store accepts both formats without dropping any sheets. */
export function parseDataArtifact(source: string): DataWorkspace | DataWorkbook {
  if (new TextEncoder().encode(source).byteLength > DATA_LIMITS.workspaceBytes)
    throw Error("Workspace превышает 16 МБ.");
  const marker: unknown = JSON.parse(source);
  return marker &&
    typeof marker === "object" &&
    "schema" in marker &&
    marker.schema === "kosmora.studio.workbook"
    ? parseDataWorkbook(source)
    : parseDataWorkspace(source);
}
