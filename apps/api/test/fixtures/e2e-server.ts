import { orionSearch, orionRead, orionAnswer } from "./research-breakthrough-provider.js";
import { MockProviderAdapter } from "@cosmora/model-gateway";
import { ResearchNetworkError, ResearchPageReader } from "../../src/research/page-reader.js";
import { WebSearch } from "../../src/web-search.js";
import { installPresentationWorkFixture } from "./presentation-work-provider.js";
import { installChatReliabilityFixture } from "./chat-reliability-provider.js";
import { installSiteWorkFixture } from "./site-work-provider.js";
import { installGameWorkFixture } from "./game-work-provider.js";
import { LOCAL_DEVELOPMENT_IDENTITY, StaticIdentityResolver } from "../../src/identity.js";
import type { FastifyRequest } from "fastify";

const researchQuestion = "Какой код указан в архиве лунной станции?";
const refinedResearchQuestion = "Какой код архива лунной станции указан в реестре?";
const researchUrl = "https://example.org/lunar-station-archive";
const researchEvidence = "Код архива лунной станции — SELENE-047.";

const coverageOrigin = "https://example.org/research-alpha/";
const alphaPrice = "Тариф Alpha: 50 рублей, в архиве указано действие с 1 декабря.";
const coveragePages = new Map([
  ["archive", alphaPrice],
  ["mirror-a", alphaPrice],
  ["mirror-b", alphaPrice],
  ["comparison", "Тариф Alpha: 5000 рублей, сравнение указывает 10 декабря."]
]);
const coverageHits = [
  "archive?utm_source=fixture",
  "archive",
  "mirror-a",
  "mirror-a#copy",
  "mirror-b",
  "missing",
  "comparison",
  "comparison?gclid=fixture",
  "other-price",
  "other-date",
  "unread",
  "late"
];

// Retain the prototype methods for the fixture and forward their original receiver with .call.
// eslint-disable-next-line @typescript-eslint/unbound-method
const originalSearch = WebSearch.prototype.search;
// eslint-disable-next-line @typescript-eslint/unbound-method
const originalRead = ResearchPageReader.prototype.read;
const searchOrigin = process.env.WEB_SEARCH_ORIGIN;
process.env.WEB_SEARCH_ORIGIN = searchOrigin || "http://127.0.0.1:8080";
WebSearch.prototype.search = async function (query, signal, engine) {
  const orion = orionSearch(query);
  if (orion) return orion;
  if (query === "B5 ожидание поиска") {
    return await new Promise<never>((_resolve, reject) => {
      const abort = () => reject(new Error("Fixture quick search stopped"));
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
    });
  }
  if (query.startsWith("B5 ")) {
    const fixture = new WebSearch("http://127.0.0.1:8080", () =>
      Promise.resolve(
        query === "B5 сбой поиска"
          ? new Response(null, { status: 503 })
          : Response.json({
              results:
                query === "B5 код демо-архива"
                  ? [
                      {
                        title: "Демо-архив",
                        url: "https://example.org/b5/archive",
                        content: "Код архива — B5-047."
                      }
                    ]
                  : []
            })
      )
    );
    return originalSearch.call(fixture, query, signal);
  }
  if (query.startsWith("Alpha: ")) {
    return {
      query,
      searched_at: new Date().toISOString(),
      items: coverageHits.map((path) => ({ title: path, url: coverageOrigin + path, snippet: "" }))
    };
  }
  if (query === researchQuestion || query === refinedResearchQuestion) {
    return {
      query,
      searched_at: new Date().toISOString(),
      items: [{ title: "Архив лунной станции", url: researchUrl, snippet: "" }]
    };
  }
  if (!searchOrigin) throw new Error("Search unavailable");
  return originalSearch.call(this, query, signal, engine);
};
ResearchPageReader.prototype.read = function (url, signal) {
  const orion = orionRead(url);
  if (orion) return orion;
  if (url.startsWith(coverageOrigin)) {
    const path = url.slice(coverageOrigin.length);
    const text = coveragePages.get(path);
    if (text) return Promise.resolve(text);
    return Promise.reject(new ResearchNetworkError("HTTP_404"));
  }
  if (url === researchUrl) {
    return Promise.resolve(researchEvidence + " Запись подтверждена реестром станции.");
  }
  return originalRead.call(this, url, signal);
};

