import { expect, it } from "vitest";
import {
  calculateTableFormulas,
  materializeFormulaValues,
  validateFormulaCells
} from "@cosmora/contracts/data-formulas";
import { createTableState, applyFormulaEdit, applyTableStructure } from "./studio-data-structure";
import { queryData } from "./studio-data-core";
import { parseDataWorkspace } from "@cosmora/contracts/data-workspace";

it("recalculates marked formulas, ranges, precedence and leaves identical unmarked input inert", () => {
  let state = createTableState(3, 3, "blank");
  state.table.rows = [
    ["2", "3", "=A2+B2*2"],
    ["4", "6", "=SUM(A2:B3)"],
    ["=1+1", "=AVERAGE(A2:B3)", "=C2+C3"]
  ];
  state.settings.formula_cells = [
    { row: 0, column: 2 },
    { row: 1, column: 2 },
    { row: 2, column: 1 },
    { row: 2, column: 2 }
  ];
  state.settings.types[2] = "number";
  state.settings.measure = 2;
  const results = calculateTableFormulas(state.table, state.settings);
  expect(results.map((x) => x.value)).toEqual(["8", "15", "3.75", "23"]);
  const materialized = materializeFormulaValues(state.table, results);
  expect(materialized.rows[2]![0]).toBe("=1+1");
  expect(queryData(materialized, state.settings).stats.sum).toBe(46);
  state = applyFormulaEdit(state, { row: 0, column: 0, before: "2", after: "10" }, false);
  expect(calculateTableFormulas(state.table, state.settings).map((x) => x.value)).toEqual([
    "16",
    "23",
    "5.75",
    "39"
  ]);
});
it("reports cycles, invalid references, division by zero, and refuses external functions", () => {
  const state = createTableState(1, 5, "blank");
  state.table.rows = [["=B2", "=A2", "=1/0", "=Z99", "=WEBSERVICE(A2)"]];
  state.settings.formula_cells = state.table.rows[0]!.map((_, column) => ({ row: 0, column }));
  expect(calculateTableFormulas(state.table, state.settings).map((x) => x.value)).toEqual([
    "#CYCLE!",
    "#CYCLE!",
    "#DIV/0!",
    "#REF!",
    "#NAME?"
  ]);
});
it("explicit marking and paste clearing persist and protect structural coordinates", () => {
  let state = createTableState(2, 2, "blank");
  state = applyFormulaEdit(state, { row: 0, column: 0, before: "", after: "=2^3" }, true);
  expect(calculateTableFormulas(state.table, state.settings)[0]?.value).toBe("8");
  const restored = parseDataWorkspace(
    JSON.stringify({ schema: "kosmora.studio.data", version: 1, name: "test", ...state })
  );
  expect(restored.settings.formula_cells).toEqual([{ row: 0, column: 0 }]);
  expect(() => applyTableStructure(state, { kind: "insert_row", index: 0 })).toThrow(
    "отключите формулы"
  );
  state = applyTableStructure(state, { kind: "paste", row: 0, column: 0, rows: [["=3+4"]] });
  expect(calculateTableFormulas(state.table, state.settings)).toEqual([]);
  expect(() =>
    validateFormulaCells(state.table, {
      ...state.settings,
      formula_cells: [{ row: 99, column: 0 }]
    })
  ).toThrow();
});
