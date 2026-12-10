import { expect, it } from "vitest";
import { calculateWorkbookFormulas } from "@cosmora/contracts/data-formulas";
import {
  changeWorkbookSheet,
  parseDataWorkbook,
  replaceWorkbookSheet,
  serializeDataWorkbook,
  type DataWorkbook
} from "@cosmora/contracts/data-workbook";
import { createTableState, applyFormulaEdit } from "./studio-data-structure";
const make = (): DataWorkbook => ({
  schema: "kosmora.studio.workbook",
  version: 1,
  name: "Budget",
  active_sheet: "a",
  sheets: [
    { id: "a", name: "Итог", ...createTableState(2, 2, "blank") },
    { id: "b", name: "Продажи", ...createTableState(2, 2, "blank") }
  ]
});
it("persists and switches sheets without losing edits or formula markers", () => {
  let book = make();
  const state = applyFormulaEdit(
    book.sheets[0]!,
    { row: 0, column: 0, before: "", after: "=SUM('Продажи'!A2:A3)" },
    true
  );
  book = replaceWorkbookSheet(book, state.table, state.settings);
  book = changeWorkbookSheet(book, { kind: "select", id: "b" });
  const other = book.sheets[1]!;
  other.table.rows = [
    ["10", ""],
    ["15", ""]
  ];
  book = replaceWorkbookSheet(book, other.table, other.settings);
  book = parseDataWorkbook(serializeDataWorkbook(book));
  expect(book.active_sheet).toBe("b");
  expect(calculateWorkbookFormulas(book.sheets, "a")[0]?.value).toBe("25");
  expect(() => changeWorkbookSheet(book, { kind: "rename", id: "b", name: "Other" })).toThrow(
    "Отключите формулы"
  );
});
it("detects cycles and missing sheets across workbook", () => {
  const book = make();
  for (const [i, sheet] of book.sheets.entries()) {
    sheet.table.rows[0]![0] = i === 0 ? "='Продажи'!A2" : "='Итог'!A2";
    sheet.settings.formula_cells = [{ row: 0, column: 0 }];
  }
  expect(calculateWorkbookFormulas(book.sheets, "a")[0]?.value).toBe("#CYCLE!");
  book.sheets[0]!.table.rows[0]![0] = "='Нет'!A2";
  expect(calculateWorkbookFormulas(book.sheets, "a")[0]?.value).toBe("#REF!");
});
it("rejects duplicate names and missing active sheet", () => {
  const book = make();
  expect(() => changeWorkbookSheet(book, { kind: "rename", id: "b", name: "итог" })).toThrow(
    "повторяющиеся"
  );
  expect(() => serializeDataWorkbook({ ...book, active_sheet: "missing" })).toThrow(
    "Активный лист"
  );
  const next = changeWorkbookSheet(book, { kind: "delete", id: "a" });
  expect(next.active_sheet).toBe("b");
  expect(() => changeWorkbookSheet(next, { kind: "delete", id: "b" })).toThrow("последний");
});
