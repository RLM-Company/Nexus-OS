"use client";
import { useState, useEffect } from "react";
import type { StarsOrganizationInput, AutonomyLevel } from "@cosmora/contracts";
import {
  agentLanguages,
  defaultAgentCommunication,
  type AgentCommunication
} from "./agent-communication";
import { permissionLabels, levelNumber } from "./team-graph";
import { WorkspaceIcon } from "../../workspace-icons";
const skills = [
  ["Исследование", "Сопоставляй источники и отмечай расхождения."],
  ["Аналитика", "Проверяй расчёты и показывай допущения."],
  ["Редактура", "Исправляй ошибки и сохраняй стиль автора."],
  ["Разработка", "Проверяй граничные случаи и добавляй тесты."],
  ["Планирование", "Раскладывай задачу на этапы с критериями готовности."],
  ["Дизайн", "Проверяй контраст, иерархию и адаптивность интерфейса."]
] as const;
const mark = "\n\n[Stars · рабочие предпочтения]\n",
  end = "\n[/Stars]";
type App = { id: string; app: string; state: string };
export function AgentControls({
  draft,
  id,
  disabled,
  save
}: {
  draft: StarsOrganizationInput;
  id: string;
  disabled: boolean;
  save: (value: StarsOrganizationInput) => void;
}) {
  const person = draft.participants.find((p) => p.id === id)!;
  const profile = person.agent_profile;
  const source = profile?.instructions ?? "";
  const cut = source.endsWith(end) ? source.lastIndexOf(mark) : -1;
  const lines = cut < 0 ? [] : source.slice(cut + mark.length, -end.length).split("\n");
  const [tags, setTags] = useState(lines);
  const [goal, setGoal] = useState(profile?.goal ?? "");
  const [role, setRole] = useState(profile?.function ?? "");
  const [name, setName] = useState(person.name);
  const [behavior, setBehavior] = useState(profile?.behavior ?? "");
  const [note, setNote] = useState(cut < 0 ? source : source.slice(0, cut));
  const [level, setLevel] = useState(person.autonomy);
  const [initiativePolicy, setInitiativePolicy] = useState(person.initiative_policy ?? "automatic");
  const [communication, setCommunication] = useState<AgentCommunication>(
    profile?.communication ?? defaultAgentCommunication
  );
  const [apps, setApps] = useState<App[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    void fetch("/api/v1/integrations/status", { signal: c.signal, cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const data = (await r.json()) as { connectors?: App[] };
        if (!c.signal.aborted) setApps(data.connectors ?? []);
      })
      .catch(() => {
        if (!c.signal.aborted) setFailed(true);
      });
    return () => c.abort();
  }, []);
  if (!profile) return <p>Настройки доступны для ИИ-агентов.</p>;
  const instructions = note + (tags.length ? mark + tags.join("\n") + end : "");
  const toggle = (label: string, tag: string) => (
    <button
      type="button"
      key={tag}
      title={tag}
      aria-pressed={tags.includes(tag)}
      onClick={() => setTags(tags.includes(tag) ? tags.filter((x) => x !== tag) : [...tags, tag])}
    >
      {tags.includes(tag) && <WorkspaceIcon name="check" />}
      {label}
    </button>
  );
  const appTag = (app: App) => "При наличии доступа используй " + app.app + ".";
  return (
    <div className="agent-kit">
      <label>
        Имя
        <input
          maxLength={120}
          value={name}
          disabled={disabled}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        Индивидуальная цель
        <textarea
          disabled={disabled}
          rows={3}
          maxLength={1000}
          value={goal}
          placeholder="Какой результат должен получить агент?"
          onChange={(event) => setGoal(event.target.value)}
        />
        <small>
          Цель учитывается в новых поручениях Work. Она не запускает работу и не меняет доступ.
        </small>
      </label>
      <label>
        Описание и характер
        <textarea
          maxLength={2000}
          rows={3}
          value={behavior}
          disabled={disabled}
          onChange={(e) => setBehavior(e.target.value)}
        />
      </label>
      <label>
        Роль
        <input maxLength={120} value={role} onChange={(e) => setRole(e.target.value)} />
      </label>
      <label>
        <span className="level26">
          Автономность <b>{level}</b>
        </span>
        <input
          aria-label="Автономность агента"
          aria-valuetext={level + " · " + permissionLabels[levelNumber(level)]}
          style={{
            background:
              "linear-gradient(90deg,#9772ff,#cfbbff " +
              (levelNumber(level) * 100) / 6 +
              "%,#ffffff20 " +
              (levelNumber(level) * 100) / 6 +
              "%)"
          }}
          type="range"
          min={0}
          max={6}
          value={levelNumber(level)}
          onChange={(e) => setLevel(("A" + e.target.value) as AutonomyLevel)}
        />
        <small>
          {permissionLabels[levelNumber(level)]}. Действуют ограничения команды и должности.
        </small>
      </label>
      <label>
        Инициативы по расписанию
        <select
          value={initiativePolicy}
          disabled={disabled}
          onChange={(e) => setInitiativePolicy(e.target.value as typeof initiativePolicy)}
        >
          <option value="disabled">Запрещены</option>
          <option value="manual">Только предложения на проверку</option>
          <option value="automatic">Допуск автоматической оценки</option>
        </select>
        <small>
          Это дополнительное ограничение. Автоматическая оценка требует A4, подтверждённого допуска
          проекта и лимита запусков.
        </small>
      </label>
      <strong>Манера общения агента</strong>
      <label>
        Предпочитаемый язык
        <select
          value={communication.language ?? "auto"}
          disabled={disabled}
          onChange={(e) =>
            setCommunication({
              ...communication,
              language: e.target.value as NonNullable<AgentCommunication["language"]>
            })
          }
        >
          {Object.entries(agentLanguages).map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
      </label>
      <label>
        Тон
        <select
          value={communication.tone}
          disabled={disabled}
          onChange={(e) =>
            setCommunication({
              ...communication,
              tone: e.target.value as AgentCommunication["tone"]
            })
          }
        >
          <option value="neutral">Нейтральный</option>
          <option value="friendly">Дружелюбный</option>
          <option value="professional">Профессиональный</option>
          <option value="direct">Прямой</option>
          <option value="analytic">Аналитический</option>
          <option value="creative">Творческий</option>
          <option value="ironic">Умеренно ироничный</option>
        </select>
      </label>
      <label>
        Подробность
        <select
          value={communication.verbosity}
          disabled={disabled}
          onChange={(e) =>
            setCommunication({
              ...communication,
              verbosity: e.target.value as AgentCommunication["verbosity"]
            })
          }
        >
          <option value="concise">Кратко</option>
          <option value="balanced">Сбалансированно</option>
          <option value="detailed">Подробно</option>
        </select>
      </label>
      <label>
        Обращение
        <select
          value={communication.address}
          disabled={disabled}
          onChange={(e) =>
            setCommunication({
              ...communication,
              address: e.target.value as AgentCommunication["address"]
            })
          }
        >
          <option value="auto">По контексту</option>
          <option value="informal">На «ты»</option>
          <option value="formal">На «вы»</option>
        </select>
      </label>
      <label>
        Эмодзи
        <select
          value={communication.emoji}
          disabled={disabled}
          onChange={(e) =>
            setCommunication({
              ...communication,
              emoji: e.target.value as AgentCommunication["emoji"]
            })
          }
        >
          <option value="none">Не использовать</option>
          <option value="moderate">Умеренно</option>
        </select>
      </label>
      <small>
        Эти параметры меняют только манеру формулировок, но не полномочия, навыки или автономность
        агента.
      </small>
      <label>
        Инструкции
        <textarea
          rows={3}
          placeholder="Как агенту выполнять задачи?"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <strong>
        Навыки · {skills.filter(([k]) => tags.some((t) => t.startsWith(k + " · "))).length}
      </strong>
      <div>{skills.map(([name, text]) => toggle(name, name + " · " + text))}</div>
      <strong>Интеграции</strong>
      <div>
        {apps?.filter((a) => a.state === "connected").map((a) => toggle(a.app, appTag(a)))}
        {tags
          .filter(
            (t) =>
              !skills.some(([k]) => t.startsWith(k + " · ")) &&
              !apps?.some((a) => a.state === "connected" && appTag(a) === t)
          )
          .map((t) => toggle(t, t))}
      </div>
      <small>
        {failed
          ? "Не удалось загрузить подключения. "
          : !apps
            ? "Проверяю подключения… "
            : !apps.some((a) => a.state === "connected")
              ? "Нет подключённых сервисов. "
              : ""}
        Выбор дополняет инструкции агента. Права на сервисы выдаются отдельно.
      </small>
      {instructions.length > 8000 && (
        <small>Сократите инструкции на {instructions.length - 8000} зн.</small>
      )}
      <button
        className="button primary"
        disabled={
          disabled || !name.trim() || !role.trim() || !behavior.trim() || instructions.length > 8000
        }
        onClick={() =>
          save({
            ...draft,
            participants: draft.participants.map((p) =>
              p.id !== id
                ? p
                : {
                    ...person,
                    name: name.trim(),
                    autonomy: level,
                    initiative_policy: initiativePolicy,
                    agent_profile: {
                      ...profile,
                      function: role.trim(),
                      goal: goal.trim(),
                      behavior: behavior.trim(),
                      instructions,
                      communication
                    }
                  }
            )
          })
        }
      >
        Сохранить параметры
      </button>
    </div>
  );
}
