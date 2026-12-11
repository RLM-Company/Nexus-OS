import type { CsvTable, DataSettings } from "@cosmora/contracts/data-workspace";
import { validateAdvancedChart, type AdvancedChart } from "@cosmora/contracts/data-chart";
import { dataNumber } from "./studio-data-core";
export type ChartDatum = { label: string; x: number; values: (number | null)[]; row: number };
export type AdvancedChartResult = {
  points: ChartDatum[];
  total: number;
  missing: number;
  invalid: number;
  shown: number;
  sampled: boolean;
  error?: string;
};
const empty = (total: number, error: string): AdvancedChartResult => ({
  points: [],
  total,
  missing: 0,
  invalid: 0,
  shown: 0,
  sampled: false,
  error
});
const safeSum = (a: number, b: number) => {
  const n = a + b;
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER)
    throw Error("Сумма превышает допустимую точность.");
  return n;
};
const short = (label: string) => label.slice(0, 100);
export function buildAdvancedChart(
  table: CsvTable,
  settings: DataSettings,
  indexes: readonly number[]
): AdvancedChartResult | null {
  const chart = settings.advanced_chart;
  if (!chart) return null;
  validateAdvancedChart(chart, table.headers.length);
  const total = indexes.length;
  if (
    chart.series.some(
      (series) =>
        settings.types[series.column] !== "number" || !settings.columns.includes(series.column)
    ) ||
    (!["histogram"].includes(chart.kind) && !settings.columns.includes(chart.x))
  )
    return empty(total, "Выберите видимые числовые ряды и видимый столбец X.");
  if (chart.kind === "scatter" && settings.types[chart.x] !== "number")
    return empty(total, "Для точечной диаграммы X должен быть числовым.");
  let missing = 0,
    invalid = 0;
  if (chart.kind === "histogram") {
    const values: number[] = [];
    for (const row of indexes) {
      const raw = table.rows[row]![chart.series[0]!.column]!;
      if (!raw.trim()) {
        missing++;
        continue;
      }
      const n = dataNumber(raw);
      if (n === null) {
        invalid++;
        continue;
      }
      values.push(n);
    }
    if (!values.length) return { points: [], total, missing, invalid, shown: 0, sampled: false };
    let min = Infinity,
      max = -Infinity;
    for (const value of values) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    const count = min === max ? 1 : chart.bins,
      width = count === 1 ? 1 : (max - min) / count;
    const counts = Array<number>(count).fill(0);
    for (const value of values) {
      const bin = Math.min(count - 1, Math.max(0, Math.floor((value - min) / width)));
      counts[bin]!++;
    }
    const points = counts.map((n, i) => ({
      label:
        count === 1
          ? String(min)
          : String(Number((min + i * width).toPrecision(5))) +
            "–" +
            String(Number((min + (i + 1) * width).toPrecision(5))),
      x: i,
      values: [n],
      row: -1
    }));
    return { points, total, missing, invalid, shown: values.length, sampled: false };
  }
  if (chart.kind === "pie") {
    const groups = new Map<string, number>();
    for (const row of indexes) {
      const label = table.rows[row]![chart.x]!,
        raw = table.rows[row]![chart.series[0]!.column]!;
      if (!label.trim() || !raw.trim()) {
        missing++;
        continue;
      }
      const n = dataNumber(raw);
      if (n === null) {
        invalid++;
        continue;
      }
      if (n < 0) return empty(total, "Круговая диаграмма не поддерживает отрицательные значения.");
      if (!groups.has(label) && groups.size >= 300)
        return empty(total, "Более 300 категорий. Уточните фильтр.");
      groups.set(label, safeSum(groups.get(label) ?? 0, n));
    }
    const sorted = [...groups].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    const leading = sorted.slice(0, 11),
      tail = sorted.slice(11);
    if (tail.length)
      leading.push(["Прочие категории", tail.reduce((sum, [, n]) => safeSum(sum, n), 0)]);
    const points = leading.map(([label, n], i) => ({
      label: short(label),
      x: i,
      values: [n],
      row: -1
    }));
    return { points, total, missing, invalid, shown: total - missing - invalid, sampled: false };
  }
  const eligible: ChartDatum[] = [];
  const numericX = settings.types[chart.x] === "number";
  for (const row of indexes) {
    const cells = table.rows[row]!,
      raw = cells[chart.x]!;
    if (!raw.trim()) {
      missing++;
      continue;
    }
    const x = numericX ? dataNumber(raw) : eligible.length;
    if (x === null) {
      invalid++;
      continue;
    }
    const values = chart.series.map((s) => dataNumber(cells[s.column]!));
    if (values.every((v) => v === null)) {
      if (chart.series.some((s) => cells[s.column]!.trim())) invalid++;
      else missing++;
      continue;
    }
    eligible.push({ label: short(raw), x, values, row });
  }
  if (numericX && (chart.kind === "line" || chart.kind === "area" || chart.kind === "scatter"))
    eligible.sort((a, b) => a.x - b.x || a.row - b.row);
  const limit = chart.kind === "bar" ? 80 : 300;
  const points =
    eligible.length <= limit
      ? eligible
      : Array.from(
          { length: limit },
          (_, i) => eligible[Math.round((i * (eligible.length - 1)) / (limit - 1))]!
        );
  return {
    points,
    total,
    missing,
    invalid,
    shown: points.length,
    sampled: eligible.length > points.length
  };
}
export const PIE_COLORS = [
  "#2563eb",
  "#059669",
  "#d97706",
  "#9333ea",
  "#dc2626",
  "#0891b2",
  "#64748b",
  "#be185d",
  "#65a30d",
  "#7c3aed",
  "#ea580c",
  "#475569"
];
export type ChartMark =
  | {
      kind: "bar";
      x: number;
      y: number;
      width: number;
      height: number;
      color: string;
      label: string;
    }
  | { kind: "point"; x: number; y: number; color: string; label: string }
  | { kind: "path"; d: string; color: string; fill: boolean }
  | { kind: "pie"; d: string; color: string; label: string };
