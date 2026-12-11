"use client";
import { useState } from "react";
import {
  createSiteHostingArchive,
  createSiteProjectArchive,
  readSiteProjectArchive
} from "./site-project-archive";
import { parseSiteProject, siteProjectFiles } from "./site-project";
import { auditSiteProject } from "./site-quality-panel";
import styles from "./sites.module.css";

export function SiteReleasePanel({ content, disabled }: { content: string; disabled: boolean }) {
  const [snapshot, setSnapshot] = useState<{
    source: string;
    files: number;
    issues: number;
    sha256: string;
    bytes: Uint8Array;
    hostingBytes: Uint8Array;
    hostingSha256: string;
    errors: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = snapshot?.source === content ? snapshot : null;
  const prepare = async () => {
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    setSnapshot(null);
    const source = content;
    try {
      const project = parseSiteProject(source);
      const issues = auditSiteProject(source, "code");
      const bytes = createSiteProjectArchive(source);
      if (readSiteProjectArchive(bytes) !== source) throw Error("ZIP_ROUNDTRIP_FAILED");
      const hostingBytes = createSiteHostingArchive(bytes);
      const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer);
      const hostingDigest = await crypto.subtle.digest(
        "SHA-256",
        new Uint8Array(hostingBytes).buffer
      );
      setSnapshot({
        source,
        files: siteProjectFiles(project).length,
        issues: issues.length,
        sha256: [...new Uint8Array(digest)]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join(""),
        bytes,
        hostingBytes,
        hostingSha256: [...new Uint8Array(hostingDigest)]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join(""),
        errors: issues.filter((item) => item.severity === "error").length
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось подготовить ZIP");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={styles.task} aria-label="Экспорт и публикация сайта">
      <h3>Экспорт и публикация</h3>
      <p>
        Подготовьте проверенный ZIP текущего черновика. Это не публикация в интернете и не гарантия
        безопасного развёртывания.
      </p>
      <button type="button" disabled={disabled || busy} onClick={() => void prepare()}>
        {busy ? "Проверка ZIP…" : "Подготовить релизный ZIP"}
      </button>
      {snapshot && !current && <p role="status">Черновик изменился. Подготовьте новый снимок.</p>}
      {current && (
        <>
          <p role="status">
            ZIP проверен обратным импортом · файлов: {current.files} · замечаний: {current.issues}
          </p>
          <small style={{ overflowWrap: "anywhere" }}>SHA-256: {current.sha256}</small>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              if (
                !window.confirm(
                  "Скачать проверенный снимок текущего черновика? Сайт не будет опубликован."
                )
              )
                return;
              const url = URL.createObjectURL(
                new Blob([new Uint8Array(current.bytes).buffer], { type: "application/zip" })
              );
              const link = document.createElement("a");
              link.href = url;
              link.download = "kosmora-site-release-" + current.sha256.slice(0, 12) + ".zip";
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 30000);
            }}
          >
            Скачать проверенный ZIP
          </button>
          <p>
            Архив для хостинга содержит только файлы сайта, без project.json и README.txt. Все
            страницы и ресурсы, включая TXT, могут стать публичными. Он не подходит для
            восстановления редактора. Исходный HTML может содержать активные скрипты или внешние
            ссылки; проверка ZIP не гарантирует безопасность.
          </p>
          <small style={{ overflowWrap: "anywhere" }}>
            SHA-256 хостинга: {current.hostingSha256}
          </small>
          {current.errors > 0 && (
            <p>Ошибок локального аудита: {current.errors}. Проверьте их перед развёртыванием.</p>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              if (
                !window.confirm(
                  "Скачать файлы для ручного размещения? Проверьте HTML, скрипты, ресурсы и формы перед публикацией. Ничего не будет отправлено на хостинг."
                )
              )
                return;
              const url = URL.createObjectURL(
                new Blob([new Uint8Array(current.hostingBytes).buffer], { type: "application/zip" })
              );
              const link = document.createElement("a");
              link.href = url;
              link.download = "kosmora-site-hosting-" + current.hostingSha256.slice(0, 12) + ".zip";
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 30000);
            }}
          >
            Скачать файлы для хостинга
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <details>
        <summary>Хостинг и GitHub</summary>
        <p>
          Адаптер публикации не настроен. Автоматическая отправка файлов, выдача домена и удалённый
          откат недоступны. Сохраните версию в Canvas и скачайте отдельный архив для ручного
          развёртывания.
        </p>
        <button type="button" disabled>
          Опубликовать (адаптер не подключён)
        </button>
      </details>
    </section>
  );
}
