"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./builder.module.css";

type Draft = { connector_id: string; draft_sha256: string };
type Submission = {
  format: string;
  entry: { id: string; version: number; title: string; summary: string; package_json: string };
  published: false;
  submission_sha256: string;
};

export function PublicationPreview({
  projectId,
  revision,
  draft
}: {
  projectId: string;
  revision: number;
  draft: Draft;
}) {
  const [id, setId] = useState("");
  const [version, setVersion] = useState("1");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [consent, setConsent] = useState(false);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  function invalidate() {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setConsent(false);
    setSubmission(null);
    setMessage("");
  }

  async function prepare() {
    if (
      busy ||
      !consent ||
      !/^[a-z][a-z0-9_-]{0,47}$/u.test(id) ||
      !Number.isSafeInteger(Number(version)) ||
      Number(version) < 1 ||
      !title.trim()
    )
      return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setConsent(false);
    setSubmission(null);
    setMessage("");
    try {
      const response = await fetch(
        "/api/v1/projects/" +
          encodeURIComponent(projectId) +
          "/integrations/custom/" +
          encodeURIComponent(draft.connector_id) +
          "/publication-preview",
        {
          method: "POST",
          cache: "no-store",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            "x-kosmora-integration-consent": "explicit"
          },
          body: JSON.stringify({
            revision,
            draft_sha256: draft.draft_sha256,
            id,
            version: Number(version),
            title,
            summary,
            public_description_confirmed: true
          })
        }
      );
      if (!response.ok)
        throw Error(
          response.status === 403
            ? "Требуется MFA владельца."
            : "Не удалось подготовить пакет. Проверьте текущую ревизию и поля."
        );
      const value = (await response.json()) as Submission;
      controller.signal.throwIfAborted();
      if (value.published !== false) throw Error("Некорректный ответ.");
      setSubmission(value);
    } catch (error) {
      if (!controller.signal.aborted)
        setMessage(error instanceof Error ? error.message : "Не удалось подготовить пакет.");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <section className={styles.panel} aria-label="Подготовка публикации">
      <h2>Подготовка публикации</h2>
      <p>
        Пакет предназначен для ручной модерации. Не включайте приватные адреса, данные, ключи или
        персональные сведения. Ничего не публикуется автоматически.
      </p>
      <label>
        Идентификатор в каталоге
        <input
          value={id}
          maxLength={48}
          onChange={(event) => {
            invalidate();
            setId(event.target.value);
          }}
        />
      </label>
      <label>
        Версия каталога
        <input
          type="number"
          min={1}
          max={Number.MAX_SAFE_INTEGER}
          value={version}
          onChange={(event) => {
            invalidate();
            setVersion(event.target.value);
          }}
        />
      </label>
      <label>
        Название
        <input
          value={title}
          maxLength={100}
          onChange={(event) => {
            invalidate();
            setTitle(event.target.value);
          }}
        />
      </label>
      <label>
        Описание
        <textarea
          value={summary}
          maxLength={500}
          onChange={(event) => {
            invalidate();
            setSummary(event.target.value);
          }}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={consent}
          disabled={busy}
          onChange={(event) => setConsent(event.target.checked)}
        />
        Я проверил публичные адреса, операции и описание. Разрешаю подготовить файл для передачи
        модератору.
      </label>
      <button
        type="button"
        disabled={busy || !consent || !title.trim()}
        onClick={() => void prepare()}
      >
        Подготовить пакет публикации
      </button>
      {message && <p role="status">{message}</p>}
      {submission && (
        <>
          <p>Не опубликовано. Проверьте содержимое файла перед передачей модератору.</p>
          <details open>
            <summary>Точный пакет и контрольная сумма</summary>
            <pre>{JSON.stringify(submission, null, 2)}</pre>
          </details>
          <button
            type="button"
            onClick={() => {
              const href = URL.createObjectURL(
                new Blob([JSON.stringify(submission, null, 2)], { type: "application/json" })
              );
              const link = document.createElement("a");
              link.href = href;
              link.download = submission.entry.id + ".submission.json";
              try {
                link.click();
              } finally {
                setTimeout(() => URL.revokeObjectURL(href), 1000);
              }
            }}
          >
            Скачать пакет для модерации
          </button>
        </>
      )}
    </section>
  );
}
