"use client";
import { useState } from "react";
import { parseGameProjectV2, type GameWorld } from "@cosmora/contracts/game-project-v2";
import styles from "./game-source.module.css";
export const DEFAULT_WORLD: GameWorld = {
  player: { x: -7, z: -7 },
  goal: { x: 7, z: 7 },
  obstacles: [{ id: "wall-1", x: 0, z: 0, width: 4, depth: 2, height: 1.6, color: "#64748b" }],
  speed: 3,
  floor: "#334155"
};
export function GameWorldEditor({
  content,
  disabled,
  onChange
}: {
  content: string;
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
  if (!project) return null;
  const world = project.world;
  const apply = (value: GameWorld) => {
    try {
      const next = JSON.stringify(
        { ...project, world: value, launch: { runtime: "web3d_sandbox", auto_start: false } },
        null,
        2
      );
      parseGameProjectV2(next);
      onChange(next);
      setError("");
    } catch {
      setError("Позиция или размеры недопустимы: проверьте коллизии и границы.");
    }
  };
  const item = world?.obstacles.find((o) => o.id === selected) ?? world?.obstacles[0];
  return (
    <section aria-label="Редактор игрового мира">
      <h3>Игровой мир 3D</h3>
      {!world ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            if (
              window.confirm(
                "Добавить игровой мир с управлением и коллизиями? 2D-исходники сохранятся, но не будут исполняться в 3D."
              )
            )
              apply(DEFAULT_WORLD);
          }}
        >
          Создать мир
        </button>
      ) : (
        <>
          <svg
            className={styles.worldMap}
            viewBox="-10 -10 20 20"
            aria-label="Карта уровня"
            role="img"
          >
            <rect x="-9.5" y="-9.5" width="19" height="19" fill={world.floor} />
            {world.obstacles.map((o) => (
              <rect
                key={o.id}
                x={o.x - o.width / 2}
                y={o.z - o.depth / 2}
                width={o.width}
                height={o.depth}
                fill={o.color}
                stroke={item?.id === o.id ? "#fff" : "#000"}
                strokeWidth=".08"
              />
            ))}
            <circle cx={world.player.x} cy={world.player.z} r=".35" fill="#f8d36a" />
            <circle cx={world.goal.x} cy={world.goal.z} r=".35" fill="#86efac" />
          </svg>
          <label>
            Препятствие
            <select
              value={item?.id ?? ""}
              disabled={disabled}
              onChange={(e) => setSelected(e.target.value)}
            >
              {world.obstacles.map((o) => (
                <option key={o.id}>{o.id}</option>
              ))}
            </select>
          </label>
          {item && (
            <>
              {(["x", "z", "width", "depth", "height"] as const).map((key) => (
                <label key={key}>
                  {key}
                  <input
                    type="number"
                    step=".5"
                    value={item[key]}
                    disabled={disabled}
                    onChange={(e) => {
                      if (e.target.value !== "")
                        apply({
                          ...world,
                          obstacles: world.obstacles.map((o) =>
                            o.id === item.id ? { ...o, [key]: Number(e.target.value) } : o
                          )
                        });
                    }}
                  />
                </label>
              ))}
              <label>
                Цвет
                <input
                  type="color"
                  value={item.color}
                  disabled={disabled}
                  onChange={(e) =>
                    apply({
                      ...world,
                      obstacles: world.obstacles.map((o) =>
                        o.id === item.id ? { ...o, color: e.target.value } : o
                      )
                    })
                  }
                />
              </label>
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  apply({ ...world, obstacles: world.obstacles.filter((o) => o.id !== item.id) })
                }
              >
                Удалить препятствие
              </button>
            </>
          )}
          <button
            type="button"
            disabled={disabled || world.obstacles.length >= 32}
            onClick={() => {
              const id = "wall-" + crypto.randomUUID().slice(0, 8);
              apply({
                ...world,
                obstacles: [
                  ...world.obstacles,
                  { id, x: 0, z: 0, width: 1, depth: 1, height: 1, color: "#64748b" }
                ]
              });
              setSelected(id);
            }}
          >
            Добавить препятствие
          </button>
          {(["player", "goal"] as const).map((key) => (
            <fieldset key={key}>
              <legend>{key === "player" ? "Игрок" : "Цель"}</legend>
              {(["x", "z"] as const).map((axis) => (
                <label key={axis}>
                  {axis}
                  <input
                    type="number"
                    step=".5"
                    value={world[key][axis]}
                    disabled={disabled}
                    onChange={(e) => {
                      if (e.target.value !== "")
                        apply({
                          ...world,
                          [key]: { ...world[key], [axis]: Number(e.target.value) }
                        });
                    }}
                  />
                </label>
              ))}
            </fieldset>
          ))}
          <label>
            Скорость
            <input
              type="range"
              min="1"
              max="6"
              step=".5"
              value={world.speed}
              disabled={disabled}
              onChange={(e) => apply({ ...world, speed: Number(e.target.value) })}
            />
          </label>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              if (window.confirm("Удалить игровой мир? Исходники и модель сохранятся.")) {
                const next = { ...project };
                delete next.world;
                onChange(JSON.stringify(next, null, 2));
              }
            }}
          >
            Удалить игровой мир
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
