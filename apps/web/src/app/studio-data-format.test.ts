import { expect, it } from "vitest";
import {
  applyCellStyleRange,
  formattedCell,
  styleMap,
  styleKey,
  validateStyleCells
} from "@cosmora/contracts/data-cell-styles";
import {
  createTableState,
  applyTableStructure,
  makeStructureHistory,
  applyTableHistory
} from "./studio-data-structure";
import { parseDataWorkspace } from "@cosmora/contracts/data-workspace";
import { exportDataXlsx } from "./studio-data-xlsx";
import { unzipSync, strFromU8 } from "fflate";
it("applies styles without changing source values and retains styles on roundtrip", () => {
  const state = createTableState(2, 2, "blank");
  state.table.rows[0]![0] = "0.25";
  state.settings.types[0] = "number";
  const next = applyTableStructure(state, {
    kind: "format",
    range: { row: -1, column: 0, rows: 2, columns: 1 },
    style: { bold: true, foreground: "#123456", numberFormat: "percent" }
  });
  expect(next.table).toBe(state.table);
  expect(formattedCell("0.25", styleMap(next.settings).get("0:0"), true)).toContain("25");
  expect(formattedCell("001", styleMap(next.settings).get("0:0"), false)).toBe("001");
  const parsed = parseDataWorkspace(
    JSON.stringify({ schema: "kosmora.studio.data", version: 1, name: "test", ...next })
  );
  expect(parsed.settings.cell_styles).toHaveLength(2);
  expect(applyTableHistory(next, makeStructureHistory(state, next), true)).toEqual(state);
});
it("moves styles on structural changes and rejects unsafe styles", () => {
  const state = createTableState(3, 3, "blank");
  const settings = applyCellStyleRange(
    state.table,
    state.settings,
    { row: 1, column: 1, rows: 1, columns: 1 },
    { background: "#abcdef", border: true }
  );
  const inserted = applyTableStructure(
    { table: state.table, settings },
    { kind: "insert_column", index: 0 }
  );
  expect(styleMap(inserted.settings).get(styleKey(1, 2))).toEqual({
    background: "#abcdef",
    border: true
  });
  const deleted = applyTableStructure(inserted, { kind: "delete_row", index: 1 });
  expect(deleted.settings.cell_styles).toEqual([]);
  expect(() =>
    validateStyleCells(
      [{ row: 0, column: 0, style: { background: "url(https://example.com)" } }],
      3,
      3
    )
  ).toThrow("HEX");
});
it("exports native XLSX styles on source coordinates after filtering and reordering", async () => {
  const state = createTableState(2, 2, "blank");
  state.table.rows = [
    ["1", "2"],
    ["3", "0.25"]
  ];
  state.settings.types = ["number", "number"];
  state.settings.columns = [1, 0];
  const settings = applyCellStyleRange(
    state.table,
    state.settings,
    { row: 1, column: 1, rows: 1, columns: 1 },
    {
      bold: true,
      italic: true,
      background: "#ABCDEF",
      border: true,
      alignment: "center",
      numberFormat: "percent"
    }
  );
  const blob = await exportDataXlsx(state.table, [1], settings, new AbortController().signal);
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]!),
    xml = strFromU8(files["xl/styles.xml"]!);
  expect(sheet).toMatch(/r="A2" t="n" s="[2-9][0-9]*"><v>0.25<\/v>/);
  expect(xml).toContain("FFABCDEF");
  expect(xml).toContain('numFmtId="10"');
  expect(xml).toContain('horizontal="center"');
});
