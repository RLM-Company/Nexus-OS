"use client";

import { useEffect, useRef, useState } from "react";
import { parseMediaJobListResponse } from "../media-generation/media-job-response";
import { mediaAssetUrl, type MediaJob } from "../media-generation/media-panel";
import { prepareChatImage } from "../prepare-chat-image";
import { api, endpoint, json } from "./client";
import { PresentationReferenceSearch } from "./presentation-reference-search";
import {
  PresentationReferenceAnalysis,
  type ApprovedAnalysis
} from "./presentation-reference-analysis";
import styles from "./presentations.module.css";

type Reference = { id: string; name: string; size_bytes: number };
type Library = {
  items: Reference[];
  selected: string[];
  approved: ApprovedAnalysis | null;
  mode: "automatic" | "upload" | "search";
  version: number;
  deck_version: number;
};

export function PresentationReferences({
  deckId,
  disabled
}: {
  deckId: string;
  disabled: boolean;
}) {
  const [library, setLibrary] = useState<Library | null>(null);
  const [studio, setStudio] = useState<MediaJob[]>([]);
  const [studioId, setStudioId] = useState("");
  const [busy, setBusy] = useState(false);
  const [selectionDirty, setSelectionDirty] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const active = useRef<AbortController | null>(null);
  const url = `${endpoint}/${deckId}/references`;

  useEffect(() => () => active.current?.abort(), []);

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
            ? "Проект изменился. Обновите список перед сохранением."
            : String(cause)
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  };
  const refresh = () =>
    run(async (signal) => {
      const current = await api<Library>(url, { signal });
      if (!signal.aborted) {
        setLibrary(current);
        setSelectionDirty(false);
      }
    });
  const upload = (file: File) =>
    run(async (signal) => {
      const image = await prepareChatImage(file);
      signal.throwIfAborted();
      await api<Reference>(url, { method: "POST", signal, ...json(image) });
      const current = await api<Library>(url, { signal });
      if (!signal.aborted) {
        setLibrary((prior) => (prior ? { ...prior, items: current.items } : current));
        setStatus("Образец добавлен в библиотеку. Выберите его для проекта.");
      }
    });
  const loadStudio = () =>
    run(async (signal) => {
      const jobs = parseMediaJobListResponse(await api<unknown>("/api/v1/media/jobs", { signal }));
      setStudio(
        jobs.filter(
          (job) =>
            job.kind === "image" &&
            job.status === "done" &&
            job.asset &&
            ["image/png", "image/jpeg"].includes(job.asset.mime) &&
            job.asset.bytes <= 1_000_000 &&
            job.asset.sha256
        )
      );
    });
  const chosen = studio.find((job) => job.id === studioId);
  const importStudio = () =>
    run(async (signal) => {
      if (!chosen?.asset?.sha256 || disabled) return;
      await api<Reference>(`${url}/from-studio`, {
        method: "POST",
        signal,
        ...json({ source_id: chosen.id, sha256: chosen.asset.sha256, reviewed: true })
      });
      const current = await api<Library>(url, { signal });
      if (!signal.aborted) {
        setLibrary((prior) => (prior ? { ...prior, items: current.items } : current));
        setStatus("Изображение Studio добавлено. Выберите его как референс.");
      }
    });
  const save = () =>
    run(async (signal) => {
      if (!library || disabled) return;
      const current = await api<Library>(`${url}/selection`, {
        method: "PUT",
        signal,
        ...json({
          version: library.version,
          deck_version: library.deck_version,
          mode: library.mode,
          selected: library.selected
        })
      });
      if (!signal.aborted) {
        setLibrary(current);
        setSelectionDirty(false);
        setStatus("Выбор сохранён. Генерация не запускалась.");
      }
    });

  return (
    <details
      className={styles.sourcePanel}
      onToggle={(event) => {
        if (event.currentTarget.open && !library) void refresh();
      }}
    >
      <summary>Референсы · Presentations 2.0</summary>
      <p>Добавьте образцы дизайна или оставьте автоматический выбор. Загрузка не запускает ИИ.</p>
      <PresentationReferenceSearch deckId={deckId} />
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      <button type="button" disabled={busy} onClick={() => void refresh()}>
        Обновить библиотеку
      </button>
      {library && (
        <fieldset disabled={disabled || busy}>
          <label>
            Способ выбора дизайна
            <select
              value={library.mode}
              onChange={(event) => {
                const mode = event.target.value === "upload" ? "upload" : "automatic";
                setSelectionDirty(true);
                setLibrary({
                  ...library,
                  mode,
                  selected: mode === "automatic" ? [] : library.selected
                });
              }}
            >
              <option value="automatic">Доверить ИИ</option>
              <option value="upload">Мои референсы</option>
              {library.mode === "search" && <option value="search">Сохранённый поиск</option>}
            </select>
          </label>
          <label>
            Добавить PNG/JPEG
            <input
              type="file"
              accept=".png,.jpg,.jpeg"
              disabled={library.items.length >= 12}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void upload(file);
              }}
            />
          </label>
          <button type="button" onClick={() => void loadStudio()}>
            Изображения Studio
          </button>
          {studio.length > 0 && (
            <label>
              Из галереи Studio
              <select value={studioId} onChange={(event) => setStudioId(event.target.value)}>
                <option value="">Выберите изображение</option>
                {studio.map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.created_at} · {job.id.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {chosen && (
            <div>
              <img src={mediaAssetUrl(chosen.id)} alt="Выбранный образец Studio" width={180} />
              <button type="button" onClick={() => void importStudio()}>
                Добавить из Studio
              </button>
            </div>
          )}
          <div className={styles.referenceGallery}>
            {library.items.map((item) => (
              <label key={item.id}>
                {/* Local authenticated binary endpoint, not an external image URL. */}
                <img src={`${url}/${item.id}/image`} alt={item.name} loading="lazy" />
                <span>{item.name}</span>
                <input
                  type="checkbox"
                  checked={library.selected.includes(item.id)}
                  onChange={(event) => {
                    setSelectionDirty(true);
                    setLibrary({
                      ...library,
                      mode: "upload",
                      selected: event.target.checked
                        ? [...library.selected, item.id]
                        : library.selected.filter((id) => id !== item.id)
                    });
                  }}
                />
                Использовать в дизайне
              </label>
            ))}
          </div>
          <small>{library.items.length} / 12 образцов</small>
          <button type="button" onClick={() => void save()}>
            Сохранить выбор референсов
          </button>
        </fieldset>
      )}
      {library && (
        <PresentationReferenceAnalysis
          key={library.version}
          deckId={deckId}
          version={library.version}
          selectedCount={library.selected.length}
          approved={library.approved}
          disabled={disabled || busy || selectionDirty || library.mode === "automatic"}
          onApproved={() => void refresh()}
        />
      )}
    </details>
  );
}