// Only the Playwright server imports this fixture. Keep the real HTTP server,
// coordinator and SQLite lifecycle; hold this synthetic provider response until
// Stop reaches the executor so reload acceptance never races a one-second answer.
const provider = new MockProviderAdapter("slow_stream");
const stream = provider.stream.bind(provider);
let supplierBatchRejected = false;
MockProviderAdapter.prototype.stream = async function* (request, signal) {
  const prompt = [...request.messages].reverse().find((message) => message.role === "user");
  if (
    request.idempotency_key?.startsWith("documents-v2:") &&
    prompt?.content.includes("DOCS-E2E-FIXTURE")
  ) {
    const input = JSON.parse(prompt.content) as {
      mode?: string;
      evidence?: { key: string; text: string }[];
    };
    const evidence = input.evidence?.find((item) => item.text.includes("42000 рублей"));
    if (!evidence) throw Error("Documents E2E evidence missing");
    yield {
      type: "text.delta",
      delta: JSON.stringify({
        summary: "ТЕСТОВЫЙ ОТВЕТ: бюджет 42000 рублей.",
        limitations: ["Mock fixture; not a real model answer."],
        findings: [
          {
            category: "fact",
            severity: "low",
            block_id: null,
            message: "Сумма из источника",
            suggestion: "Проверить оригинал",
            evidence: [{ key: evidence.key, quote: "42000 рублей" }]
          }
        ]
      })
    };
    yield {
      type: "response.completed",
      provider: this.id,
      model: this.modelId,
      finishReason: "stop",
      usage: { inputTokens: 80, outputTokens: 50 }
    };
    return;
  }
  if (
    request.task_type === "manager_work_draft" &&
    prompt?.content.includes("BIZ-CORE: добавь приёмку по будним дням") &&
    prompt.content.includes("previous-result.md") &&
    prompt.content.includes("# Kosmora mock")
  ) {
    yield {
      type: "text.delta",
      delta: JSON.stringify({
        files: [{ name: "result.md", content: "# Поставка\nПриёмка проводится по будним дням.\n" }]
      })
    };
    yield {
      type: "response.completed",
      provider: this.id,
      model: this.modelId,
      finishReason: "stop",
      usage: { inputTokens: 110, outputTokens: 22 }
    };
    return;
  }
  if (prompt?.content.includes("BIZ-013 сохранённые условия доставки")) {
    const input = prompt.content;
    const saved = /«[^»]+» \[S\d+\]/u.exec(input)?.[0];
    const chunk = /\[(S\d+)\] [^\n]+\n([\s\S]+)/u.exec(input);
    const quote = chunk?.[2]?.split("\n").find((line) => /включая доставку/iu.test(line));
    if (saved || (quote && chunk)) {
      const reject = !supplierBatchRejected && !saved;
      if (reject) supplierBatchRejected = true;
      yield {
        type: "text.delta",
        delta: reject
          ? "«Фрагмент отсутствует в источнике» [S9999]"
          : (saved ?? `«${quote!.trim()}» [${chunk![1]}]`)
      };
      yield {
        type: "response.completed",
        provider: this.id,
        model: this.modelId,
        finishReason: "stop",
        usage: { inputTokens: 40, outputTokens: 12 }
      };
      return;
    }
  }
  if (prompt?.content.startsWith("B5 ")) {
    const input = prompt.content;
    if (input.startsWith("B5 ожидание")) {
      yield { type: "text.delta", delta: "B5 ожидает остановки." };
      await new Promise<void>((_resolve, reject) => {
        const abort = () => reject(new Error("B5 fixture stopped"));
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      });
      return;
    }
    const answer =
      input.includes("[kosmora_web_search]") &&
      input.includes("B5-047") &&
      input.includes("https://example.org/b5/archive")
        ? "Код архива — B5-047."
        : input.includes("kind: explain")
          ? "Дисперсия показывает разброс значений вокруг среднего."
          : input.includes("kind: hint")
            ? "Сначала раздели обе части уравнения на 2."
            : input.includes("kind: walkthrough")
              ? "Разделим обе части на 2: x + 3 = 5. Вычтем 3: x = 2."
              : input.includes("kind: check")
                ? "При x = 3 левая часть равна 12. Верный ответ x = 2."
                : input.includes("kind: rewrite") &&
                    input.includes("tone: деловой") &&
                    input.includes("length: shorter") &&
                    input.includes("Ответьте, пожалуйста, сегодня.")
                  ? "Просим ответить сегодня."
                  : input.includes("kind: rewrite") &&
                      input.includes("tone: дружелюбный") &&
                      input.includes("Ответьте, пожалуйста, сегодня.")
                    ? "Пожалуйста, дайте знать сегодня. Спасибо!"
                    : "Обычный ответ B5.";
    yield { type: "text.delta", delta: answer };
    yield {
      type: "response.completed",
      provider: this.id,
      model: this.modelId,
      finishReason: "stop",
      usage: { inputTokens: 40, outputTokens: 20 }
    };
    return;
  }
  if (prompt?.content === "Покажи тестовые визуальные блоки") {
    if (
      !request.messages.some(
        (message) => message.role === "system" && message.content.includes("kosmora-view")
      )
    ) {
      throw Error("Visual reply contract missing from chat request");
    }
    const views = [
      {
        type: "chart",
        title: "Тренд",
        kind: "bar",
        labels: ["А", "Б"],
        series: [{ label: "Значение", values: [5, 10] }]
      },
      {
        type: "calculator",
        title: "Расчёт",
        inputs: [{ label: "Количество", min: 1, max: 10, step: 1, value: 2 }],
        operation: "product",
        factor: 5,
        resultLabel: "Итог",
        unit: "₽"
      },
      { type: "checklist", title: "План", items: ["Первый этап", "Второй этап"] },
      {
        type: "table",
        title: "Безопасный текст",
        columns: ["Данные"],
        rows: [["<img src=x onerror=alert(1)>"]]
      }
    ];
    yield { type: "text.delta", delta: "Демонстрационные данные.\n\n" };
    for (const view of views) {
      const data = JSON.stringify(view);
      yield { type: "text.delta", delta: "```kosmora-view\n" + data.slice(0, 15) };
      yield { type: "text.delta", delta: data.slice(15) + "\n```\n\n" };
    }
    yield {
      type: "response.completed",
      provider: this.id,
      model: this.modelId,
      finishReason: "stop",
      usage: { inputTokens: 100, outputTokens: 220 }
    };
    return;
  }
  if (prompt?.content === "Покажи тестовый Markdown") {
    yield {
      type: "text.delta",
      delta:
        "# Результат\n\n```ts\nexport const value = 42;\n```\n\n| Этап | Статус |\n| --- | --- |\n| Код | Готов |\n\n[Источник](https://example.org/docs)\n\n![Скрытый пиксель](https://example.org/tracking.png)\n\n<script>alert(1)</script>\n"
    };
    yield {
      type: "response.completed",
      provider: this.id,
      model: this.modelId,
      finishReason: "stop",
      usage: { inputTokens: 8, outputTokens: 90 }
    };
    return;
  }
  const orion =
    request.task_type === "research_synthesis" && prompt ? orionAnswer(prompt.content) : undefined;
  if (orion) {
    yield { type: "text.delta", delta: JSON.stringify(orion) };
    yield {
      type: "response.completed",
      provider: this.id,
      model: this.modelId,
      finishReason: "stop",
      usage: { inputTokens: 90, outputTokens: 35 }
    };
    return;
  }
  if (
    request.task_type === "research_synthesis" &&
    (prompt?.content.includes(researchQuestion) || prompt?.content.includes("Alpha: "))
  ) {
    const alpha = prompt.content.includes("Alpha: ");
    const archive = prompt.content.includes(alpha ? alphaPrice : researchEvidence);
    const comparison = alpha && prompt.content.includes("5000 рублей");
    yield {
      type: "text.delta",
      delta: JSON.stringify({
        summary: [
          {
            text: alpha
              ? "Архив указывает 50 рублей с 1 декабря."
              : "Код архива указан в реестре станции.",
            citations: [{ source_id: archive ? "S1" : "S9", excerpt_id: "E1" }]
          }
        ],
        disagreements: comparison
          ? [
              {
                text: "Архив указывает 50 рублей с 1 декабря, сравнение — 5000 рублей с 10 декабря.",
                citations: [
                  { source_id: "S1", excerpt_id: "E1" },
                  { source_id: "S5", excerpt_id: "E1" }
                ]
              }
            ]
          : [],
        gaps: comparison
          ? ["Нельзя установить, относятся ли две даты к одному набору условий."]
          : []
      })
    };
    yield {
      type: "response.completed",
      provider: this.id,
      model: this.modelId,
      finishReason: "stop",
      usage: { inputTokens: 90, outputTokens: 35 }
    };
    return;
  }
  if (prompt?.content === "Назови код из отчёта в материалах проекта.") {
    const reportAttached = request.messages.some(
      (message) =>
        message.content.includes(researchEvidence) && message.content.includes(researchUrl)
    );
    yield {
      type: "text.delta",
      delta: reportAttached ? "Код из отчёта: SELENE-047." : "Отчёт отсутствует в контексте."
    };
    yield {
      type: "response.completed",
      provider: this.id,
      model: this.modelId,
      finishReason: "stop",
      usage: { inputTokens: 80, outputTokens: 12 }
    };
    return;
  }
  if (prompt?.content === "Останови этот тестовый запуск") {
    yield { type: "text.delta", delta: "Тестовый запуск ожидает остановки." };
    await new Promise<void>((_resolve, reject) => {
      const abort = (): void => reject(new Error("Controlled E2E response aborted"));
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    });
    return;
  }
  yield* stream(request, signal);
};

