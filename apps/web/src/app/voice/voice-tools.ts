import { localCommand } from "./local-commands";
import { spokenText, quickAnswer } from "./voice-shortcuts";

export function briefSpeech(text: string) {
  const cleaned = spokenText(text);
  if (cleaned.length <= 360) return cleaned;
  const sentence = cleaned.slice(0, 360).match(/^.{30,350}?[.!?](?=\s)/su);
  if (!sentence) return "Длинный ответ готов в чате. Могу прочитать его вслух.";
  return sentence[0] + " Продолжение в чате.";
}

export type Book = { notes: string[]; aliases: { name: string; command: string }[] };
export const blankBook: Book = { notes: [], aliases: [] };
const key = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[.!?]+$/u, "");
function allowed(s: string) {
  const cmd = localCommand(s, "");
  return (
    (cmd && ["date", "clock", "remaining", "help", "start"].includes(cmd.kind)) ||
    quickAnswer(s, "", new Date()) !== null
  );
}
export function restoreBook(raw: string | null): Book {
  try {
    const v = JSON.parse(raw ?? "null") as Book;
    if (!Array.isArray(v?.notes) || !Array.isArray(v.aliases)) return blankBook;
    return {
      notes: v.notes
        .filter((s) => typeof s === "string" && s.length > 0 && s.length <= 1000)
        .slice(0, 100),
      aliases: v.aliases
        .filter(
          (a) =>
            a &&
            typeof a.name === "string" &&
            a.name.length <= 40 &&
            typeof a.command === "string" &&
            a.command.length <= 180 &&
            allowed(a.command)
        )
        .slice(0, 30)
    };
  } catch {
    return blankBook;
  }
}
export function bookCommand(text: string, book: Book) {
  const say = (answer: string, next = book, command = "") => ({ answer, next, command });
  const note =
    /^(?:создай заметку|запиши заметку|заметка|добавь в заметки)(?:[,:\s]+(.*))?$/iu.exec(text);
  if (note) {
    const body = note[1]?.trim();
    if (!body || body.length > 1000) return say("Скажите текст заметки до тысячи символов.");
    if (book.notes.includes(body)) return say("Такая заметка уже есть.");
    if (book.notes.length >= 100) return say("Удалите ненужные заметки.");
    return say("Заметка сохранена.", { ...book, notes: [body, ...book.notes] });
  }
  if (/^(?:покажи|прочитай) (?:мои )?заметки$/u.test(key(text)))
    return say(
      book.notes.length
        ? key(text).startsWith("прочитай")
          ? book.notes.slice(0, 3).join(". ")
          : "Заметки открыты."
        : "Заметок пока нет."
    );
  const alias = /^запомни команду (.+?)(?:\s*[:—]\s*|\s+это\s+)(.+)$/iu.exec(text);
  if (alias) {
    const name = key(alias[1]!),
      command = alias[2]!.trim();
    if (!/^[а-яёa-z0-9 ]{2,40}$/iu.test(name) || command.length > 180 || !allowed(command))
      return say("Можно сохранить локальную команду времени, даты, расчёта или таймера.");
    if (book.aliases.some((a) => a.name === name)) return say("Это имя уже занято.");
    if (book.aliases.length >= 30) return say("Сначала удалите ненужную команду.");
    return say("Команда сохранена. Скажите «выполни команду " + name + "».", {
      ...book,
      aliases: [...book.aliases, { name, command }]
    });
  }
  if (/^запомни команду/u.test(key(text)))
    return say("Скажите «Запомни команду отдых это таймер на пять минут».");
  const run = /^выполни команду (.+)$/u.exec(key(text));
  if (run) {
    const found = book.aliases.find((a) => a.name === run[1]);
    return found && allowed(found.command)
      ? say("", book, found.command)
      : say("Нет такой локальной команды.");
  }
  return null;
}

export type Lookup = { kind: "history" | "web" | "weather" | "news"; q: string };
export function lookup(text: string): Lookup | null {
  const t = text.trim().replace(/[?.!]+$/u, "");
  const chat = /^(?:найди|покажи) чат (.+)$/iu.exec(t);
  if (chat) return { kind: "history", q: chat[1]! };
  const search =
    /^(?:поищи|найди|поиск) (?:в интернете по запросу|в интернете|в сети)[,: ]+(.+)$/iu.exec(t);
  if (search) return { kind: "web", q: search[1]! };
  if (
    /^(?:какая |покажи |скажи )?погода(?: сейчас| сегодня| завтра)?(?: в | для | на ).+/iu.test(t)
  )
    return { kind: "weather", q: t };
  if (/^(?:покажи |расскажи )?(?:последние |свежие |главные )?новости(?: |$)/iu.test(t))
    return { kind: "news", q: t };
  return null;
}
export type Source = { url: string; title: string; snippet: string };
export async function searchVoice({ kind, q }: Lookup, signal: AbortSignal) {
  const history = kind === "history";
  if (!q.trim() || q.length > (history ? 160 : 240)) throw Error("query");
  const response = await fetch(
    history
      ? "/api/v1/chat-history/search?" + new URLSearchParams({ q, limit: "5" }).toString()
      : "/api/v1/web-search",
    {
      signal,
      cache: "no-store",
      ...(history
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              q,
              limit: 5,
              language: "ru",
              ...(["weather", "news"].includes(kind) ? { timeRange: "day" } : {})
            })
          })
    }
  );
  if (!response.ok) throw Error("unavailable");
  const data = (await response.json()) as { items: Record<string, unknown>[] };
  if (!Array.isArray(data.items)) throw Error("invalid");
  const sources: Source[] = [];
  for (const row of data.items.slice(0, 5)) {
    if (typeof row?.title !== "string" || !row.title.trim()) continue;
    let url: string;
    if (history) {
      const args = new URLSearchParams();
      if (row.scope === "project" && typeof row.project_id === "string") {
        args.set("project", row.project_id);
        args.set("view", "chat");
      } else if (row.scope === "general" && typeof row.chat_id === "string")
        args.set("chat", row.chat_id);
      else continue;
      if (typeof row.message_id === "string") args.set("message", row.message_id);
      url = "/?" + args.toString();
    } else {
      if (typeof row.url !== "string") continue;
      try {
        const u = new URL(row.url);
        if (!["https:", "http:"].includes(u.protocol) || u.password || u.username) continue;
        url = u.href;
      } catch {
        continue;
      }
    }
    sources.push({
      url,
      title: row.title.slice(0, 160),
      snippet: typeof row.snippet === "string" ? row.snippet.slice(0, 280) : ""
    });
  }
  return sources;
}
