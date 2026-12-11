import { SITE_IMAGE_MAX_BYTES } from "./site-inline-image";
import { siteResourceFromBytes } from "./site-resource-upload";

export const STUDIO_IMAGE_INPUT_MAX = 5 * 1024 * 1024;
type Size = { width: number; height: number; mime: "image/png" | "image/jpeg" | "image/webp" };

function checkedSize(size: Size): Size {
  if (
    !Number.isSafeInteger(size.width) ||
    !Number.isSafeInteger(size.height) ||
    size.width < 1 ||
    size.height < 1 ||
    size.width > 4096 ||
    size.height > 4096 ||
    size.width * size.height > 12_000_000
  )
    throw Error("Изображение превышает допустимые размеры 4096 × 4096 / 12 Мп.");
  return size;
}

/** Inspect supported raster headers before calling the browser decoder. */
export function studioImageSize(bytes: Uint8Array): Size {
  if (bytes.length < 24 || bytes.length > STUDIO_IMAGE_INPUT_MAX) throw Error("INVALID_IMAGE");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (i: number, n: number) => String.fromCharCode(...bytes.subarray(i, i + n));
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) {
    if (view.getUint32(8) !== 13 || ascii(12, 4) !== "IHDR") throw Error("INVALID_IMAGE");
    return checkedSize({
      mime: "image/png",
      width: view.getUint32(16),
      height: view.getUint32(20)
    });
  }
  if (bytes[0] === 255 && bytes[1] === 216) {
    for (let i = 2; i + 3 < bytes.length;) {
      if (bytes[i++] !== 255) break;
      while (i < bytes.length && bytes[i] === 255) i++;
      const marker = bytes[i++]!;
      if (marker === 0xda || marker === 0xd9 || marker === 0) break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (i + 2 > bytes.length) break;
      const n = view.getUint16(i);
      if (n < 2 || i + n > bytes.length) break;
      if (
        [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
          marker
        )
      ) {
        if (n < 8) break;
        return checkedSize({
          mime: "image/jpeg",
          width: view.getUint16(i + 5),
          height: view.getUint16(i + 3)
        });
      }
      i += n;
    }
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    if (view.getUint32(4, true) !== bytes.length - 8) throw Error("INVALID_IMAGE");
    const kind = ascii(12, 4),
      n = view.getUint32(16, true);
    if (n > bytes.length - 20) throw Error("INVALID_IMAGE");
    if (kind === "VP8X" && n >= 10) {
      // Animated WebP is intentionally excluded.
      if ((bytes[20]! & 2) !== 0) throw Error("ANIMATED_IMAGE_UNSUPPORTED");
      const uint24 = (i: number) => bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16);
      return checkedSize({ mime: "image/webp", width: 1 + uint24(24), height: 1 + uint24(27) });
    }
    if (kind === "VP8L" && n >= 5 && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      return checkedSize({
        mime: "image/webp",
        width: 1 + (bits & 0x3fff),
        height: 1 + ((bits >>> 14) & 0x3fff)
      });
    }
    if (kind === "VP8 " && n >= 10 && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a)
      return checkedSize({
        mime: "image/webp",
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff
      });
  }
  throw Error("Поддерживаются только обычные PNG, JPEG и WebP.");
}

/** Count actual bytes, including chunked responses. Do not trust metadata alone. */
export async function readStudioImage(
  response: Response,
  signal: AbortSignal
): Promise<Uint8Array> {
  const size = Number(response.headers.get("content-length"));
  if (!response.ok || size > STUDIO_IMAGE_INPUT_MAX || !response.body) {
    await response.body?.cancel();
    throw Error("Изображение недоступно или превышает 5 МиБ.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0,
    finished = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      total += value.byteLength;
      if (total > STUDIO_IMAGE_INPUT_MAX) throw Error("Изображение превышает 5 МиБ.");
      chunks.push(value);
    }
    signal.throwIfAborted();
    if (!total) throw Error("Пустое изображение.");
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** User-triggered conversion, browser-only, no upload or model call. */
export async function optimizeStudioImage(name: string, bytes: Uint8Array, signal: AbortSignal) {
  signal.throwIfAborted();
  const info = studioImageSize(bytes);
  if (bytes.length <= SITE_IMAGE_MAX_BYTES)
    return { resource: siteResourceFromBytes(name, bytes), optimized: false };
  const bitmap = await createImageBitmap(
    new Blob([new Uint8Array(bytes).buffer], { type: info.mime })
  );
  const canvas = document.createElement("canvas");
  try {
    signal.throwIfAborted();
    checkedSize({ mime: info.mime, width: bitmap.width, height: bitmap.height });
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("Canvas недоступен.");
    for (const side of [1024, 768, 512, 384, 256, 192]) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.82, 0.65, 0.45]) {
        signal.throwIfAborted();
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/webp", quality)
        );
        signal.throwIfAborted();
        if (!blob || blob.type !== "image/webp" || blob.size > SITE_IMAGE_MAX_BYTES) continue;
        const output = new Uint8Array(await blob.arrayBuffer());
        signal.throwIfAborted();
        studioImageSize(output);
        return { resource: siteResourceFromBytes(name, output), optimized: true };
      }
    }
    throw Error("Не удалось уменьшить изображение до 64 КиБ. Выберите более простой исходник.");
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
