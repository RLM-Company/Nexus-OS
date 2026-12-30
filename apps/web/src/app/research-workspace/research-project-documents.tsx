"use client";
import { useEffect, useRef, useState } from "react";
import type { ResearchDocumentEvidence } from "@cosmora/core";
import styles from "./research-project-documents.module.css";

type Choice = { id: string; name: string };
export function ProjectDocumentPicker({ projectId, busy }: { projectId: string; busy: boolean }) {
  const [files, setFiles] = useState<Choice[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/v1/research/projects/" + encodeURIComponent(projectId) + "/documents", {
      cache: "no-store",
      signal: controller.signal
    })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const { items } = (await response.json()) as { items: Choice[] };
        if (!controller.signal.aborted) setFiles(items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [projectId, revision]);
  function reload() {
    setSelected([]);
    setFiles(null);
    setFailed(false);
    setRevision((n) => n + 1);
  }
  return (
    <fieldset className={styles.picker} disabled={busy}>
      <legend>Документы проекта</legend>
      <div className={styles.info}>
        <span role="status">
          {failed
            ? "Не удалось загрузить список"
            : !files
              ? "Загрузка…"
              : files.length
                ? "Выбрано " + selected.length + " из 2"
                : "Нет доступных файлов"}
        </span>
        <button
          type="button"
          onClick={reload}
          disabled={!failed && !files}
          title="Снять выбор и обновить список"
        >
          Обновить
        </button>
      </div>
      {!!files?.length && (
        <div className={styles.choices}>
          {files.map((file) => {
            const checked = selected.includes(file.id);
            return (
              <label key={file.id} className={styles.choice}>
                <input
                  type="checkbox"
                  name="project_document"
                  value={file.id}
                  checked={checked}
                  disabled={!checked && selected.length >= 2}
                  onChange={() =>
                    setSelected((previous) =>
                      checked ? previous.filter((id) => id !== file.id) : [...previous, file.id]
                    )
                  }
                />
                <span>{file.name}</span>
              </label>
            );
          })}
        </div>
      )}
      <p>
        {files?.length === 0
          ? "Добавьте файл в библиотеку проекта и дождитесь индексации. Можно искать только в интернете."
          : "Поиск в интернете получит текст запроса. Выдержки из файлов сравним внутри проекта, без отправки модели."}
      </p>
    </fieldset>
  );
}

const unavailable =
  "Источник недоступен или изменился. Для нового отчёта выберите доступные документы.";

export function ProjectDocumentReport({ runId, version }: { runId: string; version: string }) {
  const download = useRef<AbortController | null>(null);
  const [downloading, setDownloading] = useState(false);

  async function save(format: "md" | "html") {
    if (download.current) return;
    const controller = new AbortController();
    download.current = controller;
    setDownloading(true);
    try {
      const response = await fetch(
        "/api/v1/research/" +
          encodeURIComponent(runId) +
          "/export/" +
          format +
          "?version=" +
          encodeURIComponent(version),
        { cache: "no-store", signal: controller.signal }
      );
      if ([404, 409, 412].includes(response.status)) {
        setError(unavailable);
        setReport(null);
        return;
      }
      if (
        !response.ok ||
        !response.headers.get("content-disposition")?.startsWith("attachment;") ||
        !response.headers
          .get("content-type")
          ?.startsWith(format === "md" ? "text/markdown" : "text/html")
      )
        throw Error();
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "kosmora-research-" + runId + "." + format;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      if (!controller.signal.aborted)
        setError("Не удалось скачать отчёт. Проверьте соединение и повторите.");
    } finally {
      if (download.current === controller) {
        download.current = null;
        setDownloading(false);
      }
    }
  }
  const [report, setReport] = useState<ResearchDocumentEvidence | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active: AbortController | undefined;
    function load() {
      active?.abort();
      download.current?.abort();
      const controller = new AbortController();
      active = controller;
      setReport(null);
      setError("");
      if (document.hidden) return;
      void fetch("/api/v1/research/" + encodeURIComponent(runId) + "/project-evidence", {
        cache: "no-store",
        signal: controller.signal
      })
        .then(async (response) => {
          if (response.status === 409 || response.status === 404) throw Error(unavailable);
          if (!response.ok) throw Error();
          const result = (await response.json()) as ResearchDocumentEvidence;
          if (!controller.signal.aborted) setReport(result);
        })
        .catch((reason: unknown) => {
          if (!controller.signal.aborted)
            setError(
              reason instanceof Error && reason.message === unavailable
                ? reason.message
                : "Не удалось проверить доступ к документам."
            );
        });
    }
    load();
    document.addEventListener("visibilitychange", load);
    return () => {
      active?.abort();
      download.current?.abort();
      document.removeEventListener("visibilitychange", load);
    };
  }, [runId, revision]);
  useEffect(() => {
    if (!report) return;
    const hash = window.location.hash.slice(1);
    if (hash.startsWith("research-" + runId + "-D")) document.getElementById(hash)?.focus();
  }, [runId, report]);
  const anchor = (ref: string) => "research-" + runId + "-" + ref.replace(":", "-");
  const link = (ref: string) => <a href={"#" + anchor(ref)}>{ref}</a>;
  return (
    <section
      id={"research-" + runId + "-documents"}
      tabIndex={-1}
      aria-label="Сверка с документами"
      className={styles.report}
    >
      <h3>Сверка с документами</h3>
      {error ? (
        <p role="alert">
          {error}{" "}
          <button type="button" onClick={() => setRevision((n) => n + 1)}>
            Проверить снова
          </button>
        </p>
      ) : !report ? (
        <p role="status">Проверяем доступ…</p>
      ) : (
        <>
          <p className={styles.note}>
            Файлы проверены по тексту запроса. Модель использует только веб-источники.
          </p>
          <div className={styles.save} aria-busy={downloading}>
            <span>Скачать отчёт</span>
            <button type="button" disabled={downloading} onClick={() => void save("md")}>
              Markdown
            </button>
            <button type="button" disabled={downloading} onClick={() => void save("html")}>
              HTML
            </button>
          </div>
          <ul>
            {report.documents.map((doc, index) =>
              doc.excerpts.length ? (
                doc.excerpts.map((e) => (
                  <li key={e.ref}>
                    {e.finding} {link(e.ref)}
                  </li>
                ))
              ) : (
                <li key={index}>{doc.name} — совпадений по запросу нет.</li>
              )
            )}
          </ul>
          {!!report.differences.length && (
            <div className={styles.differences}>
              <strong>Возможные расхождения</strong>
              {report.differences.map((pair) => (
                <p key={pair.left + pair.right}>
                  {link(pair.left)} · {pair.leftValue} {pair.unit} и {link(pair.right)} ·{" "}
                  {pair.rightValue} {pair.unit}
                </p>
              ))}
              <small>Проверьте условия и даты в исходных фрагментах.</small>
            </div>
          )}
          {report.documents.flatMap((doc) =>
            doc.excerpts.map((e) => (
              <blockquote key={e.ref} id={anchor(e.ref)} tabIndex={-1}>
                <strong>
                  {e.ref} · {e.citation}
                </strong>
                <p>{e.quote}</p>
              </blockquote>
            ))
          )}
        </>
      )}
    </section>
  );
}
