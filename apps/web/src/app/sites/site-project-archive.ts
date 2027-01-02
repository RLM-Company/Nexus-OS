import { strToU8, unzipSync, zipSync } from "fflate";
import { parseSiteProject, siteProjectFiles } from "./site-project";

export const SITE_ARCHIVE_MAX_BYTES = 1024 * 1024;
const PROJECT_ENTRY = "project.json";
const RUNTIME_ENTRY = "site-runtime.js";
// Only the fixed, reviewed controller is exported; project-provided JavaScript
// is never inserted into this file.
const RUNTIME_SOURCE = `"use strict";
document.addEventListener("click", event => {
  const button = event.target.closest?.("button[data-site-action],a[data-site-action]");
  if (!button) return;
  event.preventDefault();
  const match = /^(toggle|show|hide):([A-Za-z][A-Za-z0-9_-]{0,59})$/.exec(button.getAttribute("data-site-action") || "");
  if (!match) return;
  const target = document.getElementById(match[2]);
  if (!target) return;
  target.hidden = match[1] === "hide" || (match[1] === "toggle" && !target.hidden);
});`;
// Optional local estimate. The form must also use method=dialog to stay
// offline in the absence of JS. No user-defined formula is evaluated.
const ESTIMATE_SOURCE = `
for (const form of document.querySelectorAll('form[data-site-form="estimate"][method="dialog" i]')) {
  const result = form.querySelector("output");
  const price = form.querySelector('select[name="price"]');
  const quantity = form.querySelector('input[type="number"][name="quantity"]');
  form.addEventListener("input", () => { if (result) result.value = ""; });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!result || !price || !quantity || !form.reportValidity()) return;
    const rate = Number(price.value);
    const count = quantity.valueAsNumber;
    if (!Number.isSafeInteger(rate) || rate < 1 || rate > 10000000 ||
        !Number.isSafeInteger(count) || count < 1 || count > 10000) {
      result.value = "Проверьте цену и количество";
      return;
    }
    result.value = "Итого " + (rate * count).toLocaleString("ru-RU") + " ₽";
  });
}`;
const hasEstimate = (html: string) =>
  /<form\b[^>]*\bdata-site-form\s*=\s*["']estimate["']/iu.test(html);
const hasRuntime = (html: string) =>
  /\bdata-site-action\s*=\s*["'](?:toggle|show|hide):[A-Za-z][A-Za-z0-9_-]{0,59}["']/u.test(html);

/**
 * Publishable export of an addressable site project. `index.html` is the
 * stored document (the publication state); `project.json` keeps the
 * addressable blocks/resources; resources are unpacked next to the page so a
 * static host serves them unchanged.
 */
export function createSiteProjectArchive(source: string): Uint8Array {
  return buildArchive(source, false);
}

function buildArchive(source: string, legacy: boolean) {
  const project = parseSiteProject(source);
  const documents = [project.html, ...(project.pages ?? []).map((page) => page.html)];
  const estimate = !legacy && documents.some(hasEstimate);
  const escape = (text: string) =>
    text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
  const links = project.pages?.length
    ? [{ slug: "index", title: project.title || "Главная" }, ...project.pages]
    : [];
  const pageHtml = (html: string, slug: string) => {
    if (hasRuntime(html) || (estimate && hasEstimate(html)))
      html = html.replace(
        /<\/body\s*>/iu,
        (close) => '<script src="site-runtime.js" defer></script>' + close
      );
    if (project.stylesheet && !legacy && !/<\/head\s*>/iu.test(html)) {
      html = html.replace(
        /<body(?:\s[^>]*)?>/iu,
        (opening) => '<link rel="stylesheet" href="styles.css">' + opening
      );
    } else if (project.stylesheet)
      html = html.replace(
        /<\/head\s*>/iu,
        (close) => '<link rel="stylesheet" href="styles.css">' + close
      );
    if (!links.length) return html;
    const nav =
      '<nav aria-label="Страницы сайта"><ul>' +
      links
        .map(
          (page) =>
            `<li><a href="${page.slug}.html"${page.slug === slug ? ' aria-current="page"' : ""}>${escape(page.title)}</a></li>`
        )
        .join("") +
      "</ul></nav>";
    return html.replace(/<body(?:\s[^>]*)?>/iu, (opening) => opening + nav);
  };
  const entries: Record<string, Uint8Array> = {
    [PROJECT_ENTRY]: strToU8(source),
    "README.txt": strToU8(
      "Kosmora Sites — проект сайта\n" +
        "Распакуйте архив и откройте index.html. Дополнительные страницы находятся рядом.\n" +
        "Для локальной HTTP-проверки из распакованной папки запустите python3 -m http.server 8000 --bind 127.0.0.1.\n" +
        "Для публикации загрузите HTML и resources/ на свой статический хостинг. project.json нужен для повторного редактирования в Kosmora.\n" +
        "Статический хост не обрабатывает заявки. Для записи данных формы требуется настроенный обработчик.\n"
    )
  };
  if (estimate || documents.some(hasRuntime))
    entries[RUNTIME_ENTRY] = strToU8(RUNTIME_SOURCE + (estimate ? ESTIMATE_SOURCE : ""));
  for (const file of siteProjectFiles(project)) {
    entries[file.path] =
      file.kind === "page"
        ? strToU8(pageHtml(file.content, file.path.slice(0, -5)))
        : file.encoding === "utf8"
          ? strToU8(file.content)
          : Uint8Array.from(atob(file.content), (character) => character.charCodeAt(0));
  }
  return zipSync(entries, { level: 6 });
}

/** Restore only bounded canonical archives. Validate all entries before
 * extraction and compare source files with the canonical project snapshot. */
export function readSiteProjectArchive(archive: Uint8Array): string {
  const invalid = (): never => {
    throw Error("INVALID_SITE_ARCHIVE");
  };
  if (!archive.byteLength || archive.byteLength > SITE_ARCHIVE_MAX_BYTES) return invalid();
  const names = new Set<string>();
  let total = 0;
  try {
    const entries = unzipSync(archive, {
      filter(info) {
        const name = info.name;
        if (
          !/^(?:project\.json|README\.txt|[a-z][a-z0-9-]{0,39}\.html|styles\.css|site-runtime\.js|resources\/[A-Za-z0-9._-]{1,80})$/u.test(
            name
          ) ||
          name.endsWith("/.") ||
          name.endsWith("/..") ||
          names.has(name.toLowerCase()) ||
          !Number.isSafeInteger(info.originalSize) ||
          info.originalSize < 0 ||
          !Number.isSafeInteger(info.size) ||
          info.size < 0 ||
          info.size > SITE_ARCHIVE_MAX_BYTES ||
          (info.compression !== 0 && info.compression !== 8)
        )
          return invalid();
        names.add(name.toLowerCase());
        total += info.originalSize;
        if (names.size > 45 || total > 2 * SITE_ARCHIVE_MAX_BYTES) return invalid();
        return true;
      }
    });
    const bytes = entries[PROJECT_ENTRY];
    if (!bytes) return invalid();
    const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const project = parseSiteProject(source);
    const matches = (canonical: Uint8Array) => {
      const expected = unzipSync(canonical);
      if (
        JSON.stringify(Object.keys(entries).sort()) !== JSON.stringify(Object.keys(expected).sort())
      )
        return false;
      return Object.entries(expected).every(([name, b]) => {
        if (name === "README.txt") return true;
        const a = entries[name];
        return a && a.length === b.length && a.every((byte, i) => byte === b[i]);
      });
    };
    if (
      !matches(createSiteProjectArchive(source)) &&
      (hasEstimate(project.html) ||
        project.pages?.some((page) => hasEstimate(page.html)) ||
        !matches(buildArchive(source, true)))
    )
      return invalid();
    return source;
  } catch {
    return invalid();
  }
}

/** Deployment files only, not a restorable project. Preserve the existing
 * backup format and validate the original archive before removing metadata. */
export function createSiteHostingArchive(archive: Uint8Array): Uint8Array {
  readSiteProjectArchive(archive);
  const entries = unzipSync(archive);
  delete entries[PROJECT_ENTRY];
  delete entries["README.txt"];
  const output = zipSync(entries, { level: 6 });
  if (output.byteLength > SITE_ARCHIVE_MAX_BYTES) throw Error("HOSTING_ARCHIVE_LIMIT");
  return output;
}
