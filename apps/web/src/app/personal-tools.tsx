"use client";
import { useEffect, useRef, useState } from "react";
import { skillCommand } from "@cosmora/contracts/chat-skills";
import { skillApi } from "./skills/skill-client";
import type { Skill, Detail } from "./skills/skill-model";
import { WorkspaceIcon } from "./workspace-icons";
import styles from "./personal-tools.module.css";

type Turn = { run_id: string | null; role: string; status: string };
type Learning = { scope: string; explicit: boolean };
type Result = { status: string; skill?: Skill };
function preference(key: string) {
  try {
    return window.localStorage.getItem(key) !== "off";
  } catch {
    return false;
  }
}
export function usePersonalTools(
  owner: string,
  scope: string,
  eligible: boolean,
  turns: readonly Turn[]
) {
  const [selection, setSelection] = useState<{ scope: string; items: Skill[] }>({
    scope: "",
    items: []
  });
  const selected = selection.scope === scope ? selection.items : [];
  const [message, setMessage] = useState({ scope: "", text: "" });
  const [setting, setSetting] = useState({ key: "", value: false });
  const pending = useRef(new Map<string, Learning>());
  const key = "kosmora:tool-discovery:v1:" + owner;
  useEffect(() => {
    setSetting({ key, value: preference(key) });
  }, [key]);
  const auto = setting.key === key && setting.value && eligible;
  const notice = message.scope === scope ? message.text : "";
  useEffect(() => {
    for (const [id, job] of pending.current) {
      if (job.scope !== scope || !eligible || (!job.explicit && !auto)) {
        pending.current.delete(id);
        continue;
      }
      const response = turns.find((t) => t.run_id === id && t.role === "assistant");
      if (!response || ["pending", "streaming"].includes(response.status)) continue;
      pending.current.delete(id);
      if (response.status !== "completed") continue;
      void skillApi<Result>("/learn", "POST", { run_id: id, explicit: job.explicit })
        .then((result) => {
          if (result.skill && (result.status === "created" || job.explicit)) {
            setMessage({
              scope,
              text:
                (job.explicit ? "В инструментах" : "Новый навык из опыта") +
                " · " +
                result.skill.name +
                " — откройте «+»."
            });
          } else if (job.explicit) {
            setMessage({
              scope,
              text:
                result.status === "changed"
                  ? "Исходный навык изменился. Выберите его заново."
                  : "Навык не сохранён. Уточните задачу и повторите команду без личных данных."
            });
          }
        })
        .catch(() => {
          setMessage({
            scope,
            text: "Не удалось подтвердить сохранение навыка. Проверьте библиотеку."
          });
        });
    }
  }, [turns, scope, eligible, auto]);
  return {
    selected,
    auto,
    eligible,
    notice,
    dismiss: () => setMessage({ scope, text: "" }),
    toggle: (skill: Skill) => {
      const chosen = selected.some((s) => s.id === skill.id);
      if (!chosen && selected.length >= 3) return;
      setSelection({
        scope,
        items: chosen ? selected.filter((s) => s.id !== skill.id) : [...selected, skill]
      });
    },
    change: (value: boolean) => {
      setSetting({ key, value });
      try {
        window.localStorage.setItem(key, value ? "on" : "off");
      } catch {
        setMessage({ scope, text: "Настройка действует до перезагрузки." });
      }
    },
    accepted: (id: string, content: string, allowed: boolean) => {
      setSelection({ scope, items: [] });
      const explicit = skillCommand(content);
      if (!eligible || !allowed) {
        if (explicit)
          setMessage({
            scope,
            text: "Создание навыков доступно в личном чате без вложений, поиска и действий с текстом."
          });
        return;
      }
      if (!explicit && (!auto || !turns.some((t) => t.role === "user"))) return;
      pending.current.set(id, { scope, explicit });
    }
  };
}
export type PersonalTools = ReturnType<typeof usePersonalTools>;

export function ToolNotice({ tools }: { tools: PersonalTools }) {
  if (!tools.selected.length && !tools.notice) return null;
  return (
    <div className={styles.chips}>
      {tools.selected.map((s) => (
        <button
          type="button"
          key={s.id}
          aria-label={"Убрать инструмент " + s.name}
          onClick={() => tools.toggle(s)}
        >
          <WorkspaceIcon name="skills" />
          <span>{s.name}</span>
          <WorkspaceIcon name="close" />
        </button>
      ))}
      {tools.notice && (
        <div role="status">
          {tools.notice}
          <button type="button" aria-label="Скрыть уведомление о навыке" onClick={tools.dismiss}>
            <WorkspaceIcon name="close" />
          </button>
        </div>
      )}
    </div>
  );
}

