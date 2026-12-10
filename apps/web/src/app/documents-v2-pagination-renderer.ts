import type { DocumentsV2, DocumentsV2Block, DocumentInlineStyle } from "@cosmora/contracts";
import {
  paginateMeasured,
  textBoundary,
  type LayoutFragment,
  type LayoutUnit
} from "@cosmora/core/documents-browser";
import { documentUrl } from "./documents-v2-generation-client";

type ImageBlock = Extract<DocumentsV2Block, { kind: "image" }>;
type TextBlock = Extract<DocumentsV2Block, { kind: "paragraph" | "heading" }>;
type Unit = LayoutUnit & { render: (start: number, end: number) => HTMLElement };
const px = 96 / 25.4;
const mm = (value: number) => value + "mm";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => {
  const node = window.document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};
function blockStyle(node: HTMLElement, doc: DocumentsV2, block?: DocumentsV2Block) {
  const style = doc.styles.find((s) => s.id === block?.style_id)?.value ?? doc.default_style;
  Object.assign(node.style, {
    fontFamily: style.font_family,
    fontSize: style.font_pt + "pt",
    lineHeight: String(style.line_spacing),
    textAlign: style.alignment,
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
    boxSizing: "border-box"
  });
  return style;
}
function inline(node: HTMLElement, s: DocumentInlineStyle) {
  if (s.bold) node.style.fontWeight = "700";
  if (s.italic) node.style.fontStyle = "italic";
  if (s.underline) node.style.textDecoration = "underline";
  if (s.color) node.style.color = s.color;
  if (s.font_family) node.style.fontFamily = s.font_family;
  if (s.font_pt !== undefined) node.style.fontSize = s.font_pt + "pt";
}
function textNode(doc: DocumentsV2, block: TextBlock, start: number, end: number, number: number) {
  const node = el("div"),
    style = blockStyle(node, doc, block);
  node.style.paddingBottom = "2mm";
  if (block.kind === "heading") {
    node.style.fontWeight = "700";
    node.style.fontSize = Math.min(144, style.font_pt * (block.level === 1 ? 1.35 : 1.12)) + "pt";
  } else if (start === 0 && !block.list_kind) node.style.textIndent = mm(style.first_line_mm);
  if (start === 0 && block.kind === "paragraph" && block.list_kind)
    node.append(el("span", block.list_kind === "bullet" ? "• " : number + ". "));
  let at = start;
  for (const span of block.spans ?? []) {
    const a = Math.max(start, span.start_utf16),
      b = Math.min(end, span.end_utf16);
    if (a >= b) continue;
    if (at < a) node.append(window.document.createTextNode(block.text.slice(at, a)));
    const part = el("span", block.text.slice(a, b));
    inline(part, span.style);
    node.append(part);
    at = b;
  }
  if (at < end) node.append(window.document.createTextNode(block.text.slice(at, end)));
  if (!node.textContent) node.append(el("br"));
  return node;
}
type Picture = { src: string; width: number; height: number };
async function picture(src: string, signal: AbortSignal): Promise<Picture> {
  const image = new Image();
  image.referrerPolicy = "no-referrer";
  image.src = src;
  await Promise.race([
    image.decode(),
    new Promise<never>((_, reject) => {
      if (signal.aborted) reject(Error("LAYOUT_CANCELLED"));
      else
        signal.addEventListener("abort", () => reject(Error("LAYOUT_CANCELLED")), { once: true });
    })
  ]);
  signal.throwIfAborted();
  if (!image.naturalWidth || !image.naturalHeight) throw Error("LAYOUT_IMAGE_UNAVAILABLE");
  return { src, width: image.naturalWidth, height: image.naturalHeight };
}
function figure(doc: DocumentsV2, block: ImageBlock, p: Picture, contentWidth: number) {
  const node = el("figure");
  blockStyle(node, doc, block);
  const width = (contentWidth * (block.width_percent ?? 100)) / 100;
  Object.assign(node.style, {
    width: width + "px",
    margin: "0",
    paddingBottom: "2mm",
    maxWidth: "100%"
  });
  node.style.marginLeft = block.placement === "left" ? "0" : "auto";
  node.style.marginRight = block.placement === "right" ? "0" : "auto";
  const image = el("img");
  image.referrerPolicy = "no-referrer";
  image.src = p.src;
  image.alt = block.alt;
  Object.assign(image.style, {
    display: "block",
    width: "100%",
    height: (width * p.height) / p.width + "px",
    objectFit: "contain"
  });
  node.append(image);
  if (block.caption) {
    const caption = el("figcaption", block.caption);
    caption.style.textAlign = "center";
    node.append(caption);
  }
  return node;
}
export type BrowserLayout = {
  pages: HTMLElement[];
  warnings: string[];
  printable: boolean;
  size: { width: number; height: number };
};
export async function buildBrowserDocumentLayout(
  doc: DocumentsV2,
  projectId: string,
  signal: AbortSignal
): Promise<BrowserLayout> {
  const l = doc.page_layout;
  const width = l.width_mm - l.margin_left_mm - l.margin_right_mm,
    height = l.height_mm - l.margin_top_mm - l.margin_bottom_mm;
  if (
    width < 10 ||
    height < 10 ||
    doc.blocks.length > 2000 ||
    Object.values(l).some((n) => !Number.isFinite(n) || n < 0 || n > 500)
  )
    throw Error("LAYOUT_LIMIT");
  const chrome = doc.page_chrome,
    header = chrome?.header ? 8 : 0,
    footer = chrome?.footer || chrome?.page_numbers ? 8 : 0;
  const bodyHeight = height - header - footer,
    available = bodyHeight * px - 1;
  if (available <= 0) throw Error("LAYOUT_LIMIT");
  const warnings: string[] = [];
  const pictures = new Map<string, Picture>();
  const images = doc.blocks.filter((b): b is ImageBlock => b.kind === "image");
  if (images.length > 100) throw Error("LAYOUT_IMAGE_LIMIT");
  for (const b of images)
    if (!pictures.has(b.asset_id))
      pictures.set(
        b.asset_id,
        await picture(
          documentUrl(projectId, doc.id) + "/images/" + encodeURIComponent(b.asset_id),
          signal
        )
      );
  const fonts = new Set([
    doc.default_style.font_family,
    ...doc.styles.map((s) => s.value.font_family)
  ]);
  for (const b of doc.blocks)
    if (b.kind === "paragraph" || b.kind === "heading")
      for (const span of b.spans ?? [])
        if (span.style.font_family) fonts.add(span.style.font_family);
  if (fonts.size > 100) throw Error("LAYOUT_FONT_LIMIT");
  for (const font of fonts) {
    signal.throwIfAborted();
    try {
      await window.document.fonts.load("12pt " + JSON.stringify(font));
    } catch {
      /* fallback */
    }
  }
  await window.document.fonts.ready;
  signal.throwIfAborted();
  const box = el("div");
  Object.assign(box.style, {
    position: "fixed",
    left: "-100000px",
    top: "0",
    width: mm(width),
    visibility: "hidden",
    pointerEvents: "none",
    display: "flow-root",
    boxSizing: "border-box"
  });
  window.document.body.append(box);
  try {
    const units: Unit[] = [];
    let number = 0;
    for (let i = 0; i < doc.blocks.length; i++) {
      const b = doc.blocks[i]!,
        key = b.id;
      number = b.kind === "paragraph" && b.list_kind === "number" ? number + 1 : 0;
      const n = number;
      if (b.kind === "page_break")
        units.push({ key, length: 0, split: false, breakBefore: true, render: () => el("div") });
      else if (b.kind === "heading" || b.kind === "paragraph")
        units.push({
          key,
          length: Math.max(1, b.text.length),
          split: b.kind === "paragraph",
          boundary: (o) => !b.text.length || textBoundary(b.text, o),
          render: (start, end) => textNode(doc, b, start, end, n)
        });
      else if (b.kind === "table") {
        if (b.rows.length * (b.rows[0]?.length ?? 0) > 10000) throw Error("LAYOUT_TABLE_LIMIT");
        units.push({
          key,
          length: b.rows.length,
          split: true,
          render: (start, end) => {
            const wrapper = el("div");
            blockStyle(wrapper, doc, b);
            wrapper.style.paddingBottom = "2mm";
            const table = el("table");
            Object.assign(table.style, {
              width: "100%",
              borderCollapse: "collapse",
              tableLayout: "fixed"
            });
            const body = el("tbody");
            for (const row of b.rows.slice(start, end)) {
              const tr = el("tr");
              for (const cell of row) {
                const td = el("td", cell);
                Object.assign(td.style, {
                  border: "1px solid #444",
                  padding: "1mm",
                  overflowWrap: "anywhere",
                  verticalAlign: "top"
                });
                tr.append(td);
              }
              body.append(tr);
            }
            table.append(body);
            wrapper.append(table);
            return wrapper;
          }
        });
      } else {
        const p = pictures.get(b.asset_id)!;
        const make = () => figure(doc, b, p, width * px),
          following = doc.blocks[i + 1];
        if (
          b.wrap === "around" &&
          following?.kind === "paragraph" &&
          !following.list_kind &&
          b.placement !== "center" &&
          (b.width_percent ?? 100) <= 65
        ) {
          const group = () => {
            const root = el("div");
            root.style.display = "flow-root";
            const image = make();
            image.style.float = b.placement === "right" ? "right" : "left";
            image.style.marginLeft = b.placement === "right" ? "3mm" : "0";
            image.style.marginRight = b.placement === "right" ? "0" : "3mm";
            root.append(image, textNode(doc, following, 0, following.text.length, 0));
            return root;
          };
          const trial = group();
          box.replaceChildren(trial);
          if (trial.getBoundingClientRect().height <= available) {
            units.push({ key, length: 1, split: false, render: group });
            i++;
            continue;
          }
        }
        if (b.wrap === "around")
          warnings.push("Обтекание заменено отдельным блоком: " + (b.caption || b.alt || b.id));
        units.push({ key, length: 1, split: false, render: make });
      }
    }
    const byKey = new Map(units.map((u) => [u.key, u]));
    if (byKey.size !== units.length) throw Error("LAYOUT_DUPLICATE_BLOCK");
    const render = (f: LayoutFragment) => byKey.get(f.key)!.render(f.start, f.end);
    const pages = paginateMeasured(units, available, (f) => {
      signal.throwIfAborted();
      const node = render(f);
      box.replaceChildren(node);
      return node.getBoundingClientRect().height;
    });
    let printable = true;
    const rendered = pages.map((page, index) => {
      const sheet = el("section");
      sheet.className = "kosmora-document-print-page";
      sheet.setAttribute("aria-label", "Страница " + (index + 1));
      Object.assign(sheet.style, {
        width: mm(l.width_mm),
        minHeight: mm(l.height_mm),
        padding: [l.margin_top_mm, l.margin_right_mm, l.margin_bottom_mm, l.margin_left_mm]
          .map(mm)
          .join(" "),
        boxSizing: "border-box",
        background: "white",
        color: "#222",
        display: "flex",
        flexDirection: "column",
        flexShrink: "0"
      });
      const decoration = (text: string, size: number) => {
        const node = el("div", text);
        blockStyle(node, doc);
        Object.assign(node.style, {
          fontSize: "9pt",
          textAlign: "center",
          minHeight: mm(size),
          flexShrink: "0"
        });
        return node;
      };
      if (header) sheet.append(decoration(chrome?.header ?? "", header));
      const body = el("div");
      Object.assign(body.style, { minHeight: mm(bodyHeight), flex: "1", display: "flow-root" });
      body.append(...page.fragments.map(render));
      sheet.append(body);
      if (footer)
        sheet.append(
          decoration(
            [chrome?.footer, chrome?.page_numbers ? String(index + 1) : ""]
              .filter(Boolean)
              .join(" · "),
            footer
          )
        );
      box.replaceChildren(sheet);
      if (page.overflow || sheet.getBoundingClientRect().height > l.height_mm * px + 1) {
        printable = false;
        warnings.push("Страница " + (index + 1) + ": элемент превышает высоту листа.");
      }
      return sheet;
    });
    return {
      pages: rendered,
      warnings: [...new Set(warnings)],
      printable,
      size: { width: l.width_mm, height: l.height_mm }
    };
  } finally {
    box.remove();
  }
}
