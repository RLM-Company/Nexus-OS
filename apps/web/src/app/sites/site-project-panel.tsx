"use client";

import { useMemo, useState } from "react";
import { editSiteResource, parseSiteProject } from "./site-project";
import {
  addSiteBlock,
  editSiteSection,
  isSiteProject,
  removeSiteBlock
} from "./site-project-compose";
import { createSiteProjectArchive, readSiteProjectArchive } from "./site-project-archive";
import styles from "./sites.module.css";

const MEDIA_BY_EXTENSION = (name: string) =>
  name.toLowerCase().endsWith(".txt") || name.toLowerCase().endsWith(".md")
    ? "text/plain"
    : name.toLowerCase().endsWith(".jpg") || name.toLowerCase().endsWith(".jpeg")
      ? "image/jpeg"
      : name.toLowerCase().endsWith(".webp")
        ? "image/webp"
        : "image/png";

/** Addressable fields for the editor panel. Never throws on a broken draft. */
function readFields(
  content: string
):
  | {
      ok: true;
      blocks: ReturnType<typeof parseSiteProject>["blocks"];
      resources: ReturnType<typeof parseSiteProject>["resources"];
    }
  | { ok: false } {
  if (!isSiteProject(content)) return { ok: false };
  try {
    const project = parseSiteProject(content);
    return { ok: true, blocks: project.blocks, resources: project.resources };
  } catch {
    return { ok: false };
  }
}

/**
 * Addressable editor for a `kosmora.site-project.v1` draft: select one section,
 * edit its title and markup, manage linked resources and export the
 * publishable state. Preview and publication stay different states: the panel
 * edits the draft, the exported index.html is the publication.
 */
export function SiteProjectPanel({
  content,
  disabled,
  onChange
}: {
  content: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const editable = useMemo(() => readFields(content), [content]);
  const [sectionId, setSectionId] = useState("");
  const [resourceName, setResourceName] = useState("");
  const [resourceData, setResourceData] = useState("");
  const [error, setError] = useState("");
  const [restoring, setRestoring] = useState(false);
  if (!editable.ok) return null;
  const { blocks, resources } = editable;
  const current = blocks.find((block) => block.id === sectionId) ?? blocks[0];
  const apply = (result: { ok: boolean; json?: string; error?: string }) => {
    if (!result.ok || !result.json) {
      setError(`Правка отклонена: ${result.error ?? "неизвестная причина"}`);
      return;
    }
    setError("");
    onChange(result.json);
  };
  /** Remove one resource and revalidate the whole project before accepting. */
  const removeResource = (name: string) => {
    let project: ReturnType<typeof parseSiteProject>;
    try {
      project = parseSiteProject(content);
    } catch {
      apply({ ok: false, error: "INVALID_SITE_PROJECT" });
      return;
    }
    const resources = project.resources.filter((resource) => resource.name !== name);
    if (resources.length === project.resources.length) {
      apply({ ok: false, error: "RESOURCE_NOT_FOUND" });
      return;
    }
    const json = JSON.stringify({ ...project, resources }, null, 2);
    try {
      parseSiteProject(json);
      apply({ ok: true, json });
    } catch {
      apply({ ok: false, error: "RESULT_INVALID" });
    }
  };
  const restoreArchive = async (archive: File) => {
    if (disabled || restoring) return;
    setRestoring(true);
    try {
      if (archive.size > 2 * 1024 * 1024) throw Error();
      const bytes = new Uint8Array(await archive.arrayBuffer());
      apply({ ok: true, json: readSiteProjectArchive(bytes) });
    } catch {
      setError("Архив отклонён: нужен ZIP экспорта Kosmora Sites с корректным project.json.");
    } finally {
      setRestoring(false);
    }
  };
  return (
    <section className={styles.task} aria-label="Адресные разделы сайта">
      <h3>Разделы сайта</h3>
      <p className={styles.caption}>
        Правка затрагивает только выбранный раздел; остальные блоки, ресурсы и документ сохраняются.
        Экспорт собирает текущее состояние публикации; предпросмотр — отдельное состояние.
      </p>
      <label>
        Раздел
        <select
          value={current?.id ?? ""}
          disabled={disabled}
          onChange={(event) => {
            setSectionId(event.target.value);
            setError("");
          }}
        >
          {blocks.map((block) => (
            <option key={block.id} value={block.id}>
              {block.title}
            </option>
          ))}
        </select>
      </label>
      {current && (
        <>
          <label>
            Заголовок раздела
            <input
              value={current.title}
              disabled={disabled}
              onChange={(event) =>
                apply(
                  editSiteSection(content, current.id, {
                    title: event.target.value,
                    html: current.html
                  })
                )
              }
            />
          </label>
          <label>
            Разметка раздела
            <textarea
              value={current.html}
              disabled={disabled}
              rows={8}
              onChange={(event) =>
                apply(
                  editSiteSection(content, current.id, {
                    title: current.title,
                    html: event.target.value
                  })
                )
              }
            />
          </label>
          <div className={styles.row}>
            <button type="button" disabled={disabled} onClick={() => apply(addSiteBlock(content))}>
              Добавить раздел
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => apply(removeSiteBlock(content, current.id))}
            >
              Удалить раздел
            </button>
          </div>
        </>
      )}
      <h4>Связанные ресурсы ({resources.length})</h4>
      {resources.map((resource) => (
        <div key={resource.name} className={styles.assetRow}>
          <span>
            {resource.name} — {resource.media_type}
          </span>
          <button type="button" disabled={disabled} onClick={() => removeResource(resource.name)}>
            Удалить
          </button>
        </div>
      ))}
      <label>
        Имя ресурса (png/jpg/webp/txt)
        <input
          value={resourceName}
          disabled={disabled}
          onChange={(event) => setResourceName(event.target.value)}
        />
      </label>
      <label>
        Данные в base64
        <textarea
          value={resourceData}
          disabled={disabled}
          onChange={(event) => setResourceData(event.target.value)}
        />
      </label>
      <button
        type="button"
        disabled={disabled || !resourceName || !resourceData}
        onClick={() => {
          apply(
            editSiteResource(content, {
              name: resourceName,
              media_type: MEDIA_BY_EXTENSION(resourceName),
              data_base64: resourceData
            })
          );
          setResourceName("");
          setResourceData("");
        }}
      >
        Добавить или заменить ресурс
      </button>
      <div className={styles.row}>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            try {
              const bytes = createSiteProjectArchive(content);
              const url = URL.createObjectURL(
                new Blob([new Uint8Array(bytes).buffer as ArrayBuffer], {
                  type: "application/zip"
                })
              );
              const link = document.createElement("a");
              link.href = url;
              link.download = "kosmora-site-project.zip";
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 30000);
            } catch {
              setError("Не удалось собрать архив. Проект остался в редакторе.");
            }
          }}
        >
          Скачать сайт ZIP
        </button>
        <label>
          Восстановить проект
          <input
            type="file"
            accept=".zip,application/zip"
            aria-label="Восстановить ZIP сайта"
            disabled={disabled || restoring}
            onChange={(event) => {
              const archive = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (archive) void restoreArchive(archive);
            }}
          />
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