export function PersonalMenu({ tools, compose }: { tools: PersonalTools; compose: () => void }) {
  const [items, setItems] = useState<Skill[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void skillApi<{ items: Skill[] }>("")
      .then((r) => {
        if (active) setItems(r.items);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);
  const view = async (s: Skill) => {
    if (detail?.skill.id === s.id) {
      setDetail(null);
      return;
    }
    setLoading(true);
    setError("");
    setDetail(null);
    try {
      const next = await skillApi<Detail>("/" + encodeURIComponent(s.id));
      if (next.skill.current_version !== s.current_version) {
        setError("Версия изменилась. Откройте меню заново.");
        return;
      }
      setDetail(next);
    } catch {
      setError("Навык недоступен. Обновите список.");
    } finally {
      setLoading(false);
    }
  };
  const visible =
    items?.filter((s) =>
      (s.name + " " + s.summary).toLowerCase().includes(query.trim().toLowerCase())
    ) ?? [];
  const chosen = detail && tools.selected.some((s) => s.id === detail.skill.id);
  return (
    <section className={styles.personal} aria-label="Мои инструменты">
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <WorkspaceIcon name="skills" />
        Мои инструменты <small>{items?.length ?? ""}</small>
        <WorkspaceIcon name="arrow" />
      </button>
      {expanded && (
        <div className={styles.body}>
          {tools.eligible && (
            <button type="button" onClick={compose}>
              <WorkspaceIcon name="plus" />
              Создать навык в чате
            </button>
          )}
          {failed ? (
            <span role="alert">Библиотека недоступна</span>
          ) : items === null ? (
            <span role="status">Загружаю…</span>
          ) : items.length === 0 ? (
            <p>
              Попросите «Создай навык сравнения цен». Выбранные инструменты можно объединить в новый
              навык.
            </p>
          ) : (
            <>
              {items.length > 5 && (
                <input
                  type="search"
                  aria-label="Поиск инструментов"
                  placeholder="Поиск по названию"
                  value={query}
                  onChange={(e) => {
                    setDetail(null);
                    setQuery(e.target.value);
                  }}
                />
              )}
              <div className={styles.results}>
                {visible.map((s) => (
                  <button
                    type="button"
                    key={s.id}
                    disabled={loading}
                    onClick={() => void view(s)}
                    aria-expanded={detail?.skill.id === s.id}
                  >
                    <WorkspaceIcon
                      name={tools.selected.some((v) => v.id === s.id) ? "close" : "documents"}
                    />
                    <span>{s.name}</span>
                    <small>v{s.current_version}</small>
                  </button>
                ))}
                {!visible.length && <p>Ничего не найдено</p>}
              </div>
              {loading && <p role="status">Открываю…</p>}
              {error && <p role="alert">{error}</p>}
              {detail && (
                <div className={styles.preview}>
                  <strong>{detail.skill.name}</strong>
                  <p>{detail.skill.summary}</p>
                  <pre>{detail.versions[0]?.instructions}</pre>
                  <button
                    type="button"
                    disabled={!chosen && tools.selected.length >= 3}
                    onClick={() => tools.toggle(detail.skill)}
                  >
                    {chosen
                      ? "Убрать из запроса"
                      : tools.selected.length >= 3
                        ? "Уже выбрано три"
                        : "Применить к следующему запросу"}
                  </button>
                </div>
              )}
            </>
          )}
          {tools.eligible && (
            <label className={styles.switch}>
              <input
                type="checkbox"
                checked={tools.auto}
                onChange={(e) => tools.change(e.target.checked)}
              />
              Создавать навыки по ходу работы
            </label>
          )}
          <p>
            {tools.eligible
              ? "После похожих задач сохраняется способ работы. Вы сами решаете, когда его применить."
              : "В этом чате новые навыки не сохраняются."}
          </p>
          <a target="_blank" rel="noopener noreferrer" href="/skills">
            Управление навыками ↗
          </a>
        </div>
      )}
    </section>
  );
}
