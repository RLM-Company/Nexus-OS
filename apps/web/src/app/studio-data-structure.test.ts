import { expect, it } from "vitest";
import {
  applyTableStructure,
  createTableState,
  makeCellHistory,
  makeStructureHistory,
  applyTableHistory,
  pushTableHistory
} from "./studio-data-structure";
import { queryData } from "./studio-data-core";
import { applyDataCellEdit } from "./studio-data-edit";

it("creates compatible empty and budget workspaces with explicit numeric columns", () => {
  const state = createTableState(2, 3, "blank");
  expect(state.table.rows).toEqual([
    ["", "", ""],
    ["", "", ""]
  ]);
  const budget = createTableState(4, 1, "budget");
  expect(budget.table.headers).toEqual(["Дата", "Категория", "Описание", "План", "Факт"]);
  expect(budget.settings.types).toEqual(["text", "text", "text", "number", "number"]);
  expect(() => createTableState(80000, 100, "blank")).toThrow("лимит");
});
it("remaps all column coordinates and removes only deleted references", () => {
  const state = createTableState(2, 3, "blank");
  state.settings.types[1] = "number";
  state.settings.filters = [
    { column: 1, operator: "greater", value: "1" },
    { column: 2, operator: "equals", value: "B" }
  ];
  state.settings.sort = { column: 1, direction: "asc" };
  state.settings.group = 2;
  state.settings.measure = 1;
  state.settings.chart = { kind: "line", x: 1, y: 2 };
  const inserted = applyTableStructure(state, { kind: "insert_column", index: 1 });
  expect(inserted.settings).toMatchObject({
    types: ["text", "text", "number", "text"],
    filters: [{ column: 2 }, { column: 3 }],
    sort: { column: 2 },
    group: 3,
    measure: 2,
    chart: { x: 2, y: 3 }
  });
  const deleted = applyTableStructure(inserted, { kind: "delete_column", index: 2 });
  expect(deleted.settings).toMatchObject({
    types: ["text", "text", "text"],
    filters: [{ column: 2 }],
    sort: null,
    group: 2,
    measure: 2,
    chart: { x: 2, y: 2 }
  });
  expect(() => queryData(deleted.table, deleted.settings)).not.toThrow();
  expect(state.table.headers).toHaveLength(3);
});
it("reverses structure and cell edits through a shared history without losing values", () => {
  const initial = createTableState(2, 2, "blank");
  const inserted = applyTableStructure(initial, { kind: "insert_row", index: 0 });
  const edit = { row: 1, column: 1, before: "", after: "42" };
  const changed = { ...inserted, table: applyDataCellEdit(inserted.table, edit) };
  const a = makeStructureHistory(initial, inserted),
    b = makeCellHistory(edit);
  const afterUndo = applyTableHistory(changed, b, true);
  expect(applyTableHistory(afterUndo, a, true)).toEqual(initial);
  expect(applyTableHistory(applyTableHistory(initial, a, false), b, false)).toEqual(changed);
  expect(() => applyTableHistory(changed, a, true)).toThrow("История");
  expect(
    pushTableHistory(
      Array.from({ length: 20 }, () => b),
      b
    )
  ).toHaveLength(20);
});
it("pastes atomically, treats formulas as text and rejects invalid ranges", () => {
  const state = createTableState(2, 2, "blank");
  const pasted = applyTableStructure(state, {
    kind: "paste",
    row: 0,
    column: 0,
    rows: [
      ["001", "=1+2"],
      ["x", "3"]
    ]
  });
  expect(pasted.table.rows).toEqual([
    ["001", "=1+2"],
    ["x", "3"]
  ]);
  expect(state.table.rows[0]).toEqual(["", ""]);
  expect(() =>
    applyTableStructure(state, { kind: "paste", row: 1, column: 1, rows: [["a", "b"]] })
  ).toThrow("Диапазон");
  expect(() =>
    applyTableStructure(state, { kind: "paste", row: 0, column: 0, rows: [["a"], ["b", "c"]] })
  ).toThrow("Диапазон");
  const deleted = applyTableStructure(state, { kind: "delete_column", index: 0 });
  expect(() => applyTableStructure(deleted, { kind: "delete_column", index: 0 })).toThrow("лимит");
});
