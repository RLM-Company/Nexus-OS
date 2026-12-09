/** Independent Kosmora visual-response format. No executable expressions or markup. */
export type VisualCell = string | number;
export type VisualLeaf =
  | { type: "metrics"; title: string; items: { label: string; value: string; detail?: string }[] }
  | { type: "table"; title: string; columns: string[]; rows: VisualCell[][] }
  | {
      type: "chart";
      title: string;
      kind: "bar" | "line" | "scatter" | "pie";
      labels: string[];
      series: { label: string; values: number[] }[];
      unit?: string;
    }
  | { type: "flow" | "timeline"; title: string; items: { label: string; detail?: string }[] }
  | { type: "checklist"; title: string; items: string[] }
  | {
      type: "graph";
      title: string;
      nodes: { id: string; label: string }[];
      edges: { from: string; to: string }[];
    }
  | {
      type: "form";
      title: string;
      fields: { label: string; options: string[] }[];
    }
  | {
      type: "map";
      title: string;
      points: { label: string; latitude: number; longitude: number }[];
      connect?: boolean;
    }
  | {
      type: "simulation";
      title: string;
      preset: "wave" | "pendulum" | "spring";
    }
  | {
      type: "calculator";
      title: string;
      inputs: { label: string; min: number; max: number; step: number; value: number }[];
      operation: "sum" | "product" | "ratio" | "percentage";
      factor: number;
      resultLabel: string;
      unit?: string;
    };

export type VisualView =
  | VisualLeaf
  | {
      type: "dashboard";
      title: string;
      blocks: VisualLeaf[];
    };

type Dict = Record<string, unknown>;
const object = (value: unknown): value is Dict =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));
const keys = (value: Dict, allowed: string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));
const str = (value: unknown, limit = 180): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= limit;
const num = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e12;
function list<T>(
  value: unknown,
  min: number,
  max: number,
  check: (item: unknown) => item is T
): value is T[] {
  return Array.isArray(value) && value.length >= min && value.length <= max && value.every(check);
}
const detail = (value: unknown): value is { label: string; detail?: string } =>
  object(value) &&
  keys(value, ["label", "detail"]) &&
  str(value.label) &&
  (value.detail === undefined || str(value.detail, 500));

