import { afterEach, expect, it, vi } from "vitest";
import { restoreAgenda, replaceTimer, empty } from "./voice-agenda";
import {
  briefSpeech,
  blankBook,
  bookCommand,
  restoreBook,
  lookup,
  searchVoice
} from "./voice-tools";

afterEach(() => vi.unstubAllGlobals());
it("never cuts a spoken sentence in half in brief mode", () => {
  const lead = "Я подготовил сводку по вашим документам.";
  expect(briefSpeech(lead)).toEqual(lead);
  expect(briefSpeech(lead + " " + "слово ".repeat(90))).toEqual(lead + " Продолжение в чате.");
  expect(briefSpeech("а".repeat(500))).toMatch(/Длинный ответ/);
});
it("keeps notes local and rejects duplicates", () => {
  const text = "Заметка: купить кофе";
  const book = bookCommand(text, blankBook)!.next;
  expect(book.notes).toEqual(["купить кофе"]);
  expect(bookCommand(text, book)?.next).toBe(book);
  expect(bookCommand("прочитай заметки", book)?.answer).toBe("купить кофе");
  expect(restoreBook(JSON.stringify(book))).toEqual(book);
});
it("only expands approved shortcuts", () => {
  const book = bookCommand("Запомни команду отдых это таймер на пять минут", blankBook)!.next;
  expect(bookCommand("выполни команду отдых", book)?.command).toBe("таймер на пять минут");
  expect(bookCommand("запомни команду отдых это дата", book)?.next).toBe(book);
  const command = "отправь письмо";
  expect(bookCommand("запомни команду почта это " + command, book)?.next).toBe(book);
  expect(restoreBook(JSON.stringify({ notes: [], aliases: [{ name: "почта", command }] }))).toEqual(
    blankBook
  );
});
it("restores timer separately from other reminders", () => {
  const data = { ...empty, entries: [{ kind: "alarm" as const, due: 200, label: "Утро" }] };
  const restored = restoreAgenda(JSON.stringify(replaceTimer(data, 100)));
  expect(restored.entries[0]?.kind).toBe("timer");
  expect(replaceTimer(restored, 300)?.entries.map((e) => e.due)).toEqual([200, 300]);
  expect(replaceTimer(restored, null)).toEqual(data);
  expect(
    replaceTimer({ ...data, entries: Array.from({ length: 100 }, () => data.entries[0]!) }, 500)
  ).toBeNull();
});
it("distinguishes explicit searches", () => {
  expect(lookup("Найди в интернете по запросу Марс")).toEqual({ kind: "web", q: "Марс" });
  expect(lookup("Заметка: какая погода в Москве")).toBeNull();
  expect(lookup("Какая погода в Москве?")?.kind).toBe("weather");
});
const signal = new AbortController().signal;
it("keeps chat queries in authenticated history", async () => {
  const fetch = vi.fn().mockResolvedValue(
    Response.json({
      items: [
        { title: "Смета", scope: "general", chat_id: "a&b", message_id: "m" },
        { title: "Тест", scope: "project", project_id: "p" }
      ]
    })
  );
  vi.stubGlobal("fetch", fetch);
  const items = await searchVoice(lookup("найди чат смета")!, signal);
  expect(fetch).toHaveBeenCalledWith(
    expect.stringMatching(/^\/api\/v1\/chat-history\/search\?/),
    expect.objectContaining({ signal })
  );
  expect(items.map((i) => i.url)).toEqual(["/?chat=a%26b&message=m", "/?project=p&view=chat"]);
});
it("filters unsafe web results", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        items: ["javascript:void(0)", "https://a:b@example.org", "https://example.org"].map(
          (url) => ({ title: "Прогноз", url })
        )
      })
    )
  );
  expect(await searchVoice({ kind: "weather", q: "Москва" }, signal)).toEqual([
    { title: "Прогноз", url: "https://example.org/", snippet: "" }
  ]);
});
it("does not retry provider errors", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  await expect(searchVoice({ kind: "news", q: "Марс" }, signal)).rejects.toThrow("unavailable");
  expect(fetch).toHaveBeenCalledTimes(1);
});
