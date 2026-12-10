import { expect, it } from "vitest";
import { defaultAdvancedChart, validateAdvancedChart } from "@cosmora/contracts/data-chart";
import { buildAdvancedChart, chartGeometry } from "./studio-data-advanced-chart";
import { createTableState, applyTableStructure } from "./studio-data-structure";
const fixture = () => {
  const state = createTableState(4, 3, "blank");
  state.table.rows = [
    ["A", "2", "3"],
    ["B", "4", ""],
    ["A", "6", "9"],
    ["C", "bad", "bad"]
  ];
  state.settings.types = ["text", "number", "number"];
  state.settings.advanced_chart = {
    ...defaultAdvancedChart(3),
    series: [
      { column: 1, color: "#2563eb", label: "One" },
      { column: 2, color: "#059669", label: "Two" }
    ]
  };
  return state;
};
it("renders multiple series without replacing missing numbers with zero", () => {
  const { table, settings } = fixture();
  const result = buildAdvancedChart(table, settings, [0, 1, 2, 3])!;
  expect(result.points[1]?.values).toEqual([4, null]);
  expect(result.invalid).toBe(1);
  expect(chartGeometry(settings.advanced_chart!, result).marks).toHaveLength(5);
});
it("aggregates pie categories and builds histogram from all rows", () => {
  const { table, settings } = fixture();
  const chart = settings.advanced_chart!;
  settings.advanced_chart = { ...chart, kind: "pie", series: chart.series.slice(0, 1) };
  expect(buildAdvancedChart(table, settings, [0, 1, 2, 3])?.points.map((p) => p.values[0])).toEqual(
    [8, 4]
  );
  settings.advanced_chart = { ...settings.advanced_chart, kind: "histogram", bins: 3 };
  expect(
    buildAdvancedChart(table, settings, [0, 1, 2, 3])?.points.reduce(
      (n, p) => n + (p.values[0] ?? 0),
      0
    )
  ).toBe(3);
});
it("validates colors and remaps chart series on column insertion", () => {
  const state = fixture();
  expect(() =>
    validateAdvancedChart(
      { ...state.settings.advanced_chart, series: [{ column: 1, color: "url(x)", label: "" }] },
      3
    )
  ).toThrow();
  const next = applyTableStructure(state, { kind: "insert_column", index: 0 });
  expect(next.settings.advanced_chart?.series.map((s) => s.column)).toEqual([2, 3]);
});
