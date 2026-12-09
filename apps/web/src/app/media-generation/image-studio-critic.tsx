"use client";
import { useEffect, useRef, useState } from "react";
import { CHAT_ATTACHMENT_LIMITS } from "@cosmora/contracts";
import { observePresentationRun } from "../presentations/observe-model-run";
import { mediaAssetUrl, type MediaJob } from "./media-panel";
import { parseMediaJobListResponse } from "./media-job-response";
import type { StudioProfile } from "./image-studio-library";

type Input = {
  attempt: string;
  job_ids: string[];
  requirements: string;
  profile?: { id: string; version: number };
};
type Result = {
  status: string;
  provider?: string;
  model?: string;
  report?: {
    verdict: string;
    observations: string[];
    recommendation: string;
    preferred: string;
    identity_consistency: string;
  };
};
const root = "/api/v1/media/image-studio";
export function ImageStudioCritic() {
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [profiles, setProfiles] = useState<StudioProfile[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [profile, setProfile] = useState("");
  const [requirements, setRequirements] = useState("");
  const [consent, setConsent] = useState(false);
  const [attempt, setAttempt] = useState<Input | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const request = async (path: string, signal: AbortSignal, body?: unknown) => {
    const response = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers:
        body === undefined
          ? {}
          : { "content-type": "application/json", "x-kosmora-media-consent": "explicit" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)])
    });
    if (!response.ok) throw Error(`HTTP_${response.status}`);
    return response;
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
  const load = () =>
    run(async (signal) => {
      const [history, library] = await Promise.all([
        request("/api/v1/media/jobs", signal),
        request(root + "/library", signal)
      ]);
      const items = parseMediaJobListResponse(await history.json()).filter(
        (job) =>
          job.kind === "image" &&
          job.status === "done" &&
          ["image/png", "image/jpeg"].includes(job.asset?.mime ?? "") &&
          (job.asset?.bytes ?? Infinity) <= CHAT_ATTACHMENT_LIMITS.imageBytes
      );
      const data = (await library.json()) as { profiles: StudioProfile[] };
      if (!Array.isArray(data.profiles)) throw Error("INVALID_LIBRARY");
      if (!signal.aborted) {
        setJobs(items);
        setProfiles(data.profiles);
        setLoaded(true);
      }
    });
  const start = () =>
    run(async (signal) => {
      if (!consent || !selected.length || selected.length > (profile ? 1 : 2)) return;
      const anchor = profiles.find((item) => item.id === profile);
      if (profile && !anchor) return;
      const input = attempt ?? {
        attempt: crypto.randomUUID(),
        job_ids: [...selected],
        requirements,
        ...(anchor ? { profile: { id: anchor.id, version: anchor.version } } : {})
      };
      setAttempt(input);
      const accepted = (await (
        await request(root + "/critic", signal, { ...input, consent: true })
      ).json()) as { run_id: string };
      await observePresentationRun(accepted.run_id, signal);
      const next = (await (await request(root + "/critic/status", signal, input)).json()) as Result;
      if (!signal.aborted) setResult(next);
    });
  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open && !loaded) void load();
      }}
    >
      <summary>Visual Critic · сравнение вариантов</summary>
      <p>
        Один или два сохранённых PNG/JPEG до 1 МБ каждый. Для проверки профиля выберите один
        результат: модель сравнит его с первым эталоном профиля. Это оценка, а не гарантия
        совпадения.
      </p>
      <button type="button" disabled={busy || Boolean(attempt)} onClick={() => void load()}>
        Обновить изображения
      </button>
      {loaded && (
        <fieldset disabled={busy || Boolean(attempt)}>
          <label>
            Проверять профиль
            <select
              value={profile}
              onChange={(event) => {
                setProfile(event.target.value);
                setSelected([]);
                setConsent(false);
              }}
            >
              <option value="">Не проверять</option>
              {profiles.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          {jobs.map((job) => (
            <label
              key={job.id}
              style={{ display: "inline-flex", alignItems: "center", gap: 6, margin: 4 }}
            >
              <input
                type="checkbox"
                checked={selected.includes(job.id)}
                disabled={!selected.includes(job.id) && selected.length >= (profile ? 1 : 2)}
                onChange={(event) => {
                  setSelected((old) =>
                    event.target.checked ? [...old, job.id] : old.filter((id) => id !== job.id)
                  );
                  setConsent(false);
                }}
              />
              <img
                src={mediaAssetUrl(job.id)}
                alt={`Изображение ${job.id.slice(0, 8)}`}
                loading="lazy"
                style={{ width: 80, height: 80, objectFit: "contain" }}
              />
              {selected.includes(job.id) ? (selected.indexOf(job.id) === 0 ? "A" : "B") : ""}
            </label>
          ))}
          <label>
            Что проверить
            <textarea
              rows={3}
              maxLength={1800}
              value={requirements}
              onChange={(event) => {
                setRequirements(event.target.value);
                setConsent(false);
              }}
            />
          </label>
        </fieldset>
      )}
      <label>
        <input
          type="checkbox"
          checked={consent}
          disabled={busy}
          onChange={(event) => setConsent(event.target.checked)}
        />
        Разрешаю один запрос к мультимодальной модели
      </label>
      <button
        type="button"
        disabled={!loaded || busy || !selected.length || !consent || result?.status === "succeeded"}
        onClick={() => void start()}
      >
        {attempt ? "Подключиться к проверке" : "Проверить изображения"}
      </button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <p role="status">
          {result.status} · {result.provider} {result.model}
        </p>
      )}
      {result?.report && (
        <>
          <p>
            Оценка: {result.report.verdict} · предпочтение: {result.report.preferred} · совпадение
            признаков: {result.report.identity_consistency}
          </p>
          <ul>
            {result.report.observations.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
          <p>{result.report.recommendation}</p>
        </>
      )}
      {attempt &&
        !busy &&
        result &&
        ["succeeded", "failed", "cancelled", "invalid_result"].includes(result.status) && (
          <button
            type="button"
            onClick={() => {
              setAttempt(null);
              setResult(null);
              setConsent(false);
              setError("");
            }}
          >
            Новая проверка
          </button>
        )}
    </details>
  );
}
