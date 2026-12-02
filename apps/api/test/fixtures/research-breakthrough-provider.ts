import { ResearchNetworkError } from "../../src/research/page-reader.js";
import type { ResearchAnswer } from "@cosmora/core";

const origin = "https://example.org/research-orion/";
const first = "Закупка Orion: архив устанавливает цену 50 рублей за штуку с 1 декабря.";
const second = "Закупка Orion: архив устанавливает цену 65 рублей за штуку с 10 декабря.";
const independent =
  "Закупка Orion: независимый журнал наблюдений подтверждает 50 рублей за штуку с 1 декабря.";
const revisedRegister =
  "Закупка Orion: независимый журнал наблюдений указывает 72 рубля за штуку с 10 декабря.";
const conflicting = "Закупка Orion: обзор указывает 5000 рублей за штуку с 10 декабря.";
const delivery = "Закупка Orion: доставка учитывается отдельно и занимает 4 рабочих дня.";
const hits = [
  "archive",
  "archive?utm_source=fixture",
  "mirror",
  "mirror#copy",
  "register",
  "conflict",
  "delivery",
  "delivery?gclid=fixture",
  "reserve",
  "other",
  "late",
  "unread"
];
let revised = false;

export function orionSearch(question: string) {
  if (!question.startsWith("Закупка Orion:")) return;
  revised = question.includes("10 декабря");
  return {
    query: question,
    searched_at: new Date().toISOString(),
    items: hits.map((path) => ({
      title: path.split(/[?#]/u, 1)[0]!,
      url: origin + path,
      snippet: ""
    }))
  };
}

export function orionRead(url: string) {
  if (!url.startsWith(origin)) return;
  switch (url.slice(origin.length)) {
    case "archive":
      return Promise.resolve(revised ? second : first);
    case "mirror":
      return Promise.resolve(first);
    case "register":
      return Promise.resolve(revised ? revisedRegister : independent);
    case "conflict":
      return revised
        ? Promise.reject(new ResearchNetworkError("HTTP_404"))
        : Promise.resolve(conflicting);
    case "delivery":
      return Promise.resolve(delivery);
    default:
      return Promise.reject(new ResearchNetworkError("HTTP_404"));
  }
}

export function orionAnswer(content: string): ResearchAnswer | undefined {
  const request = JSON.parse(content) as {
    question?: string;
    excerpts?: { source_id: string; excerpt_id: string; excerpt: string }[];
  };
  if (!request.question?.startsWith("Закупка Orion:")) return;
  const cite = (text: string) => {
    const evidence = request.excerpts?.find(({ excerpt }) => excerpt === text);
    if (!evidence) throw Error("Orion fixture expected evidence was not read");
    return { source_id: evidence.source_id, excerpt_id: evidence.excerpt_id };
  };
  const latest = request.excerpts?.some(({ excerpt }) => excerpt === second);
  const registerAvailable = request.excerpts?.some(({ excerpt }) => excerpt === revisedRegister);
  return {
    summary: [
      latest
        ? {
            text: "Цена из архива выросла до 65 рублей за штуку с 10 декабря.",
            citations: [cite(second)]
          }
        : {
            text: "Архив и независимый журнал указывают 50 рублей за штуку с 1 декабря.",
            citations: [cite(first), cite(independent)]
          },
      latest
        ? {
            text: "Доставка занимает 4 рабочих дня и учитывается отдельно.",
            citations: [cite(delivery)]
          }
        : { text: "Обзор публикует цену 5000 рублей.", citations: [cite(conflicting)] }
    ],
    disagreements: latest
      ? registerAvailable
        ? [
            {
              text: "Архив и независимый журнал расходятся по цене с 10 декабря: 65 и 72 рубля. Текущая цена не установлена.",
              citations: [cite(second), cite(revisedRegister)]
            }
          ]
        : []
      : [
          {
            text: "Обзор указывает 5000 рублей за штуку с 10 декабря.",
            citations: [cite(first), cite(conflicting)]
          }
        ],
    follow_up_questions: ["Какая цена указана в подписанном соглашении на поставку Orion?"],
    gaps: [
      latest
        ? "Без дополнительных свидетельств нельзя определить, какая цена действует."
        : "Из выдержек нельзя установить, сопоставимы ли условия обзора и архива."
    ]
  };
}
