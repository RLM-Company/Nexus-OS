export type PivotAggregate = "rows" | "count" | "sum" | "average" | "min" | "max";
export type PivotMeasure = { column: number; aggregate: PivotAggregate };
export type PivotConfig = {
  rows: number[];
  column: number | null;
  measures: PivotMeasure[];
  totals: boolean;
};
export const PIVOT_AGGREGATES = ["rows", "count", "sum", "average", "min", "max"] as const;
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function validatePivot(
  value: unknown,
  width: number
): asserts value is PivotConfig | undefined {
  if (value === undefined) return;
  const col = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < width;
  if (
    !record(value) ||
    !Array.isArray(value.rows) ||
    value.rows.length < 1 ||
    value.rows.length > 2 ||
    !value.rows.every(col) ||
    new Set(value.rows).size !== value.rows.length ||
    (value.column !== null && (!col(value.column) || value.rows.includes(value.column))) ||
    typeof value.totals !== "boolean" ||
    !Array.isArray(value.measures) ||
    value.measures.length < 1 ||
    value.measures.length > 3
  )
    throw Error("Некорректная конфигурация сводной таблицы.");
  const seen = new Set<string>();
  for (const m of value.measures) {
    if (!record(m) || !col(m.column) || !PIVOT_AGGREGATES.some((a) => a === m.aggregate))
      throw Error("Некорректный агрегат.");
    const key = String(m.column) + ":" + String(m.aggregate);
    if (seen.has(key)) throw Error("Повтор агрегата.");
    seen.add(key);
  }
}
export function defaultPivot(width: number): PivotConfig {
  return {
    rows: [0],
    column: null,
    measures: [{ column: Math.min(1, width - 1), aggregate: "rows" }],
    totals: true
  };
}
export function remapPivot(
  pivot: PivotConfig | undefined,
  index: number,
  insert: boolean
): PivotConfig | undefined {
  if (!pivot) return undefined;
  const map = (n: number) =>
    insert ? (n >= index ? n + 1 : n) : n === index ? null : n > index ? n - 1 : n;
  const rows = pivot.rows.map(map),
    column = pivot.column === null ? null : map(pivot.column),
    measures = pivot.measures.map((m) => ({ ...m, column: map(m.column) }));
  if (
    rows.some((n) => n === null) ||
    (pivot.column !== null && column === null) ||
    measures.some((m) => m.column === null)
  )
    return undefined;
  return { ...pivot, rows: rows as number[], column, measures: measures as PivotMeasure[] };
}
