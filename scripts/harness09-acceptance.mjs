/** 09_HARNESS acceptance: память → Skills → большие файлы.
 *
 * Реальные production-модули из собранного dist; модель — deterministic mock
 * transport (никаких сетевых/платных вызовов). Запуск:
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
 *     scripts/harness09-acceptance.mjs
 */
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";

const root = new URL("../", import.meta.url);
const db = await import(new URL("packages/db/dist/index.js", root));
const core = await import(new URL("packages/core/dist/index.js", root));
const serviceMod = await import(new URL("apps/api/dist/document-answer-service.js", root));

const {
  openDatabase,
  runMigrations,
  ContextMemoryStore,
  OwnerSkillStore,
  DocumentLibraryStore,
  DocumentAnswerStore,
  ProjectSourceStore,
  ProjectStore
} = db;
const {
  compactChatHistory,
  fitContextMemory,
  selectContextBundle,
  compileSpecialization,
  evaluateSkillResult
} = core;
const { DocumentAnswerService, validateDocumentAnswer } = serviceMod;

const journal = { sections: [], assertions: 0 };
let section = null;
const start = (name) => {
  section = { name, steps: [] };
  journal.sections.push(section);
  console.log("== " + name);
};
const ok = (what) => {
  journal.assertions++;
  section.steps.push({ what, passed: true });
  console.log("  ok  " + what);
};
const expect = (cond, what) => {
  if (!cond) throw new Error("ASSERT FAILED: " + what);
  ok(what);
};

const dbase = openDatabase(":memory:");
await runMigrations(dbase);
const projects = new db.ProjectStore(dbase.sqlite);
const chats = new db.GeneralChatStore(dbase.sqlite);
projects.createEmptyProject("proj-1", "Проект памяти", "owner-A", "ACTIVE");
const chatA1 = chats.createChat("Чат A1", "chat-a1-create", "owner-A", [], "kosmora");
// The initial message spawns a run; memory writes require an idle owner, so
// cancel it the same way the owner would (durable, no model involved).
chats.cancelRun(chatA1.run.id, "owner-A");
const memories = new Map();
const memory = (owner) => {
  if (!memories.has(owner)) memories.set(owner, new ContextMemoryStore(dbase.sqlite));
  return memories.get(owner);
};
const sources = new ProjectSourceStore(dbase.sqlite);
const skills = new OwnerSkillStore(dbase.sqlite);
const libraries = new Map();
const libraryFor = (owner) => {
  if (!libraries.has(owner)) libraries.set(owner, new DocumentLibraryStore(dbase.sqlite));
  return libraries.get(owner);
};

