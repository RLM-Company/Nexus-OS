import { strToU8, unzipSync, zipSync } from "fflate";
import { parseSiteProject, SITE_PROJECT_FORMAT } from "./site-project";
import { isSiteProject } from "./site-project-compose";

export const SITE_ARCHIVE_MAX_BYTES = 1024 * 1024;
const MAX_TOTAL_EXTRACTED = 2 * 1024 * 1024;
const PROJECT_ENTRY = "project.json";

/**
 * Publishable export of an addressable site project. `index.html` is the
 * stored document (the publication state); `project.json` keeps the
 * addressable blocks/resources; resources are unpacked next to the page so a
 * static host serves them unchanged.
 */
export function createSiteProjectArchive(source: string): Uint8Array {
  let project: { html: string; resources: Array<{ name: string; data_base64: string }> };
  try {
    project = JSON.parse(source) as typeof project;
  } catch {
    throw Error("INVALID_SITE_ARCHIVE");
  }
  if (!isSiteProject(source)) throw Error("INVALID_SITE_ARCHIVE");
  const entries: Record<string, Uint8Array> = {
    [PROJECT_ENTRY]: strToU8(source),
    "index.html": strToU8(project.html),
    "README.txt": strToU8(
      "Kosmora Sites — проект сайта\n" +
        "index.html — собранная статичная страница для публикации (состояние публикации).\n" +
        "project.json — адресные разделы и связанные ресурсы; откройте ZIP в Kosmora Sites для правок.\n" +
        "resources/ — файлы ресурсов в исходном виде. Предпросмотр внутри Kosmora — отдельное состояние, не публикация.\n"
    )
  };
  for (const resource of project.resources) {
    entries["resources/" + resource.name] = Uint8Array.from(
      atob(resource.data_base64),
      (character) => character.charCodeAt(0)
    );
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
