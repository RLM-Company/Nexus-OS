import { createRequire } from "node:module";
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const require = createRequire(import.meta.url);
const twips = (value) => {
  if (typeof value !== "string" || !/^\d{1,6}$/.test(value)) return undefined;
  const mm = Math.round((Number(value) * 25.4 * 100) / 1440) / 100;
  return mm <= 500 ? mm : undefined;
};
const set = (target, key, value) => {
  if (value !== undefined) target[key] = value;
};

export function readDocxLayout(data) {
  const { unpack, xml, attr } = require("./office-text.cjs");
  const { entries } = unpack(data, 16 * 1024 * 1024);
  const sections = [];
  let section;
  xml(entries.get("word/document.xml"), (e, stack) => {
    if (e.uri !== W) return;
    if (e.event === "open" && e.local === "sectPr") section = {};
    if (e.event === "open" && section && stack.at(-2)?.local === "sectPr") {
      if (e.local === "pgSz") {
        const width = twips(attr(e, "w", W));
        if (width >= 50) set(section, "width_mm", width);
        const height = twips(attr(e, "h", W));
        if (height >= 50) set(section, "height_mm", height);
      }
      if (e.local === "pgMar") {
        for (const key of ["top", "bottom", "left", "right"])
          set(section, "margin_" + key + "_mm", twips(attr(e, key, W)));
      }
    }
    if (e.event === "close" && e.local === "sectPr" && section) {
      sections.push(section);
      section = undefined;
    }
  });
  const page_layout = {};
  if (sections.length) {
    for (const [key, value] of Object.entries(sections[0]))
      if (sections.every((item) => item[key] === value)) page_layout[key] = value;
  }
  const default_style = {};
  const styles = entries.get("word/styles.xml");
  if (styles)
    xml(styles, (e, stack) => {
      if (
        e.event !== "open" ||
        e.uri !== W ||
        !stack.some((item) => item.uri === W && item.local === "docDefaults")
      )
        return;
      if (e.local === "rFonts") {
        const font = attr(e, "ascii", W);
        if (font && font.length <= 128 && !attr(e, "asciiTheme", W))
          default_style.font_family = font;
      } else if (e.local === "sz") {
        const size = Number(attr(e, "val", W)) / 2;
        if (Number.isFinite(size) && size >= 4 && size <= 144) default_style.font_pt = size;
      } else if (e.local === "spacing" && attr(e, "lineRule", W) === "auto") {
        const spacing = Number(attr(e, "line", W)) / 240;
        if (Number.isFinite(spacing) && spacing >= 0.5 && spacing <= 4)
          default_style.line_spacing = spacing;
      } else if (e.local === "ind" && !attr(e, "hanging", W)) {
        set(default_style, "first_line_mm", twips(attr(e, "firstLine", W)));
      } else if (e.local === "jc") {
        const alignment = new Map([
          ["left", "left"],
          ["center", "center"],
          ["right", "right"],
          ["both", "justify"]
        ]).get(attr(e, "val", W));
        set(default_style, "alignment", alignment);
      }
    });
  return { method: "docx_declared", page_layout, default_style };
}

export function readPdfLayout(info) {
  const page_layout = {};
  const match = /^Page size:\s+([0-9.]+) x ([0-9.]+) pts\b/m.exec(info);
  if (match) {
    const mm = (v) => Math.round(((Number(v) * 25.4) / 72) * 100) / 100;
    for (const [key, value] of [
      ["width_mm", mm(match[1])],
      ["height_mm", mm(match[2])]
    ])
      if (value >= 50 && value <= 500) page_layout[key] = value;
  }
  return { method: "pdf_first_page", page_layout, default_style: {} };
}
