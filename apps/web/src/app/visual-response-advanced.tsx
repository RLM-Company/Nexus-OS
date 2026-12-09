"use client";

import { useState } from "react";
import type { VisualView } from "./visual-response-schema";
import styles from "./visual-response.module.css";

type SimulationView = Extract<VisualView, { type: "simulation" }>;
const fmt = (n: number) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 }).format(n);

export function physicsPeriod(preset: SimulationView["preset"], a: number, b: number) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
  switch (preset) {
    case "wave":
      return 1 / b;
    case "pendulum":
      return 2 * Math.PI * Math.sqrt(a / 9.80665);
    case "spring":
      return 2 * Math.PI * Math.sqrt(a / b);
  }
}

export function ScienceSimulation({ view }: { view: SimulationView }) {
  const controls =
    view.preset === "wave"
      ? [
          { label: "Амплитуда (м)", min: 0.1, max: 3, step: 0.1, value: 1 },
          { label: "Частота (Гц)", min: 0.1, max: 3, step: 0.1, value: 1 }
        ]
      : view.preset === "pendulum"
        ? [
            { label: "Длина (м)", min: 0.1, max: 5, step: 0.1, value: 1 },
            { label: "Амплитуда (°)", min: 1, max: 15, step: 1, value: 10 }
          ]
        : [
            { label: "Масса (кг)", min: 0.1, max: 5, step: 0.1, value: 1 },
            { label: "Жёсткость (Н/м)", min: 1, max: 50, step: 1, value: 10 }
          ];
  const [values, setValues] = useState(() => controls.map((control) => control.value));
  const [phase, setPhase] = useState(0);
  const a = values[0]!;
  const b = values[1]!;
  const period = physicsPeriod(view.preset, a, b)!;
  const amplitude = view.preset === "wave" ? a : view.preset === "pendulum" ? b : 0.1;
  const displacement = amplitude * Math.cos(phase * 2 * Math.PI);
  const samples = Array.from({ length: 121 }, (_, i) => {
    const fraction = i / 120;
    return 35 + fraction * 550 + "," + (110 - 80 * Math.cos(fraction * 6 * Math.PI));
  });
  const unit = view.preset === "pendulum" ? "°" : "м";
  const formula =
    view.preset === "wave"
      ? "T = 1/f"
      : view.preset === "pendulum"
        ? "T = 2π√(L/g)"
        : "T = 2π√(m/k)";
  return (
    <div className={styles.calculator}>
      <p className={styles.muted}>
        {view.preset === "pendulum"
          ? "Идеальный математический маятник: приближение малых углов, без трения."
          : view.preset === "spring"
            ? "Идеальная пружина без трения, амплитуда 0,1 м."
            : "Гармонические колебания в одной точке."}
      </p>
      {controls.map((control, i) => (
        <label key={i} className={styles.control}>
          <span>
            <span>{control.label}</span>
            <strong>{fmt(values[i]!)}</strong>
          </span>
          <input
            type="range"
            min={control.min}
            max={control.max}
            step={control.step}
            value={values[i]}
            onChange={(event) => {
              const next = event.target.valueAsNumber;
              setValues((old) => old.map((value, j) => (j === i ? next : value)));
            }}
          />
        </label>
      ))}
      <svg
        className={styles.chart}
        viewBox="0 0 620 242"
        role="img"
        aria-label="График гармонических колебаний"
      >
        <line x1="35" y1="110" x2="585" y2="110" stroke="currentColor" opacity={0.35} />
        <line x1="35" y1="25" x2="35" y2="195" stroke="currentColor" opacity={0.35} />
        <text x="30" y="34" fill="currentColor" fontSize="9" textAnchor="end">
          {fmt(amplitude)}
        </text>
        <text x="30" y="193" fill="currentColor" fontSize="9" textAnchor="end">
          {fmt(-amplitude)}
        </text>
        <polyline points={samples.join(" ")} fill="none" stroke="#4c82d0" strokeWidth={2.5} />
        <circle
          cx={35 + (phase / 3) * 550}
          cy={110 - 80 * Math.cos(phase * 2 * Math.PI)}
          r="5"
          fill="#159a89"
        />
        {[0, 1, 2, 3].map((n) => (
          <text
            key={n}
            x={35 + (n / 3) * 550}
            y="222"
            fontSize="10"
            textAnchor="middle"
            fill="currentColor"
          >
            {fmt(n * period)} с
          </text>
        ))}
      </svg>
      <label className={styles.control}>
        <span>
          <span>Время</span>
          <strong>{fmt(phase * period)} с</strong>
        </span>
        <input
          type="range"
          min={0}
          max={3}
          step={0.01}
          value={phase}
          onChange={(event) => setPhase(event.target.valueAsNumber)}
        />
      </label>
      <div className={styles.result}>
        <span>{formula}</span>
        <output aria-live="polite">Период: {fmt(period)} с</output>
        <span>
          Смещение: {fmt(displacement)} {unit}
        </span>
      </div>
      <button
        type="button"
        className={styles.reset}
        onClick={() => {
          setValues(controls.map((control) => control.value));
          setPhase(0);
        }}
      >
        Сбросить параметры
      </button>
    </div>
  );
}
