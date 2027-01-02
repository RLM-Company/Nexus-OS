"use client";

import { useMemo, useRef, useState } from "react";
import { editSiteResource, parseSiteProject, sitePageForPreview } from "./site-project";
import {
  addSiteBlock,
  editSiteSection,
  isSiteProject,
  removeSiteBlock
} from "./site-project-compose";
import { createSiteProjectArchive, readSiteProjectArchive } from "./site-project-archive";
import { SiteMediaPicker } from "./site-media-picker";
import { siteResourceFromBytes } from "./site-resource-upload";
import { estimatePage } from "./site-estimate";
import { SitePreview } from "./site-preview";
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
function readFields(content: string):
  | {
      ok: true;
      blocks: ReturnType<typeof parseSiteProject>["blocks"];
      resources: ReturnType<typeof parseSiteProject>["resources"];
      project: ReturnType<typeof parseSiteProject>;
    }
  | { ok: false } {
  if (!isSiteProject(content)) return { ok: false };
  try {
    const project = parseSiteProject(content);
    return { ok: true, blocks: project.blocks, resources: project.resources, project };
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
  const [pageSlug, setPageSlug] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [pageMarkup, setPageMarkup] = useState<{ slug: string; draft: string; source: string }>();
  const [resourceName, setResourceName] = useState("");
  const [resourceData, setResourceData] = useState("");
  const [error, setError] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [uploading, setUploading] = useState(false);
  const latest = useRef(content);
  latest.current = content;
  if (!editable.ok) return null;
  const { blocks, resources, project } = editable;
  const pages = project.pages ?? [];
  const activePage = pages.find((page) => page.slug === pageSlug);
  const pageDraft =
    activePage && pageMarkup?.slug === activePage.slug && pageMarkup.source === activePage.html
      ? pageMarkup.draft
      : activePage?.html;
  const savePages = (next: typeof pages) => {
    const json = JSON.stringify({ ...project, pages: next }, null, 2);
    try {
      parseSiteProject(json);
      setError("");
      onChange(json);
      return true;
    } catch {
      setError("Не удалось сохранить страницу. Проверьте адрес, заголовок и статический HTML.");
      return false;
    }
  };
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
        Правка затрагивает только выбранный раздел; остальные блоки и ресурсы сохраняются, HTML
        обновляется синхронно. Экспорт собирает текущее состояние публикации; предпросмотр —
        отдельное состояние.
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
      <details>
        <summary>Дополнительные страницы</summary>
        <label>
          Адрес новой страницы
          <input
            value={newSlug}
            onChange={(event) => setNewSlug(event.target.value)}
            disabled={disabled}
          />
        </label>
        <button
          type="button"
          disabled={disabled || !newSlug || pages.length >= 8}
          onClick={() => {
            const slug = newSlug.trim();
            if (!/^[a-z][a-z0-9-]{0,39}$/u.test(slug)) {
              setError("Введите адрес латиницей, начиная с буквы, например contacts.");
              return;
            }
            const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${slug}</title></head><body><main><h1>${slug}</h1></main></body></html>`;
            if (savePages([...pages, { slug, title: slug, html }])) {
              setPageSlug(slug);
              setNewSlug("");
            }
          }}
        >
          Добавить страницу
        </button>
        <button
          type="button"
          disabled={disabled || pages.length >= 8}
          onClick={() => {
            let slug = "estimate";
            for (let i = 2; pages.some((page) => page.slug === slug); i++) slug = "estimate-" + i;
            if (savePages([...pages, estimatePage(slug)])) setPageSlug(slug);
          }}
        >
          Добавить калькулятор
        </button>
        <p>
          Калькулятор работает в экспортированном сайте без отправки данных. Перед публикацией
          замените примерные цены в атрибутах value и в подписях вариантов.
        </p>
        {pages.length > 0 && (
          <label>
            Дополнительная страница
            <select
              value={activePage?.slug ?? ""}
              onChange={(event) => setPageSlug(event.target.value)}
              disabled={disabled}
            >
              <option value="">Выберите страницу</option>
              {pages.map((page) => (
                <option key={page.slug} value={page.slug}>
                  {page.title} · {page.slug}.html
                </option>
              ))}
            </select>
          </label>
        )}
        {activePage && (
          <section aria-label="Редактор дополнительной страницы">
            <label>
              HTML страницы
              <textarea
                rows={9}
                value={pageDraft ?? ""}
                disabled={disabled}
                onChange={(event) =>
                  setPageMarkup({
                    slug: activePage.slug,
                    source: activePage.html,
                    draft: event.target.value
                  })
                }
              />
            </label>
            <button
              type="button"
              disabled={disabled || pageDraft === activePage.html}
              onClick={() => {
                if (
                  pageDraft &&
                  savePages(
                    pages.map((page) =>
                      page.slug === activePage.slug ? { ...page, html: pageDraft } : page
                    )
                  )
                )
                  setPageMarkup(undefined);
              }}
            >
              Применить HTML страницы
            </button>
            <SitePreview
              content={sitePageForPreview(project, activePage.slug + ".html") ?? activePage.html}
            />
          </section>
        )}
      </details>
      <h4>Связанные ресурсы ({resources.length})</h4>
      <label>
        Загрузить файл ресурса (PNG, JPEG, WebP, TXT)
        <input
          type="file"
          accept=".png,.jpg,.jpeg,.webp,.txt,.md"
          disabled={disabled || uploading}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!file) return;
            const startedWith = content;
            if (file.size > 64 * 1024) {
              setError("Ресурс превышает 64 КиБ.");
              return;
            }
            setUploading(true);
            void file
              .arrayBuffer()
              .then((buffer) => {
                if (latest.current !== startedWith)
                  throw Error("Проект изменился во время загрузки. Повторите.");
                const resource = siteResourceFromBytes(file.name, new Uint8Array(buffer));
                if (
                  resources.some(
                    (item) => item.name.toLowerCase() === resource.name.toLowerCase()
                  ) &&
                  !window.confirm("Заменить существующий ресурс?")
                )
                  return;
                apply(editSiteResource(startedWith, resource));
              })
              .catch((cause) =>
                setError(cause instanceof Error ? cause.message : "Загрузка не удалась.")
              )
              .finally(() => setUploading(false));
          }}
        />
      </label>
      <SiteMediaPicker
        content={content}
        disabled={disabled || uploading}
        onImport={(resource) => {
          if (
            resources.some((item) => item.name.toLowerCase() === resource.name.toLowerCase()) &&
            !window.confirm("Заменить существующий ресурс?")
          )
            return;
          apply(editSiteResource(content, resource));
        }}
      />
      <p className={styles.caption}>
        Добавьте путь resources/имя в HTML. Галерея импортирует уже сохранённые изображения без
        новой генерации.
      </p>
      {resources.map((resource) => (
        <div key={resource.name} className={styles.assetRow}>
          <span>
            resources/{resource.name} — {resource.media_type}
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
                new Blob([new Uint8Array(bytes).buffer], {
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
