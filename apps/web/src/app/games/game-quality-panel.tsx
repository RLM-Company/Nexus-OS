"use client";
import { useState } from "react";
import { readGameSources } from "./game-project-sources";
import { worldGridReachable } from "@cosmora/contracts/game-project-v2";
import { gameSourceVersion } from "./game-error-diagnostic";
import styles from "./game-source.module.css";
export function inspectGameProject(content: string): string[] {
  const project = readGameSources(content),
    warnings: string[] = [];
  const js = project.files.find((f) => f.name === "game.js")?.content ?? "";
  if (project.v2?.world) {
    if (!worldGridReachable(project.v2.world))
      warnings.push("Сетка не нашла путь от игрока к цели. Проверьте препятствия.");
  } else if (project.v2?.launch.runtime === "web3d_sandbox") {
    if (project.v2.model?.format !== "obj-lite")
      warnings.push("Нет поддерживаемой OBJ-lite модели для статического обзора.");
    warnings.push("Это просмотр модели, не игровой мир.");
  } else {
    if (!/game\s*\.\s*onUpdate\s*=/.test(js))
      warnings.push("Не найден явный обработчик game.onUpdate. Проверьте механику при запуске.");
    if (/\b(?:fetch|XMLHttpRequest|WebSocket|importScripts|document|localStorage)\b/.test(js))
      warnings.push(
        "Найдены обращения к недоступным сетевым/DOM API; это эвристика, проверьте запуск."
      );
  }
  if (
    project.v2?.assets.some(
      (a) => a.media_type.startsWith("image/") && a.data_base64.length > 87384
    )
  )
    warnings.push("Есть изображения больше 64 КиБ; проверьте нагрузку декодирования.");
  return warnings;
}
export function GameQualityPanel({ content }: { content: string }) {
  const [report, setReport] = useState<{
      source: string;
      warnings: string[];
      version: string;
    } | null>(null),
    [error, setError] = useState("");
  const current = report?.source === content ? report : null;
  return (
    <section className={styles.scenePanel} aria-label="Проверка игрового проекта">
      <h3>Диагностика проекта</h3>
      <button
        type="button"
        onClick={() => {
          try {
            setReport({
              source: content,
              warnings: inspectGameProject(content),
              version: gameSourceVersion(content)
            });
            setError("");
          } catch {
            setReport(null);
            setError("Пакет не проходит проверку структуры или лимитов.");
          }
        }}
      >
        Проверить игру
      </button>
      {current && (
        <>
          <p role="status">
            {current.warnings.length
              ? "Замечаний: " + current.warnings.length
              : "Структура и локальные правила проверены."}{" "}
            · {current.version}
          </p>
          <ul>
            {current.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </>
      )}
      {report && !current && <p>Исходник изменился. Повторите проверку.</p>}
      {error && <p role="alert">{error}</p>}
      <small>
        Эвристика исходников и сетки, не автоматическая гарантия качества механик, FPS или
        безопасности.
      </small>
    </section>
  );
}
