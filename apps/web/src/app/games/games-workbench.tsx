"use client";

import { useState } from "react";
import { SitesWorkbench } from "../sites/sites-workbench";
import styles from "../sites/sites.module.css";
import { FormaWorkbench } from "../forma/forma-workbench";

export function GamesWorkbench(props: {
  projects: { id: string; title: string; status: string }[];
  initialProjectId: string | null;
  onProjectsChanged?: () => void;
}) {
  const [kind, setKind] = useState<"game_project" | "game" | "model">("game_project");
  const [project, setProject] = useState(props.initialProjectId ?? props.projects[0]?.id ?? "");
  return (
    <div className={styles.root}>
      <div className={styles.toolbar} role="group" aria-label="Режим разработки игр">
        <button
          type="button"
          aria-pressed={kind === "game_project"}
          onClick={() => setKind("game_project")}
        >
          Разработка игры
        </button>
        <button type="button" aria-pressed={kind === "game"} onClick={() => setKind("game")}>
          Готовые механики
        </button>
        <button type="button" aria-pressed={kind === "model"} onClick={() => setKind("model")}>
          3D-модели
        </button>
      </div>
      {kind === "model" ? (
        <>
          <label>
            Проект модели
            <select value={project} onChange={(event) => setProject(event.target.value)}>
              {props.projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
          </label>
          {project ? (
            <FormaWorkbench key={project} scope={"games:" + project} />
          ) : (
            <p>Создайте проект, чтобы сохранить версии модели.</p>
          )}
        </>
      ) : (
        <SitesWorkbench key={kind} {...props} kind={kind} />
      )}
    </div>
  );
}
