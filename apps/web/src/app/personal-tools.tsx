"use client";
import { useEffect, useRef, useState } from "react";
import { skillCommand } from "@cosmora/contracts/chat-skills";
import { suggestTools, type Insight } from "./tool-suggestions";
import { skillApi, writeSkillVersion, SkillApiError } from "./skills/skill-client";
import { SkillOrigin } from "./skills/skill-origin";
import type { Skill, Detail } from "./skills/skill-model";
import { WorkspaceIcon } from "./workspace-icons";
import styles from "./personal-tools.module.css";

type Turn = { run_id: string | null; role: string; status: string };
type Learning = { scope: string; explicit: boolean; chat: string };
type Receipt = { run: string; chat: string; until: number };
// Only explicit requests waiting for the assistant. Never store drafts or replay a chat POST.
function outstanding(owner: string, add?: Receipt, remove?: string): Receipt[] {
  if (owner === "pending" || owner === "memory") return [];
  try {
    const key = "kosmora:pending-skill:v1:" + owner;
    const raw: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    const entries: unknown[] = Array.isArray(raw) ? raw : [];
    const list: Receipt[] = [];
    for (const entry of entries.slice(-8)) {
      if (
        !entry ||
        typeof entry !== "object" ||
        !("run" in entry) ||
        !("chat" in entry) ||
        !("until" in entry)
      )
        continue;
      const { run, chat, until } = entry;
      if (
        typeof run === "string" &&
        typeof chat === "string" &&
        typeof until === "number" &&
        until > Date.now() &&
        run !== remove &&
        run !== add?.run
      )
        list.push({ run, chat, until });
    }
    if (add) list.push(add);
    const latest = list.slice(-8);
    if (latest.length) sessionStorage.setItem(key, JSON.stringify(latest));
    else sessionStorage.removeItem(key);
    return latest;
  } catch {
    return [];
  }
}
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
  turns: readonly Turn[],
  draft: string,
  chatId: string | null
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
    if (!chatId || !eligible) return;
    for (const entry of outstanding(owner)) {
      if (entry.chat === chatId)
        pending.current.set(entry.run, { scope, explicit: true, chat: chatId });
    }
  }, [chatId, scope, owner, eligible]);
  useEffect(() => {
    for (const [id, job] of pending.current) {
      if (job.scope !== scope || !eligible || (!job.explicit && !auto)) {
        pending.current.delete(id);
        continue;
      }
      if (job.chat !== chatId) continue;
      const response = turns.find((t) => t.run_id === id && t.role === "assistant");
      if (!response || ["pending", "streaming"].includes(response.status)) continue;
      pending.current.delete(id);
      if (job.explicit) outstanding(owner, undefined, id);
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
  }, [turns, scope, eligible, auto, owner, chatId]);
  return {
    selected,
    scope,
    draft,
    chatId,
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
    accepted: (chat: string, id: string, content: string, allowed: boolean) => {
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
      if (explicit) outstanding(owner, { run: id, chat, until: Date.now() + 30 * 60_000 });
      pending.current.set(id, { scope, explicit, chat });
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
  const [reports, setReports] = useState<Insight[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState("");
  useEffect(() => {
    if (!expanded || !tools.chatId || !tools.eligible) return;
    let active = true;
    void skillApi<{ items: Insight[] }>("/insights/" + encodeURIComponent(tools.chatId))
      .then((r) => {
        if (active) {
          setReports(r.items);
          setUnavailable(false);
        }
      })
      .catch(() => {
        if (active) setUnavailable(true);
      });
    return () => {
      active = false;
    };
  }, [expanded, tools.chatId, tools.eligible]);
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
    setSaved("");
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
  const suggestions = query.trim() ? [] : suggestTools(tools.draft, items ?? [], reports);
  const ranked = [
    ...suggestions.map((v) => v.skill),
    ...(items ?? []).filter((s) => !suggestions.some((v) => v.skill.id === s.id))
  ];
  const visible = ranked.filter((s) =>
    (s.name + " " + s.summary).toLowerCase().includes(query.trim().toLowerCase())
  );
  const chosen = detail && tools.selected.some((s) => s.id === detail.skill.id);
  const stats = detail ? reports.filter((r) => r.skill_id === detail.skill.id) : [];
  const current = stats.find((r) => r.version === detail?.skill.current_version);
  const previous = stats.find((r) => r.version === (detail?.skill.current_version ?? 0) - 1);
  const rule = detail?.versions.find((v) => v.version === detail.skill.current_version);
  const older = detail?.versions.find((v) => v.version === detail.skill.current_version - 1);
  const commitRevision = async (restore: boolean) => {
    if (!detail || !rule || saving) return;
    const proposed = restore
      ? older
      : current?.addition
        ? {
            name: rule.name,
            summary: rule.summary,
            instructions: rule.instructions + "\n" + current.addition
          }
        : null;
    if (!proposed) return;
    setSaving(true);
    setError("");
    setSaved("");
    try {
      const updated = await writeSkillVersion(
        detail.skill.id,
        rule.version,
        proposed,
        restore ? older?.version : undefined
      );
      setItems(
        (before) => before?.map((s) => (s.id === updated.skill.id ? updated.skill : s)) ?? null
      );
      setDetail(updated);
      if (chosen) tools.toggle(detail.skill);
      setSaved(
        (restore ? "Восстановлена v" + older?.version + " как v" : "Сохранена v") +
          updated.skill.current_version +
          ". Выберите её для следующего запроса."
      );
    } catch (cause) {
      setError(
        cause instanceof SkillApiError
          ? cause.message
          : "Не удалось подтвердить обновление. Проверьте версии в библиотеке."
      );
    } finally {
      setSaving(false);
    }
  };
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
              {suggestions.length > 0 && (
                <strong className={styles.recommended}>
                  Рекомендации · {suggestions.length} из {items?.length}
                </strong>
              )}
              <div className={styles.results}>
                {visible.map((s) => (
                  <button
                    type="button"
                    key={s.id}
                    disabled={loading || saving}
                    onClick={() => void view(s)}
                    aria-expanded={detail?.skill.id === s.id}
                  >
                    <WorkspaceIcon
                      name={tools.selected.some((v) => v.id === s.id) ? "close" : "documents"}
                    />
                    <span>{s.name}</span>
                    <small>
                      {suggestions.some((v) => v.skill.id === s.id) ? "Совет · " : ""}v
                      {s.current_version}
                    </small>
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
                  <SkillOrigin origin={detail.origin} />
                  {suggestions.some((v) => v.skill.id === detail.skill.id) && (
                    <p>{suggestions.find((v) => v.skill.id === detail.skill.id)?.reason}</p>
                  )}
                  <pre>{rule?.instructions}</pre>
                  {unavailable ? (
                    <p>Статистика чата недоступна.</p>
                  ) : (
                    <>
                      {current?.baseline && (
                        <p>
                          По правилам v{current.version} · v{current.baseline.version} прошла{" "}
                          {current.baseline.passed} из {current.baseline.uses}, v{current.version} —{" "}
                          {current.passed} из {current.uses}. Задачи могли различаться.
                          {current.issue &&
                            " " + current.issue.label + " (" + current.issue.count + ")"}
                        </p>
                      )}
                      {(current?.baseline ? [] : [current, previous]).map(
                        (r) =>
                          r && (
                            <p key={r.version}>
                              v{r.version} ·{" "}
                              {r.passed === null
                                ? "Нет измеримых условий"
                                : "Условия выполнены в " + r.passed + " из " + r.uses + " ответов"}
                              {r.issue && " · " + r.issue.label + " (" + r.issue.count + ")"}
                            </p>
                          )
                      )}
                      {stats.length > 0 && (
                        <p>Только ответы с одним навыком в этом чате. Факты не проверялись.</p>
                      )}
                      {current?.addition && (
                        <div className={styles.suggestion}>
                          <strong>Предлагаем добавить</strong>
                          <p>{current.addition}</p>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void commitRevision(false)}
                          >
                            {saving ? "Сохранение…" : "Сохранить как v" + (current.version + 1)}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                  {older && rule && rule.version < 20 && (
                    <details key={detail.skill.id + ":" + rule.version}>
                      <summary>Вернуть v{older.version}</summary>
                      <strong>{older.name}</strong>
                      <p>{older.summary}</p>
                      <pre>{older.instructions}</pre>
                      <p>Текущая версия останется в истории.</p>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void commitRevision(true)}
                      >
                        Восстановить как v{rule.version + 1}
                      </button>
                    </details>
                  )}
                  {saved && <p role="status">{saved}</p>}
                  <button
                    type="button"
                    disabled={saving || (!chosen && tools.selected.length >= 3)}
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
