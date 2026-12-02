import { useEffect, useRef, useState } from "react";
import type { StudioStoryboard } from "@cosmora/contracts";
import { mediaAssetUrl, mediaErrorName, type MediaJob } from "./media-panel";
import { parseMediaJobListResponse } from "./media-job-response";
import styles from "./media-workbench.module.css";

const endpoint = "/api/v1/media/video-assembly";
const jobsUrl = "/api/v1/media/jobs";

export function VideoAssemblyPanel({
  board,
  saving,
  onSelect,
  ready,
  maxClips
}: {
  board: StudioStoryboard;
  saving: boolean;
  onSelect: (sceneId: string, clipId: string) => void;
  ready: boolean;
  maxClips: number;
}) {
  const [jobs, setJobs] = useState<MediaJob[] | null>(null);
  const [historyReadable, setHistoryReadable] = useState(false);
  const [assemblyId, setAssemblyId] = useState<string>();
  const [notice, setNotice] = useState<{ text: string; unknownRequest?: string }>();
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);

  async function load(signal?: AbortSignal) {
    const current = ++sequence.current;
    try {
      const response = await fetch(jobsUrl, {
        cache: "no-store",
        signal: signal ?? AbortSignal.timeout(8000)
      });
      if (!response.ok) throw Error();
      const items = parseMediaJobListResponse(await response.json());
      if (sequence.current === current && !signal?.aborted) {
        setJobs(items);
        setHistoryReadable(true);
      }
    } catch {
      if (sequence.current === current && !signal?.aborted) setHistoryReadable(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      if (document.visibilityState === "visible")
        void load(AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]));
    };
    refresh();
    const timer = window.setInterval(refresh, 2000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  const clips = board.scenes.map(({ id, accepted_version, selected_clip_id }) => {
    const options = (jobs ?? []).filter(
      (job) =>
        job.kind === "video" &&
        job.status === "done" &&
        job.asset?.mime === "video/mp4" &&
        job.parameters?.scene_id === id &&
        job.parameters.scene_version === accepted_version
    );
    const explicit = selected_clip_id;
    return {
      id,
      options,
      selected: explicit
        ? options.some((job) => job.id === explicit)
          ? explicit
          : ""
        : options.length === 1
          ? options[0]!.id
          : ""
    };
  });
  const assemblies = (jobs ?? []).filter(
    (job) => job.kind === "video" && job.parameters?.assembly === true
  );
  const recovered = notice?.unknownRequest
    ? assemblies.find((job) => job.client_request_id === notice.unknownRequest)
    : undefined;
  const current = recovered ?? assemblies.find((item) => item.id === assemblyId) ?? assemblies[0];
  const active = assemblies.find((job) => job.status === "queued" || job.status === "running");
  const statusJob = active ?? current;
  const clipIds = clips.map(({ selected }) => selected);
  const matching = assemblies.find(
    (job) =>
      job.parameters?.storyboard_version === board.version &&
      JSON.stringify(job.parameters.clip_job_ids) === JSON.stringify(clipIds)
  );
  const resumable =
    matching?.status === "failed" && matching.error_code === "INTERRUPTED"
      ? matching.client_request_id
      : undefined;
  const available =
    historyReadable && clips.length >= 2 && clips.length <= maxClips && clipIds.every(Boolean);

  async function assemble() {
    if (!available || busy || saving || active || !ready) return;
    if (
      matching &&
      (matching.status === "done" || matching.status === "queued" || matching.status === "running")
    ) {
      setAssemblyId(matching.id);
      return;
    }
    setBusy(true);
    setNotice(undefined);
    let requestId: string | undefined;
    try {
      if (resumable) requestId = resumable;
      else {
        const payload = JSON.stringify([board.version, clipIds, matching?.id ?? null]);
        const digest = new Uint8Array(
          await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload))
        );
        requestId =
          "assembly-" + Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
      }
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-kosmora-media-consent": "explicit" },
        body: JSON.stringify({
          storyboard_version: board.version,
          clip_job_ids: clipIds,
          client_request_id: requestId
        }),
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) {
        const payload = (await response.json()) as { error?: { code?: string } };
        setNotice({
          text:
            payload.error?.code === "STORYBOARD_CONFLICT"
              ? "Сцены изменились. Обновите страницу для сборки актуальных версий."
              : mediaErrorName(payload.error?.code ?? "MEDIA_FAILURE")
        });
      } else {
        const { id } = (await response.json()) as { id: string };
        setAssemblyId(id);
      }
    } catch {
      setNotice({
        text: "Подтверждение потеряно. Проверьте историю. Повтор с теми же клипами использует тот же запрос.",
        ...(requestId ? { unknownRequest: requestId } : {})
      });
    } finally {
      await load();
      setBusy(false);
    }
  }

  async function cancel(id: string) {
    setBusy(true);
    setNotice(undefined);
    try {
      const response = await fetch(`${jobsUrl}/${encodeURIComponent(id)}`, {
        method: "DELETE",
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) throw Error();
    } catch {
      setNotice({ text: "Не удалось подтвердить отмену. Проверьте историю сборки." });
    } finally {
      await load();
      setBusy(false);
    }
  }

  return (
    <section aria-label="Сборка видео">
      <h3>Сборка видео</h3>
      {!ready && <p>Локальная сборка MP4 недоступна на этом сервере.</p>}
      {ready && (
        <>
          <p>Выберите готовые клипы принятых версий. Они войдут в MP4 в порядке сцен.</p>
          {(clips.length < 2 || clips.length > maxClips) && (
            <p>Для сборки нужно от 2 до {maxClips} сцен.</p>
          )}
          {clips.map((clip, index) => (
            <div key={clip.id}>
              <label>
                Клип сцены {index + 1}{" "}
                <select
                  disabled={!clip.options.length || saving || busy || Boolean(active)}
                  value={clip.selected}
                  onChange={(event) => onSelect(clip.id, event.target.value)}
                >
                  {!clip.selected && (
                    <option value="" disabled>
                      {clip.options.length ? "Выберите готовый клип" : "Нет клипа принятой версии"}
                    </option>
                  )}
                  {clip.options.map((job, position) => (
                    <option value={job.id} key={job.id}>
                      Клип {position + 1} · {new Date(job.created_at).toLocaleString("ru")}
                    </option>
                  ))}
                </select>
              </label>
              {clip.selected && (
                <video
                  controls
                  preload="none"
                  className={styles.clipPreview}
                  aria-label={`Предпросмотр клипа сцены ${index + 1}`}
                  src={mediaAssetUrl(clip.selected)}
                />
              )}
            </div>
          ))}
          {!historyReadable && <p role="status">История клипов пока недоступна.</p>}
          <button
            type="button"
            disabled={!available || busy || saving || Boolean(active)}
            onClick={() => void assemble()}
          >
            {matching?.status === "done"
              ? "Открыть MP4"
              : resumable
                ? "Продолжить сборку MP4"
                : "Собрать MP4"}
          </button>
        </>
      )}
      {assemblies.length > 1 && (
        <label>
          Версия сборки{" "}
          <select
            value={current?.id}
            onChange={(event) => {
              setNotice(undefined);
              setAssemblyId(event.target.value);
            }}
          >
            {assemblies.map((assembly) => (
              <option value={assembly.id} key={assembly.id}>
                Раскадровка{" "}
                {typeof assembly.parameters?.storyboard_version === "number"
                  ? assembly.parameters.storyboard_version
                  : "—"}{" "}
                · {new Date(assembly.created_at).toLocaleString("ru")}
              </option>
            ))}
          </select>
        </label>
      )}
      {active && (
        <button type="button" disabled={busy} onClick={() => void cancel(active.id)}>
          Отменить сборку
        </button>
      )}
      {statusJob && (
        <p role="status">
          {
            {
              queued: "Сборка в очереди",
              running: "Сборка выполняется",
              done: "MP4 готов",
              failed: "Сборка прервана",
              cancelled: "Сборка отменена"
            }[statusJob.status]
          }
          {statusJob.error_code && ` · ${mediaErrorName(statusJob.error_code)}`}
        </p>
      )}
      {current?.status === "done" && current.asset?.mime === "video/mp4" && (
        <>
          <video
            key={current.id}
            controls
            preload="metadata"
            aria-label="Собранное видео MP4"
            src={mediaAssetUrl(current.id)}
          />
          <a href={mediaAssetUrl(current.id) + "?download=1"}>Скачать собранный MP4</a>
        </>
      )}
      {notice && !recovered && <p role="alert">{notice.text}</p>}
    </section>
  );
}
