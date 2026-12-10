import { strToU8, unzipSync, zipSync } from "fflate";
import { parseSiteProject, siteProjectFiles } from "./site-project";

export const SITE_ARCHIVE_MAX_BYTES = 1024 * 1024;
const PROJECT_ENTRY = "project.json";

/**
 * Publishable export of an addressable site project. `index.html` is the
 * stored document (the publication state); `project.json` keeps the
 * addressable blocks/resources; resources are unpacked next to the page so a
 * static host serves them unchanged.
 */
export function createSiteProjectArchive(source: string): Uint8Array {
  const project = parseSiteProject(source);
  const escape = (text: string) =>
    text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
  const links = project.pages?.length
    ? [{ slug: "index", title: project.title || "Главная" }, ...project.pages]
    : [];
  const pageHtml = (html: string, slug: string) => {
    if (project.stylesheet) html = html.replace(/<\/head\s*>/iu, (close) => '<link rel="stylesheet" href="styles.css">' + close);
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
  for (const file of siteProjectFiles(project)) {
    entries[file.path] =
      file.kind === "page"
        ? strToU8(pageHtml(file.content, file.path.slice(0, -5)))
        : file.encoding === "utf8" ? strToU8(file.content) : Uint8Array.from(atob(file.content), (character) => character.charCodeAt(0));
  }
  return zipSync(entries, { level: 6 });
}

/**
 * Recover an exported site project as inert source text. Only project.json is
 * read: unexpected names, duplicates, ZIP64 sentinels and inflated sizes are
 * rejected before extraction. The publication index.html is never executed.
 */
export function readSiteProjectArchive(archive: Uint8Array): string {
  const invalid = (): never => {
    throw Error("INVALID_SITE_ARCHIVE");
  };
  if (!archive.byteLength || archive.byteLength > SITE_ARCHIVE_MAX_BYTES) return invalid();
  let seen = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(archive, {
      filter(info) {
        if (info.name !== PROJECT_ENTRY) return false;
        if (
          seen > 0 ||
          !Number.isSafeInteger(info.originalSize) ||
          info.originalSize < 0 ||
          info.originalSize > SITE_ARCHIVE_MAX_BYTES ||
          info.size < 0 ||
          info.size > SITE_ARCHIVE_MAX_BYTES ||
          (info.compression !== 0 && info.compression !== 8)
        )
          return false;
        seen++;
        return true;
      }
    });
  } catch {
    return invalid();
  }
  if (seen !== 1) return invalid();
  const bytes = entries[PROJECT_ENTRY];
  if (!bytes) return invalid();
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return invalid();
  }
  // Full structural revalidation rejects corrupted resources, executable
  // markup and oversized sections before anything is restored.
  try {
    parseSiteProject(source);
  } catch {
    return invalid();
  }
  return source;
}
