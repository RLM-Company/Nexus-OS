import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { imageDimensions } from "@cosmora/contracts/chat-attachments";
import { createPptx } from "./pptx";

export type ImagePptxSlide = {
  slide_id: string;
  title: string;
  notes: string;
  mime: "image/png" | "image/jpeg";
  bytes: Uint8Array;
};
export type ImagePptxInput = {
  title: string;
  aspect_ratio: "16:9" | "4:3" | "9:16";
  background: string;
  fit: "contain" | "crop";
  slides: ImagePptxSlide[];
};
const sizes = {
  "16:9": [12192000, 6858000],
  "4:3": [9144000, 6858000],
  "9:16": [6858000, 12192000]
} as const;
const esc = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!
  );
export function createImagePptx(input: ImagePptxInput): Uint8Array {
  const size = sizes[input.aspect_ratio];
  if (
    !size ||
    !/^#[a-f0-9]{6}$/iu.test(input.background) ||
    !["contain", "crop"].includes(input.fit) ||
    input.slides.length < 1 ||
    input.slides.length > 50
  )
    throw Error("INVALID_IMAGE_DECK");
  const [width, height] = size;
  const total = input.slides.reduce((sum, slide) => sum + slide.bytes.length, 0);
  if (total > 100 * 1024 * 1024) throw Error("IMAGE_EXPORT_LIMIT");
  const base = createPptx({
    title: input.title,
    theme: "paper",
    slides: input.slides.map((slide) => ({
      id: slide.slide_id,
      layout: "title",
      title: "",
      body: "",
      aside: "",
      notes: slide.notes
    }))
  });
  const entries = unzipSync(base);
  const replace = (path: string, transform: (xml: string) => string) => {
    const data = entries[path];
    if (!data) throw Error("INVALID_PPTX_TEMPLATE");
    entries[path] = strToU8(transform(strFromU8(data)));
  };
  replace("ppt/presentation.xml", (xml) =>
    xml.replace(/<p:sldSz[^>]*\/>/u, `<p:sldSz cx="${width}" cy="${height}"/>`)
  );
  input.slides.forEach((slide, index) => {
    if (
      (slide.mime !== "image/png" && slide.mime !== "image/jpeg") ||
      slide.bytes.length < 1 ||
      slide.bytes.length > 8 * 1024 * 1024
    )
      throw Error("INVALID_SLIDE_IMAGE");
    const dimensions = imageDimensions(slide.bytes, slide.mime);
    if (
      !dimensions ||
      !dimensions.width ||
      !dimensions.height ||
      dimensions.width > 4096 ||
      dimensions.height > 4096 ||
      dimensions.width * dimensions.height > 8_000_000
    )
      throw Error("INVALID_SLIDE_IMAGE");
    const i = index + 1;
    const name = `render${i}.${slide.mime === "image/png" ? "png" : "jpg"}`;
    entries[`ppt/media/${name}`] = new Uint8Array(slide.bytes);
    let x = 0,
      y = 0,
      cx: number = width,
      cy: number = height;
    let crop = "";
    if (input.fit === "contain") {
      const scale = Math.min(width / dimensions.width, height / dimensions.height);
      cx = Math.round(dimensions.width * scale);
      cy = Math.round(dimensions.height * scale);
      x = Math.floor((width - cx) / 2);
      y = Math.floor((height - cy) / 2);
    } else {
      const target = width / height;
      const actual = dimensions.width / dimensions.height;
      const horizontal = actual > target ? Math.round((1 - target / actual) * 50_000) : 0;
      const vertical = actual < target ? Math.round((1 - actual / target) * 50_000) : 0;
      crop = `<a:srcRect l="${horizontal}" r="${horizontal}" t="${vertical}" b="${vertical}"/>`;
    }
    const pic = `<p:pic><p:nvPicPr><p:cNvPr id="2" name="Rendered slide" descr="${esc(slide.title)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId3"/>${crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
    replace(`ppt/slides/slide${i}.xml`, (xml) =>
      xml
        .replace(
          /<p:bg>.*?<\/p:bg>/u,
          `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${input.background.slice(1).toUpperCase()}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
        )
        .replace(/<p:sp>.*?<\/p:sp>/gu, "")
        .replace("</p:spTree>", `${pic}</p:spTree>`)
    );
    replace(`ppt/slides/_rels/slide${i}.xml.rels`, (xml) =>
      xml.replace(
        "</Relationships>",
        `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${name}"/></Relationships>`
      )
    );
  });
  // Store already compressed image bytes verbatim. No browser canvas or re-encoding.
  return zipSync(entries, { level: 0 });
}
