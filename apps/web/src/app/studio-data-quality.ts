import type { DataWorkbook } from "@cosmora/contracts/data-workbook";
import {
  replaceWorkbookSheet,
  serializeDataWorkbook,
  workbookHasFormulas
} from "@cosmora/contracts/data-workbook";
import { formulaKey } from "@cosmora/contracts/data-formulas";
import {
  DATA_LIMITS,
  dataNumber,
  validateDataTable,
  validateDataSettings,
  type DataSettings
} from "./studio-data-core";
import type { CsvTable } from "./studio-csv";
import type { TableState } from "./studio-data-structure";
import { assertNoNewFormulaErrors } from "./studio-data-ai-edit";

export type QualityColumn = {
  column: number;
  missing: number;
  invalid: number;
  numeric: number;
  whitespace: number;
  formulaErrors: number;
  outliers: number;
  lower: number | null;
  upper: number | null;
};
export type QualityIssue = {
  row: number;
  column: number;
  kind: "missing" | "invalid" | "whitespace" | "formula" | "outlier";
};
export type CleanChange = { row: number; column: number; before: string; after: string };
export type Duplicate = { row: number; first: number };
export type QualityResult = {
  sourceRows: number;
  columns: QualityColumn[];
  issues: QualityIssue[];
  issueCount: number;
  duplicates: Duplicate[];
  duplicateCount: number;
  trim: CleanChange[];
  normalize: CleanChange[];
  trimCount: number;
  normalizeCount: number;
};
const limit = 100;
const quantile = (values: number[], p: number) => {
  const index = (values.length - 1) * p,
    lo = Math.floor(index),
    hi = Math.ceil(index);
  return values[lo]! + (values[hi]! - values[lo]!) * (index - lo);
};
const normalizedNumber = (raw: string) =>
  dataNumber(raw) === null
    ? raw
    : raw
        .trim()
        .replace(/[ \u00a0\u202f]/gu, "")
        .replace(",", ".");
