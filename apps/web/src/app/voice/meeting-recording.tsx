"use client";

import { useEffect, useState } from "react";
import { parseMediaJobListResponse } from "../media-generation/media-job-response";
import type { MediaJob } from "../media-generation/media-panel";

export function MeetingRecording({
  busy,
  onImport
}: {
  busy: boolean;
  onImport: (jobId: string) => Promise<boolean | undefined>;
}) {
  const [open, setOpen] = useState(false);
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [jobId, setJobId] = useState("");
  const [consent, setConsent] = useState(false);
  const [notice, setNotice] = useState("");
  const selected = jobs.find(({ id }) => id === jobId);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setNotice("");
    void fetch("/api/v1/media/jobs", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const available = parseMediaJobListResponse((await response.json()) as unknown);
        if (!controller.signal.aborted)
          setJobs(
            available.filter(
              (job) =>
                job.kind === "transcription" &&
                job.status === "done" &&
                Boolean(job.transcript?.trim())
            )
          );
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setJobs([]);
          setNotice("История расшифровок недоступна.");
        }
      });
    return () => controller.abort();
  }, [open]);

  return (
    <details
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (!event.currentTarget.open) {
          setJobId("");
          setConsent(false);
        }
      }}
    >
      <summary>Добавить готовую расшифровку</summary>
      <p>
        Выберите готовую расшифровку разрешённой записи из Studio. Имена говорящих из текста не
        определяются.
      </p>
      <label>
        Запись из Studio
        <select
          value={jobId}
          disabled={busy}
          onChange={(event) => {
            setJobId(event.target.value);
            setConsent(false);
          }}
        >
          <option value="">Выберите расшифровку</option>
          {jobs.map((job) => (
            <option key={job.id} value={job.id}>
              {new Date(job.created_at).toLocaleString("ru-RU")} · {job.transcript?.slice(0, 60)}
            </option>
          ))}
        </select>
      </label>
      {selected && <blockquote>{selected.transcript}</blockquote>}
      <label>
        <input
          type="checkbox"
          checked={consent}
          disabled={!selected || busy}
          onChange={(event) => setConsent(event.target.checked)}
        />
        Добавление этой записи согласовано
      </label>
      <button
        type="button"
        disabled={!selected || !consent || busy}
        onClick={() => {
          void onImport(jobId).then((saved) => {
            if (!saved) return;
            setConsent(false);
            setJobId("");
            setNotice("Расшифровка добавлена.");
          });
        }}
      >
        Добавить к встрече
      </button>
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}
