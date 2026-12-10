/// <reference lib="webworker" />
import {
  DATA_LIMITS,
  initialDataSettings,
  loadDataCsv,
  parseDataWorkspace,
  queryData,
  validateDataTable,
  type DataSettings
} from "./studio-data-core";
import {
  SafeXlsxZip,
  inspectXlsx,
  importXlsxSheet,
  type XlsxImported,
  type XlsxIndex
} from "./studio-data-xlsx-import";
import {
  parseDataWorkbook,
  serializeDataWorkbook,
  type DataWorkbook,
  type WorkbookSheet,
  WORKBOOK_SHEETS
} from "@cosmora/contracts/data-workbook";
import {
  calculateWorkbookFormulas,
  calculateTableFormulas,
  materializeFormulaValues
} from "@cosmora/contracts/data-formulas";
import { buildAdvancedChart } from "./studio-data-advanced-chart";
import { analyzeQuality } from "./studio-data-quality";
import { buildPivot } from "./studio-data-pivot";
import type { CsvTable } from "./studio-csv";

function importedSettings(loaded: XlsxImported): DataSettings {
  const settings = initialDataSettings(loaded.table);
  for (const col of loaded.numericColumns) settings.types[col] = "number";
  return { ...settings, ...(loaded.styles.length ? { cell_styles: loaded.styles } : {}) };
}

type Message =
  | { id: number; kind: "csv"; buffer: ArrayBuffer; name: string }
  | { id: number; kind: "workspace"; buffer: ArrayBuffer }
  | { id: number; kind: "xlsx"; buffer: ArrayBuffer; name: string }
  | { id: number; kind: "xlsx-sheet"; sheetIndex: number; headerRow: number }
  | { id: number; kind: "xlsx-book"; headerRow: number }
  | { id: number; kind: "restore"; table: CsvTable; name: string }
  | { id: number; kind: "query"; settings: DataSettings; book?: DataWorkbook; quality?: boolean };
