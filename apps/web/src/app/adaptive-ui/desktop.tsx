"use client";
import { OrbitSelect } from "../ui/orbit-select";
import { useState } from "react";
import { defaultMiniApp, type AdaptiveWidget } from "@cosmora/contracts";
import { useAdaptiveUI, withProfile } from "./provider";
import { WidgetBody } from "./widgets";
export const WIDGET_NAMES: Record<AdaptiveWidget["kind"], string> = {
  clock: "Часы",
  calendar: "Календарь",
  notes: "Заметки",
  pong: "Пинг-понг",
  counter: "Счётчик",
  calculator: "Калькулятор",
  custom: "Свой виджет",
  tasks: "Задачи",
  github: "GitHub",
  usage: "Использование ИИ",
  app: "Мини-приложение"
};
export function makeWidget(kind: AdaptiveWidget["kind"]): AdaptiveWidget {
  return {
    id: crypto.randomUUID(),
    kind,
    title: WIDGET_NAMES[kind],
    width: kind === "pong" || kind === "app" ? 2 : 1,
    ...(kind === "app" ? { app: defaultMiniApp() } : {}),
    ...(kind === "calculator"
      ? {
          fields: [
            { label: "A", value: 0 },
            { label: "B", value: 0 }
          ],
          operation: "sum" as const
        }
      : {}),
    ...(kind === "custom"
      ? {
          text: "Настройте свой виджет через чат.",
          fields: [
            { label: "Количество", value: 1 },
            { label: "Цена", value: 0 }
          ],
          operation: "product" as const
        }
      : {}),
    ...(kind === "counter" ? { value: 0 } : {}),
    ...(kind === "notes" ? { text: "" } : {})
  };
}
export function DesktopWidgets({ compact = false }: { compact?: boolean }) {
  const { settings, profile, save, error, ownerScope } = useAdaptiveUI();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [dragged, setDragged] = useState<string | null>(null);
  const [kind, setKind] = useState<AdaptiveWidget["kind"]>("clock");
  const change = async (widgets: AdaptiveWidget[]) => {
    if (!settings) throw Error("Настройки недоступны.");
    await save(withProfile(settings, { ...profile, widgets }));
  };
  const action = async (widgets: AdaptiveWidget[]) => {
    setBusy(true);
    setNotice("");
    try {
      await change(widgets);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Ошибка");
    } finally {
      setBusy(false);
    }
  };
  const move = (i: number, direction: number) => {
    const widgets = [...profile.widgets];
    const j = i + direction;
    if (j < 0 || j >= widgets.length) return;
    [widgets[i], widgets[j]] = [widgets[j]!, widgets[i]!];
    void action(widgets);
  };
  if (compact && !profile.widgets.length) return null;
  if (!settings) return compact ? null : <p>{error ?? "Загрузка рабочего стола…"}</p>;
  return (
    <section aria-label="Виджеты рабочего стола">
      {!compact && (
        <div className="adaptive-controls">
          <button type="button" onClick={() => setEditing((v) => !v)}>
            {editing ? "Готово" : "Редактировать"}
          </button>
          <label>
            <span>Добавить</span>{" "}
            <OrbitSelect
              value={kind}
              onChange={(event) => setKind(event.target.value as AdaptiveWidget["kind"])}
            >
              {Object.entries(WIDGET_NAMES).map(([k, name]) => (
                <option key={k} value={k}>
                  {name}
                </option>
              ))}
            </OrbitSelect>
          </label>
          <button
            type="button"
            disabled={busy || profile.widgets.length >= 12}
            onClick={() => void action([...profile.widgets, makeWidget(kind)])}
          >
            Добавить виджет
          </button>
        </div>
      )}
      {!profile.widgets.length && (
        <p>Рабочий стол пуст. Добавьте виджет или попросите Kosmora создать его.</p>
      )}
      {notice && <p role="status">{notice}</p>}
      <div className="adaptive-grid">
        {profile.widgets.map((w, i) => (
          <article
            className="adaptive-widget"
            data-wide={w.width === 2}
            key={ownerScope + ":" + profile.name + ":" + w.id}
            onDragOver={(event) => {
              if (editing && dragged) event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (!editing || busy || !dragged || dragged === w.id) return;
              const next = [...profile.widgets];
              const from = next.findIndex((x) => x.id === dragged);
              if (from < 0) return;
              next.splice(i, 0, next.splice(from, 1)[0]!);
              setDragged(null);
              void action(next);
            }}
          >
            <header>
              <h3
                draggable={editing}
                onDragStart={(event) => {
                  if (editing) {
                    setDragged(w.id);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", w.id);
                  }
                }}
                onDragEnd={() => setDragged(null)}
              >
                {w.title}
              </h3>
              {editing && (
                <div className="adaptive-controls">
                  <button
                    type="button"
                    disabled={busy || i === 0}
                    onClick={() => move(i, -1)}
                    aria-label={"Переместить вверх: " + w.title}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={busy || i === profile.widgets.length - 1}
                    onClick={() => move(i, 1)}
                    aria-label={"Переместить вниз: " + w.title}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void action(
                        profile.widgets.map((x) =>
                          x.id === w.id ? { ...x, width: x.width === 1 ? 2 : 1 } : x
                        )
                      )
                    }
                  >
                    Размер
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void action(profile.widgets.filter((x) => x.id !== w.id))}
                    aria-label={"Удалить " + w.title}
                  >
                    Удалить
                  </button>
                </div>
              )}
            </header>
            <WidgetBody
              widget={w}
              onSave={async (next) => {
                await change(profile.widgets.map((x) => (x.id === next.id ? next : x)));
              }}
            />
          </article>
        ))}
      </div>
    </section>
  );
}