export function chartGeometry(chart: AdvancedChart, result: AdvancedChartResult) {
  const marks: ChartMark[] = [],
    ticks: { x: number; y: number; label: string }[] = [],
    categories: { x: number; label: string }[] = [];
  const points = result.points,
    left = 78,
    right = 800,
    top = 55,
    bottom = 350;
  const label = (p: ChartDatum, i: number) => p.label + ": " + String(p.values[i] ?? "—");
  if (chart.kind === "pie") {
    const sum = points.reduce((n, p) => safeSum(n, p.values[0] ?? 0), 0);
    let angle = -Math.PI / 2;
    if (sum > 0)
      for (const [i, p] of points.entries()) {
        const fraction = (p.values[0] ?? 0) / sum,
          end = angle + fraction * 2 * Math.PI;
        const at = (a: number) => [439 + 135 * Math.cos(a), 200 + 135 * Math.sin(a)];
        const a = at(angle),
          b = at(end),
          middle = at(angle + Math.PI);
        const d =
          fraction >= 0.999999999
            ? "M439 65 A135 135 0 1 1 439 335 A135 135 0 1 1 439 65 Z"
            : fraction > 0
              ? "M439 200 L" +
                a.join(" ") +
                " A135 135 0 " +
                (fraction > 0.5 ? 1 : 0) +
                " 1 " +
                b.join(" ") +
                " Z"
              : "M" + middle.join(" ");
        marks.push({
          kind: "pie",
          d,
          color: PIE_COLORS[i % PIE_COLORS.length]!,
          label: label(p, 0) + " (" + (fraction * 100).toFixed(1) + "%)"
        });
        angle = end;
      }
    return { marks, ticks, categories };
  }
  let min = 0,
    max = 0,
    minX = Infinity,
    maxX = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    for (const n of p.values)
      if (n !== null) {
        min = Math.min(min, n);
        max = Math.max(max, n);
      }
  }
  if (min === max) max = min + 1;
  const y = (n: number) => bottom - ((n - min) / (max - min)) * (bottom - top);
  const category =
    chart.kind === "bar" ||
    chart.kind === "histogram" ||
    chart.kind === "line" ||
    chart.kind === "area";
  const x = (p: ChartDatum, i: number) =>
    category
      ? left + ((i + 0.5) * (right - left)) / Math.max(1, points.length)
      : minX === maxX
        ? (left + right) / 2
        : left + ((p.x - minX) / (maxX - minX)) * (right - left);
  for (let i = 0; i <= 5; i++) {
    const n = min + ((max - min) * i) / 5;
    ticks.push({ x: left - 8, y: y(n), label: Number(n.toPrecision(5)).toString() });
  }
  const tickStep = Math.max(1, Math.ceil(points.length / 8));
  for (const [i, p] of points.entries())
    if (i % tickStep === 0 || i === points.length - 1)
      categories.push({ x: x(p, i), label: p.label.slice(0, 16) });
  for (const [series, config] of chart.series.entries()) {
    if (chart.kind === "bar" || chart.kind === "histogram") {
      const slot = (right - left) / Math.max(1, points.length),
        width = (slot * 0.8) / chart.series.length;
      for (const [i, p] of points.entries()) {
        const n = p.values[series];
        if (n === null || n === undefined) continue;
        marks.push({
          kind: "bar",
          x: x(p, i) - slot * 0.4 + series * width,
          y: Math.min(y(n), y(0)),
          width: Math.max(0.5, width - 0.5),
          height: Math.max(0.7, Math.abs(y(n) - y(0))),
          color: config.color,
          label: label(p, series)
        });
      }
    } else {
      let segment: { x: number; y: number }[] = [];
      const flush = () => {
        if (segment.length > 1 && chart.kind !== "scatter") {
          const line = segment.map((p, i) => (i ? "L" : "M") + p.x + " " + p.y).join(" ");
          const d =
            chart.kind === "area"
              ? line +
                " L" +
                segment.at(-1)!.x +
                " " +
                y(0) +
                " L" +
                segment[0]!.x +
                " " +
                y(0) +
                " Z"
              : line;
          marks.push({ kind: "path", d, color: config.color, fill: chart.kind === "area" });
        }
        segment = [];
      };
      for (const [i, p] of points.entries()) {
        const n = p.values[series];
        if (n === null || n === undefined) {
          flush();
          continue;
        }
        const xx = x(p, i),
          yy = y(n);
        segment.push({ x: xx, y: yy });
        marks.push({ kind: "point", x: xx, y: yy, color: config.color, label: label(p, series) });
      }
      flush();
    }
  }
  return { marks, ticks, categories };
}
