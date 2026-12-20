import type { SiteResource } from "./site-project";
import { embedSiteImage } from "./site-inline-image";

/** Uses the existing magic-byte checks; never trusts the browser MIME alone. */
export function siteResourceFromBytes(filename: string, bytes: Uint8Array): SiteResource {
  if (!bytes.length || bytes.length > 64 * 1024) throw Error("Размер ресурса: 1–64 КиБ");
  const stem =
    filename
      .replace(/\.[^.]*$/u, "")
      .replace(/[^a-zA-Z0-9_-]/gu, "-")
      .slice(0, 60) || "asset";
  if (/\.(txt|md)$/iu.test(filename)) {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) throw Error("INVALID_TEXT_RESOURCE");
    let binary = "";
    for (let index = 0; index < bytes.length; index += 8192)
      binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
    return { name: stem + ".txt", media_type: "text/plain", data_base64: btoa(binary) };
  }
  const markup = embedSiteImage("<html><body></body></html>", bytes, "");
  const match = /src="data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)"/u.exec(markup);
  if (!match) throw Error("INVALID_IMAGE");
  const mime = match[1] as SiteResource["media_type"];
  return {
    name: stem + "." + (mime === "image/jpeg" ? "jpg" : mime.split("/")[1]),
    media_type: mime,
    data_base64: match[2]!
  };
}
