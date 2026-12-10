"use client";
import { useState, useRef, useMemo } from "react";
import {
  CHART_COLORS,
  defaultAdvancedChart,
  type AdvancedChart,
  type AdvancedChartKind
} from "@cosmora/contracts/data-chart";
import type { DataSettings } from "./studio-data-core";
import { chartGeometry, PIE_COLORS, type AdvancedChartResult } from "./studio-data-advanced-chart";
import styles from "./studio-data-workbench.module.css";

export function AdvancedChartPanel({
  settings,
  headers,
  result,
  disabled,
  onChange
}: {
  settings: DataSettings;
  headers: string[];
  result: AdvancedChartResult | null;
  disabled: boolean;
  onChange: (chart: AdvancedChart | undefined) => void;
}) {
  const chart = settings.advanced_chart;
  const [detail, setDetail] = useState("");
  const ref = useRef<SVGSVGElement | null>(null);
  const geometry = useMemo(
    () => (chart && result ? chartGeometry(chart, result) : null),
    [chart, result]
  );
  if (!chart)
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange(defaultAdvancedChart(headers.length))}
      >
        Расширенный редактор диаграмм
      </button>
    );
  const patch = (value: Partial<AdvancedChart>) => {
    setDetail("");
    onChange({ ...chart, ...value });
  };
  const numerical = settings.columns.filter((column) => settings.types[column] === "number");
  const kind = (value: AdvancedChartKind) =>
    patch({
      kind: value,
      series: value === "pie" || value === "histogram" ? chart.series.slice(0, 1) : chart.series
    });
  const save = () => {
    if (!ref.current) return;
    const svg = new XMLSerializer().serializeToString(ref.current);
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "kosmora-chart.svg";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  return (
    <section className={styles.box} aria-label="Расширенная диаграмма">
      <h3>Редактор диаграмм</h3>
      <fieldset disabled={disabled}>
        <legend>Настройки графика</legend>
        <div className={styles.controls}>
          <label>
            Тип
            <select
              value={chart.kind}
              onChange={(event) => kind(event.target.value as AdvancedChartKind)}
            >
              {(["bar", "line", "scatter", "area", "pie", "histogram"] as const).map((value, i) => (
                <option key={value} value={value}>
                  {["Столбчатая", "Линейная", "Точечная", "Область", "Круговая", "Гистограмма"][i]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Заголовок
            <input
              maxLength={120}
              value={chart.title}
              onChange={(event) => patch({ title: event.target.value })}
            />
          </label>
          {chart.kind !== "histogram" && (
            <label>
              Категория / X
              <select
                value={chart.x}
                onChange={(event) => patch({ x: Number(event.target.value) })}
              >
                {settings.columns.map((column) => (
                  <option key={column} value={column}>
                    {headers[column]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {chart.kind === "histogram" && (
            <label>
              Интервалы
              <input
                type="number"
                min={3}
                max={40}
                value={chart.bins}
                onChange={(event) => {
                  const bins = Number(event.target.value);
                  if (Number.isInteger(bins) && bins >= 3 && bins <= 40) patch({ bins });
                }}
              />
            </label>
          )}
          <label>
            Подпись X
            <input
              maxLength={80}
              value={chart.xLabel}
              onChange={(event) => patch({ xLabel: event.target.value })}
            />
          </label>
          <label>
            Подпись Y
            <input
              maxLength={80}
              value={chart.yLabel}
              onChange={(event) => patch({ yLabel: event.target.value })}
            />
          </label>
        </div>
        {chart.series.map((series, i) => (
          <div className={styles.controls} key={i}>
            <label>
              Ряд {i + 1}
              <select
                value={series.column}
                onChange={(event) =>
                  patch({
                    series: chart.series.map((s, j) =>
                      j === i ? { ...s, column: Number(event.target.value) } : s
                    )
                  })
                }
              >
                {!numerical.includes(series.column) && (
                  <option value={series.column}>Выберите число</option>
                )}
                {numerical
                  .filter(
                    (column) =>
                      column === series.column || !chart.series.some((s) => s.column === column)
                  )
                  .map((column) => (
                    <option key={column} value={column}>
                      {headers[column]}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Название
              <input
                maxLength={80}
                value={series.label}
                placeholder={headers[series.column]}
                onChange={(event) =>
                  patch({
                    series: chart.series.map((s, j) =>
                      j === i ? { ...s, label: event.target.value } : s
                    )
                  })
                }
              />
            </label>
            <label>
              Цвет
              <input
                type="color"
                value={series.color}
                onChange={(event) =>
                  patch({
                    series: chart.series.map((s, j) =>
                      j === i ? { ...s, color: event.target.value } : s
                    )
                  })
                }
              />
            </label>
            <button
              type="button"
              disabled={chart.series.length === 1}
              onClick={() => patch({ series: chart.series.filter((_, j) => j !== i) })}
            >
              Убрать ряд
            </button>
          </div>
        ))}
        <div className={styles.controls}>
          <button
            type="button"
            disabled={
              chart.series.length >= 4 ||
              chart.kind === "pie" ||
              chart.kind === "histogram" ||
              !numerical.some((column) => !chart.series.some((s) => s.column === column))
            }
            onClick={() => {
              const column = numerical.find(
                (column) => !chart.series.some((s) => s.column === column)
              );
              if (column !== undefined)
                patch({
                  series: [
                    ...chart.series,
                    { column, label: "", color: CHART_COLORS[chart.series.length]! }
                  ]
                });
            }}
          >
            Добавить ряд
          </button>
          {(["legend", "grid", "labels"] as const).map((key, i) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={chart[key]}
                onChange={(event) => patch({ [key]: event.target.checked })}
              />
              {["Легенда", "Сетка", "Подписи значений"][i]}
            </label>
          ))}
          <button type="button" onClick={() => onChange(undefined)}>
            Вернуться к простой диаграмме
          </button>
        </div>
      </fieldset>
      {result?.error ? (
        <p role="status">{result.error}</p>
      ) : geometry && result && result.points.length > 0 ? (
        <>
          <div className={styles.chart}>
            <svg
              ref={ref}
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 850 450"
              role="img"
              aria-label={chart.title || "Диаграмма"}
            >
              <rect width="850" height="450" fill="#ffffff" />
              <text x="35" y="28" fontSize="18" fill="#111">
                {chart.title.slice(0, 75)}
              </text>
              {chart.kind !== "pie" && (
                <g fill="#333" fontSize="10">
                  {geometry.ticks.map((tick, i) => (
                    <g key={i}>
                      {chart.grid && (
                        <line x1="78" x2="800" y1={tick.y} y2={tick.y} stroke="#ddd" />
                      )}
                      <text x={tick.x} y={tick.y + 3} textAnchor="end">
                        {tick.label}
                      </text>
                    </g>
                  ))}
                  {geometry.categories.map((tick, i) => (
                    <text key={i} x={tick.x} y="367" textAnchor="middle">
                      {tick.label}
                    </text>
                  ))}
                  <text x="439" y="393" textAnchor="middle" fontSize="12">
                    {chart.xLabel}
                  </text>
                  <text transform="translate(20 200) rotate(-90)" textAnchor="middle" fontSize="12">
                    {chart.yLabel}
                  </text>
                </g>
              )}
              {geometry.marks.map((mark, i) => {
                if (mark.kind === "path")
                  return (
                    <path
                      key={i}
                      d={mark.d}
                      fill={mark.fill ? mark.color : "none"}
                      fillOpacity=".22"
                      stroke={mark.color}
                      strokeWidth="2"
                    />
                  );
                const common = {
                  tabIndex: 0,
                  onFocus: () => setDetail(mark.label),
                  onMouseEnter: () => setDetail(mark.label),
                  onClick: () => setDetail(mark.label),
                  "aria-label": mark.label
                };
                if (mark.kind === "pie")
                  return (
                    <path key={i} d={mark.d} fill={mark.color} stroke="#fff" {...common}>
                      <title>{mark.label}</title>
                    </path>
                  );
                return (
                  <g key={i} {...common}>
                    {mark.kind === "bar" ? (
                      <rect
                        x={mark.x}
                        y={mark.y}
                        width={mark.width}
                        height={mark.height}
                        fill={mark.color}
                      />
                    ) : (
                      <circle cx={mark.x} cy={mark.y} r="3" fill={mark.color} />
                    )}
                    <title>{mark.label}</title>
                    {chart.labels && geometry.marks.length <= 60 && (
                      <text
                        x={mark.kind === "bar" ? mark.x + mark.width / 2 : mark.x}
                        y={mark.y - 6}
                        textAnchor="middle"
                        fill="#222"
                        fontSize="9"
                      >
                        {mark.label.split(": ").at(-1)}
                      </text>
                    )}
                  </g>
                );
              })}
              {chart.legend &&
                (chart.kind === "pie"
                  ? result.points.slice(0, 12).map((point, i) => (
                      <g
                        key={i}
                        transform={
                          "translate(" +
                          (20 + (i % 4) * 205) +
                          " " +
                          (394 + Math.floor(i / 4) * 16) +
                          ")"
                        }
                      >
                        <rect width="10" height="10" fill={PIE_COLORS[i % PIE_COLORS.length]} />
                        <text x="15" y="9" fontSize="10" fill="#222">
                          {point.label.slice(0, 22)}
                        </text>
                      </g>
                    ))
                  : chart.series.map((series, i) => (
                      <g key={i} transform={"translate(" + (35 + i * 200) + " 420)"}>
                        <rect width="12" height="12" fill={series.color} />
                        <text x="18" y="10" fontSize="11" fill="#222">
                          {(series.label || headers[series.column] || "").slice(0, 24)}
                        </text>
                      </g>
                    )))}
            </svg>
          </div>
          <p role="status">{detail || "Выберите точку или столбец для просмотра значения."}</p>
          <small>
            Строк в выборке: {result.total}; пропусков: {result.missing}; некорректных:{" "}
            {result.invalid}.{" "}
            {result.sampled
              ? "Отображена выборка " + result.shown + " точек."
              : "Все пригодные строки учтены."}{" "}
            Пропуски отдельных рядов не заменяются нулём.
          </small>
          <button type="button" disabled={disabled} onClick={save}>
            Скачать расширенную диаграмму SVG
          </button>
        </>
      ) : (
        <p role="status">Нет пригодных данных для диаграммы.</p>
      )}
    </section>
  );
}
