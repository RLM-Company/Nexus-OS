"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { WorkspaceIcon as Icon } from "./workspace-icons";
import { OrbitSelect } from "./ui/orbit-select";
import { tools, readShelf, searchTools, type Tool, type Shelf } from "./feature-catalog";
import { PLANNED_CAPABILITIES } from "./workspace-capabilities";

const upcoming = PLANNED_CAPABILITIES.filter((t) =>
  ["collaboration", "custom-autonomy", "skills-publishing", "work-conversion"].includes(t.id)
);
const tabs = ["Все", "Избранное", "Недавние", "Мои навыки", "Скоро"];
const toggle = (list: string[], id: string) =>
  list.includes(id) ? list.filter((v) => v !== id) : [...list, id];
function Glyph({ item }: { item: Tool }) {
  return (
    <span className="fc-icon" style={{ "--tone": item.color } as CSSProperties}>
      {item.id === "tables" ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="3" y="3" width="18" height="18" rx="4" />
          <path d="M8 16v-4m4 4V7m4 9v-6" />
        </svg>
      ) : (
        <Icon name={item.icon} />
      )}
    </span>
  );
}
function Mark({ on }: { on: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill={on ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
    >
      <path d="M6 5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16l-6-4-6 4Z" />
    </svg>
  );
}
export function FeatureLibrary({
  owner,
  launch,
  compose,
  busy
}: {
  owner: string | null;
  launch: (target: Tool["target"], tab?: string) => void;
  compose: (value: string) => void;
  busy: boolean;
}) {
  const storage = owner ? "kosmora.catalog.1." + owner : null;
  const [shelf, setShelf] = useState<Shelf>(() => readShelf(storage));
  const [local, temporary] = useState(false);
  const [search, query] = useState(""),
    [tab, select] = useState("Все"),
    [cat, filter] = useState(""),
    [group, go] = useState("");
  const [skills, load] = useState<Tool[] | null>(null),
    [error, fail] = useState(false),
    [attempt, retry] = useState(0);
  const [plan, setPlan] = useState("");
  const [detail, show] = useState<Tool | null>(null),
    [edit, editing] = useState(false),
    [name, rename] = useState(""),
    [ids, pick] = useState<string[]>([]);
  const [prompt, write] = useState(""),
    [source, setSource] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const c = new AbortController();
    const get = async <T,>(path: string): Promise<T> => {
      const res = await fetch("/api/v1/" + path, {
        cache: "no-store",
        signal: AbortSignal.any([c.signal, AbortSignal.timeout(12000)])
      });
      if (!res.ok) throw Error();
      return res.json() as Promise<T>;
    };
    fail(false);
    void get<{ items: { id: string; name: string; summary: string }[] }>("owner-skills")
      .then((x: { items: { id: string; name: string; summary: string }[] }) => {
        if (!c.signal.aborted)
          load(
            x.items.map((s): Tool => ({
              id: "mine:" + s.id,
              title: s.name,
              description: s.summary || "Личная инструкция",
              color: "#9753cc",
              category: "Мои навыки",
              icon: "skills",
              target: "settings",
              tab: "skills",
              keywords: "навык инструкция",
              example: ""
            }))
          );
      })
      .catch(() => {
        if (!c.signal.aborted) fail(true);
      });
    void get<{ entitlement?: { enabled: boolean; plan_code?: string } }>(
      "personal-settings/usage/quota"
    )
      .then(({ entitlement: e }) => {
        if (!c.signal.aborted && e?.enabled && typeof e.plan_code === "string")
          setPlan(e.plan_code);
      })
      .catch(() => {});
    return () => c.abort();
  }, [attempt]);
  const save = (patch: Partial<Shelf>) => {
    const value = { ...shelf, ...patch };
    setShelf(value);
    if (storage)
      try {
        localStorage.setItem(storage, JSON.stringify(value));
      } catch {
        temporary(true);
      }
  };
  const all = [...tools, ...(skills ?? [])];
  const active = shelf.groups.find((g) => g.name === group);
  const pool = active
    ? all.filter((t) => active.ids.includes(t.id))
    : tab === "Мои навыки"
      ? (skills ?? [])
      : tab === "Избранное"
        ? all.filter((t) => shelf.pins.includes(t.id))
        : tab === "Недавние"
          ? shelf.recent.flatMap((id) => all.filter((t) => t.id === id))
          : search.trim() || cat === "Мои навыки"
            ? all
            : tools;
  const results = searchTools(
    pool.filter((t) => !cat || t.category === cat),
    search
  );
  const later = upcoming.filter((t) =>
    (t.title + " " + t.description + " " + t.area)
      .toLowerCase()
      .includes(search.trim().toLowerCase())
  );
  const change = (value: string, g = "") => {
    select(value);
    filter("");
    go(g);
    query("");
  };
  const open = (item: Tool) => {
    show(item);
    write(item.example);
    dialog.current?.showModal();
  };
  const record = (item: Tool) =>
    save({ recent: [item.id, ...shelf.recent.filter((i) => i !== item.id)].slice(0, 12) });
  const start = (item: Tool) => {
    record(item);
    dialog.current?.close();
    launch(item.target, item.tab);
  };
  const make = (old = "") => {
    setSource(old);
    rename(old);
    pick(shelf.groups.find((g) => g.name === old)?.ids ?? []);
    editing(true);
    dialog.current?.showModal();
  };
  const duplicate = shelf.groups.some(
    (g) => g.name !== source && g.name.toLowerCase() === name.trim().toLowerCase()
  );
  const commit = (remove = false) => {
    const next = shelf.groups.filter((g) => g.name !== source);
    if (!remove) next.push({ name: name.trim(), ids });
    save({ groups: next });
    change("Все", remove ? "" : name.trim());
    dialog.current?.close();
  };
  const byId = (id: string) => results.find((t) => t.id === id);
  const route = ["research", "files", "tables", "images", "slides", "sites", "games", "code"]
    .map(byId)
    .filter((x): x is Tool => !!x);
  const suggest = search.trim().split(/\s+/).length > 3 && route.length > 1 && tab === "Все";
  return (
    <div className="fc">
      <div className="fc-top">
        <h2>Возможности</h2>
        <button className="fc-soft" onClick={() => make()}>
          <Icon name="plus" />
          Создать набор
        </button>
      </div>
      <label className="fc-search">
        <Icon name="search" />
        <input
          ref={field}
          aria-label="Поиск возможностей"
          value={search}
          onChange={(e) => query(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") query("");
            if (e.key === "Enter" && results[0] && tab !== "Скоро") open(results[0]);
          }}
          placeholder="Найти инструмент или описать задачу"
        />
        {search && (
          <button
            aria-label="Очистить поиск"
            onClick={() => {
              query("");
              field.current?.focus();
            }}
          >
            <Icon name="close" />
          </button>
        )}
      </label>
      <div className="fc-bar">
        <div className="fc-tabs">
          {tabs.map((t) => (
            <button key={t} aria-pressed={!group && tab === t} onClick={() => change(t)}>
              {t}
            </button>
          ))}
        </div>
        {tab !== "Скоро" && tab !== "Мои навыки" && (
          <OrbitSelect aria-label="Категория" value={cat} onChange={(e) => filter(e.target.value)}>
            <option value="">Все категории</option>
            {[...new Set(all.map((t) => t.category))].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </OrbitSelect>
        )}
      </div>
      {(!storage || local) && <small>Наборы и избранное доступны до закрытия раздела.</small>}
      {shelf.groups.length > 0 && (
        <div className="fc-groups">
          {shelf.groups.map((g) => (
            <button
              key={g.name}
              aria-pressed={group === g.name}
              onClick={() => change("Все", group === g.name ? "" : g.name)}
            >
              <Icon name="projects" />
              {g.name}
            </button>
          ))}
          {active && (
            <button onClick={() => make(group)}>
              <Icon name="edit" />
              Изменить
            </button>
          )}
        </div>
      )}
      {tab === "Скоро" ? (
        <div className="fc-soon">
          <p>{later.length ? later.length + " в планах" : "Ничего не найдено"}</p>
          {later.map((t) => (
            <details key={t.id}>
              <summary>{t.title}</summary>
              <p>{t.description}</p>
              <ul>
                {t.requirements.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      ) : (
        <>
          {tab === "Мои навыки" && (
            <div className="fc-tools">
              <Link href="/skills">Создать или изменить навык</Link>
              <button onClick={() => launch("settings", "skills")}>
                Настроить навыки <Icon name="arrow" />
              </button>
            </div>
          )}
          {error && (
            <button className="fc-soft" onClick={() => retry(attempt + 1)}>
              Не удалось загрузить навыки. Повторить
            </button>
          )}
          {suggest && (
            <div className="fc-trail">
              <strong>Порядок работы</strong>
              {route.map((t, i) => (
                <button key={t.id} onClick={() => open(t)}>
                  {i + 1}. {t.title}
                </button>
              ))}
            </div>
          )}
          <div className="fc-grid">
            {results.map((t) => (
              <article key={t.id}>
                <button className="fc-info" aria-label={t.title} onClick={() => open(t)}>
                  <Glyph item={t} />
                  <strong>{t.title}</strong>
                  <span>{t.description}</span>
                </button>
                <button
                  className="fc-mark"
                  aria-label={"В избранное · " + t.title}
                  aria-pressed={shelf.pins.includes(t.id)}
                  onClick={() => save({ pins: toggle(shelf.pins, t.id) })}
                >
                  <Mark on={shelf.pins.includes(t.id)} />
                </button>
                <button
                  className="fc-launch"
                  aria-label={"Открыть · " + t.title}
                  onClick={() => start(t)}
                >
                  <span>{t.category}</span>
                  <Icon name="arrow" />
                </button>
              </article>
            ))}
          </div>
          {!results.length && (
            <div role="status" className="fc-none">
              <Icon name="search" />
              <p>
                {search || cat
                  ? "Ничего не найдено"
                  : group
                    ? "В наборе нет доступных инструментов"
                    : tab === "Избранное"
                      ? "Нажмите на закладку, чтобы сохранить инструмент"
                      : tab === "Недавние"
                        ? "Здесь появятся открытые инструменты"
                        : !skills && !error
                          ? "Загружаем навыки…"
                          : "Пока нет личных навыков"}
              </p>
              <button className="fc-soft" onClick={() => change("Все")}>
                Все возможности
              </button>
            </div>
          )}
        </>
      )}
      <dialog
        ref={dialog}
        aria-labelledby="fc-heading"
        onClose={() => {
          show(null);
          editing(false);
        }}
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current.close();
        }}
      >
        <div className="fc-sheet">
          <button className="fc-x" aria-label="Закрыть" onClick={() => dialog.current?.close()}>
            <Icon name="close" />
          </button>
          {edit ? (
            <>
              <h3 id="fc-heading">{source ? "Изменить набор" : "Новый набор"}</h3>
              <input
                aria-label="Название набора"
                maxLength={36}
                placeholder="Например, Учёба"
                value={name}
                onChange={(e) => rename(e.target.value)}
              />
              {duplicate && <p>Такой набор уже есть</p>}
              <div className="fc-choices">
                {all.map((t) => (
                  <button
                    key={t.id}
                    aria-pressed={ids.includes(t.id)}
                    onClick={() => pick(toggle(ids, t.id))}
                  >
                    <Glyph item={t} />
                    {t.title}
                    {ids.includes(t.id) && <Icon name="check" />}
                  </button>
                ))}
              </div>
              <div className="fc-bottom">
                {source && (
                  <button
                    onClick={() => {
                      if (window.confirm("Удалить набор? Инструменты останутся в каталоге."))
                        commit(true);
                    }}
                  >
                    Удалить набор
                  </button>
                )}
                <button
                  className="fc-go"
                  disabled={!name.trim() || !ids.length || duplicate}
                  onClick={() => commit()}
                >
                  Сохранить · {ids.length}
                </button>
              </div>
            </>
          ) : (
            detail && (
              <>
                <Glyph item={detail} />
                <h3 id="fc-heading">{detail.title}</h3>
                <p>{detail.description}</p>
                {detail.example ? (
                  <>
                    <label>
                      Пример для нового чата
                      <textarea rows={3} value={prompt} onChange={(e) => write(e.target.value)} />
                    </label>
                    <small>
                      {busy
                        ? "Сначала сохраните текущий черновик или вложения."
                        : "Текст можно изменить. Отправка вручную."}
                    </small>
                  </>
                ) : (
                  <p>В настройках выберите чат или проект и отметьте этот навык в списке.</p>
                )}
                <div className="fc-tools">
                  <button
                    onClick={() => {
                      dialog.current?.close();
                      launch("settings", "account-usage");
                    }}
                  >
                    {plan ? "Тариф · " + plan + " · Лимиты" : "Проверить лимиты"}
                  </button>
                  <button
                    onClick={() => {
                      dialog.current?.close();
                      launch(
                        "settings",
                        detail.tab ??
                          (detail.id === "apps"
                            ? "apps"
                            : detail.id === "stars"
                              ? "team"
                              : "model-settings")
                      );
                    }}
                  >
                    <Icon name="settings" />
                    Настройки
                  </button>
                </div>
                <div className="fc-bottom">
                  {detail.example && (
                    <button
                      disabled={!prompt.trim() || busy}
                      onClick={() => {
                        record(detail);
                        dialog.current?.close();
                        compose(prompt);
                      }}
                    >
                      В новый чат
                    </button>
                  )}
                  <button className="fc-go" onClick={() => start(detail)}>
                    {detail.tab ? "Настроить" : "Открыть"}
                    <Icon name="arrow" />
                  </button>
                </div>
              </>
            )
          )}
        </div>
      </dialog>
    </div>
  );
}