/** Validate before any rendering; all strings remain plain React text. */
export function parseVisualView(raw: string, allowDashboard = true): VisualView | null {
  if (raw.length > 32_000) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!object(v) || !str(v.title)) return null;
  const title = v.title;
  switch (v.type) {
    case "metrics":
      if (
        keys(v, ["type", "title", "items"]) &&
        list(
          v.items,
          1,
          8,
          (item): item is { label: string; value: string; detail?: string } =>
            object(item) &&
            keys(item, ["label", "value", "detail"]) &&
            str(item.label) &&
            str(item.value, 80) &&
            (item.detail === undefined || str(item.detail, 300))
        )
      )
        return { type: v.type, title, items: v.items };
      break;
    case "table":
      if (
        keys(v, ["type", "title", "columns", "rows"]) &&
        list(v.columns, 1, 12, (item): item is string => str(item, 100)) &&
        list(v.rows, 1, 100, (item): item is VisualCell[] =>
          list(
            item,
            1,
            12,
            (cell): cell is VisualCell =>
              num(cell) || (typeof cell === "string" && cell.length <= 500)
          )
        )
      ) {
        const width = v.columns.length;
        if (v.rows.every((row) => row.length === width))
          return { type: v.type, title, columns: v.columns, rows: v.rows };
      }
      break;
    case "chart":
      if (
        keys(v, ["type", "title", "kind", "labels", "series", "unit"]) &&
        (v.kind === "bar" || v.kind === "line" || v.kind === "scatter" || v.kind === "pie") &&
        list(v.labels, 1, 40, (item): item is string => str(item, 80)) &&
        list(
          v.series,
          1,
          6,
          (item): item is { label: string; values: number[] } =>
            object(item) &&
            keys(item, ["label", "values"]) &&
            str(item.label, 80) &&
            list(item.values, 1, 40, num)
        ) &&
        (v.unit === undefined || str(v.unit, 30))
      ) {
        const width = v.labels.length;
        if (
          v.kind === "pie" &&
          (v.series.length !== 1 ||
            width > 6 ||
            v.series[0]!.values.some((value) => value < 0) ||
            v.series[0]!.values.every((value) => value === 0))
        )
          return null;
        if (v.series.every((series) => series.values.length === width))
          return {
            type: v.type,
            title,
            kind: v.kind,
            labels: v.labels,
            series: v.series,
            ...(v.unit === undefined ? {} : { unit: v.unit })
          };
      }
      break;
    case "flow":
    case "timeline":
      if (keys(v, ["type", "title", "items"]) && list(v.items, 1, 16, detail))
        return { type: v.type, title, items: v.items };
      break;
    case "checklist":
      if (
        keys(v, ["type", "title", "items"]) &&
        list(v.items, 1, 30, (item): item is string => str(item, 500))
      )
        return { type: v.type, title, items: v.items };
      break;
    case "graph":
      if (
        keys(v, ["type", "title", "nodes", "edges"]) &&
        list(
          v.nodes,
          1,
          12,
          (item): item is { id: string; label: string } =>
            object(item) &&
            keys(item, ["id", "label"]) &&
            str(item.id, 40) &&
            /^[a-zA-Z0-9_-]+$/.test(item.id) &&
            str(item.label, 80)
        ) &&
        list(
          v.edges,
          0,
          24,
          (item): item is { from: string; to: string } =>
            object(item) && keys(item, ["from", "to"]) && str(item.from, 40) && str(item.to, 40)
        )
      ) {
        const ids = new Set(v.nodes.map((node) => node.id));
        if (
          ids.size === v.nodes.length &&
          v.edges.every((edge) => edge.from !== edge.to && ids.has(edge.from) && ids.has(edge.to))
        )
          return { type: v.type, title, nodes: v.nodes, edges: v.edges };
      }
      break;
    case "form":
      if (
        keys(v, ["type", "title", "fields"]) &&
        list(
          v.fields,
          1,
          8,
          (field): field is { label: string; options: string[] } =>
            object(field) &&
            keys(field, ["label", "options"]) &&
            str(field.label) &&
            list(field.options, 2, 10, (option): option is string => str(option, 180)) &&
            new Set(field.options).size === field.options.length
        )
      )
        return { type: v.type, title, fields: v.fields };
      break;
    case "map":
      if (
        keys(v, ["type", "title", "points", "connect"]) &&
        list(
          v.points,
          1,
          25,
          (item): item is { label: string; latitude: number; longitude: number } =>
            object(item) &&
            keys(item, ["label", "latitude", "longitude"]) &&
            str(item.label, 120) &&
            num(item.latitude) &&
            Math.abs(item.latitude) <= 90 &&
            num(item.longitude) &&
            Math.abs(item.longitude) <= 180
        ) &&
        (v.connect === undefined || typeof v.connect === "boolean")
      )
        return {
          type: v.type,
          title,
          points: v.points,
          ...(v.connect === undefined ? {} : { connect: v.connect })
        };
      break;
    case "simulation":
      if (
        keys(v, ["type", "title", "preset"]) &&
        (v.preset === "wave" || v.preset === "pendulum" || v.preset === "spring")
      )
        return { type: v.type, title, preset: v.preset };
      break;
    case "dashboard":
      if (
        allowDashboard &&
        keys(v, ["type", "title", "blocks"]) &&
        Array.isArray(v.blocks) &&
        v.blocks.length >= 1 &&
        v.blocks.length <= 6
      ) {
        const blocks = v.blocks.map((block: unknown) =>
          parseVisualView(JSON.stringify(block), false)
        );
        if (
          blocks.every((block): block is VisualLeaf => block !== null && block.type !== "dashboard")
        )
          return { type: v.type, title, blocks };
      }
      break;
    case "calculator":
      if (
        keys(v, ["type", "title", "inputs", "operation", "factor", "resultLabel", "unit"]) &&
        list(
          v.inputs,
          1,
          5,
          (
            item
          ): item is { label: string; min: number; max: number; step: number; value: number } =>
            object(item) &&
            keys(item, ["label", "min", "max", "step", "value"]) &&
            str(item.label) &&
            num(item.min) &&
            num(item.max) &&
            num(item.step) &&
            num(item.value) &&
            item.max > item.min &&
            item.step > 0 &&
            item.step <= item.max - item.min &&
            (item.max - item.min) / item.step <= 100_000 &&
            item.value >= item.min &&
            item.value <= item.max
        ) &&
        (v.operation === "sum" ||
          v.operation === "product" ||
          v.operation === "ratio" ||
          v.operation === "percentage") &&
        num(v.factor) &&
        str(v.resultLabel) &&
        (v.unit === undefined || str(v.unit, 30))
      ) {
        if ((v.operation === "ratio" || v.operation === "percentage") && v.inputs.length !== 2)
          return null;
        return {
          type: v.type,
          title,
          inputs: v.inputs,
          operation: v.operation,
          factor: v.factor,
          resultLabel: v.resultLabel,
          ...(v.unit === undefined ? {} : { unit: v.unit })
        };
      }
      break;
  }
  return null;
}

export function visualCalculation(
  view: Extract<VisualView, { type: "calculator" }>,
  values: readonly number[]
): number | null {
  if (
    values.length !== view.inputs.length ||
    values.some(
      (value, i) => !num(value) || value < view.inputs[i]!.min || value > view.inputs[i]!.max
    )
  )
    return null;
  let result: number;
  switch (view.operation) {
    case "sum":
      result = values.reduce((a, b) => a + b, 0);
      break;
    case "product":
      result = values.reduce((a, b) => a * b, 1);
      break;
    case "ratio":
    case "percentage":
      if (values[1] === 0) return null;
      result = (values[0]! / values[1]!) * (view.operation === "percentage" ? 100 : 1);
      break;
  }
  const total = result * view.factor;
  return Number.isFinite(total) ? total : null;
}
