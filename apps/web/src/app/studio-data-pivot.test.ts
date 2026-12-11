import { it, expect } from "vitest";
import { buildPivot, pivotCsv } from "./studio-data-pivot";
import { createTableState, applyTableStructure } from "./studio-data-structure";
import { parseDataWorkspace } from "@cosmora/contracts/data-workspace";
const fixture = () => {
  const state = createTableState(6, 4, "blank");
  state.table.rows = [
    ["A", "Jan", "X", "10"],
    ["A", "Jan", "X", "20"],
    ["A", "Feb", "Y", "90"],
    ["B", "Jan", "X", ""],
    ["B", "Feb", "Y", "bad"],
    ["B", "Feb", "Y", "0"]
  ];
  state.settings.types = ["text", "text", "text", "number"];
  state.settings.pivot = {
    rows: [0],
    column: 1,
    measures: [
      { column: 3, aggregate: "average" },
      { column: 3, aggregate: "count" }
    ],
    totals: true
  };
  return state;
};
it("computes weighted totals with null groups and coverage over all source rows", () => {
  const { table, settings } = fixture();
  const p = buildPivot(table, settings, [0, 1, 2, 3, 4, 5])!;
  expect(p.columns).toEqual(["Feb", "Jan"]);
  expect(p.rows[0]?.values).toEqual([90, 1, 15, 2]);
  expect(p.rows[1]?.values).toEqual([0, 1, null, 0]);
  expect(p.grandTotals).toEqual([30, 4]);
  expect(p.coverage[0]).toEqual({ valid: 4, missing: 1, invalid: 1 });
  expect(p.sourceRows).toBe(6);
  expect(pivotCsv(p, settings, table.headers)).toContain("Итого,45,2,15,2,30,4");
});
it("groups exact composite categories and respects filtered indexes", () => {
  const { table, settings } = fixture();
  settings.pivot = {
    rows: [0, 2],
    column: null,
    measures: [{ column: 3, aggregate: "rows" }],
    totals: true
  };
  const p = buildPivot(table, settings, [0, 2, 5])!;
  expect(p.rows.map((r) => r.labels)).toEqual([
    ["A", "X"],
    ["A", "Y"],
    ["B", "Y"]
  ]);
  expect(p.grandTotals).toEqual([3]);
  table.rows[0]![0] = "=1+1";
  expect(pivotCsv(buildPivot(table, settings, [0])!, settings, table.headers)).toContain("'=1+1");
});
it("persists configuration, remaps inserted columns, clears deleted field", () => {
  const state = fixture();
  const parsed = parseDataWorkspace(
    JSON.stringify({ schema: "kosmora.studio.data", version: 1, name: "test", ...state })
  );
  expect(parsed.settings.pivot).toEqual(state.settings.pivot);
  const inserted = applyTableStructure(state, { kind: "insert_column", index: 0 });
  expect(inserted.settings.pivot?.measures[0]?.column).toBe(4);
  const removed = applyTableStructure(inserted, { kind: "delete_column", index: 4 });
  expect(removed.settings.pivot).toBeUndefined();
});
it("rejects oversized group cardinality instead of silently truncating", () => {
  const state = createTableState(101, 2, "blank");
  state.table.rows = state.table.rows.map((_, i) => ["group" + i, "1"]);
  state.settings.pivot = {
    rows: [0],
    column: null,
    measures: [{ column: 1, aggregate: "rows" }],
    totals: true
  };
  expect(
    buildPivot(
      state.table,
      state.settings,
      state.table.rows.map((_, i) => i)
    )?.error
  ).toContain("100 групп");
});
