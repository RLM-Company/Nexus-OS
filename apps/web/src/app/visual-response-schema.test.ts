import { describe, expect, it } from "vitest";
import { parseVisualView, visualCalculation } from "./visual-response-schema";

const parse = (value: unknown) => parseVisualView(JSON.stringify(value));
const chart = {
  type: "chart",
  title: "Тренд",
  kind: "line",
  labels: ["А", "Б"],
  series: [{ label: "Значение", values: [-1, 2] }]
};
const calculator = {
  type: "calculator",
  title: "Расчёт",
  inputs: [
    { label: "Числитель", min: 0, max: 100, step: 1, value: 10 },
    { label: "Знаменатель", min: 0, max: 100, step: 1, value: 2 }
  ],
  operation: "ratio",
  factor: 1,
  resultLabel: "Результат"
};

describe("declarative visual replies", () => {
  it("accepts finite data, including negative values", () => {
    expect(parse(chart)).toEqual(chart);
    expect(parse({ ...chart, series: [{ label: "X", values: [1] }] })).toBeNull();
    expect(parse({ ...chart, series: [{ label: "X", values: [1, Infinity] }] })).toBeNull();
  });

  it("rejects unknown instructions, raw execution, and oversized payloads", () => {
    expect(parse({ ...chart, onClick: "fetch('/api/admin')" })).toBeNull();
    expect(parse({ type: "html", title: "X", html: "<script>alert(1)</script>" })).toBeNull();
    expect(parseVisualView('{"type":"chart"')).toBeNull();
    expect(parseVisualView("x".repeat(32_001))).toBeNull();
    expect(parse({ ...chart, labels: Array(41).fill("a") })).toBeNull();
  });

  it("validates table dimensions and keeps untrusted strings as data", () => {
    expect(parse({ type: "table", title: "T", columns: ["A", "B"], rows: [["A"]] })).toBeNull();
    const table = {
      type: "table",
      title: "<script>alert(1)</script>",
      columns: ["A"],
      rows: [["<img src=x onerror=alert(1)>"]]
    };
    expect(parse(table)).toEqual(table);
  });

  it("checks graph references, pie data and local forms", () => {
    const graph = {
      type: "graph",
      title: "Graph",
      nodes: [
        { id: "a", label: "A" },
        { id: "b", label: "B" }
      ],
      edges: [{ from: "a", to: "b" }]
    };
    expect(parse(graph)).toEqual(graph);
    expect(parse({ ...graph, edges: [{ from: "a", to: "missing" }] })).toBeNull();
    expect(parse({ ...chart, kind: "pie" })).toBeNull();
    expect(
      parse({ ...chart, kind: "pie", series: [{ label: "V", values: [1, 2] }] })
    ).not.toBeNull();
    expect(
      parse({ type: "form", title: "Form", fields: [{ label: "Pick", options: ["A", "B"] }] })
    ).not.toBeNull();
    expect(
      parse({ type: "form", title: "Form", fields: [{ label: "Pick", options: ["A", "A"] }] })
    ).toBeNull();
  });

  it("computes only declared operations, handles zero and rejects invalid input", () => {
    const view = parse(calculator);
    if (!view || view.type !== "calculator") throw Error("Invalid test fixture");
    expect(visualCalculation(view, [10, 2])).toBe(5);
    expect(visualCalculation(view, [10, 0])).toBeNull();
    expect(visualCalculation(view, [101, 2])).toBeNull();
    expect(visualCalculation(view, [NaN, 2])).toBeNull();
    expect(visualCalculation({ ...view, operation: "percentage", factor: 2 }, [10, 20])).toBe(100);
    expect(parse({ ...calculator, operation: "eval" })).toBeNull();
    expect(
      parse({ ...calculator, inputs: [{ label: "X", min: 0, max: 1, step: 0, value: 0 }] })
    ).toBeNull();
  });
});

it("bounds map coordinates and composed interactive dashboards", () => {
  const map = { type: "map", title: "Map", points: [{ label: "A", latitude: 50, longitude: 10 }] };
  expect(parse(map)).toEqual(map);
  expect(parse({ ...map, points: [{ label: "A", latitude: 91, longitude: 10 }] })).toBeNull();
  const dashboard = {
    type: "dashboard",
    title: "Dashboard",
    blocks: [map, { type: "simulation", title: "Wave", preset: "wave" }]
  };
  expect(parse(dashboard)).toEqual(dashboard);
  expect(parse({ ...dashboard, blocks: [dashboard] })).toBeNull();
});
