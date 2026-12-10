import { it, expect } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { exportWorkbookXlsx } from "./studio-data-xlsx";
import { SafeXlsxZip, inspectXlsx, importXlsxSheet } from "./studio-data-xlsx-import";
import { createTableState } from "./studio-data-structure";
import type { DataWorkbook } from "@cosmora/contracts/data-workbook";
function fixture(): DataWorkbook {
  const a = createTableState(2, 2, "blank"),
    b = createTableState(1, 2, "blank");
  a.table.rows = [
    ["2", "=A2*3"],
    ["4", "=WEBSERVICE(A2)"]
  ];
  a.settings.types = ["number", "number"];
  a.settings.formula_cells = [{ row: 0, column: 1 }];
  b.table.rows = [["='Данные'!B2", "0.25"]];
  b.settings.types = ["number", "number"];
  b.settings.formula_cells = [{ row: 0, column: 0 }];
  b.settings.cell_styles = [
    { row: 0, column: 1, style: { bold: true, background: "#ABCDEF", numberFormat: "percent" } }
  ];
  return {
    schema: "kosmora.studio.workbook",
    version: 1,
    name: "Book",
    active_sheet: "b",
    sheets: [
      { id: "a", name: "Данные", ...a },
      { id: "b", name: "Итог", ...b }
    ]
  };
}
it("exports full sheets with shared styles and optional safe formulas", async () => {
  const b = fixture(),
    signal = new AbortController().signal;
  const blob = await exportWorkbookXlsx(b, "formulas", signal),
    files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const a = strFromU8(files["xl/worksheets/sheet1.xml"]!),
    s = strFromU8(files["xl/worksheets/sheet2.xml"]!);
  expect(a).toContain("<f>A2*3</f><v>6</v>");
  expect(a).not.toContain("<f>WEBSERVICE");
  expect(s).toContain("<f>'Данные'!B2</f><v>6</v>");
  expect(strFromU8(files["xl/styles.xml"]!)).toContain("FFABCDEF");
  const archive = new SafeXlsxZip(await blob.arrayBuffer()),
    index = inspectXlsx(archive),
    loaded = importXlsxSheet(archive, index, 1, 1);
  expect(index.sheets.map((s) => s.name)).toEqual(["Данные", "Итог"]);
  expect(loaded.table.rows[0]).toEqual(["6", "0.25"]);
  expect(loaded.styles.find((cell) => cell.row === 0 && cell.column === 1)?.style).toMatchObject({
    background: "#ABCDEF",
    bold: true,
    numberFormat: "percent"
  });
  expect(loaded.numericColumns).toEqual([0, 1]);
  const values = unzipSync(
    new Uint8Array(await (await exportWorkbookXlsx(b, "values", signal)).arrayBuffer())
  );
  expect(strFromU8(values["xl/worksheets/sheet2.xml"]!)).not.toContain("<f>");
});
it("refuses native formula export when a marked formula has errors", async () => {
  const b = fixture();
  b.sheets[0]!.table.rows[0]![1] = "=WEBSERVICE(A2)";
  await expect(exportWorkbookXlsx(b, "formulas", new AbortController().signal)).rejects.toThrow(
    "ошибки формул"
  );
});
