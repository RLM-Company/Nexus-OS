"use client";

import { useState, type ReactNode } from "react";
import styles from "./stars.module.css";

export type MapAgent = {
  id: string;
  title: string;
  role: "manager" | "executor" | "senior";
  status: string;
  detail?: string;
};

const roles = { manager: "Менеджер", executor: "Исполнитель", senior: "Проверяющий" };
const statuses: Record<string, string> = {
  assigned: "Назначено",
  pending: "Ожидает запуска",
  blocked: "Ожидает решения или зависимости",
  running: "В работе",
  working: "В работе",
  waiting: "Ожидает",
  awaiting_approval: "Требует решения",
  awaiting_owner_run: "Ожидает подтверждения запуска",
  paused: "На паузе",
  completed: "Завершено",
  failed: "Ошибка",
  cancelled: "Отменено",
  replaced: "Заменён"
};
export const starsStatus = (status: string) => statuses[status] ?? status;

export function StarsMap({
  agents,
  dependencies,
  selected,
  onSelect,
  children
}: {
  agents: readonly MapAgent[];
  dependencies: Readonly<Record<string, readonly string[]>>;
  selected: string | null;
  onSelect: (id: string) => void;
  children?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState<number | null>(null);
  const label = query.trim().toLocaleLowerCase();
  const matches = agents.filter((agent) =>
    [agent.id, agent.title, roles[agent.role], agent.detail].some((value) =>
      value?.toLocaleLowerCase().includes(label)
    )
  );
  const current = agents.find((agent) => agent.id === selected);
  const pageSize = 12;
  const selectedOffset =
    Math.floor(
      Math.max(
        0,
        matches.findIndex((agent) => agent.id === selected)
      ) / pageSize
    ) * pageSize;
  const first = Math.min(
    offset ?? selectedOffset,
    Math.floor(Math.max(0, matches.length - 1) / pageSize) * pageSize
  );

  return (
    <section aria-label="Карта команды" className={styles.workspaceMap}>
      <h2>Карта команды</h2>
      {agents.length > 0 ? (
        <label>
          Поиск по карте
          <input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setOffset(0);
            }}
          />
        </label>
      ) : (
        <p>В этой миссии пока нет назначенных участников.</p>
      )}
      <div className={styles.map}>
        {matches.slice(first, first + pageSize).map((agent) => (
          <button
            key={agent.id}
            type="button"
            className={styles.agent}
            data-role={agent.role}
            data-status={agent.status}
            aria-pressed={selected === agent.id}
            onClick={() => onSelect(agent.id)}
          >
            <strong>{agent.title}</strong>
            <span>{roles[agent.role]}</span>
            <small>{starsStatus(agent.status)}</small>
          </button>
        ))}
      </div>
      {agents.length > 0 && !matches.length && <p>По этому запросу участников нет.</p>}
      {matches.length > pageSize && (
        <nav aria-label="Страницы карты" className={styles.mapPages}>
          <button type="button" disabled={first === 0} onClick={() => setOffset(first - pageSize)}>
            Назад
          </button>
          <span>
            {first + 1}–{Math.min(first + pageSize, matches.length)} из {matches.length}
          </span>
          <button
            type="button"
            disabled={first + pageSize >= matches.length}
            onClick={() => setOffset(first + pageSize)}
          >
            Далее
          </button>
        </nav>
      )}
      {current && (
        <section className={styles.work} aria-label="Работа выбранного участника">
          <h3>{current.title}</h3>
          {current.detail && <p>{current.detail}</p>}
          {!!dependencies[current.id]?.length && (
            <p>
              Зависимости ·{" "}
              {dependencies[current.id]!.map(
                (id) => agents.find((agent) => agent.id === id)?.title ?? id
              ).join(", ")}
            </p>
          )}
          {children}
        </section>
      )}
    </section>
  );
}