/** All filtered rows, selected columns for profiling, entire raw rows for exact duplicates. */
export function analyzeQuality(
  raw: CsvTable,
  calculated: CsvTable,
  settings: DataSettings,
  indexes: readonly number[]
): QualityResult {
  const columns: QualityColumn[] = [],
    issues: QualityIssue[] = [],
    duplicates: Duplicate[] = [],
    trim: CleanChange[] = [],
    normalize: CleanChange[] = [];
  let issueCount = 0,
    duplicateCount = 0,
    trimCount = 0,
    normalizeCount = 0;
  const marked = new Set((settings.formula_cells ?? []).map((c) => formulaKey(c.row, c.column)));
  const issue = (row: number, column: number, kind: QualityIssue["kind"]) => {
    issueCount++;
    if (issues.length < limit) issues.push({ row, column, kind });
  };
  // Canonical source order, independent of the current visual sorting.
  const source = [...new Set(indexes)].sort((a, b) => a - b);
  const seen = new Map<string, number>();
  for (const row of source) {
    const key = JSON.stringify(raw.rows[row]);
    const first = seen.get(key);
    if (first !== undefined) {
      duplicateCount++;
      if (duplicates.length < limit) duplicates.push({ row, first });
    } else seen.set(key, row);
  }
  for (const column of settings.columns) {
    const stats: QualityColumn = {
      column,
      missing: 0,
      invalid: 0,
      numeric: 0,
      whitespace: 0,
      formulaErrors: 0,
      outliers: 0,
      lower: null,
      upper: null
    };
    const values: { row: number; n: number }[] = [];
    for (const row of source) {
      const original = raw.rows[row]![column]!,
        value = calculated.rows[row]![column]!,
        formula = marked.has(formulaKey(row, column));
      if (formula && value.startsWith("#")) {
        stats.formulaErrors++;
        issue(row, column, "formula");
        continue;
      }
      if (!value.trim()) {
        stats.missing++;
        issue(row, column, "missing");
      } else {
        const n = dataNumber(value);
        if (n !== null) {
          stats.numeric++;
          if (settings.types[column] === "number") values.push({ row, n });
        } else if (settings.types[column] === "number") {
          stats.invalid++;
          issue(row, column, "invalid");
        }
      }
      if (!formula && original !== original.trim()) {
        stats.whitespace++;
        issue(row, column, "whitespace");
        trimCount++;
        if (trim.length < limit && original.length <= 1000)
          trim.push({ row, column, before: original, after: original.trim() });
      }
      if (!formula && settings.types[column] === "number") {
        const after = normalizedNumber(original);
        if (after !== original) {
          normalizeCount++;
          if (normalize.length < limit && original.length <= 1000)
            normalize.push({ row, column, before: original, after });
        }
      }
    }
    if (values.length >= 8) {
      const sorted = values.map((v) => v.n).sort((a, b) => a - b);
      const q1 = quantile(sorted, 0.25),
        q3 = quantile(sorted, 0.75),
        iqr = q3 - q1;
      if (iqr > 0) {
        stats.lower = q1 - 1.5 * iqr;
        stats.upper = q3 + 1.5 * iqr;
        for (const v of values)
          if (v.n < stats.lower || v.n > stats.upper) {
            stats.outliers++;
            issue(v.row, column, "outlier");
          }
      }
    }
    columns.push(stats);
  }
  return {
    sourceRows: source.length,
    columns,
    issues,
    issueCount,
    duplicates,
    duplicateCount,
    trim,
    normalize,
    trimCount,
    normalizeCount
  };
}
export function applyQualityCleaning(
  state: TableState,
  changes: readonly CleanChange[],
  kind: "trim" | "normalize",
  book: DataWorkbook | null
): TableState {
  if (!changes.length || changes.length > limit)
    throw Error("Очистка: от 1 до 100 ячеек за операцию.");
  const { table, settings } = state,
    rows = table.rows.slice(),
    copied = new Set<number>(),
    seen = new Set<string>();
  const marked = new Set((settings.formula_cells ?? []).map((c) => formulaKey(c.row, c.column)));
  for (const change of changes) {
    const { row, column, before, after } = change,
      key = formulaKey(row, column);
    if (
      !Number.isInteger(row) ||
      !Number.isInteger(column) ||
      row < 0 ||
      column < 0 ||
      row >= rows.length ||
      column >= table.headers.length ||
      seen.has(key) ||
      marked.has(key) ||
      before.length > 1000 ||
      rows[row]![column] !== before
    )
      throw Error("Черновик очистки устарел или содержит недопустимую правку.");
    const expected =
      kind === "trim"
        ? before.trim()
        : settings.types[column] === "number"
          ? normalizedNumber(before)
          : before;
    if (after !== expected || before === after) throw Error("Недопустимая операция очистки.");
    seen.add(key);
    if (!copied.has(row)) {
      rows[row] = rows[row]!.slice();
      copied.add(row);
    }
    rows[row]![column] = after;
  }
  const next = { table: { ...table, rows }, settings };
  validateDataTable(next.table);
  validateDataSettings(settings, table.headers.length);
  if (new TextEncoder().encode(JSON.stringify(next)).byteLength > DATA_LIMITS.workspaceBytes - 1024)
    throw Error("Таблица превышает 16 МБ.");
  assertNoNewFormulaErrors(state, next, book, []);
  return next;
}
export function removeQualityDuplicates(
  state: TableState,
  duplicates: readonly Duplicate[],
  book: DataWorkbook | null
): TableState {
  if (!duplicates.length || duplicates.length > limit) throw Error("Удаление: от 1 до 100 строк.");
  if (state.settings.formula_cells?.length || (book && workbookHasFormulas(book)))
    throw Error("Удаление дублей недоступно при активных формулах в книге.");
  const { table, settings } = state,
    removed = new Set<number>();
  for (const { row, first } of duplicates) {
    if (
      !Number.isInteger(row) ||
      !Number.isInteger(first) ||
      first < 0 ||
      row <= first ||
      row >= table.rows.length ||
      removed.has(row) ||
      JSON.stringify(table.rows[row]) !== JSON.stringify(table.rows[first])
    )
      throw Error("Дубликаты изменились.");
    removed.add(row);
  }
  if (duplicates.some((d) => removed.has(d.first)))
    throw Error("Нельзя удалить сохраняемую исходную строку.");
  const map = new Map<number, number>();
  const rows = table.rows.filter((_, i) => !removed.has(i));
  let index = 0;
  for (let i = 0; i < table.rows.length; i++) if (!removed.has(i)) map.set(i, index++);
  const cell_styles = settings.cell_styles?.flatMap((cell) =>
    cell.row === -1 ? [cell] : map.has(cell.row) ? [{ ...cell, row: map.get(cell.row)! }] : []
  );
  const next = {
    table: { ...table, rows },
    settings: { ...settings, ...(cell_styles ? { cell_styles } : {}) }
  };
  validateDataTable(next.table);
  validateDataSettings(next.settings, table.headers.length);
  if (book) serializeDataWorkbook(replaceWorkbookSheet(book, next.table, next.settings));
  return next;
}
