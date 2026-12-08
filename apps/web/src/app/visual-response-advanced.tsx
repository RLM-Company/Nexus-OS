"use client";

import { useState } from "react";
import type { VisualView } from "./visual-response-schema";
import styles from "./visual-response.module.css";

type MapView = Extract<VisualView, { type: "map" }>;
type SimulationView = Extract<VisualView, { type: "simulation" }>;
type Point = MapView["points"][number];
const fmt = (n: number) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 }).format(n);
const radians = (value: number) => value * Math.PI / 180;

export function straightDistanceKm(a: Point, b: Point) {
  const dLat = radians(b.latitude - a.latitude);
  const dLon = radians(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6371.0088 * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
}

export function CoordinateMap({ view }: { view: MapView }) {
  const [selected, setSelected] = useState(0);
  const x = (longitude: number) => 18 + (longitude + 180) * 584 / 360;
  const y = (latitude: number) => 18 + (90 - latitude) * 292 / 180;
  const point = view.points[selected]!;
  const distance = view.points.slice(1).reduce((sum, p, i) => sum + straightDistanceKm(view.points[i]!, p), 0);
  const path = "https://www.openstreetmap.org/?mlat=" + point.latitude + "&mlon=" + point.longitude +
    "#map=12/" + point.latitude + "/" + point.longitude;
  return (
    <>
      <p className={styles.muted}>Координатная схема по данным ответа, без дорожной подложки. Координаты требуют проверки по источникам.</p>
      <svg className={styles.chart} viewBox="0 0 620 328" role="img" aria-label={view.title}>
        <rect x={18} y={18} width={584} height={292} rx={4} fill="currentColor" fillOpacity={0.04} stroke="currentColor" strokeOpacity={0.3} />
        {Array.from({ length: 11 }, (_, i) => -150 + i * 30).map((lon) => (
          <g key={lon}><line x1={x(lon)} x2={x(lon)} y1={18} y2={310} stroke="currentColor" strokeOpacity={0.13} />
            <text x={x(lon)} y={324} textAnchor="middle" fill="currentColor" fontSize="9">{lon}°</text></g>
        ))}
        {[-60, -30, 0, 30, 60].map((lat) => (
          <g key={lat}><line x1={18} x2={602} y1={y(lat)} y2={y(lat)} stroke="currentColor" strokeOpacity={0.13} />
            <text x={15} y={y(lat)+3} textAnchor="end" fill="currentColor" fontSize="8">{lat}°</text></g>
        ))}
        {view.connect && view.points.slice(1).map((p, i) => {
          const previous = view.points[i]!;
          if (Math.abs(previous.longitude - p.longitude) > 180) return null;
          return <line key={i} x1={x(previous.longitude)} y1={y(previous.latitude)} x2={x(p.longitude)} y2={y(p.latitude)} stroke="#4c82d0" strokeWidth={2} strokeDasharray="4 4" />;
        })}
        {view.points.map((p, i) => (
          <g key={i}>
            <circle cx={x(p.longitude)} cy={y(p.latitude)} r={i === selected ? 9 : 6} fill={i === selected ? "#4c82d0" : "#159a89"} stroke="white" strokeWidth={1.5}>
              <title>{p.label}</title>
            </circle>
            <text x={x(p.longitude)} y={y(p.latitude)-11} fill="currentColor" fontSize="11" textAnchor="middle">{i+1}</text>
          </g>
        ))}
      </svg>
      <div className={styles.checklist}>
        {view.points.map((p, i) => (
          <button type="button" className={styles.reset} key={i} aria-pressed={i === selected} onClick={() => setSelected(i)}>
            {i+1}. {p.label} · {fmt(p.latitude)}°, {fmt(p.longitude)}°
          </button>
        ))}
      </div>
      {view.connect && view.points.length > 1 && <p>Сумма расстояний по поверхности Земли: {fmt(distance)} км. Это не длина автомобильного или пешеходного маршрута.</p>}
      <p><a href={path} target="_blank" rel="noopener noreferrer">Открыть выбранную точку на OpenStreetMap</a></p>
      {view.connect && view.points.length === 2 && (
        <p><a href={"https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=" + encodeURIComponent(view.points.map((p) => p.latitude + "," + p.longitude).join(";"))}
          target="_blank" rel="noopener noreferrer">Построить автомобильный маршрут на OpenStreetMap</a></p>
      )}
      <small>Внешний сервис открывается только по вашему нажатию; данные о маршруте Kosmora не запрашивает.</small>
    </>
  );
}

export function physicsPeriod(preset: SimulationView["preset"], a: number, b: number) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
  switch (preset) {
    case "wave": return 1 / b;
    case "pendulum": return 2 * Math.PI * Math.sqrt(a / 9.80665);
    case "spring": return 2 * Math.PI * Math.sqrt(a / b);
  }
}

