"use client";
import { useState } from "react";
import type { MediaJob } from "./media-panel";

export function ImageStudioHandoff({ job, disabled }: { job: MediaJob; disabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const prepare = async () => {
    if (busy || disabled) return;
    setBusy(true);
    setValue("");
    setError("");
    try {
      const response = await fetch(
        "/api/v1/media/image-studio/handoff/" + encodeURIComponent(job.id),
        { cache: "no-store", signal: AbortSignal.timeout(15000) }
      );
      if (!response.ok) throw Error("HANDOFF_UNAVAILABLE");
      const data = (await response.json()) as {
        format: string;
        asset_id: string;
        sha256: string;
        access: string;
        model_context: string;
      };
      if (
        data.format !== "kosmora.image-handoff.v1" ||
        data.asset_id !== job.id ||
        !/^[a-f0-9]{64}$/u.test(data.sha256) ||
        data.access !== "owner_session" ||
        data.model_context !== "metadata_only"
      )
        throw Error("INVALID_HANDOFF");
      setValue(JSON.stringify(data, null, 2));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <button type="button" disabled={busy || disabled} onClick={() => void prepare()}>
        Подготовить карточку для Koswork / STARS
      </button>
      {value && (
        <>
          <p>
            Карточка содержит идентификатор, путь и хеш. Передайте её как текстовый материал; агент
            не получает автоматически доступ к пикселям.
          </p>
          <textarea aria-label="Карточка передачи изображения" readOnly rows={8} value={value} />
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard
                .writeText(value)
                .catch(() => setError("Скопируйте карточку из поля вручную."))
            }
          >
            Копировать карточку
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
