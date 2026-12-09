"use client";
import { useEffect, useRef, useState } from "react";

type Ref = {
  project_id: string;
  work_id: string;
  artifact_id: string;
  version: number;
  sha256: string;
};
export function ImageStudioWorkBrief({ onApply }: { onApply: (prompt: string) => void }) {
  const [source, setSource] = useState<Ref | null>(null);
  const [brief, setBrief] = useState<{ name: string; prompt: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const project_id = q.get("work_project"),
      work_id = q.get("work_id"),
      artifact_id = q.get("artifact_id"),
      sha256 = q.get("sha256");
    const version = Number(q.get("version"));
    if (
      project_id &&
      work_id &&
      artifact_id &&
      sha256 &&
      /^[a-f0-9]{64}$/.test(sha256) &&
      Number.isSafeInteger(version) &&
      version > 0
    )
      setSource({ project_id, work_id, artifact_id, version, sha256 });
    return () => active.current?.abort();
  }, []);
  const load = async () => {
    if (!source || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setBrief(null);
    try {
      const response = await fetch("/api/v1/media/image-studio/work-brief", {
        method: "POST",
        headers: { "content-type": "application/json", "x-kosmora-media-consent": "explicit" },
        body: JSON.stringify(source),
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)])
      });
      if (!response.ok) throw Error("Бриф недоступен или изменился.");
      const value: unknown = await response.json();
      if (
        !value ||
        typeof value !== "object" ||
        !("name" in value) ||
        !("prompt" in value) ||
        typeof value.name !== "string" ||
        typeof value.prompt !== "string" ||
        !value.prompt.trim() ||
        value.prompt.length > 1800
      )
        throw Error("Некорректный бриф");
      if (!controller.signal.aborted) setBrief({ name: value.name, prompt: value.prompt });
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Ошибка загрузки");
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  };
  if (!source) return null;
  return (
    <section aria-label="Бриф Koswork">
      <h3>Бриф Koswork / STARS</h3>
      <button type="button" disabled={busy} onClick={() => void load()}>
        Проверить бриф
      </button>
      {error && <p role="alert">{error}</p>}
      {brief && (
        <>
          <p>{brief.name}</p>
          <pre style={{ whiteSpace: "pre-wrap" }}>{brief.prompt}</pre>
          <button type="button" onClick={() => onApply(brief.prompt)}>
            Применить к черновику
          </button>
        </>
      )}
      <p>Передача брифа не запускает генерацию и не списывает средства.</p>
    </section>
  );
}
