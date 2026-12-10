import {
  DATA_LIMITS,
  validateDataTable,
  validateDataSettings,
  type CsvTable,
  type DataSettings
} from "@cosmora/contracts/data-workspace";
import {
  validateFormulaCells,
  FORMULA_LENGTH,
  FORMULA_LIMIT,
  type FormulaCell
} from "@cosmora/contracts/data-formulas";
import {
  remapStyleCells,
  validateStyleCells,
  applyCellStyleRange,
  type CellStyle,
  type StyleRange
} from "@cosmora/contracts/data-cell-styles";
import { remapPivot } from "@cosmora/contracts/data-pivot";
import { remapAdvancedChart } from "@cosmora/contracts/data-chart";
import { initialDataSettings } from "./studio-data-core";
import { applyDataCellEdit, type DataCellEdit, DATA_EDIT_HISTORY_LIMIT } from "./studio-data-edit";

export type TableState = { table: CsvTable; settings: DataSettings };
export type TableStructureOperation =
  | { kind: "insert_row" | "delete_row"; index: number }
  | { kind: "insert_column" | "delete_column"; index: number }
  | { kind: "rename_column"; index: number; name: string }
  | { kind: "paste"; row: number; column: number; rows: string[][] }
  | { kind: "format"; range: StyleRange; style: CellStyle | null };
export type TableHistoryEntry =
  | { kind: "cell"; edit: DataCellEdit; cost: number }
  | { kind: "structure"; before: TableState; after: TableState; cost: number };
