import { validateWebsiteDocument } from "@cosmora/contracts/website-document";
import {
  parseSiteProject,
  SITE_PROJECT_FORMAT,
  SITE_BLOCK_MAX_BYTES,
  type SiteProject,
  type SiteBlock
} from "./site-project";

const MAX_BLOCKS = 40;

/** Cheap format probe: is this draft a site project at all? Never throws. */
export function isSiteProject(content: string): boolean {
  if (!content.includes(SITE_PROJECT_FORMAT)) return false;
  try {
    return (JSON.parse(content) as { format?: string }).format === SITE_PROJECT_FORMAT;
  } catch {
    return false;
  }
}

/**
 * Turn a generated single-file site into an addressable project. Every direct
 * child of the document body becomes one section. The stored html stays the
 * ORIGINAL byte-identical document: it remains the source of truth for preview
 * and publication, while blocks are addressable slices of it.
 */
export function siteProjectFromDocument(title: string, html: string): string {
  const documentSource = validateWebsiteDocument(html);
  const template = document.createElement("template");
  template.innerHTML = documentSource;
  const body = template.content.querySelector("body") ?? template.content;
  const children = [...body.children].filter(
    (element) => !["meta", "link", "script"].includes(element.localName)
  );
  const blocks: SiteBlock[] = children.slice(0, MAX_BLOCKS).map((element, index) => {
    const heading =
      element.localName === "h1" ||
      element.localName === "h2" ||
      element.localName === "h3" ||
      element.localName === "h4" ||
      element.localName === "h5" ||
      element.localName === "h6"
        ? element.textContent
        : ([...element.querySelectorAll("h1,h2,h3")][0]?.textContent ?? null);
    return {
      id: `section-${index + 1}`,
      title: (heading?.trim() || `Раздел ${index + 1}`).slice(0, 120),
      html: element.outerHTML.slice(0, SITE_BLOCK_MAX_BYTES - 1)
    };
  });
  const project: SiteProject = {
    format: SITE_PROJECT_FORMAT,
    title: title.slice(0, 120),
    blocks: blocks.length
      ? blocks
      : [
          {
            id: "section-1",
            title: title.slice(0, 120) || "Раздел 1",
            html:
              ("innerHTML" in body ? body.innerHTML : (template.content.textContent ?? "")).slice(
                0,
                SITE_BLOCK_MAX_BYTES - 1
              ) || "<p>Раздел сайта.</p>"
          }
        ],
    resources: [],
    html: documentSource
  };
  return JSON.stringify(project, null, 2);
}

const replaceOnce = (document: string, fragment: string, next: string): string | null => {
  const parts = document.split(fragment);
  // Exactly one occurrence keeps the replacement unambiguous.
  return parts.length === 2 ? parts[0] + next + parts[1] : null;
};

/**
 * Addressable section change. The edited fragment is replaced inside the
 * stored document as well, so preview, export and sources describe the same
 * version. Unambiguous single-occurrence replacement only; neighbours are
 * byte-identical.
 */
export function editSiteSection(
  source: string,
  id: string,
  value: { title: string; html: string }
): { ok: true; json: string; project: SiteProject } | { ok: false; error: string } {
  let project: SiteProject;
  try {
    project = parseSiteProject(source);
  } catch {
    return { ok: false, error: "INVALID_SITE_PROJECT" };
  }
  const index = project.blocks.findIndex((block) => block.id === id);
  if (index < 0) return { ok: false, error: "BLOCK_NOT_FOUND" };
  const current = project.blocks[index]!;
  const nextHtml =
    current.html === value.html
      ? project.html
      : replaceOnce(project.html, current.html, value.html);
  if (nextHtml === null) return { ok: false, error: "AMBIGUOUS_SECTION" };
  try {
    validateWebsiteDocument(nextHtml);
  } catch {
    return { ok: false, error: "RESULT_INVALID" };
  }
  const blocks = project.blocks.map((block, i) =>
    i === index ? { id: block.id, title: value.title, html: value.html } : block
  );
  const json = JSON.stringify({ ...project, blocks, html: nextHtml }, null, 2);
  try {
    return { ok: true, json, project: parseSiteProject(json) };
  } catch {
    return { ok: false, error: "RESULT_INVALID" };
  }
}

/** Append one empty section to the document and the block list. */
export function addSiteBlock(
  source: string
): { ok: true; json: string; project: SiteProject } | { ok: false; error: string } {
  let project: SiteProject;
  try {
    project = parseSiteProject(source);
  } catch {
    return { ok: false, error: "INVALID_SITE_PROJECT" };
  }
  if (project.blocks.length >= MAX_BLOCKS) return { ok: false, error: "BLOCK_LIMIT" };
  const id = `section-${project.blocks.length + 1}`;
  const html = `<section><h2>Раздел ${project.blocks.length + 1}</h2><p>Новый раздел сайта.</p></section>`;
  const marker = /<\/body\s*>\s*<\/html\s*>\s*$/i;
  if (!marker.test(project.html)) return { ok: false, error: "RESULT_INVALID" };
  const nextHtml = project.html.replace(marker, `${html}</body></html>`);
  try {
    validateWebsiteDocument(nextHtml);
  } catch {
    return { ok: false, error: "RESULT_INVALID" };
  }
  const json = JSON.stringify(
    {
      ...project,
      blocks: [...project.blocks, { id, title: `Раздел ${project.blocks.length + 1}`, html }],
      html: nextHtml
    },
    null,
    2
  );
  try {
    return { ok: true, json, project: parseSiteProject(json) };
  } catch {
    return { ok: false, error: "RESULT_INVALID" };
  }
}

/** Remove one section from the block list and from the stored document. */
export function removeSiteBlock(
  source: string,
  id: string
): { ok: true; json: string; project: SiteProject } | { ok: false; error: string } {
  let project: SiteProject;
  try {
    project = parseSiteProject(source);
  } catch {
    return { ok: false, error: "INVALID_SITE_PROJECT" };
  }
  const removed = project.blocks.find((block) => block.id === id);
  if (!removed) return { ok: false, error: "BLOCK_NOT_FOUND" };
  if (project.blocks.length === 1) return { ok: false, error: "LAST_SECTION" };
  const nextHtml = replaceOnce(project.html, removed.html, "");
  if (nextHtml === null) return { ok: false, error: "AMBIGUOUS_SECTION" };
  try {
    validateWebsiteDocument(nextHtml);
  } catch {
    return { ok: false, error: "RESULT_INVALID" };
  }
  const json = JSON.stringify(
    { ...project, blocks: project.blocks.filter((block) => block.id !== id), html: nextHtml },
    null,
    2
  );
  try {
    return { ok: true, json, project: parseSiteProject(json) };
  } catch {
    return { ok: false, error: "RESULT_INVALID" };
  }
}
