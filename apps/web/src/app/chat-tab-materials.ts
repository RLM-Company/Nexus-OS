import type { ChatAttachment } from "@cosmora/contracts/chat-attachments";
import { codeExtension } from "./chat-result";
import { decodeChatAttachment } from "./decode-chat-attachment";

export type TabMessage = {
  id: string;
  role: string;
  content: string;
  status: string;
  attachments?: ChatAttachment[];
};
export type Material = { id: string; name: string; note: string } & (
  | { kind: "text"; text: string; draft?: Extract<ChatAttachment, { content: string }> }
  | { kind: "image"; src: string }
  | { kind: "page"; url: string; excerpt?: string }
  | { kind: "model"; data: string; fallback?: string }
  | { kind: "media"; file: File }
);
export function website(raw: string) {
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !url.hostname.includes(".") ||
      /(?:^|\.)(?:localhost|local|internal)\.?$|^[0-9.]+$/i.test(url.hostname) ||
      url.href.length > 4096
    )
      return;
    return url;
  } catch {
    return;
  }
}

// Same-name uploads can replace each other at the same position in a draft.
const draftIds = new WeakMap<ChatAttachment, string>();
let serial = 0;
export function draftId(file: ChatAttachment) {
  const key = draftIds.get(file) ?? "draft:" + ++serial;
  draftIds.set(file, key);
  return key;
}
export function chatMaterials(messages: readonly TabMessage[], drafts: ChatAttachment[]) {
  const result: Material[] = [];
  const links = new Set<string>();
  const addFile = (file: ChatAttachment, id: string, draft: boolean) => {
    const note = draft ? "Вложение черновика" : "Файл из чата";
    if ("content" in file)
      result.push({
        kind: "text",
        id,
        name: file.source_type ? file.name + ".txt" : file.name,
        note: file.source_type ? "Извлечённый текст · " + file.source_type.toUpperCase() : note,
        text: file.content,
        ...(draft && !file.source_type ? { draft: file } : {})
      });
    else
      result.push({
        kind: "image",
        id,
        name: file.name,
        note,
        src: "data:" + file.media_type + ";base64," + file.data_base64
      });
  };
  drafts.forEach((f) => addFile(f, draftId(f), true));
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "system_event") continue;
    message.attachments?.forEach((f, k) => addFile(f, message.id + ":file:" + k, false));
    if (message.role !== "assistant" || message.status !== "completed") continue;
    const body = message.content;
    let count = 0;
    const rest = body.replace(
      /^```([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm,
      (_block, lang: string, text: string) => {
        const n = ++count;
        result.push({
          kind: "text",
          id: message.id + ":code:" + n,
          name: "Код " + n + "." + codeExtension(lang.trim()),
          note: "Код из ответа",
          text: text.replace(/\n$/, "")
        });
        return "";
      }
    );
    for (const match of rest.matchAll(
      /(!?)\[((?:\\.|[^\]\\\n]){0,240})\]\((?:<([^>\n]{1,4096})>|([^\s)]{1,4096}))\)/g
    )) {
      const raw = match[3] ?? match[4]!;
      const label = match[2]!.replace(/\\(.)/g, "$1").trim();
      if (match[1]) {
        if (/^\/api\/v1\/media\/assets\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(raw))
          result.push({
            kind: "image",
            id: "image:" + raw,
            name: label || "Изображение",
            src: raw,
            note: "Из ответа"
          });
        continue;
      }
      const url = website(raw);
      if (url && !links.has(url.href)) {
        links.add(url.href);
        result.push({
          kind: "page",
          id: "link:" + url.href,
          name: label || url.hostname,
          note: url.hostname,
          url: url.href
        });
      }
    }
    if (body.trim())
      result.push({
        kind: "text",
        id: message.id + ":answer",
        text: body,
        name:
          "Ответ " +
          (body
            .split("\n")[0]
            ?.replace(/^[\s#*>`]+/, "")
            .slice(0, 55) || "Kosmora") +
          ".md",
        note: "Копия ответа"
      });
  }
  return Array.from(new Map(result.map((item) => [item.id, item])).values());
}

export async function localMaterial(file: File): Promise<Material> {
  const id = crypto.randomUUID(),
    name = file.name,
    note = "На устройстве";
  if (/\.(mp4|webm|mp3|wav)$/i.test(name) && /^(video|audio)\//.test(file.type))
    return { id, name, note, kind: "media", file };
  if (!file.size || file.size > 8000000) throw Error("Откройте непустой файл до 8 МБ.");
  if (/\.glb$/i.test(name)) {
    const buffer = await file.arrayBuffer();
    const view = new DataView(buffer);
    if (
      buffer.byteLength < 20 ||
      view.getUint32(0, true) !== 0x46546c67 ||
      view.getUint32(4, true) !== 2 ||
      view.getUint32(8, true) !== buffer.byteLength
    )
      throw Error("Нужна корректная модель GLB 2.0.");
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(Error("Не удалось прочитать модель."));
      reader.onload = () =>
        typeof reader.result === "string"
          ? resolve(reader.result.split(",")[1]!)
          : reject(Error("Ошибка чтения"));
      reader.readAsDataURL(file);
    });
    return { id, name, note, kind: "model", data };
  }
  if (/\.(pdf|docx|png|jpe?g)$/i.test(name)) {
    const a = await decodeChatAttachment(file);
    if ("content" in a)
      return { id, name: name + ".txt", note: "Извлечённый текст", kind: "text", text: a.content };
    return {
      id,
      name,
      note,
      kind: "image",
      src: "data:" + a.media_type + ";base64," + a.data_base64
    };
  }
  if (
    file.size > 1000000 ||
    !(
      /\.(txt|md|csv|tsv|json|js|ts|jsx|tsx|css|html|py|xml|sql|forma|yaml|yml|rs|go|sh|log)$/i.test(
        name
      ) || file.type.startsWith("text/")
    )
  )
    throw Error("Поддерживаются текст и код до 1 МБ, PDF, DOCX, PNG, JPEG, GLB и медиа.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  if (text.includes("\0")) throw Error("Не удалось открыть файл как текст.");
  return { id, name, note, kind: "text", text };
}
