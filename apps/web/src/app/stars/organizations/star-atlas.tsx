"use client";
import { useState } from "react";
import { Companion } from "../../companion";
import { WorkspaceIcon } from "../../workspace-icons";

const crew = [
  [
    "Космора",
    "Менеджер",
    "Распределяет задачи между агентами и собирает общий отчёт.",
    "cosmora",
    50,
    50
  ],
  [
    "Вега",
    "Исследователь",
    "Находит источники, проверяет факты и передаёт выводы команде.",
    "research",
    21,
    24
  ],
  ["Атлас", "Разработчик", "Собирает прототип и проверяет изменения в коде.", "code", 78, 22],
  ["Лира", "Дизайнер", "Создаёт визуальный стиль и иллюстрации для проекта.", "images", 80, 72],
  ["Орион", "Аналитик", "Сравнивает показатели и готовит таблицы для отчёта.", "files", 20, 74]
] as const;
export function StarAtlas() {
  const [active, setActive] = useState(0);
  const [links, setLinks] = useState(true);
  const agent = crew[active] ?? crew[0];
  return (
    <section className="atlas" aria-label="Пример карты Stars">
      <div className="atlas-field" data-links={links}>
        <div className="atlas-tools">
          <span>Демо · 5 агентов</span>
          <button type="button" aria-pressed={links} onClick={() => setLinks(!links)}>
            Связи
          </button>
        </div>
        <svg className="orbits" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {Array.from({ length: 170 }, (_, i) => (
            <circle
              key={i}
              cx={(i * 73.9 + i * i * 0.78) % 100}
              cy={(i * 41.7 + i * i * 0.03) % 100}
              r={i % 8 === 0 ? 0.19 : 0.09}
              fill="white"
              opacity={0.2 + (i % 7) * 0.1}
            />
          ))}
          <g fill="none" stroke="#cebaff42" strokeWidth=".14">
            {[19, 35, 44, 55].map((r) => (
              <ellipse key={r} cx="50" cy="50" rx={r} ry={r * 0.91} transform="rotate(-24 50 50)" />
            ))}
          </g>
          {crew.slice(1).map(([name, , , , x, y], i) => (
            <g key={name} className="beam" data-lit={active === i + 1 || !active}>
              <line x1="50" y1="50" x2={x} y2={y} strokeWidth=".26" stroke="#dac2ff" />
              <line
                x1="50"
                y1="50"
                x2={x}
                y2={y}
                strokeWidth=".52"
                stroke="white"
                strokeDasharray=".6 25"
                strokeLinecap="round"
              />
            </g>
          ))}
        </svg>
        {crew.map(([name, role, , icon, x, y], i) => (
          <button
            type="button"
            key={name}
            className="planet"
            style={{ left: x + "%", top: y + "%" }}
            aria-pressed={active === i}
            onClick={() => setActive(i)}
          >
            <span>{i === 0 ? <Companion /> : <WorkspaceIcon name={icon} />}</span>
            <b>{name}</b>
            <small>{role}</small>
          </button>
        ))}
      </div>
      <aside aria-live="polite">
        <div key={active}>
          <small>Роль в команде</small>
          <h2>{agent[0]}</h2>
          <strong>{agent[1]}</strong>
          <p>{agent[2]}</p>
        </div>
        <a href="#teams">Мои организации ↓</a>
      </aside>
    </section>
  );
}