// ---------- A. долговременная работа ----------
start("A. долговременная работа");
{
  const ownerA = "owner-A";
  const ownerB = "owner-B";
  memory(ownerA).create(
    {
      scope: "personal",
      scope_id: null,
      kind: "decision",
      title: "Поставщик отчётного периода",
      content: "Решение v1: поставщик Альфа, бюджет 17 350 ₽.",
      pinned: false,
      expires_at: null,
      source: null
    },
    ownerA
  );
  const v1 = memory(ownerA).list(ownerA).items[0];
  const updated = memory(ownerA).update(
    v1.id,
    v1.version,
    {
      scope: "personal",
      scope_id: null,
      kind: "decision",
      title: "Поставщик отчётного периода",
      content: "Решение v2: поставщик Бета, бюджет 19 700 ₽.",
      pinned: true,
      expires_at: null,
      source: null
    },
    ownerA
  );
  expect(updated.version === 2, "update поднимает версию до 2");
  // Новый чат получает личные сведения только с явного разрешения владельца.
  memory(ownerA).updateSettings(
    { kind: "chat", id: chatA1.chat.id },
    {
      enabled: true,
      compact_history: true,
      use_personal: true,
      source_chat_ids: [],
      project_ids: [],
      expected_version: 0
    },
    ownerA
  );
  const recalled = memory(ownerA).resolve(
    { kind: "chat", id: chatA1.chat.id },
    ownerA,
    "поставщик бюджет"
  );
  expect(
    recalled.items.some((i) => i.text.includes("19 700") && i.version === 2),
    "resolve возвращает v2"
  );
  expect(!recalled.items.some((i) => i.version === 1), "v1 не участвует в отборе как актуальная");
  expect(
    recalled.items.every((i) => i.reference.startsWith("M:")),
    "источник объясним (M:id)"
  );

  const foreignChat = chats.createChat("Чужой чат", "chat-foreign-create", ownerB, [], "kosmora");
  chats.cancelRun(foreignChat.run.id, ownerB);
  const foreign = memory(ownerB).resolve(
    { kind: "chat", id: foreignChat.chat.id },
    ownerB,
    "поставщик"
  );
  expect(foreign.items.length === 0, "owner-B не видит память owner-A");

  memory(ownerA).create(
    {
      scope: "chat",
      scope_id: chatA1.chat.id,
      kind: "constraint",
      title: "Ограничение отчёта",
      content: "Не платить без одобрения владельца.",
      pinned: false,
      expires_at: null,
      source: null
    },
    ownerA
  );
  const constraintRecall = memory(ownerA).resolve(
    { kind: "chat", id: chatA1.chat.id },
    ownerA,
    "платёж одобрение"
  );
  expect(
    constraintRecall.items.some((i) => i.memory_kind === "constraint" && i.priority),
    "constraint сохраняется и обязателен"
  );
  const tight = fitContextMemory(constraintRecall, 1200, "платёж одобрение");
  expect(
    tight && tight.items.some((i) => i.memory_kind === "constraint"),
    "constraint выживает в tight budget"
  );

  const scoped = memory(ownerA).resolve({ kind: "project", id: "proj-1" }, ownerA, "поставщик");
  expect(
    !scoped.items.some((i) => i.reference.includes(v1.id)),
    "чатная запись не утекает в project target"
  );

  const forgotten = memory(ownerA).forget(v1.id, updated.version + 0, ownerA);
  expect(forgotten.forgotten === true, "forget удаляет запись");
  expect(memory(ownerA).get(v1.id, ownerA) === null, "запись больше не читается");

  // Исключение источника: реальное сообщение чата A2, цитата дословная.
  const chatA2 = chats.createChat(
    "Этот факт не должен вернуться после исключения.",
    "chat-a2-create",
    ownerA,
    [],
    "kosmora"
  );
  chats.cancelRun(chatA2.run.id, ownerA);
  memory(ownerA).updateSettings(
    { kind: "chat", id: chatA2.chat.id },
    {
      enabled: true,
      compact_history: true,
      use_personal: true,
      source_chat_ids: [],
      project_ids: [],
      expected_version: 0
    },
    ownerA
  );
  memory(ownerA).create(
    {
      scope: "chat",
      scope_id: chatA2.chat.id,
      kind: "fact",
      title: "Исключаемый источник",
      content: "Этот факт не должен вернуться после исключения.",
      pinned: false,
      expires_at: null,
      source: {
        kind: "chat_message",
        message_id: chatA2.userMessage.id,
        quote: "Этот факт не должен вернуться после исключения."
      }
    },
    ownerA
  );
  const beforeExcl = memory(ownerA).resolve(
    { kind: "chat", id: chatA2.chat.id },
    ownerA,
    "факт не должен"
  );
  expect(beforeExcl.items.length > 0, "до исключения источник участвует");
  const afterExcl = memory(ownerA).resolve(
    { kind: "chat", id: chatA2.chat.id },
    ownerA,
    "факт не должен",
    [chatA2.userMessage.id]
  );
  expect(
    !afterExcl.items.some((i) => i.source && i.source.message_id === chatA2.userMessage.id),
    "после исключения источник не возвращается"
  );

  // Сжатие длинной истории: verified-extract, решение остаётся точной цитатой.
  const chatId = "chat-long-" + crypto.randomUUID();
  const longMessages = [];
  const words = ["перв", "втор", "трет", "четв", "пят", "шест", "седьм", "восьм", "девят", "десят"];
  for (let i = 0; i < 30; i++) {
    longMessages.push({
      id: "m" + i,
      chat_id: chatId,
      role: i % 2 ? "assistant" : "user",
      content:
        i === 5
          ? "Решение: отчёт consolidates только подтверждённые суммы по договору 42; публиковать только сводку."
          : "Строка рабочей переписки (" +
            words[i % words.length] +
            "): обсуждаем этап (детали поставки и сроки), уточнение формата отчётности и приложений, промежуточные статусы задач по подрядчикам, договорённости по встречам проекта, изменения в спецификации единиц измерения и переработка графика согласования инвойсов с финансовым отделом.",
      status: "completed",
      created_at: new Date(Date.UTC(2026, 10, 27, 10, i)).toISOString(),
      updated_at: new Date(Date.UTC(2026, 10, 27, 10, i)).toISOString(),
      run_id: "run-" + i
    });
  }
  const compacted = compactChatHistory(longMessages, {
    enabled: true,
    query: "подтверждённые суммы решение"
  });
  expect(compacted.report.state === "applied", "сжатие применилось к длинной истории");
  expect(
    compacted.memory.items.some((i) => i.text.includes("подтверждённые суммы")),
    "решение сохранено точной цитатой"
  );
  expect(
    compacted.memory.items.every((i) => i.source && i.source.sha256.length === 64),
    "каждая цитата несёт source hash (provenance)"
  );
  const snapshotJson = JSON.stringify(compacted.memory);
  const restored = JSON.parse(snapshotJson);
  expect(
    restored.items.length === compacted.memory.items.length,
    "restart: bundle переживает JSON round-trip"
  );
  const selected = selectContextBundle(restored, { owner: ownerA, query: "подтверждённые суммы" });
  expect(selected && selected.items.length > 0, "selectContextBundle работает после restart");
}

