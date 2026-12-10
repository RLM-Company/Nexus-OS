"use client";

import { useEffect, useRef, useState } from "react";
import type { ChatImageAttachment } from "@cosmora/contracts";
import { parseMediaJobListResponse } from "./media-job-response";
import { mediaAssetUrl, type MediaJob } from "./media-panel";
import type { ImageRequestOptions } from "./media-image-options";
import { buildImageBatch, batchRequestId, type BatchMode } from "./image-studio-batch";
import styles from "./media-workbench.module.css";
import type { StudioProfile } from "./image-studio-library";

type Slot = {
  requestId: string;
  status: "waiting" | "sending" | "unknown" | "stopped" | MediaJob["status"];
  job?: MediaJob;
  error?: string;
};
type Caps = { ready: boolean; owner_slots: number; global_slots: number; max_variants: number };
const url = "/api/v1/media";
const active = (job: MediaJob) => job.status === "queued" || job.status === "running";
async function request<T>(path: string, signal: AbortSignal, init?: RequestInit): Promise<T> {
  const response = await fetch(url + path, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)])
  });
  if (!response.ok) throw Error(`HTTP_${response.status}`);
  return (await response.json()) as T;
}

export function ImageStudioBatchPanel({
  prompt,
  options,
  references,
  sourceId,
  maskBase64,
  maskSourceHash,
  profile,
  disabled,
  onUseResult
}: {
  prompt: string;
  options: ImageRequestOptions | null;
  references: readonly ChatImageAttachment[];
  sourceId: string | undefined;
  maskBase64: string | undefined;
  maskSourceHash: string | undefined;
  profile: StudioProfile | null;
  disabled: boolean;
  onUseResult: (job: MediaJob) => void;
}) {
  const [caps, setCaps] = useState<Caps | null>(null);
  const [mode, setMode] = useState<BatchMode>("variations");
  const [count, setCount] = useState(4);
  const [lines, setLines] = useState("");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [approved, setApproved] = useState<string | null>(null);
  const consentKey = JSON.stringify({
    mode,
    count,
    lines,
    prompt,
    options,
    references,
    sourceId,
    maskBase64,
    maskSourceHash,
    profile: profile && { id: profile.id, version: profile.version }
  });
  const consent = approved === consentKey;
  const setConsent = (value: boolean) => setApproved(value ? consentKey : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const stop = useRef(false);
  const frozen = useRef(false);
  useEffect(() => {
    const abort = new AbortController();
    void request<Caps>("/image-studio/capabilities", abort.signal)
      .then((value) => {
        if (
          !abort.signal.aborted &&
          value.ready &&
          Number.isInteger(value.owner_slots) &&
          value.owner_slots >= 1 &&
          value.owner_slots <= 4 &&
          value.global_slots === 4 &&
          value.max_variants === 8
        )
          setCaps(value);
      })
      .catch(() => {});
    return () => {
      abort.abort();
      controller.current?.abort();
    };
  }, []);
  const update = (id: string, patch: Partial<Slot>) =>
    setSlots((old) => old.map((slot) => (slot.requestId === id ? { ...slot, ...patch } : slot)));
  const refresh = async (signal: AbortSignal) => {
    const items = parseMediaJobListResponse(await request<unknown>("/jobs", signal));
    setSlots((old) =>
      old.map((slot) => {
        const job = items.find(
          (item) => item.kind === "image" && item.client_request_id === slot.requestId
        );
        return job ? { ...slot, job, status: job.status } : slot;
      })
    );
    return items;
  };
  const lookup = () => {
    if (busy) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError("");
    void refresh(abort.signal)
      .catch(() => setError("Не удалось проверить историю. Новые запросы не отправлены."))
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
        if (controller.current === abort) controller.current = null;
      });
  };
  const start = async () => {
    if (!caps || !options || disabled || busy || frozen.current || !consent) return;
    let prompts: string[];
    try {
      prompts = buildImageBatch(mode, prompt, lines, count);
    } catch {
      setError("Укажите 1–8 корректных описаний длиной до 2000 символов.");
      return;
    }
    if (profile && (references.length || sourceId || maskBase64)) {
      setError("Отключите другие референсы и маску, чтобы использовать профиль.");
      return;
    }
    frozen.current = true;
    setBusy(true);
    setConsent(false);
    setError("");
    stop.current = false;
    const abort = new AbortController();
    controller.current = abort;
    const batch = crypto.randomUUID();
    const ids = prompts.map((_, i) => batchRequestId(batch, i));
    setSlots(ids.map((requestId) => ({ requestId, status: "waiting" })));
    let next = 0;
    try {
      // Fail closed on unreadable history or pre-existing active jobs. This UI does
      // not bypass other work or replay any ambiguous paid request.
      const prior = await refresh(abort.signal);
      if (prior.some(active)) throw Error("ACTIVE_MEDIA");
      while (next < prompts.length && !stop.current) {
        const wave = ids.slice(next, next + caps.owner_slots);
        await Promise.all(
          wave.map(async (id, offset) => {
            if (stop.current) {
              update(id, { status: "stopped" });
              return;
            }
            update(id, { status: "sending" });
            try {
              const job = await request<MediaJob>(
                profile
                  ? "/image-studio/profiles/" + encodeURIComponent(profile.id) + "/generate"
                  : "/images",
                abort.signal,
                {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    "x-kosmora-media-consent": "explicit",
                    "Idempotency-Key": id
                  },
                  body: JSON.stringify({
                    prompt: prompts[next + offset],
                    ...options,
                    ...(profile
                      ? { version: profile.version }
                      : { count: 1, studio_parallel: true }),
                    explicit_paid_consent: true,
                    client_request_id: id,
                    ...(references.length ? { references } : {}),
                    ...(sourceId ? { source_job_id: sourceId } : {}),
                    ...(maskBase64
                      ? { mask_base64: maskBase64, source_sha256: maskSourceHash }
                      : {})
                  })
                }
              );
              parseMediaJobListResponse({ items: [job] });
              if (job.client_request_id !== id || job.kind !== "image")
                throw Error("INVALID_RECEIPT");
              update(id, { job, status: job.status });
            } catch {
              update(id, {
                status: "unknown",
                error: "Подтверждение не получено; повторной отправки не будет."
              });
              stop.current = true;
            }
          })
        );
        next += wave.length;
        let done = false;
        for (let poll = 0; poll < 80; poll++) {
          const jobs = await refresh(abort.signal);
          const found = wave.map((id) => jobs.find((job) => job.client_request_id === id));
          if (found.some((job) => job?.status === "failed" || job?.status === "cancelled"))
            stop.current = true;
          if (found.every((job) => job && !active(job))) {
            done = true;
            break;
          }
          if (stop.current) break;
          await new Promise<void>((resolve) => window.setTimeout(resolve, 1500));
          abort.signal.throwIfAborted();
        }
        if (!done) stop.current = true;
      }
    } catch {
      setError("Пакет остановлен. Проверьте историю заданий.");
    } finally {
      if (!abort.signal.aborted) {
        setSlots((old) =>
          old.map((slot) => (slot.status === "waiting" ? { ...slot, status: "stopped" } : slot))
        );
        setBusy(false);
      }
      if (controller.current === abort) controller.current = null;
    }
  };
  const cancel = async (slot: Slot) => {
    if (!slot.job || !active(slot.job) || busy) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    try {
      const job = await request<MediaJob>(
        "/jobs/" + encodeURIComponent(slot.job.id),
        abort.signal,
        { method: "DELETE" }
      );
      parseMediaJobListResponse({ items: [job] });
      if (job.id !== slot.job.id) throw Error("INVALID_RECEIPT");
      update(slot.requestId, { job, status: job.status });
    } catch {
      setError("Не удалось подтвердить отмену. Обновите статус.");
    } finally {
      if (!abort.signal.aborted) setBusy(false);
      if (controller.current === abort) controller.current = null;
    }
  };
  const unresolved = slots.some((slot) =>
    ["sending", "unknown", "queued", "running"].includes(slot.status)
  );
  return (
    <details className={styles.controls}>
      <summary>Image Studio · Пакетная генерация</summary>
      <p>
        Один промпт — несколько вариантов; разные описания — пакет; общий стиль и отдельные сцены —
        серия. Каждое изображение оплачивается отдельно.
      </p>
      {profile && (
        <p>
          Профиль {profile.name} · v{profile.version}. Модель получит его эталоны и фиксированные
          признаки.
        </p>
      )}
      <label>
        Режим
        <select
          value={mode}
          disabled={busy || slots.length > 0}
          onChange={(e) => {
            setMode(e.target.value as BatchMode);
            setConsent(false);
          }}
        >
          <option value="variations">Варианты</option>
          <option value="batch">Разные изображения</option>
          <option value="series">Серия</option>
        </select>
      </label>
      {mode === "variations" ? (
        <label>
          Количество
          <select
            aria-label="Количество вариантов"
            value={count}
            disabled={busy || slots.length > 0}
            onChange={(e) => {
              setCount(Number(e.target.value));
              setConsent(false);
            }}
          >
            {[1, 2, 4, 8].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      ) : (
        <label>
          Описания или сцены (по одной на строку)
          <textarea
            rows={5}
            maxLength={16000}
            value={lines}
            disabled={busy || slots.length > 0}
            onChange={(e) => {
              setLines(e.target.value);
              setConsent(false);
            }}
          />
        </label>
      )}
      <p>
        {caps
          ? `Доступно до ${caps.owner_slots} одновременных запросов, максимум 8 в пакете.`
          : "Пакетный маршрут пока недоступен."}
      </p>
      <label>
        <input
          type="checkbox"
          checked={consent}
          disabled={busy || slots.length > 0}
          onChange={(e) => setConsent(e.target.checked)}
        />
        Разрешаю до{" "}
        {mode === "variations"
          ? count
          : Math.min(8, lines.split(/\r?\n/u).filter((line) => line.trim()).length)}{" "}
        отдельных запросов с текущими настройками и референсами
      </label>
      <button
        type="button"
        disabled={!caps || !options || disabled || busy || !consent || slots.length > 0}
        onClick={() => void start()}
      >
        Запустить пакет
      </button>
      {busy && (
        <button
          type="button"
          onClick={() => {
            stop.current = true;
          }}
        >
          Остановить новые запросы
        </button>
      )}
      {slots.length > 0 && (
        <button type="button" disabled={busy} onClick={lookup}>
          Проверить результаты без генерации
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      <div aria-live="polite">
        {slots.length > 0 && (
          <p>
            Принято сервером: {slots.filter((slot) => slot.job).length}/{slots.length} · готово:{" "}
            {slots.filter((slot) => slot.status === "done").length} · неотправлено:{" "}
            {slots.filter((slot) => slot.status === "waiting" || slot.status === "stopped").length}
          </p>
        )}
        <div className={styles.batchGrid}>
          {slots.map((slot, index) => (
            <section key={slot.requestId}>
              <p>
                Изображение {index + 1} · {slot.status}
              </p>
              {slot.error && <p>{slot.error}</p>}
              {slot.job?.status === "done" && (
                <>
                  <img
                    src={mediaAssetUrl(slot.job.id)}
                    alt={`Вариант ${index + 1}`}
                    loading="lazy"
                    style={{ maxWidth: "100%" }}
                  />
                  <a href={mediaAssetUrl(slot.job.id) + "?download=1"}>Скачать</a>
                  <button type="button" disabled={busy} onClick={() => onUseResult(slot.job!)}>
                    Использовать результат
                  </button>
                </>
              )}
              {slot.job && active(slot.job) && (
                <button type="button" disabled={busy} onClick={() => void cancel(slot)}>
                  Отменить задание
                </button>
              )}
            </section>
          ))}
        </div>
      </div>
      {slots.length > 0 && !unresolved && !busy && (
        <button
          type="button"
          onClick={() => {
            frozen.current = false;
            setSlots([]);
            setConsent(false);
          }}
        >
          Новый пакет
        </button>
      )}
      <p>
        При выходе со страницы новые запросы не запускаются; принятые задания остаются в истории.
        Неизвестный результат не повторяется автоматически.
      </p>
    </details>
  );
}
