/**
 * Addressable, validated edits for `kosmora.site-project.v1` projects.
 *
 * Shared by the Sites editor and the server-side edit route so the model, the
 * owner UI and the storage layer accept exactly the same structured changes.
 * Only the chosen block/resource and its exact document fragment change.
 * Other source fragments remain byte-identical. Blocks never contain executable
 * markup, resources never carry executable names — both are revalidated after
 * every edit, and invalid input never overwrites the stored project.
 */
import { validateWebsiteDocument } from "./website-document.js";

export const SITE_PROJECT_FORMAT = "kosmora.site-project.v1" as const;
export const SITE_PROJECT_MAX_BYTES = 512 * 1024;
export const SITE_BLOCK_MAX_BYTES = 64 * 1024;

export type SiteResource = {
  name: string;
  media_type: "image/png" | "image/jpeg" | "image/webp" | "text/plain";
  data_base64: string;
};
export type SiteBlock = {
  id: string;
  title: string;
  html: string;
};
export type SitePage = { slug: string; title: string; html: string };

export type SiteProject = {
  format: typeof SITE_PROJECT_FORMAT;
  title: string;
  blocks: SiteBlock[];
  resources: SiteResource[];
  pages?: SitePage[];
  next_block_id?: number;
  html: string;
};

const NAME = /^[A-Za-z0-9._-]{1,80}$/;
const BLOCK_ID = /^[A-Za-z0-9_-]{1,60}$/;
const PAGE_SLUG = /^[a-z][a-z0-9-]{0,39}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export function parseSiteProject(source: string): SiteProject {
  if (!source || new TextEncoder().encode(source).length > SITE_PROJECT_MAX_BYTES)
    throw Error("INVALID_SITE_PROJECT");
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw Error("INVALID_SITE_PROJECT");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("INVALID_SITE_PROJECT");
  const project = value as Partial<SiteProject>;
  if (
    project.format !== SITE_PROJECT_FORMAT ||
    typeof project.title !== "string" ||
    project.title.length > 120 ||
    !Array.isArray(project.blocks) ||
    project.blocks.length > 40 ||
    !Array.isArray(project.resources) ||
    project.resources.length > 32 ||
    typeof project.html !== "string" ||
    (project.next_block_id !== undefined &&
      (!Number.isSafeInteger(project.next_block_id) || project.next_block_id < 1))
  )
    throw Error("INVALID_SITE_PROJECT");
  for (const block of project.blocks) {
    if (
      !block ||
      typeof block.id !== "string" ||
      !BLOCK_ID.test(block.id) ||
      typeof block.title !== "string" ||
      block.title.length > 120 ||
      typeof block.html !== "string" ||
      new TextEncoder().encode(block.html).length > SITE_BLOCK_MAX_BYTES ||
      /<script(?:\s|>|\/)/i.test(block.html) ||
      /<iframe(?:\s|>|\/)/i.test(block.html) ||
      /<form(?:\s|>|\/)/i.test(block.html)
    )
      throw Error("INVALID_SITE_PROJECT");
  }
  const executable = /\.(exe|dll|so|dylib|msi|bat|cmd|ps1|sh|js)$/i;
  for (const resource of project.resources) {
    if (
      !resource ||
      typeof resource.name !== "string" ||
      !NAME.test(resource.name) ||
      resource.name === "." ||
      resource.name === ".." ||
      executable.test(resource.name) ||
      !["image/png", "image/jpeg", "image/webp", "text/plain"].includes(resource.media_type) ||
      typeof resource.data_base64 !== "string" ||
      !BASE64.test(resource.data_base64) ||
      resource.data_base64.length % 4 !== 0 ||
      resource.data_base64.length > SITE_BLOCK_MAX_BYTES * 2
    )
      throw Error("INVALID_SITE_PROJECT");
  }
  if (new Set(project.blocks.map((block) => block.id)).size !== project.blocks.length)
    throw Error("INVALID_SITE_PROJECT");
  if (
    new Set(project.resources.map((resource) => resource.name.toLowerCase())).size !==
    project.resources.length
  )
    throw Error("INVALID_SITE_PROJECT");
  // Static pages share the project budget and cannot collide with the index entry.
  try {
    validateWebsiteDocument(project.html);
    if (project.pages !== undefined) {
      if (!Array.isArray(project.pages) || project.pages.length > 8) throw Error("INVALID_PAGES");
      const slugs = new Set(["index"]);
      for (const page of project.pages) {
        if (
          !page ||
          typeof page.slug !== "string" ||
          !PAGE_SLUG.test(page.slug) ||
          slugs.has(page.slug) ||
          typeof page.title !== "string" ||
          !page.title.trim() ||
          page.title.length > 120 ||
          typeof page.html !== "string"
        )
          throw Error("INVALID_PAGE");
        validateWebsiteDocument(page.html);
        slugs.add(page.slug);
      }
    }
  } catch {
    throw Error("INVALID_SITE_PROJECT");
  }
  return project as SiteProject;
}

type SiteEditResult =
  { ok: true; json: string; project: SiteProject } | { ok: false; error: string };

function saveSiteProject(project: SiteProject): SiteEditResult {
  const json = JSON.stringify(project, null, 2);
  try {
    return { ok: true, json, project: parseSiteProject(json) };
  } catch {
    return { ok: false, error: "RESULT_INVALID" };
  }
}

