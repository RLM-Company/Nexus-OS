import { createHash } from "node:crypto";
import { PresentationError, type PresentationManifest, type PresentationReferenceStore } from "@cosmora/db";
import type { ChatImageAttachment } from "@cosmora/contracts";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export function presentationRenderInput(
  owner: string,
  deckId: string,
  deckVersion: number,
  manifest: PresentationManifest,
  slideId: string,
  refs: PresentationReferenceStore
) {
  const slide = manifest.plan?.find((item) => item.slide_id === slideId);
  const passport = manifest.design_passport;
  if (!slide || !passport) throw new PresentationError("INVALID_DECK");
  const referenceIds = manifest.reference_ids ?? [];
  if (referenceIds.length > 2) throw new PresentationError("LIMIT_EXCEEDED");
  const entries = referenceIds.map((id) => {
    const entry = refs.read(owner, id);
    if (entry.reference.presentation_id !== deckId) throw new PresentationError("NOT_FOUND");
    return entry;
  });
  const references: ChatImageAttachment[] = entries.map(({ reference, bytes }) => ({
    kind: "image",
    name: reference.name,
    media_type: reference.mime,
    data_base64: bytes.toString("base64")
  }));
  const aspect_ratio = manifest.aspect_ratio === "9:16" ? "2:3" : "3:2";
  const size = aspect_ratio === "2:3" ? "1024x1536" : "1536x1024";
  const quality = manifest.quality === "draft" ? "low" : manifest.quality === "high" ? "high" : "medium";
  const format = "jpeg";
  const excerpts = [
    ["style", passport.style, 110],
    ["type", passport.typography, 100],
    ["layout", passport.composition, 100],
    ["imagery", passport.imagery, 100],
    ["texture", passport.textures, 60],
    ["rules", passport.instructions, 120],
    ["brief", manifest.design, 100]
  ] as const;
  const designExcerpted = excerpts.some(([, value, length]) => value.length > length);
  const prompt = [
    `Create one complete professional presentation slide, image fills native canvas ${aspect_ratio}. Target export ${manifest.aspect_ratio}; keep all text and important elements within central safe area. No mockup, frame, watermark or extra words.`,
    `Palette ${passport.palette.join(",")}; density ${passport.density}.`,
    ...excerpts.map(([key, value, length]) => `${key}: ${Array.from(value.slice(0, length)).filter((c) => !(c.length === 1 && c.charCodeAt(0) >= 0xd800 && c.charCodeAt(0) <= 0xdfff)).join("")}`),
    `Direction: ${slide.direction}`,
    `Render exactly this title and body, as text on the slide: ${JSON.stringify({ title: slide.title, body: slide.body })}`,
    manifest.numbering ? `Slide number ${manifest.plan!.findIndex((item) => item.slide_id === slideId) + 1}.` : "No slide number."
  ].join("\n");
  if (prompt.length > 2000) throw new PresentationError("LIMIT_EXCEEDED");
  const options = { size, aspect_ratio, quality, format, count: 1 };
  const expectedMediaFingerprint = hash(JSON.stringify({
    kind: "image",
    prompt,
    ...options,
    references: entries.map(({ reference }) => ({ mime: reference.mime, sha256: reference.sha256 }))
  }));
  const fingerprint = hash(JSON.stringify([
    "presentation-render-v1", deckId, deckVersion, slideId,
    manifest.design_passport, manifest.design, manifest.aspect_ratio, manifest.quality,
    manifest.numbering, slide, entries.map(({ reference }) => reference.sha256),
    expectedMediaFingerprint
  ]));
  const prefix = `prs2-${fingerprint}-`;
  return { prompt, options, references, prefix, expectedMediaFingerprint, designExcerpted };
}
