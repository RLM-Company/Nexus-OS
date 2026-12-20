"use client";
import { OrbitSelect } from "../ui/orbit-select";
import { useState } from "react";
import Link from "next/link";
import {
  defaultAdaptiveProfile,
  type AdaptiveProfile,
  type AdaptiveSettings
} from "@cosmora/contracts";
import { useAdaptiveUI, withProfile } from "./provider";
const choices = {
  theme: { orbit: "Orbit", dark: "Тёмная", warm: "Тёплая" },
  accent: {
    neutral: "Нейтральный",
    blue: "Синий",
    green: "Зелёный",
    violet: "Фиолетовый",
    orange: "Оранжевый"
  },
  font: { system: "Системный", serif: "С засечками", mono: "Моноширинный" },
  density: { standard: "Стандартная", compact: "Компактная", comfortable: "Свободная" }
};
function ProfileEditor({ initial }: { initial: AdaptiveProfile }) {
  const { settings, save } = useAdaptiveUI();
  const [draft, setDraft] = useState(initial);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const commit = async (next: AdaptiveSettings, undo = false) => {
    setBusy(true);
    setNotice("");
    try {
      await save(next, undo);
      setNotice("Сохранено на сервере.");
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Ошибка сохранения");
    } finally {
      setBusy(false);
    }
  };
  if (!settings) return null;
  const validName =
    name.trim() &&
    name.trim().length <= 60 &&
    !settings.profiles.some((p) => p.name === name.trim());
  return (
    <section className="adaptive-settings" id="adaptive-ui">
      <h2>Оформление рабочего пространства</h2>
      <div className="adaptive-controls">
        <label>
          Профиль
          <OrbitSelect
            value={settings.active}
            disabled={busy}
            onChange={(event) => void commit({ ...settings, active: event.target.value })}
          >
            {settings.profiles.map((p) => (
              <option key={p.name}>{p.name}</option>
            ))}
          </OrbitSelect>
        </label>
        <label>
          Новый профиль
          <input
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Название"
          />
        </label>
        <button
          type="button"
          disabled={busy || !validName || settings.profiles.length >= 5}
          onClick={() =>
            void commit({
              ...settings,
              active: name.trim(),
              profiles: [...settings.profiles, { ...draft, name: name.trim() }]
            })
          }
        >
          Сохранить как новый
        </button>
        <button
          type="button"
          disabled={busy || settings.profiles.length === 1}
          onClick={() => {
            const profiles = settings.profiles.filter((p) => p.name !== settings.active);
            void commit({ ...settings, profiles, active: profiles[0]!.name });
          }}
        >
          Удалить профиль
        </button>
      </div>
      <div className="adaptive-appearance-fields">
        <label>
          Тема
          <OrbitSelect
            value={draft.theme}
            onChange={(event) =>
              setDraft((p) => ({ ...p, theme: event.target.value as AdaptiveProfile["theme"] }))
            }
          >
            {Object.entries(choices.theme).map(([v, label]) => (
              <option value={v} key={v}>
                {label}
              </option>
            ))}
          </OrbitSelect>
        </label>
        <label>
          Акцент
          <OrbitSelect
            value={draft.accent}
            onChange={(event) =>
              setDraft((p) => ({ ...p, accent: event.target.value as AdaptiveProfile["accent"] }))
            }
          >
            {Object.entries(choices.accent).map(([v, label]) => (
              <option value={v} key={v}>
                {label}
              </option>
            ))}
          </OrbitSelect>
        </label>
        <label>
          Шрифт
          <OrbitSelect
            value={draft.font}
            onChange={(event) =>
              setDraft((p) => ({ ...p, font: event.target.value as AdaptiveProfile["font"] }))
            }
          >
            {Object.entries(choices.font).map(([v, label]) => (
              <option value={v} key={v}>
                {label}
              </option>
            ))}
          </OrbitSelect>
        </label>
        <label>
          Плотность
          <OrbitSelect
            value={draft.density}
            onChange={(event) =>
              setDraft((p) => ({ ...p, density: event.target.value as AdaptiveProfile["density"] }))
            }
          >
            {Object.entries(choices.density).map(([v, label]) => (
              <option value={v} key={v}>
                {label}
              </option>
            ))}
          </OrbitSelect>
        </label>
        <label>
          Боковая панель
          <OrbitSelect
            value={draft.sidebar}
            onChange={(event) =>
              setDraft((p) => ({ ...p, sidebar: event.target.value as AdaptiveProfile["sidebar"] }))
            }
          >
            <option value="left">Слева</option>
            <option value="right">Справа</option>
          </OrbitSelect>
        </label>
        <label>
          Скругление
          <OrbitSelect
            value={draft.radius}
            onChange={(event) =>
              setDraft((p) => ({
                ...p,
                radius: Number(event.target.value) as AdaptiveProfile["radius"]
              }))
            }
          >
            {[0, 10, 20].map((v) => (
              <option value={v} key={v}>
                {v} px
              </option>
            ))}
          </OrbitSelect>
        </label>
        <label>
          <input
            type="checkbox"
            checked={draft.reducedMotion}
            onChange={(event) => setDraft((p) => ({ ...p, reducedMotion: event.target.checked }))}
          />
          Уменьшить движение
        </label>
      </div>
      <div className="adaptive-controls">
        <button
          type="button"
          disabled={busy}
          onClick={() => void commit(withProfile(settings, draft))}
        >
          Применить
        </button>
        <button
          type="button"
          disabled={busy || settings.version === 0}
          onClick={() => void commit(settings, true)}
        >
          Отменить последнее изменение
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void commit(
              withProfile(settings, {
                ...defaultAdaptiveProfile(),
                name: settings.active,
                widgets: initial.widgets
              })
            )
          }
        >
          Восстановить Orbit
        </button>
        <Link href="/desktop">Управлять виджетами</Link>
      </div>
      <small>
        Настройки сохраняются в аккаунте. Восстановление Orbit не удаляет виджеты. ИИ может
        предложить изменение через чат.
      </small>
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
export function AdaptiveSettingsPanel() {
  const { settings, profile, error, reload } = useAdaptiveUI();
  return settings ? (
    <ProfileEditor initial={profile} key={settings.version + ":" + settings.active} />
  ) : (
    <section id="adaptive-ui">
      <h2>Оформление</h2>
      <p>{error ?? "Загрузка настроек…"}</p>
      <button type="button" onClick={() => void reload()}>
        Повторить
      </button>
    </section>
  );
}