const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
const historyBudget = 32_000_000;
function indexIn(index: number, size: number, insert = false) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= size + Number(insert))
    throw new Error("Указана недопустимая позиция.");
}
function sizeCheck(rows: number, columns: number) {
  if (
    rows < 0 ||
    columns < 1 ||
    rows > DATA_LIMITS.rows ||
    columns > DATA_LIMITS.columns ||
    (rows + 1) * columns > DATA_LIMITS.cells
  )
    throw new Error("Превышен лимит строк, столбцов или ячеек.");
}
function safeText(value: string) {
  if (
    !value.isWellFormed() ||
    value.includes(String.fromCharCode(0)) ||
    encoder.encode(value).byteLength > 65536
  )
    throw new Error("Значение должно быть корректным текстом до 64 КиБ.");
}
export function createTableState(
  rows: number,
  columns: number,
  preset: "blank" | "budget" | "tasks"
) {
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(columns) || rows < 1)
    throw new Error("Укажите целое число строк и столбцов.");
  if (preset === "budget") columns = 5;
  else if (preset === "tasks") columns = 5;
  else if (preset !== "blank") throw new Error("Неизвестный шаблон.");
  sizeCheck(rows, columns);
  const headers =
    preset === "budget"
      ? ["Дата", "Категория", "Описание", "План", "Факт"]
      : preset === "tasks"
        ? ["Задача", "Ответственный", "Срок", "Статус", "Комментарий"]
        : Array.from({ length: columns }, (_, i) => "Столбец " + (i + 1));
  const table: CsvTable = {
    delimiter: ",",
    headers,
    rows: Array.from({ length: rows }, () => Array<string>(columns).fill(""))
  };
  const settings = initialDataSettings(table);
  if (preset === "budget") {
    settings.types[3] = "number";
    settings.types[4] = "number";
    settings.measure = 4;
  }
  return { table, settings };
}
function remapSettings(settings: DataSettings, index: number, insert: boolean): DataSettings {
  const width = settings.types.length + (insert ? 1 : -1);
  const map = (n: number): number | null =>
    insert ? (n >= index ? n + 1 : n) : n === index ? null : n > index ? n - 1 : n;
  const fallback = (n: number) => map(n) ?? Math.min(index, width - 1);
  const types = [...settings.types];
  if (insert) types.splice(index, 0, "text");
  else types.splice(index, 1);
  const columns = settings.columns.flatMap((n) => {
    const next = map(n);
    return next === null ? [] : [next];
  });
  if (insert) columns.push(index);
  if (!columns.length) columns.push(Math.min(index, width - 1));
  columns.sort((a, b) => a - b);
  const sortColumn = settings.sort === null ? null : map(settings.sort.column);
  const advancedChart = remapAdvancedChart(settings.advanced_chart, index, insert, width);
  const { pivot: previousPivot, ...base } = settings;
  const pivot = remapPivot(previousPivot, index, insert);
  return {
    ...base,
    ...(pivot ? { pivot } : {}),
    ...(advancedChart ? { advanced_chart: advancedChart } : {}),
    types,
    columns,
    filters: settings.filters.flatMap((filter) => {
      const column = map(filter.column);
      return column === null ? [] : [{ ...filter, column }];
    }),
    sort: settings.sort && sortColumn !== null ? { ...settings.sort, column: sortColumn } : null,
    group: settings.group === null ? null : map(settings.group),
    measure: fallback(settings.measure),
    chart: { ...settings.chart, x: fallback(settings.chart.x), y: fallback(settings.chart.y) }
  };
}
/** Source coordinates, immutable changes, one atomic operation. Never executes formulas. */
export function applyTableStructure(
  state: TableState,
  operation: TableStructureOperation
): TableState {
  const { table, settings } = state;
  const width = table.headers.length,
    height = table.rows.length;
  if (
    settings.formula_cells?.length &&
    ["insert_row", "delete_row", "insert_column", "delete_column"].includes(operation.kind)
  )
    throw Error("Сначала отключите формулы: автоматический перенос ссылок пока не поддерживается.");
  let next: TableState = state;
  switch (operation.kind) {
    case "insert_row":
    case "delete_row": {
      const insert = operation.kind === "insert_row";
      indexIn(operation.index, height, insert);
      sizeCheck(height + (insert ? 1 : -1), width);
      const rows = table.rows.slice();
      if (insert) rows.splice(operation.index, 0, Array<string>(width).fill(""));
      else rows.splice(operation.index, 1);
      next = {
        table: { ...table, rows },
        settings: remapStyleCells(settings, "row", operation.index, insert)
      };
      break;
    }
    case "insert_column":
    case "delete_column": {
      const insert = operation.kind === "insert_column";
      indexIn(operation.index, width, insert);
      sizeCheck(height, width + (insert ? 1 : -1));
      const headers = table.headers.slice();
      if (insert) headers.splice(operation.index, 0, "Столбец " + (operation.index + 1));
      else headers.splice(operation.index, 1);
      const rows = table.rows.map((row) => {
        const cells = row.slice();
        if (insert) cells.splice(operation.index, 0, "");
        else cells.splice(operation.index, 1);
        return cells;
      });
      next = {
        table: { ...table, headers, rows },
        settings: remapSettings(
          remapStyleCells(settings, "column", operation.index, insert),
          operation.index,
          insert
        )
      };
      break;
    }
    case "format": {
      next = {
        table,
        settings: applyCellStyleRange(table, settings, operation.range, operation.style)
      };
      break;
    }
    case "rename_column": {
      indexIn(operation.index, width);
      const name = operation.name.trim();
      safeText(name);
      if (!name || name.length > 200) throw Error("Название столбца: от 1 до 200 символов.");
      if (name === table.headers[operation.index]) return state;
      const headers = table.headers.slice();
      headers[operation.index] = name;
      next = { table: { ...table, headers }, settings };
      break;
    }
    case "paste": {
      const { row, column, rows: values } = operation;
      indexIn(row, height);
      indexIn(column, width);
      const count = values[0]?.length ?? 0;
      if (
        !values.length ||
        !count ||
        values.length > 100 ||
        count > 100 ||
        values.length * count > 10000 ||
        row + values.length > height ||
        column + count > width ||
        values.some((line) => line.length !== count)
      )
        throw Error("Диапазон должен быть прямоугольным, до 100×100 и помещаться в таблицу.");
      if (bytes(values) > 1_000_000) throw Error("Вставка ограничена 1 МБ.");
      const rows = table.rows.slice();
      for (let r = 0; r < values.length; r++) {
        const cells = rows[row + r]!.slice();
        for (let c = 0; c < count; c++) {
          const value = values[r]![c]!;
          safeText(value);
          cells[column + c] = value;
        }
        rows[row + r] = cells;
      }
      next = {
        table: { ...table, rows },
        settings: settings.formula_cells
          ? {
              ...settings,
              formula_cells: settings.formula_cells.filter(
                (cell) =>
                  !(
                    cell.row >= row &&
                    cell.row < row + values.length &&
                    cell.column >= column &&
                    cell.column < column + count
                  )
              )
            }
          : settings
      };
      break;
    }
  }
  validateDataTable(next.table);
  validateDataSettings(next.settings, next.table.headers.length);
  validateFormulaCells(next.table, next.settings);
  validateStyleCells(next.settings.cell_styles, next.table.headers.length, next.table.rows.length);
  if (bytes(next) > DATA_LIMITS.workspaceBytes - 1024) throw Error("Таблица превышает 16 МБ.");
  return next;
}
export function makeStructureHistory(before: TableState, after: TableState): TableHistoryEntry {
  return { kind: "structure", before, after, cost: bytes(before) + bytes(after) };
}
export function makeCellHistory(edit: DataCellEdit): TableHistoryEntry {
  return { kind: "cell", edit, cost: bytes(edit) };
}
export function pushTableHistory(history: TableHistoryEntry[], entry: TableHistoryEntry) {
  const next = [...history, entry].slice(-DATA_EDIT_HISTORY_LIMIT);
  let cost = next.reduce((sum, item) => sum + item.cost, 0);
  while (next.length > 1 && cost > historyBudget) cost -= next.shift()!.cost;
  return next;
}
export function applyTableHistory(
  state: TableState,
  entry: TableHistoryEntry,
  undo: boolean
): TableState {
  if (entry.kind === "cell")
    return { ...state, table: applyDataCellEdit(state.table, entry.edit, undo) };
  const expected = undo ? entry.after : entry.before;
  // Structural snapshots are immutable. Later cell undo may reconstruct an equal table.
  if (
    state.table !== expected.table &&
    JSON.stringify(state.table) !== JSON.stringify(expected.table)
  )
    throw Error("История не соответствует текущей таблице.");
  return undo ? entry.before : entry.after;
}

