import { serializeDataWorkbook, type DataWorkbook } from "@cosmora/contracts/data-workbook";
import { calculateWorkbookFormulas, formulaKey } from "@cosmora/contracts/data-formulas";
import { makeXlsxStyles } from "./studio-data-xlsx-styles";
import { validateStyleCells } from "@cosmora/contracts/data-cell-styles";
import type { CsvTable } from "./studio-csv";
import {
  DATA_LIMITS,
  dataNumber,
  validateDataSettings,
  validateDataTable,
  type DataSettings
} from "./studio-data-core";

const encoder = new TextEncoder();
const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relations = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRelations = "http://schemas.openxmlformats.org/package/2006/relationships";
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

function text(value: string): string {
  if (value.length > 32_767)
    throw new Error("В XLSX ячейка не может превышать 32 767 символов. Используйте CSV или JSON.");
  // XML 1.0 cannot preserve these characters. Reject rather than silently alter data.
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (
      (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
      (code >= 0xd800 && code <= 0xdfff) ||
      code === 0xfffe ||
      code === 0xffff
    )
      throw new Error("Ячейка содержит символы, несовместимые с XLSX. Используйте JSON.");
  }
  return value
    .replace(/_x[0-9a-f]{4}_/gi, (match) => "_x005F_" + match.slice(1))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\r", "&#13;");
}

function numberValue(raw: string): number | null {
  const value = dataNumber(raw);
  if (value === null) return null;
  // Excel retains only 15 significant digits and a narrower exponent range.
  // Longer numbers remain the original text even in an explicitly numeric column.
  const digits = raw.replace(/[^0-9]/g, "").replace(/^0+|0+$/g, "");
  if (digits.length > 15 || (value === 0 && digits.length)) return null;
  const absolute = Math.abs(value);
  return absolute !== 0 && (absolute < 2.2250738585072014e-308 || absolute > 9.99999999999999e307)
    ? null
    : value;
}

