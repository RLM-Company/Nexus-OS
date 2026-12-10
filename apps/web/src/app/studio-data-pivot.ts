import type { CsvTable, DataSettings } from "@cosmora/contracts/data-workspace";
import { validatePivot, type PivotMeasure } from "@cosmora/contracts/data-pivot";
import { dataNumber } from "./studio-data-core";
import { csvField } from "./spreadsheet-csv";

type Acc = {
  rows: number;
  valid: number;
  missing: number;
  invalid: number;
  sum: number;
  min: number | null;
  max: number | null;
};
export type PivotRow = { labels: string[]; values: (number | null)[]; totals: (number | null)[] };
export type PivotResult = {
  columns: string[];
  rows: PivotRow[];
  columnTotals: (number | null)[];
  grandTotals: (number | null)[];
  coverage: { valid: number; missing: number; invalid: number }[];
  sourceRows: number;
  error?: string;
};
const blank = (): Acc => ({
  rows: 0,
  valid: 0,
  missing: 0,
  invalid: 0,
  sum: 0,
  min: null,
  max: null
});
function add(acc: Acc, raw: string, measure: PivotMeasure) {
  acc.rows++;
  if (measure.aggregate === "rows") {
    acc.valid++;
    return;
  }
  if (!raw.trim()) {
    acc.missing++;
    return;
  }
  const n = dataNumber(raw);
  if (n === null) {
    acc.invalid++;
    return;
  }
  acc.valid++;
  if (measure.aggregate === "sum" || measure.aggregate === "average") {
    acc.sum += n;
    if (!Number.isFinite(acc.sum) || Math.abs(acc.sum) > Number.MAX_SAFE_INTEGER)
      throw Error("Сумма превышает допустимую точность.");
  }
  acc.min = acc.min === null ? n : Math.min(acc.min, n);
  acc.max = acc.max === null ? n : Math.max(acc.max, n);
}
function value(acc: Acc | undefined, measure: PivotMeasure): number | null {
  if (measure.aggregate === "rows") return acc?.rows ?? 0;
  if (measure.aggregate === "count") return acc?.valid ?? 0;
  if (!acc?.valid) return null;
  switch (measure.aggregate) {
    case "sum":
      return acc.sum;
    case "average":
      return acc.sum / acc.valid;
    case "min":
      return acc.min;
    case "max":
      return acc.max;
  }
}
const failed = (sourceRows: number, error: string): PivotResult => ({
  columns: [],
  rows: [],
  columnTotals: [],
  grandTotals: [],
  coverage: [],
  sourceRows,
  error
});
/** Complete filtered rows, original category values, no sampling or approximate averages. */
export function buildPivot(
  table: CsvTable,
  settings: DataSettings,
  indexes: readonly number[]
): PivotResult | null {
  const pivot = settings.pivot;
  if (!pivot) return null;
  try {
    validatePivot(pivot, table.headers.length);
    if (
      [
        ...pivot.rows,
        ...(pivot.column === null ? [] : [pivot.column]),
        ...pivot.measures.map((m) => m.column)
      ].some((c) => !settings.columns.includes(c))
    )
      throw Error("Все поля сводной должны быть видимыми.");
    if (pivot.measures.some((m) => m.aggregate !== "rows" && settings.types[m.column] !== "number"))
      throw Error("Выберите числовой столбец для агрегата.");
    const newAcc = () => pivot.measures.map(blank);
    const groups = new Map<string, { labels: string[]; cells: Map<string, Acc[]>; total: Acc[] }>();
    const columnGroups = new Map<string, Acc[]>();
    const grand = newAcc();
    const update = (acc: Acc[], row: string[]) =>
      pivot.measures.forEach((m, i) => add(acc[i]!, row[m.column]!, m));
    if (pivot.column === null) columnGroups.set("", newAcc());
    for (const index of indexes) {
      const row = table.rows[index];
      if (!row) throw Error("Некорректная исходная строка.");
      const labels = pivot.rows.map((c) => row[c]!),
        column = pivot.column === null ? "" : row[pivot.column]!;
      if ([...labels, column].some((label) => label.length > 200))
        throw Error("Категория длиннее 200 символов. Уточните поля или фильтр.");
      const key = JSON.stringify(labels);
      let group = groups.get(key);
      if (!group) {
        if (groups.size >= 100) throw Error("Более 100 групп строк. Уточните фильтр.");
        group = { labels, cells: new Map(), total: newAcc() };
        groups.set(key, group);
      }
      let columnTotal = columnGroups.get(column);
      if (!columnTotal) {
        if (columnGroups.size >= 20) throw Error("Более 20 групп столбцов. Уточните фильтр.");
        columnTotal = newAcc();
        columnGroups.set(column, columnTotal);
      }
      let cell = group.cells.get(column);
      if (!cell) {
        cell = newAcc();
        group.cells.set(column, cell);
      }
      update(cell, row);
      update(group.total, row);
      update(columnTotal, row);
      update(grand, row);
    }
    const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const columns = [...columnGroups.keys()].sort(compare);
    const finish = (acc: Acc[] | undefined) => pivot.measures.map((m, i) => value(acc?.[i], m));
    return {
      columns,
      rows: [...groups.values()]
        .sort((a, b) => compare(JSON.stringify(a.labels), JSON.stringify(b.labels)))
        .map((group) => ({
          labels: group.labels,
          values: columns.flatMap((column) => finish(group.cells.get(column))),
          totals: finish(group.total)
        })),
      columnTotals: columns.flatMap((column) => finish(columnGroups.get(column))),
      grandTotals: finish(grand),
      coverage: grand.map(({ valid, missing, invalid }) => ({ valid, missing, invalid })),
      sourceRows: indexes.length
    };
  } catch (error) {
    return failed(
      indexes.length,
      error instanceof Error ? error.message : "Ошибка сводной таблицы."
    );
  }
}
export const PIVOT_NAMES = {
  rows: "Строки",
  count: "Количество чисел",
  sum: "Сумма",
  average: "Среднее",
  min: "Минимум",
  max: "Максимум"
} as const;
export function pivotMeasureName(measure: PivotMeasure, headers: string[]) {
  return (
    PIVOT_NAMES[measure.aggregate] +
    (measure.aggregate === "rows" ? "" : " — " + headers[measure.column])
  );
}
export function pivotCsv(result: PivotResult, settings: DataSettings, headers: string[]): string {
  const pivot = settings.pivot;
  if (!pivot || result.error) throw Error("Сводная таблица недоступна.");
  const names = pivot.measures.map((m) => pivotMeasureName(m, headers));
  const columns = result.columns.flatMap((column) =>
    names.map((name) => (pivot.column === null ? name : (column || "(пусто)") + " / " + name))
  );
  const head = [
    ...pivot.rows.map((c) => headers[c]!),
    ...columns,
    ...(pivot.totals && pivot.column !== null ? names.map((n) => "Итого / " + n) : [])
  ];
  const rows = [head.map(csvField).join(",")];
  const number = (n: number | null) => (n === null ? "" : String(n));
  for (const row of result.rows)
    rows.push(
      [
        ...row.labels.map(csvField),
        ...row.values.map(number),
        ...(pivot.totals && pivot.column !== null ? row.totals.map(number) : [])
      ].join(",")
    );
  if (pivot.totals)
    rows.push(
      [
        ...pivot.rows.map((_, i) => (i === 0 ? csvField("Итого") : "")),
        ...result.columnTotals.map(number),
        ...(pivot.column !== null ? result.grandTotals.map(number) : [])
      ].join(",")
    );
  return rows.join("\r\n") + "\r\n";
}
