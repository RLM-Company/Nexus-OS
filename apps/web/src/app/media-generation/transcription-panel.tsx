import { useEffect, useState } from "react";
import { mediaErrorName, statusName, useMediaJob, type MediaJob } from "./media-panel";
import { parseMediaJobListResponse } from "./media-job-response";
import styles from "./media-workbench.module.css";

const formats = new Map([
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["webm", "audio/webm"],
  ["m4a", "audio/mp4"],
  ["mp4", "audio/mp4"]
]);

export function TranscriptionPanel({ ready }: { ready: boolean }) {
  const {
    job,
    start,
    cancel,
    checkUnknown,
    submitting,
    recovering,
    unknown,
    historyUnverified,
    error
  } = useMediaJob("transcription");
  const [file, setFile] = useState<{ name: string; mime: string; bytes: string }>();
  const [reading, setReading] = useState(false);
  const [consent, setConsent] = useState(false);
  const [fileError, setFileError] = useState("");
  const [versions, setVersions] = useState<MediaJob[]>([]);
  const [selected, setSelected] = useState("");
  const active = job?.status === "queued" || job?.status === "running";
  const displayed = versions.find(({ id }) => id === selected) ?? job;
  const transcript = displayed?.status === "done" ? displayed.transcript : undefined;

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/v1/media/jobs", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const jobs = parseMediaJobListResponse(await response.json());
        if (!controller.signal.aborted)
          setVersions(
            jobs.filter((entry) => entry.kind === "transcription" && entry.status === "done")
          );
      })
      .catch(() => {
        if (!controller.signal.aborted) setVersions([]);
      });
    return () => controller.abort();
  }, [job?.id, job?.status]);

  function read(input: File | undefined) {
    setConsent(false);
    setFile(undefined);
    setFileError("");
    if (!input) return;
    const mime = formats.get(input.name.split(".").at(-1)?.toLowerCase() ?? "");
    if (!mime || input.size === 0 || input.size > 1_500_000) {
      setFileError("Выберите непустой аудиофайл до 1,5 МБ в одном из указанных форматов.");
      return;
    }
    const reader = new FileReader();
    setReading(true);
    reader.onloadend = () => {
      const encoded = typeof reader.result === "string" ? reader.result.split(",")[1] : undefined;
      if (encoded) setFile({ name: input.name, mime, bytes: encoded });
      else setFileError("Не удалось прочитать аудиофайл.");
      setReading(false);
    };
    reader.readAsDataURL(input);
  }

  return (
    <section className={styles.controls} aria-label="Расшифровка аудио">
      <h3>Расшифровка аудио</h3>
      {ready ? (
        <>
          <label className={styles.field}>
            Аудиофайл для расшифровки
            <input
              type="file"
              accept=".mp3,.wav,.ogg,.webm,.m4a,.mp4"
              disabled={reading || submitting || active}
              onChange={(event) => read(event.target.files?.[0])}
            />
          </label>
          <p>MP3, WAV, OGG, WebM, M4A, MP4 до 1,5 МБ.</p>
          {file && <p>{file.name}</p>}
          <label>
            <input
              type="checkbox"
              checked={consent}
              disabled={!file || active || submitting}
              onChange={(event) => setConsent(event.target.checked)}
            />
            Разрешаю платную расшифровку
          </label>
          <button
            type="button"
            disabled={!file || !consent || active || submitting || recovering || historyUnverified}
            onClick={() => {
              if (!file) return;
              setConsent(false);
              setSelected("");
              void start({
                kind: "transcription",
                value: file.bytes,
                options: { mime: file.mime }
              });
            }}
          >
            {unknown ? "Повторить расшифровку с тем же ID" : "Расшифровать аудио"}
          </button>
        </>
      ) : (
        <p>Провайдер расшифровки не подключён.</p>
      )}
      {(unknown || historyUnverified) && (
        <button type="button" onClick={() => void checkUnknown()}>
          Проверить историю без запуска
        </button>
      )}
      {active && (
        <button type="button" onClick={() => void cancel()}>
          Отменить расшифровку
        </button>
      )}
      {(error || fileError) && <p role="alert">{fileError || error}</p>}
      {job && (
        <p role="status">
          {job.status === "running" ? "Расшифровка" : statusName[job.status]}
          {job.error_code && ` · ${mediaErrorName(job.error_code)}`}
        </p>
      )}
      {versions.length > 1 && (
        <label>
          Версия расшифровки
          <select value={displayed?.id ?? ""} onChange={(event) => setSelected(event.target.value)}>
            <option value="">Текущая задача</option>
            {versions.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {new Date(entry.created_at).toLocaleString("ru")}
              </option>
            ))}
          </select>
        </label>
      )}
      {transcript !== undefined && transcript !== null && (
        <>
          <label className={styles.field}>
            Текст расшифровки
            <textarea rows={7} readOnly value={transcript} />
          </label>
          <button
            type="button"
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([transcript], { type: "text/plain;charset=utf-8" })
              );
              const link = document.createElement("a");
              link.href = url;
              link.download = `transcription-${displayed!.id}.txt`;
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 30000);
            }}
          >
            Скачать расшифровку TXT
          </button>
        </>
      )}
    </section>
  );
}
