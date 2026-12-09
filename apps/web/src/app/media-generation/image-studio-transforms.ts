import {
  CHAT_ATTACHMENT_LIMITS,
  imageDimensions,
  type ChatImageAttachment
} from "@cosmora/contracts/chat-attachments";
import { IMAGE_SIZE_FOR_RATIO, type ImageRatio } from "./media-image-options";

export function centeredFit(
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
  margin = 0
) {
  if (
    [sourceWidth, sourceHeight, targetWidth, targetHeight].some(
      (v) => !Number.isSafeInteger(v) || v < 1
    ) ||
    !Number.isFinite(margin) ||
    margin < 0 ||
    margin >= 0.45
  )
    throw Error("INVALID_IMAGE_DIMENSIONS");
  const scale = Math.min(
    (targetWidth * (1 - 2 * margin)) / sourceWidth,
    (targetHeight * (1 - 2 * margin)) / sourceHeight
  );
  const width = Math.max(1, Math.floor(sourceWidth * scale)),
    height = Math.max(1, Math.floor(sourceHeight * scale));
  return {
    x: Math.floor((targetWidth - width) / 2),
    y: Math.floor((targetHeight - height) / 2),
    width,
    height
  };
}
export function localScaleDimensions(width: number, height: number, factor: number) {
  if (
    ![2, 4].includes(factor) ||
    [width, height].some((v) => !Number.isSafeInteger(v) || v < 1) ||
    width * height * factor * factor > 16_000_000 ||
    Math.max(width, height) * factor > 8192
  )
    throw Error("LOCAL_SCALE_LIMIT");
  return { width: width * factor, height: height * factor };
}
const encode = (bytes: Uint8Array) => {
  let raw = "";
  for (let offset = 0; offset < bytes.length; offset += 8192)
    raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(raw);
};
const png = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error("PNG_ENCODE_FAILED"))),
      "image/png"
    )
  );
const canvas = (width: number, height: number) => {
  const element = document.createElement("canvas");
  element.width = width;
  element.height = height;
  const context = element.getContext("2d");
  if (!context) throw Error("CANVAS_UNAVAILABLE");
  return { element, context };
};
async function decode(blob: Blob, mime: "image/png" | "image/jpeg") {
  if (blob.type !== mime || !blob.size || blob.size > 16 * 1024 * 1024)
    throw Error("IMAGE_SOURCE_INVALID");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const size = imageDimensions(bytes, mime);
  if (
    !size ||
    !size.width ||
    !size.height ||
    Math.max(size.width, size.height) > 4096 ||
    size.width * size.height > 8_000_000
  )
    throw Error("IMAGE_SOURCE_INVALID");
  const bitmap = await createImageBitmap(blob);
  if (bitmap.width * bitmap.height > 8_000_000) {
    bitmap.close();
    throw Error("IMAGE_SOURCE_INVALID");
  }
  return bitmap;
}
export async function expandImageDraft(
  blob: Blob,
  mime: "image/png" | "image/jpeg",
  ratio: ImageRatio
) {
  const bitmap = await decode(blob, mime);
  try {
    const [width, height] = IMAGE_SIZE_FOR_RATIO[ratio].split("x").map(Number) as [number, number];
    const fit = centeredFit(bitmap.width, bitmap.height, width, height, 0.15);
    const image = canvas(width, height);
    image.context.fillStyle = "#FFFFFF";
    image.context.fillRect(0, 0, width, height);
    image.context.imageSmoothingQuality = "high";
    image.context.drawImage(bitmap, fit.x, fit.y, fit.width, fit.height);
    const mask = canvas(width, height);
    mask.context.fillStyle = "#FFFFFF";
    mask.context.fillRect(fit.x, fit.y, fit.width, fit.height);
    const imageBlob = await png(image.element),
      maskBlob = await png(mask.element);
    if (imageBlob.size > CHAT_ATTACHMENT_LIMITS.imageBytes || maskBlob.size > 1_500_000)
      throw Error("EXPANSION_REFERENCE_LIMIT");
    const bytes = new Uint8Array(await imageBlob.arrayBuffer());
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const hash = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
    const reference: ChatImageAttachment = {
      kind: "image",
      name: "expanded-canvas.png",
      media_type: "image/png",
      data_base64: encode(bytes)
    };
    return {
      reference,
      blob: imageBlob,
      mask: encode(new Uint8Array(await maskBlob.arrayBuffer())),
      sourceHash: hash,
      width,
      height
    };
  } finally {
    bitmap.close();
  }
}
export async function resizeImageLocally(
  blob: Blob,
  mime: "image/png" | "image/jpeg",
  factor: number
) {
  const bitmap = await decode(blob, mime);
  try {
    const size = localScaleDimensions(bitmap.width, bitmap.height, factor);
    const target = canvas(size.width, size.height);
    target.context.imageSmoothingEnabled = true;
    target.context.imageSmoothingQuality = "high";
    target.context.drawImage(bitmap, 0, 0, size.width, size.height);
    return { blob: await png(target.element), ...size };
  } finally {
    bitmap.close();
  }
}