/** Resolve exact, non-overlapping source fragments; never guess on legacy drift. */
function blockRange(project: SiteProject, block: SiteBlock): { start: number; end: number } | null {
  if (!block.html.trim()) return null;
  const start = project.html.indexOf(block.html);
  if (start < 0 || project.html.indexOf(block.html, start + 1) !== -1) return null;
  const end = start + block.html.length;
  const body = /<body(?:\s[^>]*)?>/iu.exec(project.html);
  const closing = /<\/body\s*>\s*<\/html\s*>\s*$/iu.exec(project.html);
  if (!body || !closing || start < body.index + body[0].length || end > closing.index) return null;
  for (const other of project.blocks) {
    if (other.id === block.id || !other.html.trim()) continue;
    // Refuse overlaps with other saved sections, including duplicated fragments.
    let at = project.html.indexOf(other.html);
    while (at !== -1) {
      if (at < end && at + other.html.length > start) return null;
      at = project.html.indexOf(other.html, at + 1);
    }
  }
  return { start, end };
}

/** Shared server/browser edit. Old inconsistent projects stay readable; unsafe edits fail closed. */
export function editSiteBlock(
  source: string,
  id: string,
  value: { title: string; html: string }
): SiteEditResult {
  let project: SiteProject;
  try {
    project = parseSiteProject(source);
  } catch {
    return { ok: false, error: "INVALID_SITE_PROJECT" };
  }
  const block = project.blocks.find((item) => item.id === id);
  if (!block) return { ok: false, error: "BLOCK_NOT_FOUND" };
  let html = project.html;
  if (block.html !== value.html) {
    if (!value.html.trim()) return { ok: false, error: "RESULT_INVALID" };
    const range = blockRange(project, block);
    if (!range) return { ok: false, error: "AMBIGUOUS_SECTION" };
    html = html.slice(0, range.start) + value.html + html.slice(range.end);
  }
  const next = {
    ...project,
    html,
    blocks: project.blocks.map((item) =>
      item.id === id ? { ...item, title: value.title, html: value.html } : item
    )
  };
  if (block.html !== value.html && !blockRange(next, { ...block, ...value }))
    return { ok: false, error: "AMBIGUOUS_SECTION" };
  return saveSiteProject(next);
}

function nextSiteBlockNumber(project: SiteProject): number {
  let next = project.next_block_id ?? 1;
  for (const block of project.blocks) {
    const number = Number(/^section-(\d+)$/u.exec(block.id)?.[1]);
    if (Number.isSafeInteger(number) && number >= next) next = number + 1;
  }
  return next;
}

export function addSiteBlock(source: string): SiteEditResult {
  let project: SiteProject;
  try {
    project = parseSiteProject(source);
  } catch {
    return { ok: false, error: "INVALID_SITE_PROJECT" };
  }
  if (project.blocks.length >= 40) return { ok: false, error: "BLOCK_LIMIT" };
  const number = nextSiteBlockNumber(project);
  if (!Number.isSafeInteger(number + 1)) return { ok: false, error: "BLOCK_LIMIT" };
  const id = "section-" + number;
  const title = "Раздел " + number;
  const fragment =
    '<section data-kosmora-block="' +
    id +
    '"><h2>' +
    title +
    "</h2><p>Новый раздел сайта.</p></section>";
  const marker = /<\/body\s*>\s*<\/html\s*>\s*$/i;
  if (!marker.test(project.html)) return { ok: false, error: "RESULT_INVALID" };
  return saveSiteProject({
    ...project,
    next_block_id: number + 1,
    blocks: [...project.blocks, { id, title, html: fragment }],
    html: project.html.replace(marker, (closing) => fragment + closing)
  });
}

export function removeSiteBlock(source: string, id: string): SiteEditResult {
  let project: SiteProject;
  try {
    project = parseSiteProject(source);
  } catch {
    return { ok: false, error: "INVALID_SITE_PROJECT" };
  }
  const block = project.blocks.find((item) => item.id === id);
  if (!block) return { ok: false, error: "BLOCK_NOT_FOUND" };
  if (project.blocks.length === 1) return { ok: false, error: "LAST_SECTION" };
  const range = blockRange(project, block);
  if (!range) return { ok: false, error: "AMBIGUOUS_SECTION" };
  return saveSiteProject({
    ...project,
    next_block_id: nextSiteBlockNumber(project),
    blocks: project.blocks.filter((item) => item.id !== id),
    html: project.html.slice(0, range.start) + project.html.slice(range.end)
  });
}

export type SiteProjectFile = {
  path: string;
  kind: "page" | "asset";
  mediaType: string;
  content: string;
  encoding: "utf8" | "base64";
};

/** Canonical file inventory; contents are derived, never a second editable copy. */
export function siteProjectFiles(project: SiteProject): SiteProjectFile[] {
  return [
    {
      path: "index.html",
      kind: "page",
      mediaType: "text/html",
      content: project.html,
      encoding: "utf8"
    },
    ...(project.pages ?? []).map((page): SiteProjectFile => ({
      path: page.slug + ".html",
      kind: "page",
      mediaType: "text/html",
      content: page.html,
      encoding: "utf8"
    })),
    ...project.resources.map((resource): SiteProjectFile => ({
      path: "resources/" + resource.name,
      kind: "asset",
      mediaType: resource.media_type,
      content: resource.data_base64,
      encoding: "base64"
    }))
  ];
}

/** Add or replace one linked resource without touching blocks or html. */
export function editSiteResource(source: string, resource: SiteResource) {
  let project: SiteProject;
  try {
    project = parseSiteProject(source);
  } catch {
    return { ok: false as const, error: "INVALID_SITE_PROJECT" };
  }
  const index = project.resources.findIndex((item) => item.name === resource.name);
  const resources =
    index < 0
      ? [...project.resources, resource]
      : project.resources.map((item, i) => (i === index ? resource : item));
  const json = JSON.stringify({ ...project, resources }, null, 2);
  try {
    return { ok: true as const, json, project: parseSiteProject(json) };
  } catch {
    return { ok: false as const, error: "RESULT_INVALID" };
  }
}
