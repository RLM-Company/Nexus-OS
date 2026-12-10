export type AdvancedChartKind = "bar" | "line" | "scatter" | "area" | "pie" | "histogram";
export type ChartSeries = { column: number; color: string; label: string };
export type AdvancedChart = {
  kind: AdvancedChartKind;
  x: number;
  series: ChartSeries[];
  title: string;
  xLabel: string;
  yLabel: string;
  legend: boolean;
  grid: boolean;
  labels: boolean;
  bins: number;
};
export const CHART_COLORS = ["#2563eb", "#059669", "#d97706", "#9333ea"] as const;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export function validateAdvancedChart(
  value: unknown,
  width: number
): asserts value is AdvancedChart | undefined {
  if (value === undefined) return;
  const col = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < width;
  if (
    !object(value) ||
    !["bar", "line", "scatter", "area", "pie", "histogram"].some((kind) => kind === value.kind) ||
    !col(value.x) ||
    !Array.isArray(value.series) ||
    !value.series.length ||
    value.series.length > 4 ||
    typeof value.title !== "string" ||
    value.title.length > 120 ||
    typeof value.xLabel !== "string" ||
    value.xLabel.length > 80 ||
    typeof value.yLabel !== "string" ||
    value.yLabel.length > 80 ||
    typeof value.legend !== "boolean" ||
    typeof value.grid !== "boolean" ||
    typeof value.labels !== "boolean" ||
    typeof value.bins !== "number" ||
    !Number.isInteger(value.bins) ||
    value.bins < 3 ||
    value.bins > 40
  )
    throw Error("Некорректная конфигурация диаграммы.");
  const seen = new Set<number>();
  for (const series of value.series) {
    if (
      !object(series) ||
      !col(series.column) ||
      typeof series.column !== "number" ||
      seen.has(series.column) ||
      typeof series.color !== "string" ||
      !/^#[0-9a-fA-F]{6}$/u.test(series.color) ||
      typeof series.label !== "string" ||
      series.label.length > 80
    )
      throw Error("Некорректный ряд диаграммы.");
    seen.add(series.column);
  }
  if ((value.kind === "pie" || value.kind === "histogram") && value.series.length !== 1)
    throw Error("Для этого вида нужен один ряд.");
}
export function defaultAdvancedChart(width: number): AdvancedChart {
  return {
    kind: "bar",
    x: 0,
    series: [{ column: Math.min(1, width - 1), color: CHART_COLORS[0], label: "" }],
    title: "Диаграмма",
    xLabel: "",
    yLabel: "",
    legend: true,
    grid: true,
    labels: false,
    bins: 10
  };
}
export function remapAdvancedChart(
  chart: AdvancedChart | undefined,
  index: number,
  insert: boolean,
  width: number
): AdvancedChart | undefined {
  if (!chart) return undefined;
  const move = (n: number) =>
    insert ? (n >= index ? n + 1 : n) : n === index ? null : n > index ? n - 1 : n;
  const x = move(chart.x);
  const series = chart.series.flatMap((s) => {
    const column = move(s.column);
    return column === null ? [] : [{ ...s, column }];
  });
  if (!series.length) return defaultAdvancedChart(width);
  return { ...chart, x: x ?? Math.min(index, width - 1), series };
}
