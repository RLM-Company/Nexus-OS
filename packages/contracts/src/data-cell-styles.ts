import type { CsvTable, DataSettings } from "./data-workspace.js";

export const CELL_STYLE_LIMIT = 10000;
export const STYLE_FONTS = [
  "Calibri",
  "Arial",
  "Times New Roman",
  "Courier New",
  "Georgia"
] as const;
export type CellStyle = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  font?: (typeof STYLE_FONTS)[number];
  size?: number;
  foreground?: string;
  background?: string;
  alignment?: "left" | "center" | "right";
  border?: boolean;
  wrap?: boolean;
  numberFormat?: "general" | "integer" | "decimal" | "percent" | "rub";
};
export type StyledCell = { row: number; column: number; style: CellStyle };
export type StyleRange = { row: number; column: number; rows: number; columns: number };
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const keys = [
  "bold",
  "italic",
  "underline",
  "font",
  "size",
  "foreground",
  "background",
  "alignment",
  "border",
  "wrap",
  "numberFormat"
];
export function validateCellStyle(value: unknown): asserts value is CellStyle {
  if (
    !record(value) ||
    !Object.keys(value).length ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw Error("Некорректный стиль ячейки.");
  for (const key of ["bold", "italic", "underline", "border", "wrap"])
    if (value[key] !== undefined && typeof value[key] !== "boolean")
      throw Error("Некорректный переключатель стиля.");
  for (const key of ["foreground", "background"])
    if (
      value[key] !== undefined &&
      (typeof value[key] !== "string" || !/^#[0-9A-Fa-f]{6}$/u.test(value[key]))
    )
      throw Error("Цвет должен быть HEX.");
  if (value.font !== undefined && !STYLE_FONTS.some((font) => font === value.font))
    throw Error("Неподдерживаемый шрифт.");
  if (
    value.size !== undefined &&
    (typeof value.size !== "number" ||
      !Number.isInteger(value.size) ||
      value.size < 8 ||
      value.size > 36)
  )
    throw Error("Размер шрифта от 8 до 36.");
  if (
    value.alignment !== undefined &&
    !["left", "center", "right"].some((x) => x === value.alignment)
  )
    throw Error("Некорректное выравнивание.");
  if (
    value.numberFormat !== undefined &&
    !["general", "integer", "decimal", "percent", "rub"].some((x) => x === value.numberFormat)
  )
    throw Error("Некорректный числовой формат.");
}
export const styleKey = (row: number, column: number) => row + ":" + column;
export function validateStyleCells(
  value: unknown,
  width: number,
  height = 80001
): asserts value is StyledCell[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > CELL_STYLE_LIMIT)
    throw Error("Превышен лимит 10 000 оформленных ячеек.");
  const seen = new Set<string>();
  for (const cell of value) {
    if (
      !record(cell) ||
      Object.keys(cell).some((key) => !["row", "column", "style"].includes(key)) ||
      typeof cell.row !== "number" ||
      typeof cell.column !== "number" ||
      !Number.isInteger(cell.row) ||
      !Number.isInteger(cell.column) ||
      cell.row < -1 ||
      cell.row >= height ||
      cell.column < 0 ||
      cell.column >= width
    )
      throw Error("Некорректные координаты стиля.");
    const key = styleKey(cell.row, cell.column);
    if (seen.has(key)) throw Error("Повтор стиля ячейки.");
    seen.add(key);
    validateCellStyle(cell.style);
  }
}
export function styleMap(settings: DataSettings) {
  return new Map(
    (settings.cell_styles ?? []).map((cell) => [styleKey(cell.row, cell.column), cell.style])
  );
}
export function applyCellStyleRange(
  table: CsvTable,
  settings: DataSettings,
  range: StyleRange,
  style: CellStyle | null
): DataSettings {
  const { row, column, rows, columns } = range;
  if (
    ![row, column, rows, columns].every(Number.isSafeInteger) ||
    row < -1 ||
    column < 0 ||
    rows < 1 ||
    columns < 1 ||
    row + rows > table.rows.length ||
    column + columns > table.headers.length ||
    rows * columns > CELL_STYLE_LIMIT
  )
    throw Error("Выберите допустимый диапазон до 10 000 ячеек.");
  if (style !== null) validateCellStyle(style);
  const cells = new Map(
    (settings.cell_styles ?? []).map((cell) => [styleKey(cell.row, cell.column), cell])
  );
  for (let r = row; r < row + rows; r++)
    for (let c = column; c < column + columns; c++) {
      const key = styleKey(r, c);
      if (style === null) cells.delete(key);
      else cells.set(key, { row: r, column: c, style: { ...cells.get(key)?.style, ...style } });
    }
  const cell_styles = [...cells.values()].sort((a, b) => a.row - b.row || a.column - b.column);
  validateStyleCells(cell_styles, table.headers.length, table.rows.length);
  return { ...settings, cell_styles };
}
export function remapStyleCells(
  settings: DataSettings,
  axis: "row" | "column",
  index: number,
  insert: boolean
): DataSettings {
  if (!settings.cell_styles) return settings;
  return {
    ...settings,
    cell_styles: settings.cell_styles.flatMap((cell) => {
      const n = cell[axis];
      if (!insert && n === index) return [];
      return [{ ...cell, [axis]: insert ? (n >= index ? n + 1 : n) : n > index ? n - 1 : n }];
    })
  };
}
export function formattedCell(raw: string, style: CellStyle | undefined, numeric: boolean): string {
  if (!numeric || !style?.numberFormat || style.numberFormat === "general") return raw;
  const s = raw.trim();
  if (!/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/u.test(s)) return raw;
  const n = Number(s.replace(",", "."));
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) return raw;
  const format = style.numberFormat;
  return new Intl.NumberFormat(
    "ru-RU",
    format === "percent"
      ? { style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2 }
      : format === "rub"
        ? { style: "currency", currency: "RUB", minimumFractionDigits: 2, maximumFractionDigits: 2 }
        : {
            minimumFractionDigits: format === "integer" ? 0 : 2,
            maximumFractionDigits: format === "integer" ? 0 : 2
          }
  ).format(n);
}
