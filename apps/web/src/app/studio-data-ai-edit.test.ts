import { it, expect } from "vitest";
import { createTableState, applyTableHistory, makeStructureHistory } from "./studio-data-structure";
import { captureAiEdit, applyAiEdit } from "./studio-data-ai-edit";
import { parseTableAiEditProposal } from "@cosmora/contracts/data-table-ai-edit";
const fixture = () => {
  const s = createTableState(3, 3, "blank");
  s.table.rows = [
    ["A", "10", ""],
    ["B", "20", ""],
    ["C", "30", ""]
  ];
  s.settings.types = ["text", "number", "number"];
  return s;
};
it("sends selected cells and applies all changes atomically with undo", () => {
  const s = fixture(),
    input = captureAiEdit(s, { row: 0, column: 1, rows: 2, columns: 2 }, "Умножь на два", true);
  expect(input.cells.map((r) => r.map((c) => c.value))).toEqual([
    ["10", ""],
    ["20", ""]
  ]);
  const proposal = parseTableAiEditProposal(
    {
      changes: [
        { row: 0, column: 2, value: "=B2*2", formula: true },
        { row: 1, column: 2, value: "=B3*2", formula: true }
      ],
      notes: []
    },
    input
  );
  const next = applyAiEdit(s, input, proposal, null);
  expect(next.settings.formula_cells).toHaveLength(2);
  expect(s.table.rows[0]![2]).toBe("");
  expect(applyTableHistory(next, makeStructureHistory(s, next), true)).toEqual(s);
});
it("rejects out-of-range, duplicate, stale and disallowed formula changes", () => {
  const s = fixture(),
    input = captureAiEdit(s, { row: 0, column: 1, rows: 1, columns: 1 }, "Исправь число", false);
  const change = { row: 0, column: 1, value: "15", formula: false };
  expect(() =>
    parseTableAiEditProposal({ changes: [{ ...change, row: 2 }], notes: [] }, input)
  ).toThrow("вне диапазона");
  expect(() => parseTableAiEditProposal({ changes: [change, change], notes: [] }, input)).toThrow();
  expect(() =>
    parseTableAiEditProposal(
      { changes: [{ ...change, value: "=2", formula: true }], notes: [] },
      input
    )
  ).toThrow("не разрешены");
  const proposal = parseTableAiEditProposal({ changes: [change], notes: [] }, input);
  s.table.rows[0]![1] = "12";
  expect(() => applyAiEdit(s, input, proposal, null)).toThrow("изменился");
});
it("rejects formula errors atomically and leaves unmarked formula text inert", () => {
  const s = fixture(),
    input = captureAiEdit(s, { row: 0, column: 1, rows: 1, columns: 2 }, "Исправь значения", true);
  const proposal = parseTableAiEditProposal(
    {
      changes: [
        { row: 0, column: 1, value: "15", formula: false },
        { row: 0, column: 2, value: "=1/0", formula: true }
      ],
      notes: []
    },
    input
  );
  expect(() => applyAiEdit(s, input, proposal, null)).toThrow("#DIV/0!");
  expect(s.table.rows[0]![1]).toBe("10");
  const literal = parseTableAiEditProposal(
    { changes: [{ row: 0, column: 2, value: "=1/0", formula: false }], notes: [] },
    input
  );
  expect(applyAiEdit(s, input, literal, null).settings.formula_cells ?? []).toEqual([]);
});
