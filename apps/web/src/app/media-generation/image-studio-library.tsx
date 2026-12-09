"use client";

import { useEffect, useRef, useState } from "react";
import { prepareChatImage } from "../prepare-chat-image";
import styles from "./media-workbench.module.css";

const root = "/api/v1/media/image-studio";
const lockLabels = {
  face: "Лицо",
  hair: "Причёска",
  body: "Телосложение",
  clothes: "Одежда",
  palette: "Палитра",
  style: "Стиль",
  logo: "Логотип",
  product: "Товар"
} as const;
type Lock = keyof typeof lockLabels;
type Reference = {
  id: string;
  name: string;
  mime: "image/png" | "image/jpeg";
  size_bytes: number;
  sha256: string;
};
type Draft = {
  name: string;
  kind: "character" | "style" | "brand";
  description: string;
  locks: Lock[];
  reference_ids: string[];
};
export type StudioProfile = Draft & { id: string; version: number };
type Library = { references: Reference[]; profiles: StudioProfile[] };
const empty = (): Draft => ({
  name: "",
  kind: "character",
  description: "",
  locks: ["face", "hair"],
  reference_ids: []
});
const profileDraft = (p: StudioProfile): Draft => ({
  name: p.name,
  kind: p.kind,
  description: p.description,
  locks: [...p.locks],
  reference_ids: [...p.reference_ids]
});

