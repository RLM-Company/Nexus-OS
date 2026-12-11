import { it, expect } from "vitest";
import {
  parseTableGenerationProposal,
  tableGenerationPrompt,
  type TableGenerationInput
} from "@cosmora/contracts/data-table-generation";
import { calculateWorkbookFormulas } from "@cosmora/contracts/data-formulas";
const input: TableGenerationInput = {
  brief: "Бюджет на месяц",
  maxSheets: 2,
  maxRows: 12,
  maxColumns: 6,
  allowExamples: false
};
const draft = () => ({
  name: "Бюджет",
  exampleData: false,
  notes: [],
  sheets: [
    {
      name: "Расходы",
      headers: ["План", "Факт", "Разница"],
      types: ["number", "number", "number"],
      rows: [["100", "80", "=A2-B2"]],
      formulas: [{ row: 0, column: 2 }]
    }
  ]
});
it("validates a generated workbook and calculates explicit formulas", () => {
  const proposal = parseTableGenerationProposal(draft(), input);
  expect(
    calculateWorkbookFormulas(proposal.workbook.sheets, proposal.workbook.active_sheet)[0]?.value
  ).toBe("20");
  expect(tableGenerationPrompt(input).input).toBe(JSON.stringify(input));
});
it("rejects unapproved examples, malformed coordinates, unknown fields and external functions", () => {
  expect(() =>
    parseTableGenerationProposal({ ...draft(), exampleData: true, notes: ["пример"] }, input)
  ).toThrow();
  expect(() => parseTableGenerationProposal({ ...draft(), execute: "shell" }, input)).toThrow();
  const bad = draft();
  bad.sheets[0]!.rows[0]![2] = "=WEBSERVICE(A2)";
  expect(() => parseTableGenerationProposal(bad, input)).toThrow("формулы");
  bad.sheets[0]!.formulas = [{ row: 9, column: 0 }];
  expect(() => parseTableGenerationProposal(bad, input)).toThrow();
});
it("keeps unmarked formula-like text inert and enforces rectangular shape", () => {
  const raw = draft();
  raw.sheets[0]!.formulas = [];
  raw.sheets[0]!.rows[0]![2] = "=1+1";
  expect(
    parseTableGenerationProposal(raw, input).workbook.sheets[0]?.settings.formula_cells
  ).toEqual([]);
  raw.sheets[0]!.rows.push(["1"]);
  expect(() => parseTableGenerationProposal(raw, input)).toThrow();
});