export function ScienceSimulation({ view }: { view: SimulationView }) {
  const controls = view.preset === "wave"
    ? [{ label: "Амплитуда (м)", min: 0.1, max: 3, step: 0.1, value: 1 }, { label: "Частота (Гц)", min: 0.1, max: 3, step: 0.1, value: 1 }]
    : view.preset === "pendulum"
      ? [{ label: "Длина (м)", min: 0.1, max: 5, step: 0.1, value: 1 }, { label: "Амплитуда (°)", min: 1, max: 15, step: 1, value: 10 }]
      : [{ label: "Масса (кг)", min: 0.1, max: 5, step: 0.1, value: 1 }, { label: "Жёсткость (Н/м)", min: 1, max: 50, step: 1, value: 10 }];
  const [values, setValues] = useState(() => controls.map((control) => control.value));
  const [phase, setPhase] = useState(0);
  const a = values[0]!;
  const b = values[1]!;
  const period = physicsPeriod(view.preset, a, b)!;
  const amplitude = view.preset === "wave" ? a : view.preset === "pendulum" ? b : 0.1;
  const displacement = amplitude * Math.cos(phase * 2 * Math.PI);
  const samples = Array.from({ length: 121 }, (_, i) => {
    const fraction = i / 120;
    return (35 + fraction * 550) + "," + (110 - 80 * Math.cos(fraction * 6 * Math.PI));
  });
  const unit = view.preset === "pendulum" ? "°" : "м";
  const formula = view.preset === "wave" ? "T = 1/f" : view.preset === "pendulum" ? "T = 2π√(L/g)" : "T = 2π√(m/k)";
  return (
    <div className={styles.calculator}>
      <p className={styles.muted}>{view.preset === "pendulum" ? "Идеальный математический маятник: приближение малых углов, без трения." : view.preset === "spring" ? "Идеальная пружина без трения, амплитуда 0,1 м." : "Гармонические колебания в одной точке."}</p>
      {controls.map((control, i) => (
        <label key={i} className={styles.control}>
          <span><span>{control.label}</span><strong>{fmt(values[i]!)}</strong></span>
          <input type="range" min={control.min} max={control.max} step={control.step} value={values[i]} onChange={(event) => {
            const next = event.target.valueAsNumber;
            setValues((old) => old.map((value, j) => j === i ? next : value));
          }} />
        </label>
      ))}
      <svg className={styles.chart} viewBox="0 0 620 242" role="img" aria-label="График гармонических колебаний">
        <line x1="35" y1="110" x2="585" y2="110" stroke="currentColor" opacity={0.35} />
        <line x1="35" y1="25" x2="35" y2="195" stroke="currentColor" opacity={0.35} />
        <text x="30" y="34" fill="currentColor" fontSize="9" textAnchor="end">{fmt(amplitude)}</text>
        <text x="30" y="193" fill="currentColor" fontSize="9" textAnchor="end">{fmt(-amplitude)}</text>
        <polyline points={samples.join(" ")} fill="none" stroke="#4c82d0" strokeWidth={2.5} />
        <circle cx={35 + phase / 3 * 550} cy={110 - 80 * Math.cos(phase * 2 * Math.PI)} r="5" fill="#159a89" />
        {[0, 1, 2, 3].map((n) => <text key={n} x={35 + n / 3 * 550} y="222" fontSize="10" textAnchor="middle" fill="currentColor">{fmt(n * period)} с</text>)}
      </svg>
      <label className={styles.control}>
        <span><span>Время</span><strong>{fmt(phase * period)} с</strong></span>
        <input type="range" min={0} max={3} step={0.01} value={phase} onChange={(event) => setPhase(event.target.valueAsNumber)} />
      </label>
      <div className={styles.result}>
        <span>{formula}</span>
        <output aria-live="polite">Период: {fmt(period)} с</output>
        <span>Смещение: {fmt(displacement)} {unit}</span>
      </div>
      <button type="button" className={styles.reset} onClick={() => {setValues(controls.map((control) => control.value)); setPhase(0);}}>Сбросить параметры</button>
    </div>
  );
}
