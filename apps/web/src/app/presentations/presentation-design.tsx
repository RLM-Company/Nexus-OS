"use client";

import { useEffect, useRef, useState } from "react";
import { api, endpoint, json } from "./client";
import { PresentationDesignAi } from "./presentation-design-ai";
import styles from "./presentations.module.css";

export type Passport = {
  palette: string[];
  typography: string;
  composition: string;
  imagery: string;
  textures: string;
  style: string;
  density: "airy" | "balanced" | "dense";
  instructions: string;
};
type Design = {
  version: number;
  deck_version: number;
  passport: Passport | null;
  suggestion: Passport;
  suggestion_origin: "reference_observations" | "local_default";
  design: string;
  aspect_ratio: "16:9" | "4:3" | "9:16";
  quality: "draft" | "standard" | "high";
  numbering: boolean;
};
type Draft = Pick<
  Design,
  "version" | "deck_version" | "design" | "aspect_ratio" | "quality" | "numbering"
> & {
  passport: Passport;
};

const fields = [
  ["style", "Стилистика"],
  ["typography", "Типографика"],
  ["composition", "Композиция"],
  ["imagery", "Иллюстрации"],
  ["textures", "Текстуры"],
  ["instructions", "Дополнительные инструкции"]
] as const;
const draftOf = (value: Design): Draft => ({
  version: value.version,
  deck_version: value.deck_version,
  passport: value.passport ?? value.suggestion,
  design: value.design,
  aspect_ratio: value.aspect_ratio,
  quality: value.quality,
  numbering: value.numbering
});
const contrast = (a: string, b: string): number => {
  const lum = (hex: string) => {
    const channels = [1, 3, 5].map((start) => {
      const c = parseInt(hex.slice(start, start + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
  };
  const x = lum(a);
  const y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

export function PresentationDesign({
  deckId,
  title,
  disabled
}: {
  deckId: string;
  title: string;
  disabled: boolean;
}) {
  const [saved, setSaved] = useState<Design | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const active = useRef<AbortController | null>(null);
  const url = `${endpoint}/${deckId}/design`;
  const changed = Boolean(
    draft && saved && JSON.stringify(draft) !== JSON.stringify(draftOf(saved))
  );
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed]);

  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await operation(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error && cause.message === "CONFLICT"
            ? "Проект изменился. Ваши настройки сохранены в редакторе; обновите данные вручную."
            : String(cause)
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  };
  const accept = (value: Design) => {
    setSaved(value);
    setDraft(draftOf(value));
  };
  const refresh = () => {
    if (changed && !window.confirm("Заменить несохранённые настройки актуальной версией?")) return;
    void run(async (signal) => {
      const value = await api<Design>(url, { signal });
      if (!signal.aborted) accept(value);
    });
  };
  const edit = (value: Partial<Draft>) => {
    setDraft((old) => (old ? { ...old, ...value } : old));
    setStatus("");
  };
  const editPassport = (value: Partial<Passport>) => {
    setDraft((old) => (old ? { ...old, passport: { ...old.passport, ...value } } : old));
    setStatus("");
  };
  const palette = draft?.passport.palette ?? [];
  const valid =
    palette.length >= 1 &&
    palette.length <= 8 &&
    new Set(palette.map((c) => c.toUpperCase())).size === palette.length &&
    Boolean(draft && fields.every(([key]) => key === "instructions" || draft.passport[key].trim()));
  const background = palette[0] ?? "#FFFFFF";
  const foreground = palette[1] ?? "#202124";
  const save = () =>
    run(async (signal) => {
      if (!draft || !valid || disabled) return;
      const value = await api<Design>(url, { method: "PUT", signal, ...json(draft) });
      if (!signal.aborted) {
        accept(value);
        setStatus("Визуальный паспорт сохранён. Генерация не запускалась.");
      }
    });

  return (
    <details
      className={styles.sourcePanel}
      onToggle={(event) => {
        if (event.currentTarget.open && !draft) refresh();
      }}
    >
      <summary>Art Director · Визуальный паспорт</summary>
      <p>Настройте общие правила дизайна. Предпросмотр условный, не результат генерации.</p>
      <button type="button" disabled={busy} onClick={refresh}>
        Обновить настройки
      </button>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      {draft && saved && (
        <fieldset disabled={disabled || busy}>
          <div className={styles.designLayout}>
            <div className={styles.designControls}>
              <label>
                Общее пожелание к дизайну
                <textarea
                  rows={3}
                  maxLength={8000}
                  value={draft.design}
                  onChange={(e) => edit({ design: e.target.value })}
                />
              </label>
              <div className={styles.designPalette}>
                {palette.map((color, index) => (
                  <div key={index}>
                    <label>
                      Цвет {index + 1}
                      <input
                        type="color"
                        value={color}
                        onChange={(e) =>
                          editPassport({
                            palette: palette.map((c, i) =>
                              i === index ? e.target.value.toUpperCase() : c
                            )
                          })
                        }
                      />
                    </label>
                    <small>{color}</small>
                    <button
                      type="button"
                      disabled={palette.length === 1}
                      aria-label={`Удалить цвет ${index + 1}`}
                      onClick={() =>
                        editPassport({ palette: palette.filter((_, i) => i !== index) })
                      }
                    >
                      Удалить
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                disabled={palette.length >= 8}
                onClick={() => {
                  const color = [
                    "#FFFFFF",
                    "#000000",
                    "#777777",
                    "#B6A999",
                    "#1B4D3E",
                    "#A03131",
                    "#4361A0",
                    "#E0C06B"
                  ].find((c) => !palette.includes(c));
                  if (color) editPassport({ palette: [...palette, color] });
                }}
              >
                Добавить цвет
              </button>
              {fields.map(([key, label]) => (
                <label key={key}>
                  {label}
                  <textarea
                    rows={2}
                    maxLength={key === "instructions" ? 3000 : 1200}
                    value={draft.passport[key]}
                    onChange={(e) => editPassport({ [key]: e.target.value })}
                  />
                </label>
              ))}
              <label>
                Плотность
                <select
                  value={draft.passport.density}
                  onChange={(e) => editPassport({ density: e.target.value as Passport["density"] })}
                >
                  <option value="airy">Свободная</option>
                  <option value="balanced">Сбалансированная</option>
                  <option value="dense">Плотная</option>
                </select>
              </label>
              <label>
                Формат слайда
                <select
                  value={draft.aspect_ratio}
                  onChange={(e) => edit({ aspect_ratio: e.target.value as Draft["aspect_ratio"] })}
                >
                  <option value="16:9">16:9</option>
                  <option value="4:3">4:3</option>
                  <option value="9:16">9:16</option>
                </select>
              </label>
              <label>
                Качество будущей генерации
                <select
                  value={draft.quality}
                  onChange={(e) => edit({ quality: e.target.value as Draft["quality"] })}
                >
                  <option value="draft">Черновое</option>
                  <option value="standard">Стандартное</option>
                  <option value="high">Высокое</option>
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={draft.numbering}
                  onChange={(e) => edit({ numbering: e.target.checked })}
                />
                Нумерация слайдов
              </label>
            </div>
            <div className={styles.designPreview}>
              <p>Условная цветовая концепция</p>
              <div
                className={styles.designSample}
                style={{
                  backgroundColor: background,
                  color: foreground,
                  aspectRatio: draft.aspect_ratio.replace(":", " / ")
                }}
              >
                <small>ПРЕЗЕНТАЦИЯ</small>
                <strong>{title || "Название презентации"}</strong>
                <span>Пример подзаголовка</span>
                <div
                  style={{ backgroundColor: palette[2] ?? foreground }}
                  className={styles.designAccent}
                />
                {draft.numbering && <small>01</small>}
              </div>
              {contrast(background, foreground) < 4.5 && (
                <p role="status">
                  Низкий контраст первых двух цветов в условном образце. Проверьте читаемость.
                </p>
              )}
              <p>
                {saved.suggestion_origin === "reference_observations"
                  ? "Предложение основано на утверждённом анализе референсов."
                  : "Локальный исходный шаблон, не дизайн, созданный ИИ."}
              </p>
              <button type="button" onClick={() => editPassport(saved.suggestion)}>
                Применить предложенный паспорт
              </button>
            </div>
          </div>
          <PresentationDesignAi
            key={`${draft.version}:${draft.deck_version}`}
            deckId={deckId}
            version={draft.version}
            deckVersion={draft.deck_version}
            brief={draft.design}
            current={{
              passport: draft.passport,
              numbering: draft.numbering,
              aspect_ratio: draft.aspect_ratio,
              quality: draft.quality
            }}
            disabled={disabled || busy}
            onApply={editPassport}
            onRevise={edit}
          />
          {!valid && (
            <p role="status">Заполните обязательные поля и исключите повторяющиеся цвета.</p>
          )}
          <button
            type="button"
            disabled={!valid || (!changed && Boolean(saved.passport))}
            onClick={() => void save()}
          >
            Сохранить визуальный паспорт
          </button>
          {changed && (
            <button type="button" onClick={() => accept(saved)}>
              Отменить правки
            </button>
          )}
        </fieldset>
      )}
      {disabled && <p>Сначала сохраните изменения слайдов.</p>}
    </details>
  );
}