/** Explicit local export: one sheet, all result rows, selected columns, no formulas or links. */
export async function exportDataXlsx(
  table: CsvTable,
  indexes: readonly number[],
  settings: DataSettings,
  signal: AbortSignal,
  progress?: (rows: number) => void
): Promise<Blob> {
  signal.throwIfAborted();
  validateDataTable(table);
  validateDataSettings(settings, table.headers.length);
  validateStyleCells(settings.cell_styles, table.headers.length, table.rows.length);
  const styles = makeXlsxStyles(settings, main);
  if (
    indexes.length > table.rows.length ||
    indexes.some((i) => !Number.isInteger(i) || i < 0 || i >= table.rows.length)
  )
    throw new Error("Некорректная выборка строк для XLSX.");
  const parts: string[] = [];
  let bytes = 0;
  const push = (part: string) => {
    bytes += encoder.encode(part).byteLength;
    if (bytes > DATA_LIMITS.exportBytes)
      throw new Error("XLSX превышает 32 МБ XML. Используйте CSV или JSON; данные не усекались.");
    parts.push(part);
  };
  const last = columnName(settings.columns.length - 1) + String(indexes.length + 1);
  push(
    declaration +
      `<worksheet xmlns="${main}"><dimension ref="A1:${last}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${settings.columns.length}" width="22" customWidth="1"/></cols><sheetData>`
  );
  function row(values: string[], rowNumber: number, sourceRow: number): string {
    return (
      `<row r="${rowNumber}">` +
      settings.columns
        .map((column, i) => {
          const raw = values[column] ?? "";
          const ref = columnName(i) + rowNumber;
          const numeric =
            sourceRow !== -1 && settings.types[column] === "number" ? numberValue(raw) : null;
          const style = styles.id(sourceRow, column),
            attr = style ? ` s="${style}"` : "";
          return numeric !== null
            ? `<c r="${ref}" t="n"${attr}><v>${numeric}</v></c>`
            : `<c r="${ref}" t="inlineStr"${attr}><is><t xml:space="preserve">${text(raw)}</t></is></c>`;
        })
        .join("") +
      "</row>"
    );
  }
  push(row(table.headers, 1, -1));
  for (let i = 0; i < indexes.length; i++) {
    signal.throwIfAborted();
    push(row(table.rows[indexes[i]!]!, i + 2, indexes[i]!));
    if ((i + 1) % 256 === 0) {
      progress?.(i + 1);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  push(`</sheetData><autoFilter ref="A1:${last}"/></worksheet>`);
  signal.throwIfAborted();
  progress?.(indexes.length);
  const files: Record<string, Uint8Array> = {};
  const add = (name: string, value: string) => {
    files[name] = encoder.encode(value);
  };
  add(
    "[Content_Types].xml",
    declaration +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'
  );
  add(
    "_rels/.rels",
    declaration +
      `<Relationships xmlns="${packageRelations}"><Relationship Id="rId1" Type="${relations}/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  );
  add(
    "xl/workbook.xml",
    declaration +
      `<workbook xmlns="${main}" xmlns:r="${relations}"><sheets><sheet name="Данные" sheetId="1" r:id="rId1"/></sheets></workbook>`
  );
  add(
    "xl/_rels/workbook.xml.rels",
    declaration +
      `<Relationships xmlns="${packageRelations}"><Relationship Id="rId1" Type="${relations}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relations}/styles" Target="styles.xml"/></Relationships>`
  );
  add("xl/styles.xml", declaration + styles.xml());
  add("xl/worksheets/sheet1.xml", parts.join(""));
  return zipWorkbook(files, signal);
}

async function zipWorkbook(files: Record<string, Uint8Array>, signal: AbortSignal): Promise<Blob> {
  const { zip } = await import("fflate");
  signal.throwIfAborted();
  const output = await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    let terminate: (() => void) | undefined;
    const abortError = () =>
      signal.reason instanceof Error ? signal.reason : new DOMException("Cancelled", "AbortError");
    const abort = () => {
      terminate?.();
      reject(abortError());
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      terminate = zip(files, { level: 1 }, (error, data) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) reject(abortError());
        else if (error) reject(error);
        else resolve(new Uint8Array(data));
      });
    } catch (error) {
      signal.removeEventListener("abort", abort);
      reject(error instanceof Error ? error : new Error("Не удалось создать XLSX."));
    }
  });
  signal.throwIfAborted();
  if (output.byteLength > DATA_LIMITS.exportBytes) throw new Error("Архив XLSX превышает 32 МБ.");
  return new Blob([output], { type: XLSX_MIME });
}

/** Native formulas only on explicit request, from validated marked cells, with no external references.
 * Excel may recalculate differently (numeric text, rounding and precedence). JSON is the lossless format. */
export async function exportWorkbookXlsx(
  book: DataWorkbook,
  mode: "values" | "formulas",
  signal: AbortSignal,
  progress?: (rows: number) => void
): Promise<Blob> {
  signal.throwIfAborted();
  serializeDataWorkbook(book);
  if (mode !== "values" && mode !== "formulas") throw Error("Неизвестный режим XLSX.");
  const files: Record<string, Uint8Array> = {};
  let total = 0,
    done = 0;
  const add = (name: string, xml: string) => {
    const bytes = encoder.encode(xml);
    total += bytes.byteLength;
    if (total > DATA_LIMITS.exportBytes)
      throw Error("Книга превышает 32 МБ XML. Используйте JSON.");
    files[name] = bytes;
  };
  const registry = makeXlsxStyles(book.sheets[0]!.settings, main);
  const attr = (raw: string) => text(raw).replaceAll('"', "&quot;").replaceAll("'", "&apos;");
  const names = book.sheets
    .map(
      (sheet, i) =>
        '<sheet name="' +
        attr(sheet.name) +
        '" sheetId="' +
        (i + 1) +
        '" r:id="rId' +
        (i + 1) +
        '"/>'
    )
    .join("");
  const count = book.sheets.length,
    active = book.sheets.findIndex((s) => s.id === book.active_sheet);
  add(
    "[Content_Types].xml",
    declaration +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      book.sheets
        .map(
          (_, i) =>
            '<Override PartName="/xl/worksheets/sheet' +
            (i + 1) +
            '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        )
        .join("") +
      "</Types>"
  );
  add(
    "_rels/.rels",
    declaration +
      '<Relationships xmlns="' +
      packageRelations +
      '"><Relationship Id="rId1" Type="' +
      relations +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>'
  );
  add(
    "xl/workbook.xml",
    declaration +
      '<workbook xmlns="' +
      main +
      '" xmlns:r="' +
      relations +
      '"><bookViews><workbookView activeTab="' +
      active +
      '"/></bookViews><sheets>' +
      names +
      "</sheets>" +
      (mode === "formulas" ? '<calcPr calcMode="auto" fullCalcOnLoad="1"/>' : "") +
      "</workbook>"
  );
  add(
    "xl/_rels/workbook.xml.rels",
    declaration +
      '<Relationships xmlns="' +
      packageRelations +
      '">' +
      book.sheets
        .map(
          (_, i) =>
            '<Relationship Id="rId' +
            (i + 1) +
            '" Type="' +
            relations +
            '/worksheet" Target="worksheets/sheet' +
            (i + 1) +
            '.xml"/>'
        )
        .join("") +
      '<Relationship Id="rId' +
      (count + 1) +
      '" Type="' +
      relations +
      '/styles" Target="styles.xml"/></Relationships>'
  );
  for (const [i, sheet] of book.sheets.entries()) {
    signal.throwIfAborted();
    const { table, settings } = sheet;
    const styleId = i === 0 ? registry.id : registry.register(settings);
    const formulas = new Map(
      calculateWorkbookFormulas(book.sheets, sheet.id).map((cell) => [
        formulaKey(cell.row, cell.column),
        cell.value
      ])
    );
    if (mode === "formulas" && [...formulas.values()].some((value) => value.startsWith("#")))
      throw Error("В книге есть ошибки формул. Исправьте их или экспортируйте значения.");
    const last = columnName(table.headers.length - 1) + (table.rows.length + 1),
      parts: string[] = [];
    let sheetBytes = 0;
    const push = (part: string) => {
      sheetBytes += encoder.encode(part).byteLength;
      if (total + sheetBytes > DATA_LIMITS.exportBytes)
        throw Error("Книга превышает 32 МБ XML. Используйте JSON.");
      parts.push(part);
    };
    push(
      declaration +
        '<worksheet xmlns="' +
        main +
        '"><dimension ref="A1:' +
        last +
        '"/><sheetViews><sheetView workbookViewId="0"' +
        (i === active ? ' tabSelected="1"' : "") +
        '><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="' +
        table.headers.length +
        '" width="22" customWidth="1"/></cols><sheetData>'
    );
    function row(values: string[], r: number) {
      return (
        '<row r="' +
        (r + 2) +
        '">' +
        values
          .map((raw, c) => {
            const ref = columnName(c) + (r + 2),
              style = styleId(r, c),
              s = style ? ' s="' + style + '"' : "",
              calculated = formulas.get(formulaKey(r, c));
            if (calculated !== undefined && mode === "formulas") {
              // The local parser has accepted the complete expression and all referenced sheets.
              // Semicolons outside quoted sheet names become OOXML comma argument separators.
              const expression = raw
                .slice(1)
                .replace(/'[^']*'|;/gu, (token) => (token === ";" ? "," : token));
              const n = numberValue(calculated);
              if (n === null)
                throw Error(
                  "Результат формулы не помещается в точность Excel. Используйте JSON или экспорт значений."
                );
              return (
                '<c r="' +
                ref +
                '" t="n"' +
                s +
                "><f>" +
                text(expression) +
                "</f><v>" +
                n +
                "</v></c>"
              );
            }
            const value = calculated ?? raw,
              n =
                r >= 0 && (calculated !== undefined || settings.types[c] === "number")
                  ? numberValue(value)
                  : null;
            return n !== null
              ? '<c r="' + ref + '" t="n"' + s + "><v>" + n + "</v></c>"
              : '<c r="' +
                  ref +
                  '" t="inlineStr"' +
                  s +
                  '><is><t xml:space="preserve">' +
                  text(value) +
                  "</t></is></c>";
          })
          .join("") +
        "</row>"
      );
    }
    push(row(table.headers, -1));
    for (const [r, values] of table.rows.entries()) {
      signal.throwIfAborted();
      push(row(values, r));
      done++;
      if (done % 256 === 0) {
        progress?.(done);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    push('</sheetData><autoFilter ref="A1:' + last + '"/></worksheet>');
    add("xl/worksheets/sheet" + (i + 1) + ".xml", parts.join(""));
  }
  add("xl/styles.xml", declaration + registry.xml());
  progress?.(done);
  return zipWorkbook(files, signal);
}
