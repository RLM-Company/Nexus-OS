"use client";

import { useEffect, useState, type ReactNode } from "react";
import styles from "./stars.module.css";
import { STARS_MAP_PAGE_SIZE, starsMapPage } from "./stars-map-paging";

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
  const [view, setView] = useState<"planets" | "list">("planets");
  const [offset, setOffset] = useState<number | null>(null);
  // A new selection follows the agent even if the user had paged elsewhere;
  // the explicit page then becomes the stable anchor until the next selection.
  useEffect(() => setOffset(null), [selected]);
  const label = query.trim().toLocaleLowerCase();
  const matches = agents.filter((agent) =>
    [agent.id, agent.title, roles[agent.role], agent.detail].some((value) =>
      value?.toLocaleLowerCase().includes(label)
    )
  );
  const current = agents.find((agent) => agent.id === selected);
  const selectedIndex = matches.findIndex((agent) => agent.id === selected);
  const { first, last, page, pages } = starsMapPage({
    count: matches.length,
    selectedIndex,
    offset
  });

  return (
    <section aria-label="Карта команды" className={styles.workspaceMap}>
      <h2>Карта команды</h2>
      {agents.length > 1 && (
        <button
          type="button"
          role="switch"
          aria-checked={view === "list"}
          onClick={() => setView(view === "planets" ? "list" : "planets")}
        >
          {view === "planets" ? "Компактный список" : "Планеты"}
        </button>
      )}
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
      <div className={styles.map} data-view={view}>
        {matches.slice(first, last).map((agent) => (
          <button
            key={agent.id}
            type="button"
            className={styles.agent}
            data-role={agent.role}
            data-status={agent.status}
            data-view={view}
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
      {matches.length > STARS_MAP_PAGE_SIZE && (
        <nav aria-label="Страницы карты" className={styles.mapPages}>
          <button type="button" disabled={page === 0} onClick={() => setOffset(page - 1)}>
            Назад
          </button>
          <span>
            {first + 1}–{last} из {matches.length} · {page + 1}/{pages}
          </span>
          <button type="button" disabled={page + 1 >= pages} onClick={() => setOffset(page + 1)}>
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
