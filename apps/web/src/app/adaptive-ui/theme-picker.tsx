"use client";
import { useState } from "react";
import { useAdaptiveUI, withProfile } from "./provider";
const themes = [
  ["orbit", "Светлая"],
  ["dark", "Тёмная"],
  ["warm", "Тёплая"]
] as const;
export function ThemePicker() {
  const { settings, profile, save, reload, error } = useAdaptiveUI();
  const [waiting, setWaiting] = useState(false),
    [notice, setNotice] = useState("");
  const select = async (theme: typeof profile.theme) => {
    if (!settings || waiting || theme === profile.theme) return;
    setWaiting(true);
    setNotice("");
    try {
      await save(withProfile(settings, { ...profile, theme }));
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Не удалось сохранить тему.");
    } finally {
      setWaiting(false);
    }
  };
  return (
    <section className="theme-picker" aria-label="Тема оформления">
      <strong>Тема оформления</strong>
      <div role="group" aria-label="Выберите тему">
        {themes.map(([id, label]) => (
          <button
            type="button"
            key={id}
            disabled={waiting || !settings}
            aria-pressed={profile.theme === id}
            data-scheme={id}
            onClick={() => void select(id)}
          >
            <span aria-hidden="true">
              <i />
              <b />
            </span>
            {label}
          </button>
        ))}
      </div>
      {waiting && <small role="status">Сохраняем тему…</small>}
      {(notice || error) && (
        <p role="alert">
          {notice || error}{" "}
          <button
            type="button"
            onClick={() => {
              setNotice("");
              void reload();
            }}
          >
            Обновить
          </button>
        </p>
      )}
    </section>
  );
}
