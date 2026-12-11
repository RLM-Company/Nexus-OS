"use client";
import { useState } from "react";
import { parseGameProjectV2, type GameEntity2D } from "@cosmora/contracts/game-project-v2";
import styles from "./game-source.module.css";
export function GameSceneLayout({
  content,
  sceneId,
  disabled,
  onChange
}: {
  content: string;
  sceneId: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [selected, setSelected] = useState(""),
    [error, setError] = useState("");
  const project = (() => {
    try {
      return parseGameProjectV2(content);
    } catch {
      return null;
    }
  })();
  const scene = project?.scenes.find((s) => s.id === sceneId);
  if (!project || !scene) return null;
  const entities = scene.entities ?? [],
    item = entities.find((e) => e.id === selected) ?? entities[0];
  const apply = (next: GameEntity2D[]) => {
    try {
      const json = JSON.stringify(
        {
          ...project,
          scenes: project.scenes.map((s) => (s.id === sceneId ? { ...s, entities: next } : s))
        },
        null,
        2
      );
      parseGameProjectV2(json);
      onChange(json);
      setError("");
    } catch {
      setError("Объект выходит за границы 800 × 500 или превышен лимит проекта.");
    }
  };
  const edit = (patch: Partial<GameEntity2D>) => {
    if (item) apply(entities.map((e) => (e.id === item.id ? { ...e, ...patch } : e)));
  };
  return (
    <section aria-label="Визуальная карта 2D-сцены">
      <h4>Карта объектов 2D</h4>
      <svg role="img" aria-label="План уровня" className={styles.worldMap} viewBox="0 0 800 500">
        <rect width="800" height="500" fill="#19222e" />
        {entities.map((e) => (
          <rect
            key={e.id}
            x={e.x}
            y={e.y}
            width={e.width}
            height={e.height}
            fill={e.color}
            stroke={item?.id === e.id ? "#ffffff" : "#000000"}
            strokeWidth="3"
            onClick={() => setSelected(e.id)}
          />
        ))}
      </svg>
      <button
        type="button"
        disabled={disabled || entities.length >= 64}
        onClick={() => {
          const id = "entity-" + crypto.randomUUID().slice(0, 8);
          apply([
            ...entities,
            { id, x: 100, y: 100, width: 50, height: 50, color: "#a9c5ff", kind: "decor" }
          ]);
          setSelected(id);
        }}
      >
        Добавить объект
      </button>
      {item && (
        <>
          <label>
            Объект
            <select
              value={item.id}
              disabled={disabled}
              onChange={(e) => setSelected(e.target.value)}
            >
              {entities.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.kind} · {e.id}
                </option>
              ))}
            </select>
          </label>
          <label>
            Тип
            <select
              aria-label="Тип"
              value={item.kind}
              disabled={disabled}
              onChange={(e) => edit({ kind: e.target.value as GameEntity2D["kind"] })}
            >
              <option value="player">Игрок</option>
              <option value="obstacle">Препятствие</option>
              <option value="goal">Цель</option>
              <option value="decor">Декорация</option>
            </select>
          </label>
          {(["x", "y", "width", "height"] as const).map((key) => (
            <label key={key}>
              {key}
              <input
                type="number"
                value={item[key]}
                disabled={disabled}
                onChange={(e) => {
                  if (e.target.value !== "") edit({ [key]: Number(e.target.value) });
                }}
              />
            </label>
          ))}
          <label>
            Цвет объекта
            <input
              type="color"
              value={item.color}
              disabled={disabled}
              onChange={(e) => edit({ color: e.target.value })}
            />
          </label>
          <button
            type="button"
            disabled={disabled}
            onClick={() => apply(entities.filter((e) => e.id !== item.id))}
          >
            Удалить объект
          </button>
        </>
      )}
      <small>
        Данные доступны game.js через game.getScene(id).entities. Логика движения и взаимодействий
        задаётся кодом игры.
      </small>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
