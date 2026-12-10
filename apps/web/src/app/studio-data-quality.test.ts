import { it, expect } from "vitest";
import {
  analyzeQuality,
  applyQualityCleaning,
  removeQualityDuplicates
} from "./studio-data-quality";
import { createTableState, makeStructureHistory, applyTableHistory } from "./studio-data-structure";
it("profiles all selected rows, reports exact duplicate and IQR anomalies", () => {
  const s = createTableState(10, 2, "blank");
  s.table.rows = [
    ["A", "1"],
    ["A", "1"],
    [" B ", "2"],
    ["C", "3"],
    ["D", "4"],
    ["E", "5"],
    ["F", "6"],
    ["G", "100"],
    ["H", "bad"],
    ["I", ""]
  ];
  s.settings.types = ["text", "number"];
  const q = analyzeQuality(
    s.table,
    s.table,
    s.settings,
    s.table.rows.map((_, i) => i)
  );
  expect(q.duplicateCount).toBe(1);
  expect(q.duplicates).toEqual([{ row: 1, first: 0 }]);
  expect(q.columns[1]).toMatchObject({ missing: 1, invalid: 1, numeric: 8, outliers: 1 });
  expect(q.trim).toEqual([{ row: 2, column: 0, before: " B ", after: "B" }]);
  expect(analyzeQuality(s.table, s.table, s.settings, [2, 3]).duplicateCount).toBe(0);
});
it("normalizes numeric strings without rounding or modifying formulas; supports undo", () => {
  const s = createTableState(2, 2, "blank");
  s.table.rows = [
    [" 001,250 ", "=A2"],
    [" 1 234,50 ", "literal"]
  ];
  s.settings.types = ["number", "number"];
  s.settings.formula_cells = [{ row: 0, column: 1 }];
  const calculated = {
    ...s.table,
    rows: [
      [" 001,250 ", "1.25"],
      [" 1 234,50 ", "literal"]
    ]
  };
  const q = analyzeQuality(s.table, calculated, s.settings, [0, 1]);
  expect(q.normalize.map((c) => c.after)).toEqual(["001.250", "1234.50"]);
  const after = applyQualityCleaning(s, q.normalize, "normalize", null);
  expect(after.table.rows[0]).toEqual(["001.250", "=A2"]);
  expect(applyTableHistory(after, makeStructureHistory(s, after), true)).toEqual(s);
  expect(() => applyQualityCleaning(after, q.normalize, "normalize", null)).toThrow("устарел");
});
it("deduplicates exact rows with style remapping and refuses formula-bearing sheets", () => {
  const s = createTableState(3, 2, "blank");
  s.table.rows = [
    ["A", "1"],
    ["A", "1"],
    ["B", "2"]
  ];
  s.settings.cell_styles = [{ row: 2, column: 0, style: { bold: true } }];
  const q = analyzeQuality(s.table, s.table, s.settings, [2, 1, 0]);
  const after = removeQualityDuplicates(s, q.duplicates, null);
  expect(after.table.rows).toEqual([
    ["A", "1"],
    ["B", "2"]
  ]);
  expect(after.settings.cell_styles?.[0]?.row).toBe(1);
  s.settings.formula_cells = [{ row: 0, column: 1 }];
  expect(() => removeQualityDuplicates(s, q.duplicates, null)).toThrow("формулах");
});
