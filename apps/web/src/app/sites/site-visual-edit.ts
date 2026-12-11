import { validateWebsiteDocument } from "@cosmora/contracts/website-document";
import { parseSiteProject } from "./site-project";

export type VisualElement = {
  fragment: string;
  tag: string;
  text: string;
  color: string;
  background: string;
  padding: string;
  size: string;
  textOnly: boolean;
};
export type VisualPatch = {
  text?: string;
  color?: string;
  background?: string;
  padding?: string;
  size?: string;
};
export const visualTags = new Set(
  "article aside blockquote div figcaption figure footer h1 h2 h3 h4 h5 h6 header li main nav p section span strong".split(
    " "
  )
);

export function readVisualElements(html: string): Map<string, VisualElement> {
  const template = document.createElement("template");
  template.innerHTML = html;
  const result = new Map<string, VisualElement>();
  const body = /<body(?:\s[^>]*)?>/iu.exec(html);
  const end = /<\/body\s*>\s*<\/html\s*>\s*$/iu.exec(html);
  if (!body || !end) return result;
  [...template.content.querySelectorAll("*")].forEach((element, index) => {
    if (!(element instanceof HTMLElement) || !visualTags.has(element.localName)) return;
    if (element.closest("script,iframe,object,embed,form,svg,math,template")) return;
    const fragment = element.outerHTML;
    const at = html.indexOf(fragment);
    if (
      at < body.index + body[0].length ||
      at + fragment.length > end.index ||
      html.indexOf(fragment, at + 1) !== -1
    )
      return;
    result.set(String(index), {
      fragment,
      tag: element.localName,
      text: element.textContent ?? "",
      color: element.style.color,
      background: element.style.backgroundColor,
      padding: element.style.padding,
      size: element.style.fontSize,
      textOnly: element.children.length === 0
    });
  });
  return result;
}

const replace = (text: string, before: string, after: string) => {
  const index = text.indexOf(before);
  if (!before || index < 0 || text.indexOf(before, index + 1) >= 0)
    throw Error("AMBIGUOUS_ELEMENT");
  return text.slice(0, index) + after + text.slice(index + before.length);
};

export function visualSourceHtml(content: string, format: string, path: string): string {
  if (format === "html" && path === "index.html") return validateWebsiteDocument(content);
  if (format !== "code") throw Error("INVALID_SITE_PROJECT");
  const project = parseSiteProject(content);
  if (path === "index.html") return project.html;
  const page = project.pages?.find((item) => item.slug + ".html" === path);
  if (!page) throw Error("PAGE_NOT_FOUND");
  return page.html;
}

function applySource(
  content: string,
  format: string,
  path: string,
  before: string,
  after: string
): string {
  const html = visualSourceHtml(content, format, path);
  const updated = validateWebsiteDocument(replace(html, before, after));
  if (format === "html") return updated;
  const project = parseSiteProject(content);
  if (path === "index.html") {
    const start = html.indexOf(before);
    const end = start + before.length;
    project.blocks = project.blocks.map((block) => {
      const index = html.indexOf(block.html);
      if (index < 0 || !block.html || html.indexOf(block.html, index + 1) !== -1)
        throw Error("AMBIGUOUS_SECTION");
      if (index >= end || index + block.html.length <= start) return block;
      if (index <= start && index + block.html.length >= end)
        return { ...block, html: replace(block.html, before, after) };
      throw Error("OVERLAPPING_SECTION");
    });
    project.html = updated;
  } else {
    project.pages = project.pages!.map((page) =>
      page.slug + ".html" === path ? { ...page, html: updated } : page
    );
  }
  const json = JSON.stringify(project, null, 2);
  parseSiteProject(json);
  return json;
}

export function editVisualElement(
  content: string,
  format: string,
  path: string,
  element: VisualElement,
  patch: VisualPatch
): string {
  const html = visualSourceHtml(content, format, path);
  const verified = [...readVisualElements(html).values()].find(
    (item) => item.fragment === element.fragment
  );
  if (!verified) throw Error("STALE_ELEMENT");
  const template = document.createElement("template");
  template.innerHTML = verified.fragment;
  const node = template.content.firstElementChild as HTMLElement | null;
  if (!node || !visualTags.has(node.localName)) throw Error("INVALID_ELEMENT");
  if (patch.text !== undefined) {
    if (!verified.textOnly || patch.text.length > 2000) throw Error("INVALID_TEXT");
    node.textContent = patch.text;
  }
  for (const [key, value] of Object.entries(patch)) {
    if (key === "text") continue;
    if (key === "color" || key === "background") {
      if (!/^#[0-9a-f]{6}$/iu.test(value)) throw Error("INVALID_COLOR");
      if (key === "color") node.style.color = value;
      else node.style.backgroundColor = value;
    } else if (key === "padding" || key === "size") {
      if (
        !/^\d{1,3}px$/u.test(value) ||
        Number.parseInt(value, 10) > 160 ||
        (key === "size" && Number.parseInt(value, 10) < 8)
      )
        throw Error("INVALID_SIZE");
      if (key === "padding") node.style.padding = value;
      else node.style.fontSize = value;
    } else throw Error("INVALID_PROPERTY");
  }
  return applySource(content, format, path, verified.fragment, node.outerHTML);
}

export function moveVisualElement(
  content: string,
  format: string,
  path: string,
  element: VisualElement,
  direction: -1 | 1
): string {
  const html = visualSourceHtml(content, format, path);
  const verified = [...readVisualElements(html).values()].find(
    (item) => item.fragment === element.fragment
  );
  if (!verified) throw Error("STALE_ELEMENT");
  const template = document.createElement("template");
  template.innerHTML = html;
  const node = [...template.content.querySelectorAll("*")].find(
    (item) => item.outerHTML === verified.fragment
  );
  const sibling = direction === -1 ? node?.previousElementSibling : node?.nextElementSibling;
  if (!node || !sibling || !visualTags.has(sibling.localName)) throw Error("NO_ADJACENT_BLOCK");
  const left = direction === -1 ? sibling.outerHTML : node.outerHTML;
  const right = direction === -1 ? node.outerHTML : sibling.outerHTML;
  const leftAt = html.indexOf(left),
    rightAt = html.indexOf(right);
  if (
    leftAt < 0 ||
    rightAt <= leftAt ||
    html.indexOf(left, leftAt + 1) !== -1 ||
    html.indexOf(right, rightAt + 1) !== -1
  )
    throw Error("AMBIGUOUS_ELEMENT");
  const gap = html.slice(leftAt + left.length, rightAt);
  if (gap.trim()) throw Error("NON_ADJACENT_BLOCK");
  if (format === "code" && path === "index.html") {
    const project = parseSiteProject(content);
    const li = project.blocks.findIndex((block) => block.html === left);
    const ri = project.blocks.findIndex((block) => block.html === right);
    if (li >= 0 && ri === li + 1) {
      const blocks = project.blocks.slice();
      const leftBlock = blocks[li]!;
      const rightBlock = blocks[ri]!;
      blocks[li] = rightBlock;
      blocks[ri] = leftBlock;
      project.blocks = blocks;
      project.html = validateWebsiteDocument(replace(html, left + gap + right, right + gap + left));
      const json = JSON.stringify(project, null, 2);
      parseSiteProject(json);
      return json;
    }
  }
  return applySource(content, format, path, left + gap + right, right + gap + left);
}
