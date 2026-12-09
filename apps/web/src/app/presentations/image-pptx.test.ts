import { strFromU8, unzipSync } from "fflate";
import { expect, it } from "vitest";
import { createImagePptx } from "./image-pptx";

const png = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0GQAAAAASUVORK5CYII="
  ),
  (c) => c.charCodeAt(0)
);
it("preserves original image bytes and notes while emitting exact slide ratio", () => {
  const source = {
    title: "Test",
    aspect_ratio: "16:9",
    background: "#FFFFFF",
    slides: [
      { slide_id: "s1", title: "Slide", notes: "Speaker notes", mime: "image/png", bytes: png }
    ]
  } as const;
  const contain = unzipSync(
    createImagePptx({ ...source, slides: [...source.slides], fit: "contain" })
  );
  expect(contain["ppt/media/render1.png"]).toEqual(png);
  expect(strFromU8(contain["ppt/presentation.xml"]!)).toContain('cx="12192000" cy="6858000"');
  expect(strFromU8(contain["ppt/slides/slide1.xml"]!)).toContain('r:embed="rId3"');
  expect(strFromU8(contain["ppt/slides/slide1.xml"]!)).not.toContain("<p:sp>");
  expect(strFromU8(contain["ppt/notesSlides/notesSlide1.xml"]!)).toContain("Speaker notes");
  const crop = unzipSync(createImagePptx({ ...source, slides: [...source.slides], fit: "crop" }));
  expect(strFromU8(crop["ppt/slides/slide1.xml"]!)).toContain("<a:srcRect");
  expect(crop["ppt/media/render1.png"]).toEqual(png);
});
