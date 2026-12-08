"use client";

import { useState } from "react";
import { parseVisualView, visualCalculation, type VisualView } from "./visual-response-schema";
import styles from "./visual-response.module.css";

const format = (value: number) =>
  new Intl.NumberFormat("ru-RU", { maximumSignificantDigits: 9 }).format(value);

function DataTable({ columns, rows }: Pick<Extract<VisualView, { type: "table" }>, "columns" | "rows">) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead><tr>{columns.map((column, i) => <th key={i} scope="col">{column}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>{row.map((cell, j) => <td key={j}>{typeof cell === "number" ? format(cell) : cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const palette = ["#4c82d0", "#159a89", "#c1812e", "#a46bc7", "#d05e74", "#7b8895"];

function ChartView({ view }: { view: Extract<VisualView, { type: "chart" }> }) {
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
  const ticks = Array.from({ length: 5 }, (_, i) => low + extent * i / 4);
  return (
    <>
      {view.unit && <p className={styles.muted}>Единица: {view.unit}</p>}
      <svg className={styles.chart} viewBox={`0 0 ${width} 255`} role="img" aria-label={view.title}>
        {ticks.map((tick, i) => (
          <g key={i}>
            <line x1={left} x2={width - 12} y1={y(tick)} y2={y(tick)} stroke="currentColor" opacity={0.12} />
            <text x={left - 8} y={y(tick) + 4} textAnchor="end" fill="currentColor" fontSize="10">
              {format(tick)}
            </text>
          </g>
        ))}
        <line x1={left} x2={width - 12} y1={base} y2={base} stroke="currentColor" opacity={0.45} />
        {view.labels.map((label, i) => i % every === 0 && (
          <text key={i} x={x(i)} y={239} textAnchor="middle" fill="currentColor" fontSize="10">
            <title>{label}</title>{label.length > 10 ? label.slice(0, 9) + "…" : label}
          </text>
        ))}
        {view.series.map((series, s) => {
          const color = palette[s]!;
          const barWidth = band * 0.76 / view.series.length;
          return (
            <g key={s}>
              {view.kind === "line" && (
                <polyline
                  points={series.values.map((value, i) => `${x(i)},${y(value)}`).join(" ")}
                  fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round"
                />
              )}
              {series.values.map((value, i) => view.kind === "bar" ? (
                <rect key={i} x={x(i) - band * 0.38 + s * barWidth} y={Math.min(y(value), base)}
                  width={Math.max(1, barWidth - 1)} height={Math.abs(base - y(value))} rx={2} fill={color}>
                  <title>{view.labels[i]} · {series.label}: {format(value)} {view.unit}</title>
                </rect>
              ) : (
                <circle key={i} cx={x(i)} cy={y(value)} r={view.kind === "scatter" ? 4 : 3} fill={color}>
                  <title>{view.labels[i]} · {series.label}: {format(value)} {view.unit}</title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>
      <div className={styles.legend}>
        {view.series.map((series, i) => (
          <span key={i}><span className={styles.swatch} style={{ backgroundColor: palette[i] }} />{series.label}</span>
        ))}
      </div>
      <details className={styles.details}>
        <summary>Данные графика</summary>
        <DataTable columns={["Категория", ...view.series.map((s) => s.label)]}
          rows={view.labels.map((label, i) => [label, ...view.series.map((s) => s.values[i]!)])} />
      </details>
    </>
  );
}

function Calculator({ view }: { view: Extract<VisualView, { type: "calculator" }> }) {
  const [values, setValues] = useState(() => view.inputs.map((input) => input.value));
  const result = visualCalculation(view, values);
  const symbol = view.operation === "sum" ? " + " : view.operation === "product" ? " × " : " ÷ ";
  return (
    <div className={styles.calculator}>
      {view.inputs.map((input, i) => (
        <label key={i} className={styles.control}>
          <span><span>{input.label}</span><strong>{format(values[i]!)}</strong></span>
          <input type="range" min={input.min} max={input.max} step={input.step} value={values[i]}
            onChange={(event) => {
              const next = event.target.valueAsNumber;
              setValues((old) => old.map((value, j) => i === j ? next : value));
            }} />
          <small>{format(input.min)} — {format(input.max)}</small>
        </label>
      ))}
      <div className={styles.result}>
        <span>{view.resultLabel}</span>
        <output aria-live="polite">{result === null ? "Не определено" : `${format(result)} ${view.unit ?? ""}`}</output>
        <small>Формула: ({view.inputs.map((input) => input.label).join(symbol)}){view.operation === "percentage" ? " × 100" : ""}{view.factor !== 1 ? ` × ${format(view.factor)}` : ""}</small>
      </div>
      <button type="button" className={styles.reset} onClick={() => setValues(view.inputs.map((input) => input.value))}>
        Сбросить значения
      </button>
    </div>
  );
}

function Checklist({ view }: { view: Extract<VisualView, { type: "checklist" }> }) {
  const [checked, setChecked] = useState<boolean[]>(() => view.items.map(() => false));
  return (
    <>
      <p className={styles.muted}>{checked.filter(Boolean).length} из {view.items.length} отмечено · локально</p>
      <div className={styles.checklist}>
        {view.items.map((item, i) => (
          <label key={i}>
            <input type="checkbox" checked={checked[i]} onChange={(event) => {
              const next = event.target.checked;
              setChecked((old) => old.map((value, j) => i === j ? next : value));
            }} />
            <span>{item}</span>
          </label>
        ))}
      </div>
      <button type="button" className={styles.reset} onClick={() => setChecked(view.items.map(() => false))}>Сбросить отметки</button>
    </>
  );
}

function ViewBody({ view }: { view: VisualView }) {
  switch (view.type) {
    case "metrics":
      return (
        <div className={styles.metrics}>
          {view.items.map((item, i) => (
            <div className={styles.metric} key={i}>
              <span>{item.label}</span><strong>{item.value}</strong>
              {item.detail && <small>{item.detail}</small>}
            </div>
          ))}
        </div>
      );
    case "table": return <DataTable columns={view.columns} rows={view.rows} />;
    case "chart": return <ChartView view={view} />;
    case "calculator": return <Calculator view={view} />;
    case "checklist": return <Checklist view={view} />;
    case "flow":
    case "timeline":
      return (
        <ol className={view.type === "flow" ? styles.flow : styles.timeline}>
          {view.items.map((item, i) => (
            <li key={i}><strong>{item.label}</strong>{item.detail && <span>{item.detail}</span>}</li>
          ))}
        </ol>
      );
  }
}

export function VisualResponse({ raw }: { raw: string }) {
  const view = parseVisualView(raw);
  if (!view) return (
    <section className={styles.panel} aria-label="Визуальный блок">
      <p className={styles.muted}>Визуальный блок неполный или не поддерживается.</p>
      <details className={styles.details}>
        <summary>Исходные данные</summary><pre className={styles.fallback}>{raw.slice(0, 32_000)}</pre>
      </details>
    </section>
  );
  return (
    <section className={styles.panel} aria-label={view.title}>
      <h3 className={styles.heading}>{view.title}</h3>
      <ViewBody key={raw} view={view} />
    </section>
  );
}
