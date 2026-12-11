import type { DocumentsV2, DocumentsV2Block, DocumentInlineStyle } from "@cosmora/contracts";
import { validateDocumentsV2 } from "@cosmora/core/documents-browser";
import { strToU8, zipSync } from "fflate";
import { documentUrl } from "./documents-v2-generation-client";

type Style = DocumentsV2["default_style"];
type ImageBlock = Extract<DocumentsV2Block, { kind: "image" }>;
export type ExportImage = {
  bytes: Uint8Array;
  mime: "image/png" | "image/jpeg";
  width: number;
  height: number;
};
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const P = "http://schemas.openxmlformats.org/package/2006/relationships";
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const xml = (value: string) => declaration + value;
function esc(value: string): string {
  // OOXML requires XML 1.0 characters. Refuse rather than silently remove document text.
  if (!value.isWellFormed()) throw Error("EXPORT_INVALID_XML_TEXT");
  for (const char of value) {
    const cp = char.codePointAt(0)!;
    if ((cp < 32 && cp !== 9 && cp !== 10 && cp !== 13) || cp === 0xfffe || cp === 0xffff)
      throw Error("EXPORT_INVALID_XML_TEXT");
  }
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;"
  };
  return value.replace(/[&<>"']/g, (char) => entities[char]!);
}
const twips = (mm: number) => Math.round((mm * 1440) / 25.4);
const emu = (mm: number) => Math.round(mm * 36000);
const rel = (id: string, type: string, target: string) =>
  '<Relationship Id="' + id + '" Type="' + R + "/" + type + '" Target="' + target + '"/>';
const rels = (children: string) =>
  xml('<Relationships xmlns="' + P + '">' + children + "</Relationships>");
const align = (a: Style["alignment"]) => (a === "justify" ? "both" : a);
function run(text: string, style: Style, inline: DocumentInlineStyle = {}, heading = false) {
  const font = esc(inline.font_family ?? style.font_family);
  const size = Math.round((inline.font_pt ?? style.font_pt) * 2);
  const properties =
    '<w:rFonts w:ascii="' +
    font +
    '" w:hAnsi="' +
    font +
    '" w:cs="' +
    font +
    '" w:eastAsia="' +
    font +
    '"/>' +
    '<w:sz w:val="' +
    size +
    '"/><w:szCs w:val="' +
    size +
    '"/>' +
    (inline.bold || heading ? "<w:b/>" : "") +
    (inline.italic ? "<w:i/>" : "") +
    (inline.underline ? '<w:u w:val="single"/>' : "") +
    (inline.color ? '<w:color w:val="' + esc(inline.color.slice(1)) + '"/>' : "");
  const content = text
    .split(/(\r\n|\n|\r|\t)/u)
    .map((part) =>
      part === "\t"
        ? "<w:tab/>"
        : /^[\r\n]+$/u.test(part)
          ? "<w:br/>"
          : '<w:t xml:space="preserve">' + esc(part) + "</w:t>"
    )
    .join("");
  return "<w:r><w:rPr>" + properties + "</w:rPr>" + content + "</w:r>";
}
function pPr(
  style: Style,
  options: { heading?: number; numberId?: number; firstLine?: boolean } = {}
) {
  return (
    "<w:pPr>" +
    (options.heading !== undefined ? "<w:keepNext/>" : "") +
    (options.numberId
      ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="' + options.numberId + '"/></w:numPr>'
      : "") +
    '<w:spacing w:after="80" w:line="' +
    Math.round(style.line_spacing * 240) +
    '" w:lineRule="auto"/>' +
    (options.firstLine ? '<w:ind w:firstLine="' + twips(style.first_line_mm) + '"/>' : "") +
    '<w:jc w:val="' +
    align(style.alignment) +
    '"/>' +
    (options.heading !== undefined ? '<w:outlineLvl w:val="' + (options.heading - 1) + '"/>' : "") +
    "</w:pPr>"
  );
}
const paragraph = (
  text: string,
  style: Style,
  options: { heading?: number; numberId?: number; firstLine?: boolean } = {}
) => "<w:p>" + pPr(style, options) + run(text, style, {}, options.heading !== undefined) + "</w:p>";
function headingStyle(style: Style, level: number): Style {
  return { ...style, font_pt: Math.min(144, style.font_pt * (level === 1 ? 1.35 : 1.12)) };
}
function textBlock(
  block: Extract<DocumentsV2Block, { kind: "heading" | "paragraph" }>,
  style: Style,
  numberId?: number
) {
  const heading = block.kind === "heading";
  const actual = heading ? headingStyle(style, block.level) : style;
  let at = 0,
    body = "";
  for (const span of block.spans ?? []) {
    if (at < span.start_utf16)
      body += run(block.text.slice(at, span.start_utf16), actual, {}, heading);
    body += run(block.text.slice(span.start_utf16, span.end_utf16), actual, span.style, heading);
    at = span.end_utf16;
  }
  if (at < block.text.length || !body) body += run(block.text.slice(at), actual, {}, heading);
  return (
    "<w:p>" +
    pPr(
      actual,
      heading ? { heading: block.level } : numberId ? { numberId } : { firstLine: true }
    ) +
    body +
    "</w:p>"
  );
}
function picture(
  block: ImageBlock,
  asset: ExportImage,
  id: number,
  rid: string,
  availableWidth: number,
  availableHeight: number,
  wrap: boolean
) {
  const scale = Math.min(
    (availableWidth * (block.width_percent ?? 100)) / 100 / asset.width,
    availableHeight / asset.height
  );
  const cx = emu(asset.width * scale),
    cy = emu(asset.height * scale);
  const name = esc("Image " + id),
    alt = esc(block.alt);
  const opening = wrap
    ? '<wp:anchor distT="0" distB="0" distL="108000" distR="108000" simplePos="0" relativeHeight="251658240" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="0"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="margin"><wp:align>' +
      block.placement +
      '</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>'
    : '<wp:inline distT="0" distB="0" distL="0" distR="0">';
  const drawing =
    "<w:r><w:drawing>" +
    opening +
    '<wp:extent cx="' +
    cx +
    '" cy="' +
    cy +
    '"/>' +
    (wrap ? '<wp:wrapSquare wrapText="bothSides"/>' : "") +
    '<wp:docPr id="' +
    id +
    '" name="' +
    name +
    '" descr="' +
    alt +
    '"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="' +
    id +
    '" name="' +
    name +
    '"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="' +
    rid +
    '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' +
    cx +
    '" cy="' +
    cy +
    '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
    "</pic:pic></a:graphicData></a:graphic>" +
    (wrap ? "</wp:anchor>" : "</wp:inline>") +
    "</w:drawing></w:r>";
  return (
    '<w:p><w:pPr><w:jc w:val="' + (block.placement ?? "center") + '"/></w:pPr>' + drawing + "</w:p>"
  );
}
function checkDocument(doc: DocumentsV2) {
  if (
    validateDocumentsV2(doc).length ||
    doc.blocks.length > 10000 ||
    doc.citations.length > 10000 ||
    strToU8(JSON.stringify(doc)).length > 20_000_000
  )
    throw Error("EXPORT_DOCUMENT_LIMIT");
}
export function documentPlainText(doc: DocumentsV2): string {
  checkDocument(doc);
  let number = 0;
  const citations = new Map<string, number[]>();
  doc.citations.forEach((citation, index) => {
    const marks = citations.get(citation.block_id) ?? [];
    marks.push(index + 1);
    citations.set(citation.block_id, marks);
  });
  const body = doc.blocks
    .map((block) => {
      number = block.kind === "paragraph" && block.list_kind === "number" ? number + 1 : 0;
      const value =
        block.kind === "heading" || block.kind === "paragraph"
          ? (block.kind === "paragraph" && block.list_kind ? (number ? number + ". " : "• ") : "") +
            block.text
          : block.kind === "table"
            ? block.rows.map((row) => row.join("\t")).join("\n")
            : block.kind === "image"
              ? "[Изображение: " +
                (block.alt || block.asset_id) +
                "]" +
                (block.caption ? "\n" + block.caption : "")
              : "\f";
      return (
        value +
        (citations.has(block.id)
          ? " " +
            citations
              .get(block.id)!
              .map((n) => "[" + n + "]")
              .join(" ")
          : "")
      );
    })
    .join("\n\n");
  const refs = doc.citations.map(
    (citation, index) => "[" + (index + 1) + "] " + citationText(citation)
  );
  return body + (refs.length ? "\n\nИсточники и привязки\n" + refs.join("\n") : "");
}
function citationText(citation: DocumentsV2["citations"][number]) {
  const a = citation.anchor;
  return (
    "Источник " +
    a.source_id +
    ", версия " +
    a.source_revision +
    (a.page === null ? "" : ", стр. " + a.page) +
    ", фрагмент " +
    a.fragment_id +
    ", диапазон UTF-16 " +
    a.start_utf16 +
    "–" +
    a.end_utf16 +
    ": «" +
    a.quote +
    "»"
  );
}
export function buildDocumentDocx(
  doc: DocumentsV2,
  images: ReadonlyMap<string, ExportImage>
): Uint8Array {
  checkDocument(doc);
  const l = doc.page_layout;
  const width = l.width_mm - l.margin_left_mm - l.margin_right_mm;
  const height = l.height_mm - l.margin_top_mm - l.margin_bottom_mm;
  if (width < 10 || height < 10) throw Error("EXPORT_PAGE_LIMIT");
  const styleMap = new Map(doc.styles.map((s) => [s.id, s.value]));
  const files: Record<string, Uint8Array> = {};
  const add = (path: string, value: string) => {
    files[path] = strToU8(value);
  };
  let relationships = "",
    overrides = "",
    body = "",
    numbering = "",
    nextNum = 0,
    numberId = 0,
    previousList = "",
    pictureId = 0,
    totalMedia = 0;
  const media = new Map<string, string>();
  const citeMap = new Map<string, number[]>();
  doc.citations.forEach((citation, index) => {
    const marks = citeMap.get(citation.block_id) ?? [];
    marks.push(index + 1);
    citeMap.set(citation.block_id, marks);
  });
  for (const [index, block] of doc.blocks.entries()) {
    const style = styleMap.get(block.style_id ?? "") ?? doc.default_style;
    const list = block.kind === "paragraph" ? (block.list_kind ?? "") : "";
    if (list && list !== previousList) {
      numberId = ++nextNum;
      numbering +=
        '<w:num w:numId="' +
        numberId +
        '"><w:abstractNumId w:val="' +
        (list === "number" ? 0 : 1) +
        '"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>';
    }
    previousList = list;
    if (block.kind === "paragraph" || block.kind === "heading")
      body += textBlock(block, style, list ? numberId : undefined);
    else if (block.kind === "page_break") body += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    else if (block.kind === "table") {
      if (block.rows.length * (block.rows[0]?.length ?? 0) > 10000)
        throw Error("EXPORT_TABLE_LIMIT");
      const cellWidth = Math.floor(twips(width) / (block.rows[0]?.length ?? 1));
      const borders = ["top", "left", "bottom", "right", "insideH", "insideV"]
        .map((edge) => "<w:" + edge + ' w:val="single" w:sz="4" w:color="808080"/>')
        .join("");
      body +=
        '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>' +
        borders +
        '</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
        (block.rows[0] ?? []).map(() => '<w:gridCol w:w="' + cellWidth + '"/>').join("") +
        "</w:tblGrid>" +
        block.rows
          .map(
            (row) =>
              "<w:tr>" +
              row
                .map(
                  (cell) =>
                    '<w:tc><w:tcPr><w:tcW w:w="' +
                    cellWidth +
                    '" w:type="dxa"/></w:tcPr>' +
                    paragraph(cell, style) +
                    "</w:tc>"
                )
                .join("") +
              "</w:tr>"
          )
          .join("") +
        "</w:tbl>";
    } else {
      const asset = images.get(block.asset_id);
      if (
        !asset ||
        !asset.bytes.length ||
        asset.bytes.length > 32_000_000 ||
        asset.width < 1 ||
        asset.height < 1 ||
        asset.width > 4096 ||
        asset.height > 4096 ||
        !Number.isFinite(asset.width) ||
        !Number.isFinite(asset.height)
      )
        throw Error("EXPORT_IMAGE_UNAVAILABLE");
      let rid = media.get(block.asset_id);
      if (!rid) {
        totalMedia += asset.bytes.length;
        if (totalMedia > 64_000_000 || media.size >= 100) throw Error("EXPORT_IMAGE_LIMIT");
        rid = "rIdImage" + (media.size + 1);
        const file = "image" + (media.size + 1) + (asset.mime === "image/png" ? ".png" : ".jpeg");
        files["word/media/" + file] = asset.bytes;
        relationships += rel(rid, "image", "media/" + file);
        media.set(block.asset_id, rid);
      }
      const following = doc.blocks[index + 1];
      const wrap =
        block.wrap === "around" &&
        (block.placement === "left" || block.placement === "right") &&
        (block.width_percent ?? 100) <= 65 &&
        !block.caption &&
        following?.kind === "paragraph" &&
        !following.list_kind;
      body += picture(block, asset, ++pictureId, rid, width, height, wrap);
      if (block.caption) body += paragraph(block.caption, { ...style, alignment: "center" });
    }
    const marks = citeMap.get(block.id);
    if (marks)
      body += paragraph(marks.map((n) => "[" + n + "]").join(" "), {
        ...style,
        font_pt: Math.min(style.font_pt, 10)
      });
  }
  if (doc.citations.length) {
    body += paragraph("Источники и привязки", headingStyle(doc.default_style, 1), { heading: 1 });
    doc.citations.forEach((citation, index) => {
      body += paragraph("[" + (index + 1) + "] " + citationText(citation), doc.default_style);
    });
  }
  const override = (name: string, type: string) =>
    '<Override PartName="/word/' +
    name +
    '" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.' +
    type +
    '+xml"/>';
  let refs = "";
  const ns = ' xmlns:w="' + W + '" xmlns:r="' + R + '"';
  const chrome = doc.page_chrome;
  if (chrome?.header) {
    add(
      "word/header1.xml",
      xml("<w:hdr" + ns + ">" + paragraph(chrome.header, doc.default_style) + "</w:hdr>")
    );
    refs += '<w:headerReference w:type="default" r:id="rIdHeader"/>';
    relationships += rel("rIdHeader", "header", "header1.xml");
    overrides += override("header1.xml", "header");
  }
  if (chrome?.footer || chrome?.page_numbers) {
    const footer =
      paragraph(chrome.footer, { ...doc.default_style, alignment: "center" }) +
      (chrome.page_numbers
        ? '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>'
        : "");
    add("word/footer1.xml", xml("<w:ftr" + ns + ">" + footer + "</w:ftr>"));
    refs += '<w:footerReference w:type="default" r:id="rIdFooter"/>';
    relationships += rel("rIdFooter", "footer", "footer1.xml");
    overrides += override("footer1.xml", "footer");
  }
  if (numbering) {
    const abstract = (id: number, kind: string, pattern: string) =>
      '<w:abstractNum w:abstractNumId="' +
      id +
      '"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="' +
      kind +
      '"/><w:lvlText w:val="' +
      pattern +
      '"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>';
    add(
      "word/numbering.xml",
      xml(
        "<w:numbering" +
          ns +
          ">" +
          abstract(0, "decimal", "%1.") +
          abstract(1, "bullet", "•") +
          numbering +
          "</w:numbering>"
      )
    );
    relationships += rel("rIdNumbering", "numbering", "numbering.xml");
    overrides += override("numbering.xml", "numbering");
  }
  add(
    "word/document.xml",
    xml(
      "<w:document" +
        ns +
        ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>' +
        body +
        "<w:sectPr>" +
        refs +
        '<w:pgSz w:w="' +
        twips(l.width_mm) +
        '" w:h="' +
        twips(l.height_mm) +
        '"' +
        (l.width_mm > l.height_mm ? ' w:orient="landscape"' : "") +
        "/>" +
        '<w:pgMar w:top="' +
        twips(l.margin_top_mm) +
        '" w:right="' +
        twips(l.margin_right_mm) +
        '" w:bottom="' +
        twips(l.margin_bottom_mm) +
        '" w:left="' +
        twips(l.margin_left_mm) +
        '" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr></w:body></w:document>'
    )
  );
  add("word/_rels/document.xml.rels", rels(relationships));
  add(
    "docProps/core.xml",
    xml(
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>' +
        esc(doc.title) +
        "</dc:title></cp:coreProperties>"
    )
  );
  add(
    "_rels/.rels",
    rels(
      rel("rId1", "officeDocument", "word/document.xml") +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
    )
  );
  add(
    "[Content_Types].xml",
    xml(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>' +
        override("document.xml", "document.main") +
        overrides +
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>'
    )
  );
  if (Object.values(files).reduce((sum, value) => sum + value.length, 0) > 100_000_000)
    throw Error("EXPORT_PACKAGE_LIMIT");
  return zipSync(files, { level: 3 });
}
export async function collectDocumentExportImages(
  projectId: string,
  doc: DocumentsV2,
  signal: AbortSignal
) {
  const images = new Map<string, ExportImage>();
  let total = 0;
  for (const block of doc.blocks) {
    if (block.kind !== "image" || images.has(block.asset_id)) continue;
    if (images.size >= 100) throw Error("EXPORT_IMAGE_LIMIT");
    signal.throwIfAborted();
    const response = await fetch(
      documentUrl(projectId, doc.id) + "/images/" + encodeURIComponent(block.asset_id),
      { signal, cache: "no-store" }
    );
    if (!response.ok) throw Error("EXPORT_IMAGE_UNAVAILABLE");
    const blob = await response.blob();
    if (
      blob.size < 1 ||
      blob.size > 8_000_000 ||
      !["image/png", "image/jpeg", "image/webp"].includes(blob.type)
    )
      throw Error("EXPORT_IMAGE_INVALID");
    const bitmap = await createImageBitmap(blob);
    try {
      signal.throwIfAborted();
      if (bitmap.width > 4096 || bitmap.height > 4096 || !bitmap.width || !bitmap.height)
        throw Error("EXPORT_IMAGE_LIMIT");
      let data = blob;
      if (blob.type === "image/webp") {
        const canvas = window.document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error("EXPORT_IMAGE_INVALID");
        ctx.drawImage(bitmap, 0, 0);
        data = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (value) => (value ? resolve(value) : reject(Error("EXPORT_IMAGE_INVALID"))),
            "image/png"
          )
        );
      }
      signal.throwIfAborted();
      const bytes = new Uint8Array(await data.arrayBuffer());
      total += bytes.length;
      if (total > 64_000_000) throw Error("EXPORT_IMAGE_LIMIT");
      images.set(block.asset_id, {
        bytes,
        mime: data.type === "image/jpeg" ? "image/jpeg" : "image/png",
        width: bitmap.width,
        height: bitmap.height
      });
    } finally {
      bitmap.close();
    }
  }
  return images;
}
export function downloadDocumentExport(
  doc: DocumentsV2,
  bytes: Uint8Array,
  format: "docx" | "txt"
) {
  const title =
    doc.title
      .replace(/[^\p{L}\p{N} ._-]/gu, "_")
      .trim()
      .slice(0, 100) || "document";
  const mime =
    format === "docx"
      ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      : "text/plain;charset=utf-8";
  const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes).buffer], { type: mime }));
  const link = window.document.createElement("a");
  link.href = url;
  link.download = title + "." + format;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}
