"use client";
import { useEffect, useRef, useState } from "react";
import { mediaAssetUrl, type MediaJob } from "../media-generation/media-panel";
import { parseMediaJobListResponse } from "../media-generation/media-job-response";
import { siteResourceFromBytes } from "./site-resource-upload";
import type { SiteResource } from "./site-project";
import styles from "./sites.module.css";

export function SiteMediaPicker({
  content,
  disabled,
  onImport
}: {
  content: string;
  disabled: boolean;
  onImport: (resource: SiteResource) => void;
}) {
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const latest = useRef(content);
  latest.current = content;
  useEffect(() => () => active.current?.abort(), []);
  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (active.current || disabled) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      await operation(AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]));
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Image Studio недоступна");
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  };
  const pick = jobs.find((job) => job.id === selected);
  const eligible = Boolean(
    pick?.asset &&
    pick.asset.bytes <= 64 * 1024 &&
    ["image/png", "image/jpeg", "image/webp"].includes(pick.asset.mime)
  );
  return (
    <details>
      <summary>Импорт из Image Studio</summary>
      <p>
        Скопируйте уже созданное изображение из своей галереи. Новая генерация и передача модели не
        запускаются.
      </p>
      <button
        type="button"
        disabled={busy || disabled}
        onClick={() =>
          void run(async (signal) => {
            const response = await fetch("/api/v1/media/jobs", { cache: "no-store", signal });
            if (!response.ok) throw Error("Галерея недоступна");
            const items = parseMediaJobListResponse(await response.json())
              .filter((job) => job.kind === "image" && job.status === "done" && Boolean(job.asset))
              .slice(0, 100);
            signal.throwIfAborted();
            setJobs(items);
            setLoaded(true);
          })
        }
      >
        Загрузить галерею
      </button>
      {loaded && (
        <>
          <label>
            Изображение Image Studio
            <select
              value={selected}
              disabled={disabled || busy}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">Выберите изображение</option>
              {jobs.map((job) => (
                <option key={job.id} value={job.id}>
                  {job.id.slice(0, 8)} · {Math.ceil((job.asset?.bytes ?? 0) / 1024)} КиБ
                </option>
              ))}
            </select>
          </label>
          {pick && !eligible && (
            <p className={styles.caption}>
              Нужен PNG/JPEG/WebP до 64 КиБ. Уменьшите изображение перед загрузкой.
            </p>
          )}
          <button
            type="button"
            disabled={disabled || busy || !eligible}
            onClick={() =>
              void run(async (signal) => {
                if (!pick || !eligible) return;
                const startedWith = content;
                const response = await fetch(mediaAssetUrl(pick.id), { cache: "no-store", signal });
                if (!response.ok) throw Error("Изображение недоступно");
                const bytes = new Uint8Array(await response.arrayBuffer());
                signal.throwIfAborted();
                if (latest.current !== startedWith)
                  throw Error("Проект изменился. Повторите импорт.");
                const resource = siteResourceFromBytes(
                  "studio-" + pick.id.slice(0, 12) + ".png",
                  bytes
                );
                onImport(resource);
              })
            }
          >
            Добавить изображение в проект
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
