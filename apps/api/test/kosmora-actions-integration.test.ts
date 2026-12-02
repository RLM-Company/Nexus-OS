import { loadServerConfig } from "@cosmora/config";
import type { ModelRequest } from "@cosmora/contracts";
import { GeneralChatStore, openDatabase, runMigrations } from "@cosmora/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { WebSearch } from "../src/web-search.js";
import { buildModelRuntime } from "../src/model-runtime.js";

/** Proves the explicit actions are wired into the real chat request builder. */
describe("Kosmora actions in the real chat dispatch", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof buildApp>;
  let requests: ModelRequest[];
  let searches: Array<string | null>;
  let chatId: string;
  let enteredSearch: (() => void) | undefined;
  let searchSignal: AbortSignal | undefined;
  const fetchFixture: typeof fetch = async (input, init) => {
    await Promise.resolve();
    const query = new URL(input instanceof Request ? input.url : input).searchParams.get("q");
    searches.push(query);
    if (query === "Отменить быстрый поиск") {
      const signal = init?.signal;
      if (!signal) throw Error("The quick search adapter has no abort signal");
      searchSignal = signal;
      return new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new Error("Fixture quick search cancelled"));
        signal.addEventListener("abort", abort, { once: true });
        enteredSearch?.();
        if (signal.aborted) abort();
      });
    }
    if (query === "Пустая выдача") return Response.json({ results: [] });
    if (query === "Сбой поиска")
      return Response.json({ results: [], unresponsive_engines: [["duckduckgo", "blocked"]] });
    return new Response(
      JSON.stringify({
        results: [
          {
            title: "Фикстурный источник",
            url: "https://example.org/source",
            content: "Сумма 19 700 ₽"
          }
        ]
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    const store = new GeneralChatStore(db.sqlite);
    const config = loadServerConfig({ NODE_ENV: "test", MOCK_PROVIDER_MODE: "success" });
    const runtime = await buildModelRuntime(config);
    requests = [];
    searches = [];
    const original = runtime.gateway.stream.bind(runtime.gateway);
    vi.spyOn(runtime.gateway, "stream").mockImplementation((r, s) => {
      requests.push(r);
      return original(r, s);
    });
    app = buildApp({
      config,
      database: db,
      generalChatStore: store,
      modelGateway: runtime.gateway,
      chat: runtime.chat,
      webSearch: new WebSearch("http://127.0.0.1:8080", fetchFixture)
    });
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/chats",
      payload: {
        initial_message: "Первый запрос",
        client_message_id: crypto.randomUUID()
      }
    });
    chatId = created.json<{ chat: { id: string } }>().chat.id;
    const stream = await app.inject({
      method: "GET",
      url: created.json<{ stream_url: string }>().stream_url
    });
    expect(stream.body).toContain("event: run.completed");
    requests = [];
  });
  afterEach(async () => {
    await app.close();
    db.close();
  });

  const send = async (payload: Record<string, unknown>) => {
    const accepted = await app.inject({
      method: "POST",
      url: `/api/v1/chats/${chatId}/messages`,
      payload: { content: "Сколько стоит?", client_message_id: crypto.randomUUID(), ...payload }
    });
    expect(accepted.statusCode).toBe(202);
    const stream = await app.inject({
      method: "GET",
      url: accepted.json<{ stream_url: string }>().stream_url
    });
    expect(stream.body).toContain("event: run.completed");
    return JSON.stringify(requests.at(-1)?.messages ?? []);
  };

  it("does not search without the explicit action", async () => {
    const body = await send({});
    expect(body).not.toContain("kosmora_web_search");
    expect(body).not.toContain("example.org");
    expect(searches).toEqual([]);
  });

  it("dispatches writing guidance and preserves the selected text and requested format", async () => {
    const selection = "Артикул 00123: 19 700 ₽ до 12.12.2026, без доставки.";
    await send({
      content: "Сократи для письма.",
      text_action: { kind: "rewrite", tone: "деловой", length: "shorter", selection }
    });
    expect(requests).toHaveLength(1);
    const messages = requests[0]?.messages;
    expect(messages?.[0]?.role).toBe("system");
    expect(messages?.[0]?.content).toContain(
      "Стиль, пунктуация и оценки детекторов не устанавливают автора."
    );
    expect(messages?.[0]?.content).toContain("соблюдай заданный жанр и формат");
    expect(messages?.at(-1)?.role).toBe("user");
    expect(messages?.at(-1)?.content).toContain(selection);
    expect(messages?.at(-1)?.content).toContain("tone: деловой");
    expect(messages?.at(-1)?.content).toContain("length: shorter");
    expect(messages?.at(-1)?.content).toContain("Сохрани смысл, условия, отрицания");
  });

  it.each(["work", "coscode"] as const)("applies writing guidance to %s dialogue", async (mode) => {
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/chats",
      payload: {
        initial_message: "Кратко объясни результат.",
        client_message_id: crypto.randomUUID(),
        mode
      }
    });
    expect(created.statusCode).toBe(201);
    const stream = await app.inject({
      method: "GET",
      url: created.json<{ stream_url: string }>().stream_url
    });
    expect(stream.body).toContain("event: run.completed");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.messages[0]?.content).toContain("Качество текста:");
  });

  it("injects search results and a text action into the same model request", async () => {
    const body = await send({
      web_search: true,
      text_action: { kind: "explain", selection: "19 700 ₽" }
    });
    expect(searches).toEqual(["Сколько стоит?"]);
    expect(requests).toHaveLength(1);
    expect(body).toContain("kosmora_web_search");
    expect(body).toContain("https://example.org/source");
    expect(body).toContain("19 700 ₽");
    expect(body).toContain("kosmora_text_action");
    expect(body).toContain("kind: explain");
    expect(body).toContain("Сколько стоит?");
  });

  it("keeps the canonical stored message unmodified", async () => {
    await send({ web_search: true, text_action: { kind: "hint" } });
    const detail = await app.inject({ method: "GET", url: `/api/v1/chats/${chatId}` });
    const messages = detail.json<{
      messages: { role: string; content: string; web_search?: boolean; text_action?: unknown }[];
    }>().messages;
    const latestUser = messages.findLast((m) => m.role === "user")!;
    expect(latestUser).toMatchObject({
      content: "Сколько стоит?",
      web_search: true,
      text_action: { kind: "hint" }
    });
    expect(messages.findLast((m) => m.role === "assistant")?.content).toContain(
      "[Фикстурный источник](<https://example.org/source>)"
    );
    expect(db.sqlite.prepare("SELECT COUNT(*) AS total FROM research_v1_runs").get()).toMatchObject(
      { total: 0 }
    );
    expect(latestUser.content).not.toContain("kosmora_");
    expect(
      db.sqlite
        .prepare(
          "SELECT web_search, text_action_json FROM general_chat_messages WHERE role='user' ORDER BY rowid DESC LIMIT 1"
        )
        .get()
    ).toMatchObject({ web_search: 1 });
  });

  it.each([
    ["Пустая выдача", "SEARCH_EMPTY"],
    ["Сбой поиска", "SEARCH_UNAVAILABLE"]
  ])("returns %s without model or Research work", async (content, code) => {
    const accepted = await app.inject({
      method: "POST",
      url: `/api/v1/chats/${chatId}/messages`,
      payload: { content, client_message_id: crypto.randomUUID(), web_search: true }
    });
    expect(accepted.statusCode).toBe(202);
    const stream = await app.inject({ url: accepted.json<{ stream_url: string }>().stream_url });
    expect(stream.body).toContain("event: run.failed");
    expect(stream.body).toContain(code);
    expect(searches).toEqual([content]);
    expect(requests).toEqual([]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS total FROM research_v1_runs").get()).toEqual({
      total: 0
    });
  });

  it("cancels the in-flight short search without dispatching a model or creating Research", async () => {
    const started = Promise.withResolvers<void>();
    enteredSearch = started.resolve;
    const accepted = await app.inject({
      method: "POST",
      url: `/api/v1/chats/${chatId}/messages`,
      payload: {
        content: "Отменить быстрый поиск",
        client_message_id: crypto.randomUUID(),
        web_search: true
      }
    });
    expect(accepted.statusCode).toBe(202);
    const { run_id, stream_url } = accepted.json<{ run_id: string; stream_url: string }>();
    const events = Promise.resolve(app.inject({ url: stream_url }));
    await started.promise;
    const cancelled = await app.inject({
      method: "POST",
      url: `/api/v1/chat-runs/${run_id}/cancel`
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({ status: "cancelled" });
    expect((await events).body).not.toContain("event: run.completed");
    expect(searchSignal?.aborted).toBe(true);
    expect(searches).toEqual(["Отменить быстрый поиск"]);
    expect(requests).toEqual([]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS total FROM research_v1_runs").get()).toEqual({
      total: 0
    });
  });

  it("fails the run with an explicit error when search is unconfigured", async () => {
    await app.close();
    const config = loadServerConfig({ NODE_ENV: "test", MOCK_PROVIDER_MODE: "success" });
    const runtime = await buildModelRuntime(config);
    app = buildApp({
      config,
      database: db,
      generalChatStore: new GeneralChatStore(db.sqlite),
      modelGateway: runtime.gateway,
      chat: runtime.chat
      // no webSearch: search is unconfigured
    });
    const accepted = await app.inject({
      method: "POST",
      url: `/api/v1/chats/${chatId}/messages`,
      payload: { content: "Найди", client_message_id: crypto.randomUUID(), web_search: true }
    });
    expect(accepted.statusCode).toBe(202);
    const stream = await app.inject({
      method: "GET",
      url: accepted.json<{ stream_url: string }>().stream_url
    });
    expect(stream.body).toContain("SEARCH_UNAVAILABLE");
    expect(stream.body).toContain("event: run.failed");
  });
});