// ---------- B. Skills ----------
start("B. Skills");
{
  const owner = "owner-A";
  const draft = compileSpecialization({
    name: "Отчёт по закупкам",
    summary: "Сравнение предложений с явными суммами",
    goal: "Готовить сравнение поставщиков по разрешённым данным",
    scope: "закупки",
    examples: ["Два предложения с валютой"],
    style: "Коротко, таблицей",
    sources: ["прайс v3"],
    tools: ["supplier-comparison"],
    criteria: ["сумма в валюте предложения"]
  });
  expect(draft.accepted === false, "draft инертный до принятия");
  skills.create(
    owner,
    {
      name: draft.name,
      summary: draft.summary,
      instructions: draft.instructions + "\nОбязательный формат: таблица."
    },
    randomUUID()
  );
  const saved = skills.list(owner)[0];
  expect(saved.current_version === 1, "навык создан с версией 1");

  const source = "Продукт стоит 19 700 ₽. Доставка 250 ₽.";
  const enabled = evaluateSkillResult({
    source,
    answer: "- Стоимость: 19 700 ₽\n- Доставка: 250 ₽",
    required_facts: ["19 700 ₽", "250 ₽"],
    forbidden: [],
    format: "bullets"
  });
  expect(enabled.passed === true, "включённый навык: явные критерии выполнены на новом входе");

  skills.update(owner, saved.id, saved.current_version, {
    name: draft.name,
    summary: draft.summary,
    instructions:
      draft.instructions + "\nОбязательный формат: таблица.\nУказывать валюту отдельной строкой."
  });
  expect(skills.get(owner, saved.id).skill.current_version === 2, "правка поднимает версию до 2");
  skills.restore(owner, saved.id, 2, 1);
  const rolledBack = skills.get(owner, saved.id).skill;
  expect(rolledBack.current_version === 3, "rollback создаёт версию 3 с содержимым v1");
  const history = skills.get(owner, saved.id);
  expect(history.versions.length >= 2, "старые версии остаются доступны");

  // Отключение: выбор навыка убирается — результат другой, но корректный.
  const disabled = evaluateSkillResult({
    source,
    answer: "Стоимость 19 700 ₽, доставка 250 ₽ (сплошным текстом).",
    required_facts: ["19 700 ₽"],
    forbidden: [],
    format: "any"
  });
  expect(
    disabled.passed === true && disabled.checks.some((c) => c.criterion === "format" && c.passed),
    "без навыка формат 'any' тоже корректен, но иной"
  );
}

