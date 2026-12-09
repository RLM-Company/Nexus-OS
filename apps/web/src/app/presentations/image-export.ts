import { api, endpoint } from "./client";
import { createImagePptx } from "./image-pptx";

type ExportManifest = {
  title: string;
  version: number;
  deck_version: number;
  aspect_ratio: "16:9" | "4:3" | "9:16";
  background: string;
  size_bytes: number;
  slides: {
    slide_id: string;
    title: string;
    notes: string;
    render: { id: string; mime: "image/png" | "image/jpeg"; sha256: string; size_bytes: number };
  }[];
};
export async function exportImageDeck(
  deckId: string,
  fit: "contain" | "crop",
  expected: { version: number; deck_version: number },
  signal: AbortSignal
) {
  const root = `${endpoint}/${deckId}`;
  const manifest = await api<ExportManifest>(`${root}/image-export`, { signal });
  if (manifest.version !== expected.version || manifest.deck_version !== expected.deck_version)
    throw Error("CONFLICT");
  if (
    !manifest.slides.length ||
    manifest.slides.length > 50 ||
    manifest.size_bytes > 100 * 1024 * 1024
  )
    throw Error("IMAGE_EXPORT_LIMIT");
  const slides = [];
  let total = 0;
  for (const slide of manifest.slides) {
    signal.throwIfAborted();
    if (slide.render.size_bytes < 1 || slide.render.size_bytes > 8 * 1024 * 1024)
      throw Error("INVALID_SLIDE_IMAGE");
    const response = await fetch(`${root}/renders/${encodeURIComponent(slide.render.id)}/image`, {
      signal,
      cache: "no-store"
    });
    if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== slide.render.mime)
      throw Error("IMAGE_EXPORT_UNAVAILABLE");
    const bytes = new Uint8Array(await response.arrayBuffer());
    total += bytes.length;
    if (bytes.length !== slide.render.size_bytes || total > 100 * 1024 * 1024)
      throw Error("IMAGE_EXPORT_CORRUPT");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (hash !== slide.render.sha256) throw Error("IMAGE_EXPORT_CORRUPT");
    slides.push({
      slide_id: slide.slide_id,
      title: slide.title,
      notes: slide.notes,
      mime: slide.render.mime,
      bytes
    });
  }
  const latest = await api<ExportManifest>(`${root}/image-export`, { signal });
  if (latest.version !== manifest.version || latest.deck_version !== manifest.deck_version)
    throw Error("CONFLICT");
  signal.throwIfAborted();
  const pptx = createImagePptx({
    title: manifest.title,
    aspect_ratio: manifest.aspect_ratio,
    background: manifest.background,
    fit,
    slides
  });
  return { title: manifest.title, bytes: pptx };
}