export function ImageStudioLibrary({
  selected,
  onSelect,
  onUseReference,
  disabled,
  initiallyOpen = false
}: {
  selected: StudioProfile | null;
  onSelect: (profile: StudioProfile | null) => void;
  onUseReference: (file: File) => void;
  disabled: boolean;
  initiallyOpen?: boolean;
}) {
  const [library, setLibrary] = useState<Library | null>(null);
  const [draft, setDraft] = useState<Draft>(empty);
  const [editing, setEditing] = useState<StudioProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (active.current) return;
    const abort = new AbortController();
    active.current = abort;
    setBusy(true);
    setError("");
    try {
      await operation(abort.signal);
    } catch (cause) {
      if (!abort.signal.aborted) setError(String(cause));
    } finally {
      if (active.current === abort) {
        active.current = null;
        if (!abort.signal.aborted) setBusy(false);
      }
    }
  };
  const request = async (path: string, signal: AbortSignal, method = "GET", body?: unknown) => {
    const response = await fetch(root + path, {
      method,
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      cache: "no-store",
      headers: {
        "x-kosmora-media-consent": "explicit",
        ...(body === undefined ? {} : { "content-type": "application/json" })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    if (!response.ok) throw Error(`HTTP_${response.status}`);
    return response;
  };
  const refresh = async (signal: AbortSignal) => {
    const data = (await (await request("/library", signal)).json()) as Library;
    if (!Array.isArray(data.references) || !Array.isArray(data.profiles))
      throw Error("INVALID_LIBRARY");
    if (!signal.aborted) {
      setLibrary(data);
      if (
        selected &&
        !data.profiles.some((p) => p.id === selected.id && p.version === selected.version)
      )
        onSelect(null);
    }
  };
  const add = (file: File) =>
    run(async (signal) => {
      const image = await prepareChatImage(file);
      signal.throwIfAborted();
      await request("/references", signal, "POST", image);
      await refresh(signal);
    });
  const save = () =>
    run(async (signal) => {
      if (
        !draft.name.trim() ||
        !draft.description.trim() ||
        !draft.locks.length ||
        !draft.reference_ids.length
      )
        return;
      const response = await request(
        editing ? `/profiles/${editing.id}` : "/profiles",
        signal,
        editing ? "PUT" : "POST",
        editing ? { version: editing.version, profile: draft } : draft
      );
      const saved = (await response.json()) as StudioProfile;
      setEditing(saved);
      setDraft(profileDraft(saved));
      await refresh(signal);
    });
  const removeProfile = (profile: StudioProfile) =>
    run(async (signal) => {
      if (!window.confirm("Удалить профиль? Эталонные изображения останутся в библиотеке.")) return;
      await request(`/profiles/${profile.id}?version=${profile.version}`, signal, "DELETE");
      if (selected?.id === profile.id) onSelect(null);
      if (editing?.id === profile.id) {
        setEditing(null);
        setDraft(empty());
      }
      await refresh(signal);
    });
  const useReference = (reference: Reference) =>
    run(async (signal) => {
      const response = await request(`/references/${reference.id}/image`, signal);
      const blob = await response.blob();
      if (blob.size !== reference.size_bytes || blob.type !== reference.mime)
        throw Error("REFERENCE_CHANGED");
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())
      );
      if (Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("") !== reference.sha256)
        throw Error("REFERENCE_CHANGED");
      signal.throwIfAborted();
      onUseReference(new File([blob], reference.name, { type: reference.mime }));
    });
  return (
    <details
      className={styles.references}
      open={initiallyOpen || undefined}
      onToggle={(event) => {
        if (event.currentTarget.open && !library) void run(refresh);
      }}
    >
      <summary>Библиотека референсов · Character / Style / Brand</summary>
      <p>
        Профили используют эталонные изображения и описание. Совпадение внешности зависит от модели.
      </p>
      {selected && (
        <p role="status">
          Активный профиль: {selected.name} · v{selected.version}{" "}
          <button type="button" disabled={busy || disabled} onClick={() => onSelect(null)}>
            Отключить
          </button>
        </p>
      )}
      <button type="button" disabled={busy} onClick={() => void run(refresh)}>
        Обновить библиотеку
      </button>
      {error && <p role="alert">{error}</p>}
      {library && (
        <fieldset disabled={busy || disabled}>
          <input
            hidden
            ref={input}
            type="file"
            accept="image/png,image/jpeg"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void add(file);
            }}
          />
          <button type="button" onClick={() => input.current?.click()}>
            Сохранить референс в библиотеку
          </button>
          <div>
            {library.references.map((reference) => (
              <section key={reference.id}>
                <img
                  src={`${root}/references/${reference.id}/image`}
                  alt={reference.name}
                  loading="lazy"
                  style={{ width: 96, height: 96, objectFit: "contain" }}
                />
                <label>
                  <input
                    type="checkbox"
                    checked={draft.reference_ids.includes(reference.id)}
                    disabled={
                      !draft.reference_ids.includes(reference.id) && draft.reference_ids.length >= 2
                    }
                    onChange={(event) =>
                      setDraft((old) => ({
                        ...old,
                        reference_ids: event.target.checked
                          ? [...old.reference_ids, reference.id]
                          : old.reference_ids.filter((id) => id !== reference.id)
                      }))
                    }
                  />
                  {reference.name}
                </label>
                <button
                  type="button"
                  disabled={Boolean(selected)}
                  onClick={() => void useReference(reference)}
                >
                  В текущий запрос
                </button>
                <button
                  type="button"
                  disabled={library.profiles.some((p) => p.reference_ids.includes(reference.id))}
                  onClick={() =>
                    void run(async (signal) => {
                      if (!window.confirm("Удалить референс?")) return;
                      await request(`/references/${reference.id}`, signal, "DELETE");
                      setDraft((old) => ({
                        ...old,
                        reference_ids: old.reference_ids.filter((id) => id !== reference.id)
                      }));
                      await refresh(signal);
                    })
                  }
                >
                  Удалить
                </button>
              </section>
            ))}
          </div>
          <h3>{editing ? "Изменить профиль" : "Создать профиль"}</h3>
          <label>
            Название
            <input
              maxLength={100}
              value={draft.name}
              onChange={(e) => setDraft((old) => ({ ...old, name: e.target.value }))}
            />
          </label>
          <label>
            Тип
            <select
              value={draft.kind}
              onChange={(e) =>
                setDraft((old) => ({ ...old, kind: e.target.value as Draft["kind"] }))
              }
            >
              <option value="character">Персонаж</option>
              <option value="style">Стиль</option>
              <option value="brand">Бренд</option>
            </select>
          </label>
          <label>
            Неизменяемые характеристики
            <textarea
              rows={4}
              maxLength={800}
              value={draft.description}
              onChange={(e) => setDraft((old) => ({ ...old, description: e.target.value }))}
            />
          </label>
          {Object.entries(lockLabels).map(([key, label]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={draft.locks.includes(key as Lock)}
                onChange={(e) =>
                  setDraft((old) => ({
                    ...old,
                    locks: e.target.checked
                      ? [...old.locks, key as Lock]
                      : old.locks.filter((lock) => lock !== key)
                  }))
                }
              />
              {label}
            </label>
          ))}
          <p>Выбрано эталонов: {draft.reference_ids.length}/2.</p>
          <button
            type="button"
            disabled={
              !draft.name.trim() ||
              !draft.description.trim() ||
              !draft.locks.length ||
              !draft.reference_ids.length
            }
            onClick={() => void save()}
          >
            Сохранить профиль
          </button>
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              setDraft(empty());
            }}
          >
            Новый профиль
          </button>
          <h3>Сохранённые профили</h3>
          {library.profiles.map((profile) => (
            <div key={profile.id}>
              <strong>
                {profile.name} · v{profile.version}
              </strong>
              <p>{profile.description}</p>
              <button type="button" onClick={() => onSelect(profile)}>
                Использовать в генерации
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditing(profile);
                  setDraft(profileDraft(profile));
                }}
              >
                Редактировать
              </button>
              <button type="button" onClick={() => void removeProfile(profile)}>
                Удалить профиль
              </button>
            </div>
          ))}
        </fieldset>
      )}
    </details>
  );
}
