"use client";
import { useEffect, useRef, useState } from "react";
import { mediaAssetUrl, type MediaJob } from "./media-panel";
import { parseMediaJobListResponse } from "./media-job-response";
import { imageLineage } from "./image-studio-lineage";
import { CHAT_ATTACHMENT_LIMITS } from "@cosmora/contracts";
import styles from "./image-gallery.module.css";

type Collection = { id: string; name: string; job_ids: string[]; version: number };
const url = "/api/v1/media/image-studio/collections";
export function ImageStudioGalleryProjects({
  editingReady,
  onUseImage
}: {
  editingReady: boolean;
  onUseImage: (job: MediaJob) => void;
}) {
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [editing, setEditing] = useState<Collection | null>(null);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [filtered, setFiltered] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const request = async (path: string, signal: AbortSignal, method = "GET", body?: unknown) => {
    const response = await fetch(path, {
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
  const load = async (signal: AbortSignal) => {
    const [history, groups] = await Promise.all([
      request("/api/v1/media/jobs", signal),
      request(url, signal)
    ]);
    const parsed = parseMediaJobListResponse(await history.json());
    const data = (await groups.json()) as { items: Collection[] };
    if (!Array.isArray(data.items)) throw Error("INVALID_COLLECTIONS");
    if (!signal.aborted) {
      setJobs(parsed);
      setCollections(data.items);
      setLoaded(true);
    }
  };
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
  const select = (group: Collection | null) => {
    setEditing(group);
    setName(group?.name ?? "");
    setSelected(group ? [...group.job_ids] : []);
    setFiltered(false);
  };
  const save = () =>
    run(async (signal) => {
      if (!name.trim() || selected.length > 100) return;
      const result = (await (
        await request(editing ? url + "/" + editing.id : url, signal, editing ? "PUT" : "POST", {
          name,
          job_ids: selected,
          ...(editing ? { version: editing.version } : {})
        })
      ).json()) as Collection;
      select(result);
      await load(signal);
    });
  const tree = imageLineage(jobs),
    visible = filtered ? tree.filter(({ job }) => selected.includes(job.id)) : tree;
  const missing = selected.filter((id) => !tree.some(({ job }) => job.id === id));
  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open && !loaded) void run(load);
      }}
    >
      <summary>Проекты и дерево версий</summary>
      <p>
        Связи показывают сохранённые исходники редактирования. Варианты без исходника остаются
        самостоятельными изображениями.
      </p>
      <button type="button" disabled={busy} onClick={() => void run(load)}>
        Обновить дерево
      </button>
      {error && <p role="alert">{error}</p>}
      {loaded && (
        <fieldset disabled={busy}>
          <label>
            Коллекция
            <select
              value={editing?.id ?? ""}
              onChange={(event) =>
                select(collections.find((group) => group.id === event.target.value) ?? null)
              }
            >
              <option value="">Новая коллекция</option>
              {collections.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Название
            <input value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
          </label>
          <label>
            <input
              type="checkbox"
              checked={filtered}
              onChange={(event) => setFiltered(event.target.checked)}
            />
            Показывать только выбранные изображения
          </label>
          <button
            type="button"
            disabled={!name.trim() || missing.length > 0}
            onClick={() => void save()}
          >
            Сохранить коллекцию · {selected.length}
          </button>
          {editing && (
            <button
              type="button"
              onClick={() =>
                void run(async (signal) => {
                  if (!window.confirm("Удалить коллекцию, не удаляя изображения?")) return;
                  await request(
                    url + "/" + editing.id + "?version=" + editing.version,
                    signal,
                    "DELETE"
                  );
                  select(null);
                  await load(signal);
                })
              }
            >
              Удалить коллекцию
            </button>
          )}
          {missing.length > 0 && (
            <>
              <p>
                Недоступных изображений: {missing.length}. Удалите их из состава перед сохранением.
              </p>
              <button
                type="button"
                onClick={() => setSelected((old) => old.filter((id) => !missing.includes(id)))}
              >
                Убрать недоступные
              </button>
            </>
          )}
          <div className={styles.grid}>
            {visible.map(({ job, depth, missingParent }) => (
              <section key={job.id} style={{ paddingInlineStart: Math.min(depth, 5) * 8 }}>
                <img
                  src={mediaAssetUrl(job.id)}
                  alt={`Изображение ${job.id.slice(0, 8)}`}
                  loading="lazy"
                  style={{ width: "100%", objectFit: "contain" }}
                />
                <label>
                  <input
                    type="checkbox"
                    checked={selected.includes(job.id)}
                    disabled={!selected.includes(job.id) && selected.length >= 100}
                    onChange={(event) =>
                      setSelected((old) =>
                        event.target.checked ? [...old, job.id] : old.filter((id) => id !== job.id)
                      )
                    }
                  />
                  В коллекцию
                </label>
                <p>
                  {missingParent
                    ? "Исходник отсутствует"
                    : depth
                      ? `Версия · уровень ${depth}`
                      : "Исходное изображение"}
                </p>
                <a href={mediaAssetUrl(job.id) + "?download=1"}>Скачать</a>
                <button
                  type="button"
                  disabled={
                    !editingReady ||
                    !["image/png", "image/jpeg"].includes(job.asset?.mime ?? "") ||
                    (job.asset?.bytes ?? Infinity) > CHAT_ATTACHMENT_LIMITS.imageBytes
                  }
                  onClick={() => onUseImage(job)}
                >
                  Продолжить эту ветку
                </button>
              </section>
            ))}
          </div>
        </fieldset>
      )}
    </details>
  );
}
