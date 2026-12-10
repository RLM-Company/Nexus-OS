import type { DataWorkbook } from "@cosmora/contracts/data-workbook";
import { replaceWorkbookSheet, serializeDataWorkbook } from "@cosmora/contracts/data-workbook";
import {
  calculateTableFormulas,
  calculateWorkbookFormulas,
  formulaKey
} from "@cosmora/contracts/data-formulas";
import {
  validateTableAiEditInput,
  verifyTableAiEditProposal,
  type TableAiEditInput,
  type TableAiEditProposal,
  type EditRange
} from "@cosmora/contracts/data-table-ai-edit";
import { applyFormulaEdit, type TableState } from "./studio-data-structure";
export function captureAiEdit(
  state: TableState,
  range: EditRange,
  brief: string,
  allowFormulas: boolean
): TableAiEditInput {
  const { table, settings } = state,
    { row, column, rows, columns } = range;
  if (
    ![row, column, rows, columns].every(Number.isSafeInteger) ||
    row < 0 ||
    column < 0 ||
    rows < 1 ||
    rows > 20 ||
    columns < 1 ||
    columns > 10 ||
    row + rows > table.rows.length ||
    column + columns > table.headers.length
  )
    throw Error("Диапазон вне таблицы.");
  const marked = new Set((settings.formula_cells ?? []).map((c) => formulaKey(c.row, c.column)));
  const input = {
    brief,
    range,
    headers: table.headers.slice(column, column + columns),
    types: settings.types.slice(column, column + columns),
    cells: table.rows
      .slice(row, row + rows)
      .map((line, i) =>
        line
          .slice(column, column + columns)
          .map((value, j) => ({ value, formula: marked.has(formulaKey(row + i, column + j)) }))
      ),
    allowFormulas
  };
  validateTableAiEditInput(input);
  return input;
}
/** Build a single atomic history transaction. Any stale value or new formula error rejects the entire patch. */
export function applyAiEdit(
  state: TableState,
  input: TableAiEditInput,
  raw: TableAiEditProposal,
  book: DataWorkbook | null
): TableState {
  const now = captureAiEdit(state, input.range, input.brief, input.allowFormulas);
  if (JSON.stringify(now) !== JSON.stringify(input))
    throw Error("Диапазон изменился. Запросите новый черновик.");
  const proposal = verifyTableAiEditProposal(raw, input);
  let next = state;
  for (const change of proposal.changes)
    next = applyFormulaEdit(
      next,
      {
        row: change.row,
        column: change.column,
        before: change.before.value,
        after: change.after.value
      },
      change.after.formula
    );
  if (next === state) return state;
  assertNoNewFormulaErrors(state, next, book, proposal.changes);
  return next;
}

export function assertNoNewFormulaErrors(
  state: TableState,
  next: TableState,
  book: DataWorkbook | null,
  changes: readonly { row: number; column: number }[]
) {
  const beforeBook = book ? replaceWorkbookSheet(book, state.table, state.settings) : null;
  const afterBook = book ? replaceWorkbookSheet(book, next.table, next.settings) : null;
  if (afterBook) serializeDataWorkbook(afterBook);
  const errors = (current: TableState, workbook: DataWorkbook | null) => {
    const map = new Map<string, string>();
    if (workbook) {
      for (const sheet of workbook.sheets)
        for (const value of calculateWorkbookFormulas(workbook.sheets, sheet.id))
          if (value.value.startsWith("#"))
            map.set(sheet.id + ":" + formulaKey(value.row, value.column), value.value);
    } else
      for (const value of calculateTableFormulas(current.table, current.settings))
        if (value.value.startsWith("#"))
          map.set("single:" + formulaKey(value.row, value.column), value.value);
    return map;
  };
  const existing = errors(state, beforeBook),
    after = errors(next, afterBook);
  const changed = new Set(
    changes.map((c) => (book?.active_sheet ?? "single") + ":" + formulaKey(c.row, c.column))
  );
  for (const [key, value] of after)
    if (changed.has(key) || existing.get(key) !== value)
      throw Error("Правки создают ошибку формул " + value + ". Черновик не применён.");
}