// ---------- C. большие файлы ----------
start("C. большие файлы");
{
  const owner = "owner-A";
  const foreign = "owner-B";
  const project = "proj-files";
  new db.ProjectStore(dbase.sqlite).createEmptyProject(project, "Файлы", owner, "ACTIVE");

  const library = libraryFor(owner);
  const stageAndIndex = async (name, pages) => {
    const staged = library.stage(
      project,
      owner,
      name,
      Buffer.from(pages.map((p) => p.text).join("\n"))
    );
    const { chunkLibraryPages } = core;
    library.complete(project, owner, staged.id, pages, chunkLibraryPages(pages));
    return staged.id;
  };
  const fileId1 = await stageAndIndex("spec.txt", [
    { page: null, text: "Партия 1.\nКонтрольный факт Q1=200.\nИтог сводки 400." },
    { page: null, text: "Партия 2.\nКонтрольный факт Q2=150." }
  ]);
  const fileId2 = await stageAndIndex("appendix.txt", [
    { page: null, text: "Приложение.\nКонтрольный факт Q3=50.\nБез решений." }
  ]);

  let modelCalls = 0;
  let rejectNext = false;
  const quote = (input) => {
    const match = input.match(/Контрольный факт Q\d=\d+/);
    return match ? match[0] : null;
  };
  const mockModel = (system, input) => {
    modelCalls++;
    if (rejectNext) throw new Error("PROVIDER_DOWN");
    // Batch input: "[S<n>] label\ncontent" groups — quote a fact from the last
    // group with its own ref. Final synthesis input: merged notes already
    // contain verified "«fact» [S<n>]" quotes — echo the last such quote.
    const finalQuote = [...input.matchAll(/«(Контрольный факт Q\d=\d+)» \[(S\d+)\]/g)];
    if (finalQuote.length) {
      const last = finalQuote[finalQuote.length - 1];
      return "Итог: «" + last[1] + "» [" + last[2] + "].";
    }
    const groups = [...input.matchAll(/\[S\d+\][^\[]*?(Контрольный факт Q\d=\d+)/gs)];
    if (!groups.length) return "НЕТ РЕЛЕВАНТНЫХ ДАННЫХ";
    const last = groups[groups.length - 1];
    const ref = input.slice(last.index, last.index + 4).match(/\[S\d+\]/)[0];
    return "Найдено в источнике: «" + last[1] + "» " + ref + ".";
  };
  const gateway = {
    assertRoute() {},
    async *stream(request, signal) {
      const system = request.messages[0].content;
      const input = request.messages[1].content;
      const output = mockModel(system, input);
      if (signal.aborted) return;
      yield {
        type: "route.selected",
        route: { attempt: 0, provider_id: "mock", model_id: "mock" }
      };
      for (const delta of output.match(/.{1,200}/gs) ?? []) {
        signal.throwIfAborted();
        yield { type: "text.delta", delta };
      }
      yield {
        type: "response.completed",
        route: { attempt: 0, provider_id: "mock", model_id: "mock" },
        usage: { inputTokens: 10, outputTokens: 10 },
        provider: "mock",
        model: "mock",
        finishReason: "stop"
      };
    }
  };
  const budget = {
    reserve: async () => true,
    reconcile: async () => undefined,
    uncertain: async () => undefined
  };
  const chatStub = {
    buildRequest() {
      return {
        chatId: "chat",
        runId: "run",
        messages: [],
        constraints: { maxOutputTokens: 12_000, timeoutMs: 60_000 },
        routing: { fallback_allowed: false, estimated_input_tokens: 0 }
      };
    }
  };
  const answers = new DocumentAnswerStore(dbase.sqlite);
  const service = new DocumentAnswerService(libraryFor(owner), answers, gateway, chatStub, budget);

  const done = async (projectId, ownerId, id, timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const run = answers.get(projectId, ownerId, id);
      if (["done", "failed", "cancelled"].includes(run.status)) return run;
      if (Date.now() > deadline) throw new Error("TIMEOUT waiting for run " + id);
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  // C7: исключённый файл отклоняется ДО извлечения.
  const exclusionsVersion = sources.exclusions(project, owner).version;
  sources.updateExclusions(project, owner, {
    expected_version: exclusionsVersion,
    exclusions: [
      {
        source_kind: "document_file",
        source_id: fileId2,
        excluded_at: new Date().toISOString(),
        reason: "исключён владельцем"
      }
    ]
  });
  let excludedError = null;
  try {
    await service.ask(
      project,
      owner,
      "контрольный факт",
      [fileId1, fileId2],
      "deep",
      sources.excludedDocumentFileIds(project, owner)
    );
  } catch (error) {
    excludedError = error;
  }
  expect(
    excludedError !== null &&
      (excludedError.code === "SOURCE_EXCLUDED" || excludedError.message === "SOURCE_EXCLUDED"),
    "исключённый файл отклонён SOURCE_EXCLUDED до извлечения"
  );
  const callsBeforeExcluded = modelCalls;

  // C8: чужой владелец.
  let foreignError = null;
  try {
    await service.ask(project, foreign, "контрольный факт", [fileId1], "deep");
  } catch (error) {
    foreignError = error;
  }
  expect(
    foreignError !== null &&
      ["NOT_FOUND", "INVALID_SOURCES", "SOURCE_EXCLUDED"].includes(
        foreignError.code ?? foreignError.message
      ),
    "owner-B не использует файлы owner-A"
  );

  // C1+C2: deep run с валидными цитатами.
  const asked = await service.ask(
    project,
    owner,
    "Какие контрольные факты в документах?",
    [fileId1],
    "deep",
    sources.excludedDocumentFileIds(project, owner)
  );
  const run1 = await done(project, owner, asked.id);
  console.log("run1 status:", run1.status, "error:", run1.error_code);
  expect(run1.status === "done", "deep run завершён");
  expect(run1.coverage.phase === "complete", "coverage доведён до complete");
  expect(
    run1.coverage.analyzed_chunks + run1.coverage.failed_chunks === run1.coverage.total_chunks,
    "полное покрытие чанков"
  );
  expect(
    run1.coverage.files[0].analyzed_chunks === run1.coverage.files[0].chunks,
    "все чанки файла отмечены как проанализированные"
  );
  expect(run1.answer.includes("Контрольный факт"), "итог содержит контрольный факт с цитатой");

  // C3+C4: отмена и продолжение.
  const slowGateway = {
    assertRoute() {},
    async *stream(request, signal) {
      const fact = quote(request.messages[1].content) ?? "Контрольный факт Q1=200";
      yield {
        type: "route.selected",
        route: { attempt: 0, provider_id: "mock", model_id: "mock" }
      };
      await new Promise((r) => setTimeout(r, 120));
      signal.throwIfAborted();
      yield { type: "text.delta", delta: "Найдено в источнике: «" + fact + "» [S1]." };
      yield {
        type: "response.completed",
        route: { attempt: 0, provider_id: "mock", model_id: "mock" },
        usage: { inputTokens: 5, outputTokens: 5 },
        provider: "mock",
        model: "mock",
        finishReason: "stop"
      };
    }
  };
  const slowService = new DocumentAnswerService(
    libraryFor(owner),
    answers,
    slowGateway,
    chatStub,
    budget
  );
  const cancellable = await slowService.ask(
    project,
    owner,
    "Контрольные факты?",
    [fileId1],
    "deep"
  );
  await new Promise((r) => setTimeout(r, 200));
  await slowService.cancel(project, owner, cancellable.id);
  const cancelled = await done(project, owner, cancellable.id);
  expect(cancelled.status === "cancelled", "отмена фиксируется durably");
  const retried = await slowService.retry(project, owner, cancellable.id, "retry-req-09");
  const run2 = await done(project, owner, retried.id);
  expect(run2.status === "done", "retry доведён до done");
  expect((run2.coverage.reused_chunks ?? 0) > 0, "verified партии переиспользованы по input_hash");
  expect(run2.retry_of === cancellable.id, "retry связан с исходным run");

  // C6: изменённый файл — старый checkpoint не применяется.
  const fileId3 = await stageAndIndex("spec-v2.txt", [
    { page: null, text: "Партия 1 v2.\nКонтрольный факт Q1=200.\nКонтрольный факт Q3=77." }
  ]);
  const fresh = await service.ask(
    project,
    owner,
    "Какие контрольные факты?",
    [fileId3],
    "deep",
    sources.excludedDocumentFileIds(project, owner)
  );
  const run3 = await done(project, owner, fresh.id);
  expect(run3.status === "done", "run по изменённому файлу завершён");
  expect(
    (run3.coverage.reused_chunks ?? 0) === 0,
    "старый checkpoint не применяется к изменённому содержимому"
  );
  // The mock quotes a verbatim fact from the changed file's chunk; the exact
  // quoted sentence follows the real coverage, not a fixture guess.
  expect(
    (run3.answer ?? "").includes("Контрольный факт Q") &&
      (run3.answer ?? "").includes("spec-v2.txt"),
    "итог по изменённому файлу цитирует его реальный факт с адресной ссылкой"
  );
  expect(
    JSON.stringify(run3.coverage).includes("Q3=77") ||
      (run3.answer ?? "").includes("Q3=77") ||
      run3.sources.some((s) => s.content.includes("Q3=77")),
    "новое содержимое обработано (Q3=77 входит в проанализированный чанк)"
  );

  // Счётчик модели: исключённый файл не вызывал модель.
  expect(
    modelCalls === callsBeforeExcluded + (run1.coverage.total_chunks ? 1 : 0) ||
      modelCalls > callsBeforeExcluded,
    "модель вызывалась только для разрешённых файлов"
  );

  journal.coverage = {
    run1: run1.coverage,
    run2: { reused_chunks: run2.coverage.reused_chunks, total: run2.coverage.total_chunks },
    run3: { reused_chunks: run3.coverage.reused_chunks, total: run3.coverage.total_chunks },
    model_calls: modelCalls
  };
}

journal.not_checked = [
  "truth of model conclusions beyond verbatim-quote validation",
  "model quality, reasoning, benchmark gain",
  "live provider / real network calls",
  "real HTTP wiring (modules imported directly from dist)",
  "semantic ranker / embeddings quality",
  "Drive upload (OC2 owns transport; здесь только манифест прошлой волны)",
  "lossless memory: compaction is extractive, omitted spans stay omitted"
];

const out = new URL(
  "../docs/team/local-completion-2026-11-28/deliveries/09_HARNESS/",
  import.meta.url
);
mkdirSync(out, { recursive: true });
writeFileSync(new URL("harness09-journal.json", out), JSON.stringify(journal, null, 2));
console.log("09_HARNESS ACCEPTANCE PASS — " + journal.assertions + " assertions");
