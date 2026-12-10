import { validateWebsiteDocument } from "@cosmora/contracts/website-document";
import {
  parseSiteProject,
  SITE_PROJECT_FORMAT,
  type SiteProject,
  type SiteBlock
} from "./site-project";

export { editSiteBlock as editSiteSection, addSiteBlock, removeSiteBlock } from "./site-project";

/** Cheap format probe: is this draft a site project at all? Never throws. */
export function isSiteProject(content: string): boolean {
  if (!content.includes(SITE_PROJECT_FORMAT)) return false;
  try {
    return (JSON.parse(content) as { format?: string }).format === SITE_PROJECT_FORMAT;
  } catch {
    return false;
  }
}

/** Preserve the original document. Never store DOM-normalized text as an addressable
 * fragment unless it occurs exactly once in the original source. If markup cannot
 * be safely split, use the exact body as a single section or reject conversion.
 */
export function siteProjectFromDocument(title: string, html: string): string {
  const documentSource = validateWebsiteDocument(html);
  const match = /<body(?:\s[^>]*)?>([\s\S]*)<\/body\s*>\s*<\/html\s*>\s*$/i.exec(documentSource);
  const bodySource = match?.[1];
  if (!bodySource?.trim()) throw Error("INVALID_SITE_PROJECT");
  const template = document.createElement("template");
  template.innerHTML = bodySource;
  const children = [...template.content.children];
  const unique = (fragment: string) => {
    const start = documentSource.indexOf(fragment);
    return fragment.length > 0 && start >= 0 && documentSource.indexOf(fragment, start + 1) === -1;
  };
  let blocks: SiteBlock[] = [];
  if (children.length > 0 && children.length <= 40) {
    blocks = children.map((element, index) => {
      const heading = /^h[1-6]$/u.test(element.localName)
        ? element.textContent
        : element.querySelector("h1,h2,h3")?.textContent;
      return {
        id: "section-" + (index + 1),
        title: (heading?.trim() || "Раздел " + (index + 1)).slice(0, 120).toWellFormed(),
        html: element.outerHTML
      };
    });
  }
  if (!blocks.length || blocks.some((block) => !unique(block.html))) {
    if (!unique(bodySource)) throw Error("AMBIGUOUS_SECTION");
    blocks = [
      { id: "section-1", title: title.slice(0, 120).toWellFormed() || "Раздел 1", html: bodySource }
    ];
  }
  const project: SiteProject = {
    format: SITE_PROJECT_FORMAT,
    title: title.slice(0, 120).toWellFormed(),
    blocks,
    resources: [],
    next_block_id: blocks.length + 1,
    html: documentSource
  };
  const json = JSON.stringify(project, null, 2);
  parseSiteProject(json);
  return json;
}