installChatReliabilityFixture();
installPresentationWorkFixture();
installSiteWorkFixture();
installGameWorkFixture();
// The browser acceptance server has a second isolated owner for direct-link checks.
// Production server startup never imports this fixture.
// eslint-disable-next-line @typescript-eslint/unbound-method -- The fixture calls this with its original receiver.
const defaultIdentity = StaticIdentityResolver.prototype.resolve;
const alternateIdentity = {
  ...LOCAL_DEVELOPMENT_IDENTITY,
  owner_id: "e2e-chat-owner-b",
  actor_id: "e2e-chat-owner-b",
  session_id: "e2e-chat-owner-b-session"
};
Object.defineProperty(StaticIdentityResolver.prototype, "resolve", {
  value(this: StaticIdentityResolver, request: FastifyRequest) {
    if (request.headers["x-kosmora-e2e-chat-owner"] === "stars")
      return Promise.resolve({
        ...LOCAL_DEVELOPMENT_IDENTITY,
        owner_id: "e2e-stars-owner",
        actor_id: "e2e-stars-owner",
        session_id: "e2e-stars-owner-session"
      });
    return request.headers["x-kosmora-e2e-chat-owner"] === "b"
      ? Promise.resolve(alternateIdentity)
      : defaultIdentity.call(this);
  }
});
await import("../../src/server.js");
