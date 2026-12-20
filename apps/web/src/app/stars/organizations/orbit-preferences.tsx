import { useState, type ReactNode } from "react";
import { Face, skies, type Look } from "./cosmos";
import { Stardust } from "./stardust";
import { WorkspaceIcon } from "../../workspace-icons";

export function Preferences({
  palette,
  select,
  options,
  update,
  again,
  actors,
  children,
  dirty
}: {
  palette: string;
  select: (id: string) => void;
  options: { motion: boolean; names: boolean; paths: boolean };
  update: (id: "names" | "motion" | "paths", value: boolean) => void;
  again: () => void;
  actors: Look[];
  children: ReactNode;
  dirty: boolean;
}) {
  const [tab, setTab] = useState(0);
  return (
    <div className="sky-prefs">
      <nav className="prefs-nav" aria-label="Разделы настроек">
        {["Оформление", "Команда", "Управление"].map((t, i) => (
          <button key={t} aria-pressed={tab === i} onClick={() => setTab(i)}>
            {t}
            {i === 1 && dirty ? " •" : ""}
          </button>
        ))}
      </nav>
      <div hidden={tab !== 0}>
        <div className="live-space">
          <Stardust x={0} y={0} />
          <div className="scene-name">
            <small>Фон карты</small>
            <h2>{skies.find(([id]) => id === palette)?.[1]}</h2>
          </div>
          <div className="preview-stars">
            {options.paths && (
              <svg viewBox="0 0 260 170" preserveAspectRatio="none">
                <path d="M66 94Q139 40 198 60" />
              </svg>
            )}
            {actors.map((look, i) => (
              <span key={i}>
                <Face look={look} />
              </span>
            ))}
          </div>
        </div>
        <div className="sky-strips">
          {skies.map(([id, name]) => (
            <button
              type="button"
              aria-label={name}
              key={id}
              data-sky={id}
              onClick={() => select(id)}
              aria-pressed={palette === id}
            >
              <i />
              {palette === id && <WorkspaceIcon name="check" />}
              {name}
            </button>
          ))}
        </div>
        {(
          [
            ["motion", "Анимация", "Движение персонажей, орбит и световых сигналов"],
            ["names", "Подписи агентов", "Имена и роли на карте"],
            ["paths", "Связи", "Линии между участниками команды"]
          ] as const
        ).map(([id, title, sub]) => (
          <button
            className="space-switch"
            role="switch"
            aria-checked={options[id]}
            key={id}
            onClick={() => update(id, !options[id])}
          >
            <span>
              {title}
              <small>{sub}</small>
            </span>
            <i />
          </button>
        ))}
      </div>
      <div hidden={tab !== 1} className="team-prefs">
        {children}
      </div>
      <div hidden={tab !== 2} className="guide-prefs">
        <button className="replay" onClick={again}>
          <Face look={{ skin: "violet", mood: "wink" }} />
          <span>
            Полетать с Косморой<small>Повторить знакомство со Stars</small>
          </span>
          <WorkspaceIcon name="arrow" />
        </button>
        {[
          ["Добавить агента", "Дважды нажмите на фон"],
          ["Действия с агентом", "Правый клик или долгое нажатие"],
          ["Создать связь", "Shift + перетаскивание между агентами"],
          ["Переместить карту", "Потяните за свободное место"],
          ["Приблизить или отдалить", "Колесо мыши или жест двумя пальцами"],
          ["Показать всех", "Клавиша 0"],
          ["Скрыть меню", "Потяните его край влево"]
        ].map(([a, b]) => (
          <p key={a}>
            <b>{a}</b>
            {b}
          </p>
        ))}
      </div>
    </div>
  );
}
