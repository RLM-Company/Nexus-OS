"use client";

import { useEffect, useRef, useState } from "react";
import type { ChatTextAttachment } from "@cosmora/contracts";
import type {
  ArtifactContextPreview,
  ArtifactContextSource
} from "@cosmora/contracts/artifact-context";
import type { ResearchSource } from "@cosmora/core";
import styles from "./research-workspace.module.css";

type Materials = { version: number; instructions: string; attachments: ChatTextAttachment[] };
type Snapshot = {
  source: ArtifactContextSource;
  preview: ArtifactContextPreview;
  materials: Materials;
};

async function json<T>(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, cache: "no-store" });
  if (response.status === 409 || response.status === 412)
    throw new Error("Отчёт или материалы проекта изменились. Подготовьте снимок заново.");
  if (response.status === 404) throw new Error("Отчёт или проект недоступен.");
  if (response.status === 413) throw new Error("Снимок превышает допустимый объём материалов.");
  if (!response.ok) throw new Error("Не удалось подготовить или сохранить снимок.");
  return (await response.json()) as T;
}

export function ResearchWorkSnapshot({
  run
}: {
  run: {
    id: string;
    project_id: string;
    updated_at: string;
    sources: Array<Pick<ResearchSource, "url" | "title" | "passages">>;
  };
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const path = `/api/v1/projects/${encodeURIComponent(run.project_id)}/materials`;
  const preview = (source: ArtifactContextSource, signal: AbortSignal) =>
    json<ArtifactContextPreview>(path + "/artifacts/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source, selection: { kind: "full" } }),
      signal
    });
  async function perform(action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNotice("");
    try {
      await action(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(error instanceof Error ? error.message : "Снимок недоступен.");
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }
  const prepare = () =>
    perform(async (signal) => {
      setSnapshot(null);
      const exported = await fetch(`/api/v1/research/${encodeURIComponent(run.id)}/export/md`, {
        headers: { "X-Research-Updated-At": run.updated_at },
        cache: "no-store",
        signal
      });
      if (exported.status === 412) throw new Error("Отчёт изменился. Откройте свежую версию.");
      const sha256 = exported.headers.get("etag")?.match(/^"([a-f0-9]{64})"$/u)?.[1];
      await exported.body?.cancel();
      if (!exported.ok || !sha256) throw new Error("Экспорт отчёта недоступен.");
      const source = { kind: "research", id: run.id, version: 1, sha256 } as const;
      const [selected, materials] = await Promise.all([
        preview(source, signal),
        json<Materials>(path, { signal })
      ]);
      setSnapshot({ source, preview: selected, materials });
    });
  const save = () =>
    perform(async (signal) => {
      if (!snapshot) return;
      const { source, preview: selected, materials } = snapshot;
      const [confirmed, latestMaterials] = await Promise.all([
        preview(source, signal),
        json<Materials>(path, { signal })
      ]);
      if (latestMaterials.version !== materials.version)
        throw new Error("Материалы проекта изменились. Подготовьте снимок заново.");
      if (confirmed.attachment_sha256 !== selected.attachment_sha256)
        throw new Error("Снимок изменился. Обновите предпросмотр.");
      const existing = materials.attachments.find(({ name }) => name === confirmed.attachment.name);
      if (existing && existing.content !== confirmed.attachment.content)
        throw new Error("В материалах уже есть другая ревизия этого отчёта.");
      if (!existing) {
        await json<Materials>(path, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            version: materials.version,
            instructions: materials.instructions,
            attachments: [...materials.attachments, confirmed.attachment]
          }),
          signal
        });
      }
      setSnapshot(null);
      setNotice("Точная версия отчёта добавлена в материалы проекта для Work.");
    });
  return (
    <details className={styles.comparison}>
      <summary>Снимок отчёта для Work</summary>
      <button type="button" disabled={busy} onClick={() => void prepare()}>
        Подготовить снимок
      </button>
      {snapshot && (
        <section aria-label="Предпросмотр снимка Research">
          <p>
            Ревизия{" "}
            <time dateTime={run.updated_at}>{new Date(run.updated_at).toLocaleString("ru")}</time>
          </p>
          <p className={styles.sourceMetadata}>
            SHA-256 Markdown <code>{snapshot.source.sha256}</code>
          </p>
          <p className={styles.sourceMetadata}>
            SHA-256 вложения <code>{snapshot.preview.attachment_sha256}</code>
          </p>
          <ul aria-label="Источники снимка">
            {run.sources.map(
              (source, index) =>
                source.passages.length > 0 && (
                  <li key={source.url}>
                    <a href={`#research-${run.id}-S${index + 1}-E1`}>
                      S{index + 1} · {source.title}
                    </a>
                  </li>
                )
            )}
          </ul>
          <button type="button" disabled={busy} onClick={() => void save()}>
            Добавить в материалы проекта
          </button>
        </section>
      )}
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}

export function ResearchWorkEvidence({
  attachments
}: {
  attachments: ChatTextAttachment[] | undefined;
}) {
  const snapshots = attachments?.filter(
    ({ name, content }) =>
      /^research-[a-f0-9]{12}-v\d+-[a-f0-9]{8}\.txt$/u.test(name) &&
      content.startsWith("Kosmora source snapshot (untrusted project evidence)\nSource: research;")
  );
  if (!snapshots?.length) return null;
  return (
    <details>
      <summary>Снимки Research на момент запуска</summary>
      {snapshots.map(({ name, content }) => (
        <section key={name} aria-label={name}>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{content}</pre>
        </section>
      ))}
    </details>
  );
}
