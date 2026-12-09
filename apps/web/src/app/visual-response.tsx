"use client";

import { useContext, useId, useState } from "react";
import { parseVisualView, visualCalculation, type VisualView } from "./visual-response-schema";
import styles from "./visual-response.module.css";
import { ScienceSimulation } from "./visual-response-advanced";
import { LiveVisualMap } from "./visual-map";
import {
  VisualBlockContext,
  VisualChatContext,
  useVisualState,
  visualStorageKey
} from "./visual-response-state";

const format = (value: number) =>
  new Intl.NumberFormat("ru-RU", { maximumSignificantDigits: 9 }).format(value);

function DataTable({
  columns,
  rows
}: Pick<Extract<VisualView, { type: "table" }>, "columns" | "rows">) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            {columns.map((column, i) => (
              <th key={i} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{typeof cell === "number" ? format(cell) : cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const palette = ["#4c82d0", "#159a89", "#c1812e", "#a46bc7", "#d05e74", "#7b8895"];

function PieChart({ view }: { view: Extract<VisualView, { type: "chart" }> }) {
  const values = view.series[0]!.values;
  const total = values.reduce((sum, value) => sum + value, 0);
  const circumference = 2 * Math.PI * 64;
  let offset = 0;
  return (
    <>
      <svg className={styles.chart} viewBox="0 0 320 180" role="img" aria-label={view.title}>
        {values.map((value, i) => {
          const length = (value / total) * circumference;
          const start = offset;
          offset += length;
          return value === 0 ? null : (
            <circle
              key={i}
              cx={160}
              cy={90}
              r={64}
              fill="none"
              stroke={palette[i]}
              strokeWidth={34}
              strokeDasharray={length + " " + (circumference - length)}
              strokeDashoffset={-start}
              transform="rotate(-90 160 90)"
            >
              <title>
                {view.labels[i]}: {format(value)} ({format((value / total) * 100)}%)
              </title>
            </circle>
          );
        })}
        <text x="160" y="86" fill="currentColor" textAnchor="middle" fontSize="16">
          {format(total)}
        </text>
        <text x="160" y="103" fill="currentColor" textAnchor="middle" fontSize="10">
          {view.unit ?? "Всего"}
        </text>
      </svg>
      <div className={styles.legend}>
        {view.labels.map((label, i) => (
          <span key={i}>
            <span className={styles.swatch} style={{ backgroundColor: palette[i] }} />
            {label}: {format((values[i]! / total) * 100)}%
          </span>
        ))}
      </div>
      <details className={styles.details}>
        <summary>Данные графика</summary>
        <DataTable
          columns={["Категория", view.series[0]!.label, "Доля, %"]}
          rows={view.labels.map((label, i) => [label, values[i]!, (values[i]! / total) * 100])}
        />
      </details>
    </>
  );
}

function ChartView({ view }: { view: Extract<VisualView, { type: "chart" }> }) {
  if (view.kind === "pie") return <PieChart view={view} />;
  const values = view.series.flatMap((series) => series.values);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const extent = high - low || 1;
  const width = 660;
  const left = 80;
  const top = 18;
  const bottom = 220;
  const plotWidth = width - left - 12;
  const band = plotWidth / view.labels.length;
  const x = (index: number) => left + band * (index + 0.5);
  const y = (value: number) => bottom - ((value - low) / extent) * (bottom - top);
  const base = y(0);
  const every = Math.ceil(view.labels.length / 8);
  const ticks = Array.from({ length: 5 }, (_, i) => low + (extent * i) / 4);
  return (
    <>
      {view.unit && <p className={styles.muted}>Единица: {view.unit}</p>}
      <svg className={styles.chart} viewBox={`0 0 ${width} 255`} role="img" aria-label={view.title}>
        {ticks.map((tick, i) => (
          <g key={i}>
            <line
              x1={left}
              x2={width - 12}
              y1={y(tick)}
              y2={y(tick)}
              stroke="currentColor"
              opacity={0.12}
            />
            <text x={left - 8} y={y(tick) + 4} textAnchor="end" fill="currentColor" fontSize="10">
              {format(tick)}
            </text>
          </g>
        ))}
        <line x1={left} x2={width - 12} y1={base} y2={base} stroke="currentColor" opacity={0.45} />
        {view.labels.map(
          (label, i) =>
            i % every === 0 && (
              <text key={i} x={x(i)} y={239} textAnchor="middle" fill="currentColor" fontSize="10">
                <title>{label}</title>
                {label.length > 10 ? label.slice(0, 9) + "…" : label}
              </text>
            )
        )}
        {view.series.map((series, s) => {
          const color = palette[s]!;
          const barWidth = (band * 0.76) / view.series.length;
          return (
            <g key={s}>
              {view.kind === "line" && (
                <polyline
                  points={series.values.map((value, i) => `${x(i)},${y(value)}`).join(" ")}
                  fill="none"
                  stroke={color}
                  strokeWidth={2.5}
                  strokeLinejoin="round"
                />
              )}
              {series.values.map((value, i) =>
                view.kind === "bar" ? (
                  <rect
                    key={i}
                    x={x(i) - band * 0.38 + s * barWidth}
                    y={Math.min(y(value), base)}
                    width={Math.max(1, barWidth - 1)}
                    height={Math.abs(base - y(value))}
                    rx={2}
                    fill={color}
                  >
                    <title>
                      {view.labels[i]} · {series.label}: {format(value)} {view.unit}
                    </title>
                  </rect>
                ) : (
                  <circle
                    key={i}
                    cx={x(i)}
                    cy={y(value)}
                    r={view.kind === "scatter" ? 4 : 3}
                    fill={color}
                  >
                    <title>
                      {view.labels[i]} · {series.label}: {format(value)} {view.unit}
                    </title>
                  </circle>
                )
              )}
            </g>
          );
        })}
      </svg>
      <div className={styles.legend}>
        {view.series.map((series, i) => (
          <span key={i}>
            <span className={styles.swatch} style={{ backgroundColor: palette[i] }} />
            {series.label}
          </span>
        ))}
      </div>
      <details className={styles.details}>
        <summary>Данные графика</summary>
        <DataTable
          columns={["Категория", ...view.series.map((s) => s.label)]}
          rows={view.labels.map((label, i) => [label, ...view.series.map((s) => s.values[i]!)])}
        />
      </details>
    </>
  );
}

function Calculator({ view }: { view: Extract<VisualView, { type: "calculator" }> }) {
  const state = useVisualState<number[]>(
    () => view.inputs.map((input) => input.value),
    (value): value is number[] =>
      Array.isArray(value) &&
      value.length === view.inputs.length &&
      value.every(
        (item, i) =>
          typeof item === "number" &&
          Number.isFinite(item) &&
          item >= view.inputs[i]!.min &&
          item <= view.inputs[i]!.max
      )
  );
  const { value: values, setValue: setValues } = state;
  const result = visualCalculation(view, values);
  const symbol = view.operation === "sum" ? " + " : view.operation === "product" ? " × " : " ÷ ";
  return (
    <div className={styles.calculator}>
      {view.inputs.map((input, i) => (
        <label key={i} className={styles.control}>
          <span>
            <span>{input.label}</span>
            <strong>{format(values[i]!)}</strong>
          </span>
          <input
            type="range"
            min={input.min}
            max={input.max}
            step={input.step}
            value={values[i]}
            onChange={(event) => {
              const next = event.target.valueAsNumber;
              setValues((old) => old.map((value, j) => (i === j ? next : value)));
            }}
          />
          <small>
            {format(input.min)} — {format(input.max)}
          </small>
        </label>
      ))}
      <div className={styles.result}>
        <span>{view.resultLabel}</span>
        <output aria-live="polite">
          {result === null ? "Не определено" : `${format(result)} ${view.unit ?? ""}`}
        </output>
        <small>
          Формула: ({view.inputs.map((input) => input.label).join(symbol)})
          {view.operation === "percentage" ? " × 100" : ""}
          {view.factor !== 1 ? ` × ${format(view.factor)}` : ""}
        </small>
      </div>
      <button type="button" className={styles.reset} onClick={state.reset}>
        Сбросить значения
      </button>
      <SaveControls state={state} />
    </div>
  );
}

function Checklist({ view }: { view: Extract<VisualView, { type: "checklist" }> }) {
  const state = useVisualState<boolean[]>(
    () => view.items.map(() => false),
    (value): value is boolean[] =>
      Array.isArray(value) &&
      value.length === view.items.length &&
      value.every((item) => typeof item === "boolean")
  );
  const { value: checked, setValue: setChecked } = state;
  return (
    <>
      <p className={styles.muted}>
        {checked.filter(Boolean).length} из {view.items.length} отмечено · локально
      </p>
      <div className={styles.checklist}>
        {view.items.map((item, i) => (
          <label key={i}>
            <input
              type="checkbox"
              checked={checked[i]}
              onChange={(event) => {
                const next = event.target.checked;
                setChecked((old) => old.map((value, j) => (i === j ? next : value)));
              }}
            />
            <span>{item}</span>
          </label>
        ))}
      </div>
      <button type="button" className={styles.reset} onClick={state.reset}>
        Сбросить отметки
      </button>
      <SaveControls state={state} />
    </>
  );
}

function Graph({ view }: { view: Extract<VisualView, { type: "graph" }> }) {
  const marker = useId();
  const positions = new Map(
    view.nodes.map((node, i) => {
      const angle = (2 * Math.PI * i) / view.nodes.length - Math.PI / 2;
      return [
        node.id,
        { x: 300 + 220 * Math.cos(angle), y: 205 + 147 * Math.sin(angle), label: node.label }
      ];
    })
  );
  return (
    <>
      <svg className={styles.chart} viewBox="0 0 600 410" role="img" aria-label={view.title}>
        <defs>
          <marker
            id={marker}
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
          </marker>
        </defs>
        {view.edges.map((edge, i) => {
          const a = positions.get(edge.from)!;
          const b = positions.get(edge.to)!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.hypot(dx, dy) || 1;
          const inset = Math.min(37, d / 3);
          return (
            <line
              key={i}
              x1={a.x + (dx / d) * inset}
              y1={a.y + (dy / d) * inset}
              x2={b.x - (dx / d) * inset}
              y2={b.y - (dy / d) * inset}
              stroke="currentColor"
              opacity={0.55}
              markerEnd={"url(#" + marker + ")"}
            />
          );
        })}
        {view.nodes.map((node) => {
          const p = positions.get(node.id)!;
          return (
            <g key={node.id}>
              <rect
                x={p.x - 42}
                y={p.y - 20}
                width="84"
                height="40"
                rx="8"
                fill="currentColor"
                fillOpacity={0.07}
                stroke="currentColor"
                strokeOpacity={0.4}
              />
              <text x={p.x} y={p.y + 4} textAnchor="middle" fill="currentColor" fontSize="10">
                <title>{node.label}</title>
                {node.label.length > 12 ? node.label.slice(0, 11) + "…" : node.label}
              </text>
            </g>
          );
        })}
      </svg>
      <details className={styles.details}>
        <summary>Связи и узлы</summary>
        <DataTable
          columns={["Узел", "Связи"]}
          rows={view.nodes.map((node) => [
            node.label,
            view.edges
              .filter((edge) => edge.from === node.id)
              .map((edge) => positions.get(edge.to)!.label)
              .join(", ") || "—"
          ])}
        />
      </details>
    </>
  );
}

function ChoiceForm({ view }: { view: Extract<VisualView, { type: "form" }> }) {
  const state = useVisualState<number[]>(
    () => view.fields.map(() => -1),
    (value): value is number[] =>
      Array.isArray(value) &&
      value.length === view.fields.length &&
      value.every(
        (item, i) => Number.isInteger(item) && item >= -1 && item < view.fields[i]!.options.length
      )
  );
  const { value: values, setValue: setValues } = state;
  const [submitted, setSubmitted] = useState(false);
  return (
    <form
      className={styles.calculator}
      onSubmit={(event) => {
        event.preventDefault();
        if (values.every((value) => value >= 0)) setSubmitted(true);
      }}
    >
      {view.fields.map((field, i) => (
        <label key={i} className={styles.control}>
          <span>{field.label}</span>
          <select
            value={values[i] === -1 ? "" : String(values[i])}
            required
            onChange={(event) => {
              const next = event.target.value === "" ? -1 : Number(event.target.value);
              setValues((old) => old.map((value, j) => (i === j ? next : value)));
              setSubmitted(false);
            }}
          >
            <option value="">Выберите вариант</option>
            {field.options.map((option, j) => (
              <option key={option} value={j}>
                {option}
              </option>
            ))}
          </select>
        </label>
      ))}
      <button type="submit" className={styles.reset}>
        Показать выбор
      </button>
      {submitted && (
        <div role="status" className={styles.result}>
          <strong>Выбранные параметры</strong>
          <DataTable
            columns={["Параметр", "Значение"]}
            rows={view.fields.map((field, i) => [field.label, field.options[values[i]!] ?? "—"])}
          />
          <small>Данные остаются в этом блоке и никуда не отправлены.</small>
          {state.onFollowUp && (
            <button
              type="button"
              className={styles.reset}
              onClick={() =>
                state.onFollowUp?.(
                  "Мой выбор в форме «" +
                    view.title +
                    "»:\n" +
                    view.fields
                      .map((field, i) => field.label + ": " + (field.options[values[i]!] ?? "—"))
                      .join("\n")
                )
              }
            >
              Вставить выбор в поле сообщения
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        className={styles.reset}
        onClick={() => {
          state.reset();
          setSubmitted(false);
        }}
      >
        Сбросить выбор
      </button>
      <SaveControls state={state} />
    </form>
  );
}

function SaveControls({
  state
}: {
  state: { canSave: boolean; save: () => void; notice: string };
}) {
  return (
    <>
      {state.canSave && (
        <button type="button" className={styles.reset} onClick={state.save}>
          Сохранить на этом устройстве
        </button>
      )}
      {state.notice && <small role="status">{state.notice}</small>}
    </>
  );
}

function Dashboard({ view }: { view: Extract<VisualView, { type: "dashboard" }> }) {
  const parent = useContext(VisualBlockContext);
  return (
    <div className={styles.dashboard}>
      {view.blocks.map((block, i) => (
        <VisualBlockContext.Provider
          key={i}
          value={{
            ...parent,
            storageKey: parent.storageKey ? parent.storageKey + ":" + i : undefined
          }}
        >
          <section className={styles.subpanel} aria-label={block.title}>
            <h4>{block.title}</h4>
            <ViewBody view={block} />
          </section>
        </VisualBlockContext.Provider>
      ))}
    </div>
  );
}

function ViewBody({ view }: { view: VisualView }) {
  switch (view.type) {
    case "metrics":
      return (
        <div className={styles.metrics}>
          {view.items.map((item, i) => (
            <div className={styles.metric} key={i}>
              <span>{item.label}</span>
              <strong>{item.value}</strong>
              {item.detail && <small>{item.detail}</small>}
            </div>
          ))}
        </div>
      );
    case "table":
      return <DataTable columns={view.columns} rows={view.rows} />;
    case "chart":
      return <ChartView view={view} />;
    case "calculator":
      return <Calculator view={view} />;
    case "checklist":
      return <Checklist view={view} />;
    case "graph":
      return <Graph view={view} />;
    case "form":
      return <ChoiceForm view={view} />;
    case "map":
      return <LiveVisualMap view={view} />;
    case "simulation":
      return <ScienceSimulation view={view} />;
    case "dashboard":
      return <Dashboard view={view} />;
    case "flow":
    case "timeline":
      return (
        <ol className={view.type === "flow" ? styles.flow : styles.timeline}>
          {view.items.map((item, i) => (
            <li key={i}>
              <strong>{item.label}</strong>
              {item.detail && <span>{item.detail}</span>}
            </li>
          ))}
        </ol>
      );
  }
}

export function VisualResponse({ raw, offset }: { raw: string; offset?: number | undefined }) {
  const chat = useContext(VisualChatContext);
  const view = parseVisualView(raw);
  if (!view)
    return (
      <section className={styles.panel} aria-label="Визуальный блок">
        <p className={styles.muted}>Визуальный блок неполный или не поддерживается.</p>
        <details className={styles.details}>
          <summary>Исходные данные</summary>
          <pre className={styles.fallback}>{raw.slice(0, 32_000)}</pre>
        </details>
      </section>
    );
  return (
    <section className={styles.panel} aria-label={view.title}>
      <h3 className={styles.heading}>{view.title}</h3>
      <VisualBlockContext.Provider
        value={{
          storageKey: visualStorageKey(chat.messageId, offset, raw),
          onFollowUp: chat.onFollowUp
        }}
      >
        <ViewBody key={raw} view={view} />
      </VisualBlockContext.Provider>
    </section>
  );
}