export function applyFormulaEdit(
  state: TableState,
  edit: DataCellEdit,
  enabled: boolean
): TableState {
  const existing = state.settings.formula_cells ?? [];
  const same = (cell: FormulaCell) => cell.row === edit.row && cell.column === edit.column;
  const was = existing.some(same);
  if (
    enabled &&
    (!edit.after.startsWith("=") || edit.after.length < 2 || edit.after.length > FORMULA_LENGTH)
  )
    throw Error("Формула должна начинаться с = и содержать до 256 символов.");
  if (enabled && !was && existing.length >= FORMULA_LIMIT)
    throw Error("Достигнут лимит 2000 формул.");
  const table = applyDataCellEdit(state.table, edit);
  if (table === state.table && was === enabled) return state;
  if (was === enabled) {
    validateFormulaCells(table, state.settings);
    if (bytes({ table, settings: state.settings }) > DATA_LIMITS.workspaceBytes - 1024)
      throw Error("Таблица превышает 16 МБ.");
    return { ...state, table };
  }
  const formula_cells = existing.filter((cell) => !same(cell));
  if (enabled) formula_cells.push({ row: edit.row, column: edit.column });
  const settings = { ...state.settings, formula_cells };
  validateFormulaCells(table, settings);
  if (bytes({ table, settings }) > DATA_LIMITS.workspaceBytes - 1024)
    throw Error("Таблица превышает 16 МБ.");
  return { table, settings };
}