let table: CsvTable | null = null;
let xlsxZip: SafeXlsxZip | null = null;
let xlsxIndex: XlsxIndex | null = null;
let xlsxName = "";
const scope: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = async (event: MessageEvent<Message>) => {
  const req = event.data;
  try {
    if (req.kind === "xlsx") {
      // Worker lifetime is tied to the current file; terminate() revokes pending imports.
      xlsxZip = new SafeXlsxZip(req.buffer);
      xlsxIndex = inspectXlsx(xlsxZip);
      xlsxName = req.name;
      table = null;
      scope.postMessage({ id: req.id, kind: "xlsx-index", sheets: xlsxIndex.sheets });
      return;
    }
    if (req.kind === "xlsx-book") {
      if (!xlsxZip || !xlsxIndex) throw Error("Сначала откройте XLSX.");
      const visible = xlsxIndex.sheets
        .map((sheet, index) => ({ sheet, index }))
        .filter((item) => !item.sheet.hidden);
      if (!visible.length || visible.length > WORKBOOK_SHEETS)
        throw Error("Импорт книги: от 1 до 12 видимых листов.");
      const sheets: WorkbookSheet[] = [];
      const warnings: string[] = [
        "Импортированы только видимые листы. Формулы Excel не активированы; использованы сохранённые значения."
      ];
      let totalCells = 0,
        totalStyles = 0;
      for (const { sheet, index } of visible) {
        const loaded = importXlsxSheet(xlsxZip, xlsxIndex, index, req.headerRow);
        validateDataTable(loaded.table);
        totalCells += (loaded.table.rows.length + 1) * loaded.table.headers.length;
        if (totalCells > DATA_LIMITS.cells) throw Error("Книга превышает 1 млн ячеек.");
        const imported = importedSettings(loaded);
        if (imported.cell_styles) {
          const remaining = Math.max(0, 10000 - totalStyles);
          if (imported.cell_styles.length > remaining)
            warnings.push("Часть оформления пропущена: лимит 10 000 ячеек на книгу.");
          imported.cell_styles = imported.cell_styles.slice(0, remaining);
          totalStyles += imported.cell_styles.length;
        }
        sheets.push({
          id: "sheet-" + (index + 1),
          name: sheet.name,
          table: loaded.table,
          settings: imported
        });
        for (const warning of loaded.warnings)
          if (!warnings.includes(warning)) warnings.push(warning);
        serializeDataWorkbook({
          schema: "kosmora.studio.workbook",
          version: 1,
          name: xlsxName.slice(0, 160),
          active_sheet: sheets[0]!.id,
          sheets
        });
      }
      const book: DataWorkbook = {
        schema: "kosmora.studio.workbook",
        version: 1,
        name: xlsxName.slice(0, 160),
        active_sheet: sheets[0]!.id,
        sheets
      };
      table = sheets[0]!.table;
      xlsxZip = null;
      xlsxIndex = null;
      scope.postMessage({
        id: req.id,
        kind: "loaded",
        name: book.name,
        table,
        settings: sheets[0]!.settings,
        book,
        warnings
      });
      return;
    }
    if (req.kind === "xlsx-sheet") {
      if (!xlsxZip || !xlsxIndex) throw new Error("Сначала откройте файл XLSX.");
      scope.postMessage({
        id: req.id,
        kind: "progress",
        message: "Импортирую выбранный лист Excel…"
      });
      const loaded = importXlsxSheet(xlsxZip, xlsxIndex, req.sheetIndex, req.headerRow);
      validateDataTable(loaded.table);
      table = loaded.table;
      const selectedName = xlsxIndex.sheets[req.sheetIndex]!.name;
      xlsxZip = null;
      xlsxIndex = null;
      // Never transfer original workbook or unselected sheets to the UI/server.
      scope.postMessage({
        id: req.id,
        kind: "loaded",
        name: `${xlsxName} — ${selectedName}`,
        table,
        settings: importedSettings(loaded),
        warnings: loaded.warnings
      });
      return;
    }
    if (req.kind === "csv" || req.kind === "workspace") {
      xlsxZip = null;
      xlsxIndex = null;
      const limit = req.kind === "csv" ? DATA_LIMITS.csvBytes : DATA_LIMITS.workspaceBytes;
      if (req.buffer.byteLength > limit)
        throw new Error("Размер входного файла превышает установленный лимит.");
      const decoder = new TextDecoder("utf-8", { fatal: true });
      const text = decoder.decode(req.buffer);
      if (req.kind === "csv") {
        let passes = 0;
        const loaded = await loadDataCsv(text, () => {
          if (++passes % 8 === 0)
            scope.postMessage({ id: req.id, kind: "progress", message: "Проверяю CSV/TSV…" });
          return new Promise((resolve) => setTimeout(resolve, 0));
        });
        table = loaded;
        scope.postMessage({
          id: req.id,
          kind: "loaded",
          name: req.name,
          table,
          settings: initialDataSettings(table)
        });
      } else {
        const marker: unknown = JSON.parse(text);
        if (
          marker &&
          typeof marker === "object" &&
          "schema" in marker &&
          marker.schema === "kosmora.studio.workbook"
        ) {
          const book = parseDataWorkbook(text),
            sheet = book.sheets.find((item) => item.id === book.active_sheet)!;
          table = sheet.table;
          scope.postMessage({
            id: req.id,
            kind: "loaded",
            name: book.name,
            table,
            settings: sheet.settings,
            book
          });
          return;
        }
        const workspace = parseDataWorkspace(text);
        table = workspace.table;
        scope.postMessage({
          id: req.id,
          kind: "loaded",
          name: workspace.name,
          table,
          settings: workspace.settings
        });
      }
      return;
    }
    if (req.kind === "restore") {
      validateDataTable(req.table);
      table = req.table;
      scope.postMessage({ id: req.id, kind: "restored" });
      return;
    }
    if (!table) throw new Error("Сначала откройте таблицу.");
    const formulas = req.book
      ? calculateWorkbookFormulas(req.book.sheets, req.book.active_sheet)
      : calculateTableFormulas(table, req.settings);
    const materialized = materializeFormulaValues(table, formulas);
    const result = queryData(materialized, req.settings);
    const advanced = buildAdvancedChart(materialized, req.settings, result.indexes);
    const pivot = buildPivot(materialized, req.settings, result.indexes);
    const quality = req.quality
      ? analyzeQuality(table, materialized, req.settings, result.indexes)
      : null;
    scope.postMessage({ id: req.id, kind: "result", result, formulas, advanced, pivot, quality });
  } catch (error) {
    scope.postMessage({
      id: req.id,
      kind: "error",
      message: error instanceof Error ? error.message : "Ошибка обработки таблицы."
    });
  }
};
