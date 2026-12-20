import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import type { ResearchRun } from "@cosmora/core";
import { expect, test } from "@playwright/test";

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const firstQuestion = "Закупка Orion: какая цена указана с 1 декабря?";
const revisedQuestion = "Закупка Orion: какая цена действует с 10 декабря и кто её подтверждает?";
const root = "/api/v1/research/";

test("compares dated Orion reports and traces an accepted Work field to its saved quote", async ({
  page,
  request,
  browser
}, info) => {
  test.setTimeout(85_000);
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Закупка Orion", client_project_id: randomUUID() }
  });
  expect(created.status()).toBe(201);
  const projectId = ((await created.json()) as { project: { id: string } }).project.id;
  const project = "/api/v1/projects/" + projectId;
  expect(
    await request.put(project + "/autonomy-profile", {
      data: { base_level: "A2", overrides: [], expected_version: 1 }
    })
  ).toBeOK();

  const read = async (id: string) => {
    const response = await request.get(root + id);
    expect(response).toBeOK();
    return (await response.json()) as ResearchRun;
  };
  const ready = async (id: string) => {
    await expect.poll(async () => (await read(id)).status).toBe("completed");
    return read(id);
  };
  await page.goto("/");
  await page.getByRole("button", { name: "Добавить в чат", exact: true }).click();
  await page.getByRole("button", { name: "Deep Research", exact: true }).click();
  await page.getByRole("button", { name: "Рабочая область", exact: true }).click();
  const researchForm = page.locator("form").filter({ hasText: "Новое исследование" });
  await researchForm.getByRole("combobox", { name: "Проект", exact: true }).selectOption(projectId);
  await researchForm.getByRole("textbox", { name: "Вопрос", exact: true }).fill(firstQuestion);
  await researchForm.getByRole("checkbox", { name: /Синтезировать ответ моделью/ }).check();
  await researchForm.getByText("План поиска", { exact: true }).click();
  await expect(researchForm.getByText("Искать по вопросу", { exact: false })).toContainText(
    firstQuestion
  );
  await expect(researchForm.getByText(/отметить расхождения/)).toBeVisible();
  const queued = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === root.slice(0, -1) &&
      response.request().method() === "POST"
  );
  await researchForm.getByRole("button", { name: "Исследовать", exact: true }).click();
  const opened = await queued;
  expect(opened.status()).toBe(201);
  const before = await ready(((await opened.json()) as { id: string }).id);
  expect(before.sources.map(({ status }) => status)).toEqual([
    "read",
    "duplicate",
    "read",
    "read",
    "read"
  ]);
  expect(before.sources[1]?.content_digest).toBe(before.sources[0]?.content_digest);
  expect(before.answer?.summary[0]?.citations).toHaveLength(2);
  expect(before.answer?.disagreements[0]?.text).toContain("5000 рублей");

  for (const [source_index, role, note] of [
    [0, "primary", "Архив исходных условий"],
    [2, "independent", "Самостоятельный журнал закупок"]
  ]) {
    expect(
      await request.put(root + before.id + "/source-origin", {
        data: { source_index, role, note }
      })
    ).toBeOK();
  }
  const route = (id: string) => "/research-workspace?run_id=" + id;
  await page.goto(route(before.id));
  await expect(
    page
      .locator("li small")
      .filter({ hasText: /^Вывод модели$/ })
      .first()
  ).toBeVisible();
  await expect(
    page
      .locator("li small")
      .filter({ hasText: /^Противоречие$/ })
      .first()
  ).toBeVisible();

  const save = async (name: string, id: string) => {
    let markdown = "";
    for (const [label, format] of [
      ["Markdown ↓", "md"],
      ["HTML ↓", "html"]
    ] as const) {
      const pending = page.waitForEvent("download");
      await page.getByRole("link", { name: label, exact: true }).click();
      const path = info.outputPath(name + "." + format);
      await (await pending).saveAs(path);
      const content = await readFile(path, "utf8");
      const response = await request.get(root + id + "/export/" + format);
      expect(response.headers().etag).toBe('"' + sha256(content) + '"');
      if (format === "md") markdown = content;
      else {
        expect(content).toContain('href="#excerpt-S1-E1"');
        expect(content).toContain('id="excerpt-S1-E1"');
      }
      await info.attach(name + "." + format, {
        path,
        contentType: format === "md" ? "text/markdown" : "text/html"
      });
    }
    return markdown;
  };
  const olderExport = await save("orion-before", before.id);
  const followUp = "Какая цена указана в подписанном соглашении на поставку Orion?";
  await page.getByRole("button", { name: followUp, exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Вопрос", exact: true })).toHaveValue(followUp);
  expect(new URL(page.url()).searchParams.get("run_id")).toBe(before.id);
  await page.getByRole("textbox", { name: "Вопрос", exact: true }).fill(revisedQuestion);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Вопрос", exact: true })).toHaveValue(
    revisedQuestion
  );
  await page.getByRole("checkbox", { name: /Синтезировать ответ моделью/ }).check();
  await page.getByRole("button", { name: "Исследовать", exact: true }).click();
  await expect(page.getByRole("heading", { name: revisedQuestion, exact: true })).toBeVisible();
  const id = new URL(page.url()).searchParams.get("run_id")!;
  expect(id).not.toBe(before.id);
  const after = await ready(id);
  expect(after.parent_run_id).toBe(before.id);
  expect(after.discovery_count).toBe(12);
  expect(after.sources.map(({ status }) => status)).toEqual([
    "read",
    "duplicate",
    "read",
    "unavailable",
    "read"
  ]);
  expect(after.sources[3]?.failure_reason).toBe("HTTP_404");
  expect(after.sources[1]).toMatchObject({
    status: "duplicate",
    content_digest: before.sources[0]?.content_digest,
    duplicate_in_parent: { run_id: before.id, source_id: "S1" }
  });
  expect(after.answer?.disagreements[0]?.text).toContain("Текущая цена не установлена");
  expect(after.sources[0]?.content_digest).not.toBe(before.sources[0]?.content_digest);
  const quote = after.receipts![0]!;
  expect(quote.quote).toContain("65 рублей за штуку с 10 декабря");
  expect(sha256(quote.quote)).toBe(quote.excerpt_sha256);
  expect(quote.content_digest).toBe(after.sources[0]?.content_digest);

  await page.getByText("Сравнить источники", { exact: true }).click();
  const comparison = page
    .locator("details")
    .filter({ has: page.getByText("Сравнить источники", { exact: true }) });
  await comparison.getByLabel("Отчёт для сравнения").selectOption(before.id);
  await expect(
    comparison.getByText("Архив и независимый журнал указывают 50 рублей за штуку с 1 декабря.", {
      exact: true
    })
  ).toBeVisible();
  await expect(comparison).toContainText("страница недоступна для сопоставления");
  await expect(comparison).toContainText(
    "Цена из архива выросла до 65 рублей за штуку с 10 декабря."
  );
  const priceChange = comparison.getByRole("listitem").filter({
    has: page.getByText("Изменился вывод и его опора", { exact: true })
  });
  await expect(priceChange.getByRole("link", { name: "Прежний отчёт · S1:E1" })).toHaveAttribute(
    "href",
    `/research-workspace?run_id=${before.id}#research-${before.id}-S1-E1`
  );
  await expect(priceChange.getByRole("link", { name: "Текущий отчёт · S1:E1" })).toHaveAttribute(
    "href",
    `/research-workspace?run_id=${after.id}#research-${after.id}-S1-E1`
  );
  await expect(comparison.getByText("Вывод потерял опору", { exact: true })).toBeVisible();
  await expect(comparison.getByText("Вывод остался спорным", { exact: true })).toBeVisible();
  await expect(comparison.getByText("Добавлен вывод", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Покрытие исследования")).toContainText(
    "Строк выдачи: 12 · вне списка адресов: 7 · Источников с выдержками: 3 · зеркал: 1 · выдержек: 3 · проверено без выдержек: 1 · не проверено из списка: 0"
  );
  const latestExport = await save("orion-after", id);
  expect(latestExport).toContain(quote.quote);
  expect(latestExport).toContain(quote.excerpt_sha256);

  const reviewer = await browser.newPage();
  try {
    const fragment = `#research-${before.id}-S4-E1`;
    await reviewer.goto(new URL(route(before.id) + fragment, page.url()).href);
    await reviewer.reload();
    const excerpt = reviewer.locator(fragment);
    await expect(excerpt).toBeFocused();
    const exact = before.sources[3]!.passages[0]!;
    expect(exact).toContain("5000 рублей за штуку с 10 декабря");
    expect(sha256(exact)).toBe(
      before.receipts?.find(({ source_id }) => source_id === "S4")?.excerpt_sha256
    );
    await expect(excerpt).toContainText(exact);
    expect(await (await request.get(root + before.id + "/export/md")).text()).toBe(olderExport);
  } finally {
    await reviewer.close();
  }

  const source = { kind: "research", id, version: 1, sha256: sha256(latestExport) };
  const preview = (value = source) =>
    request.post(project + "/materials/artifacts/preview", {
      data: { source: value, selection: { kind: "full" } }
    });
  const selected = await preview();
  expect(selected).toBeOK();
  const evidence = (await selected.json()) as {
    attachment: { name: string; content: string };
    attachment_sha256: string;
  };
  expect(evidence.attachment.content.endsWith(latestExport)).toBe(true);
  expect(sha256(evidence.attachment.content)).toBe(evidence.attachment_sha256);
  await page.getByText("Снимок отчёта для Work", { exact: true }).click();
  await page.getByRole("button", { name: "Подготовить снимок" }).click();
  const workPreview = page.getByRole("region", { name: "Предпросмотр снимка Research" });
  await expect(workPreview.locator("time")).toHaveAttribute("datetime", after.updated_at);
  await expect(workPreview).toContainText(source.sha256);
  await expect(workPreview).toContainText(evidence.attachment_sha256);
  await expect(workPreview.getByRole("link", { name: "S1 · archive" })).toHaveAttribute(
    "href",
    `#research-${id}-S1-E1`
  );
  await workPreview.getByRole("button", { name: "Добавить в материалы проекта" }).click();
  await expect(
    page.getByText("Точная версия отчёта добавлена в материалы проекта для Work.")
  ).toBeVisible();
  const foreign = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    extraHTTPHeaders: { "x-kosmora-e2e-chat-owner": "b" }
  });
  try {
    expect((await foreign.request.get(root + id)).status()).toBe(404);
    expect((await foreign.request.get(root + id + "/export/md")).status()).toBe(404);
    expect(
      (
        await foreign.request.post(project + "/materials/artifacts/preview", {
          data: { source, selection: { kind: "full" } }
        })
      ).status()
    ).toBe(404);
  } finally {
    await foreign.close();
  }

  const itemId = "00123";
  const requirement = { itemId, label: "Крепёж", quantity: 10, unit: "шт" };
  const offer = (supplier: string, unitPrice: number) => ({
    supplier,
    currency: "RUB",
    deliveryDays: 4,
    additionalCosts: [],
    lines: [{ itemId, quantity: 10, unit: "шт", unitPrice }]
  });
  const chat = await request.post("/api/v1/chats", {
    data: {
      initial_message:
        "Сравни закупку Orion по структурированным предложениям и сохрани ссылку на дополнительные свидетельства.",
      client_message_id: randomUUID(),
      attachments: [
        { name: "requirements.json", content: JSON.stringify({ requirements: [requirement] }) },
        {
          name: "offers.json",
          content: JSON.stringify({ offers: [offer("Orion", 65), offer("Nova", 72)] })
        }
      ]
    }
  });
  expect(chat.status(), await chat.text()).toBe(201);
  const chatSource = (await chat.json()) as {
    chat: { id: string };
    user_message: { id: string };
    stream_url: string;
  };
  expect(await request.get(chatSource.stream_url)).toBeOK();
  const handoff = {
    client_request_id: randomUUID(),
    chat_id: chatSource.chat.id,
    message_id: chatSource.user_message.id,
    attachment_indexes: [0, 1],
    materials_version: 1
  };
  const workResult = await request.post(project + "/work/supplier-handoff", { data: handoff });
  expect(workResult.status(), await workResult.text()).toBe(201);
  const work = (await workResult.json()) as {
    id: string;
    materials: { version: number; attachments: unknown[] };
  };
  expect(work.materials).toMatchObject({ version: 1, attachments: [evidence.attachment] });
  const workPath = project + "/work/" + work.id;
  await expect
    .poll(async () => ((await (await request.get(workPath)).json()) as { status: string }).status)
    .toBe("completed");
  const acceptedVersion = ((await (await request.get(workPath)).json()) as { version: number })
    .version;
  const acceptance = await request.post(workPath + "/result/accept", {
    data: { expected_version: acceptedVersion }
  });
  expect(acceptance).toBeOK();
  const csv = await (await request.get(workPath + "/files/supplier-comparison.csv")).text();
  const [header, ...rows] = csv.split(/\r?\n/u);
  const column = header!.split(",").indexOf("Цена за ед.");
  const row = rows.find((line) => line.includes("Orion") && line.includes(itemId))!;
  expect(column).toBeGreaterThan(-1);
  expect(row.split(",")[column]).toBe("65");

  expect(
    await request.put(root + id + "/source-origin", {
      data: { source_index: 0, role: "primary", note: "Архив пересмотренных условий" }
    })
  ).toBeOK();
  expect((await preview()).status()).toBe(409);
  expect(
    await request.put(project + "/materials", {
      data: { version: 1, instructions: "", attachments: [] }
    })
  ).toBeOK();
  expect(
    (
      await request.post(project + "/work/supplier-handoff", {
        data: { ...handoff, client_request_id: randomUUID() }
      })
    ).status()
  ).toBe(409);
  const reopened = (await (await request.get(workPath)).json()) as typeof work & {
    result_accepted_at?: string;
  };
  expect(reopened.result_accepted_at).toBeTruthy();
  expect(reopened.materials).toEqual(work.materials);

  await page.goto(`/?project=${projectId}&view=plan&mode=work&work=${work.id}`);
  // The asynchronously rendered CSV preview above the disclosure can move its click target.
  await expect(
    page.getByRole("tabpanel", { name: "supplier-comparison.csv", exact: true })
  ).toContainText("Orion");
  const snapshots = page
    .locator("details")
    .filter({ has: page.getByText("Снимки Research на момент запуска", { exact: true }) });
  await snapshots.getByText("Снимки Research на момент запуска", { exact: true }).click();
  await expect(snapshots).toHaveJSProperty("open", true);
  const savedInput = page.getByRole("region", { name: evidence.attachment.name });
  await expect(savedInput).toContainText(quote.quote);
  await expect(savedInput).toContainText(source.sha256);

  await page.goto(route(id));
  const receipts = page
    .locator("details")
    .filter({ has: page.getByText("Квитанции источников", { exact: true }) });
  await receipts.getByText("Квитанции источников", { exact: true }).click();
  const independent = receipts
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: "register", exact: true }) });
  await independent.getByRole("button", { name: "Исключить из новых исследований" }).click();
  await expect(independent.getByRole("status")).toHaveText(
    "Источник исключён из новых исследований."
  );
  const finalQuestion = "Закупка Orion: какая архивная цена указана с 10 декабря после исключения?";
  await page.getByRole("button", { name: "Уточнить вопрос", exact: true }).click();
  await page.getByRole("textbox", { name: "Вопрос", exact: true }).fill(finalQuestion);
  await page.getByRole("checkbox", { name: /Синтезировать ответ моделью/ }).check();
  await page.getByRole("button", { name: "Исследовать", exact: true }).click();
  await expect(page.getByRole("heading", { name: finalQuestion, exact: true })).toBeVisible();
  const excludedRun = await ready(new URL(page.url()).searchParams.get("run_id")!);
  expect(excludedRun.sources.some(({ url }) => url.endsWith("/register"))).toBe(false);
  expect(excludedRun.receipts?.some(({ quote }) => quote.includes("72 рубля"))).toBe(false);
  expect(excludedRun.answer?.gaps).toContain(
    "Без дополнительных свидетельств нельзя определить, какая цена действует."
  );
  await page.getByText("Сравнить источники", { exact: true }).click();
  await comparison.getByLabel("Отчёт для сравнения").selectOption(id);
  const excludedQuote = comparison.getByText(
    "выдержка исключена из нового отчёта настройкой проекта",
    { exact: false }
  );
  await expect(excludedQuote).toBeVisible();
  expect((await read(id)).receipts).toEqual(after.receipts);

  const proof = {
    activity: {
      before: before.activity,
      after: after.activity,
      after_exclusion: excludedRun.activity
    },
    excluded_source_ids: excludedRun.excluded_source_ids,
    previous_dispute: before.receipts?.find(({ source_id }) => source_id === "S4"),
    reports: [
      { id: before.id, sha256: sha256(olderExport) },
      { id, sha256: source.sha256 }
    ],
    evidence: {
      ...quote,
      href: route(id) + `#research-${id}-${quote.source_id}-${quote.excerpt_id}`
    },
    work: {
      id: work.id,
      materials_version: work.materials.version,
      attachment_sha256: evidence.attachment_sha256,
      result_sha256: sha256(csv),
      row,
      field: "Цена за ед.",
      price: 65,
      accepted_at: reopened.result_accepted_at
    }
  };
  for (const [name, content, contentType] of [
    ["supplier-comparison.csv", csv, "text/csv"],
    ["orion-work-snapshot.txt", evidence.attachment.content, "text/plain"],
    ["orion-provenance.json", JSON.stringify(proof, null, 2) + "\n", "application/json"]
  ] as const) {
    const path = info.outputPath(name);
    await writeFile(path, content);
    await info.attach(name, { path, contentType });
  }
});

test("refines a saved report with measured reuse and fixed source excerpts", async ({
  page,
  request
}) => {
  const response = await request.post("/api/v1/projects/empty", {
    data: { title: "Закупка Orion", client_project_id: randomUUID() }
  });
  const { project } = (await response.json()) as { project: { id: string } };
  expect(
    await request.put(`/api/v1/projects/${project.id}/autonomy-profile`, {
      data: { base_level: "A2", overrides: [], expected_version: 1 }
    })
  ).toBeOK();
  const launched = await request.post(root.slice(0, -1), {
    data: {
      project_id: project.id,
      question: firstQuestion,
      synthesize: false,
      client_request_id: randomUUID()
    }
  });
  expect(launched.status()).toBe(201);
  const { id } = (await launched.json()) as ResearchRun;
  const read = async (id: string) => (await (await request.get(root + id)).json()) as ResearchRun;
  await expect.poll(async () => (await read(id)).status).toBe("completed");
  const original = await read(id);
  await page.goto(`/research-workspace?run_id=${id}`);
  await page.getByRole("button", { name: "Уточнить вопрос", exact: true }).click();
  const reuse = page.getByRole("checkbox", {
    name: "Использовать подходящие сохранённые выдержки"
  });
  await reuse.check();
  const refinement = "Закупка Orion: какая архивная цена указана с 1 декабря?";
  await page.getByRole("textbox", { name: "Вопрос", exact: true }).fill(refinement);
  await page.reload();
  await expect(reuse).toBeChecked();
  await page.getByRole("button", { name: "Исследовать", exact: true }).click();
  await expect(page.getByRole("heading", { name: refinement, exact: true })).toBeVisible();
  const childId = new URL(page.url()).searchParams.get("run_id")!;
  await expect.poll(async () => (await read(childId)).status).toBe("completed");
  const child = await read(childId);
  expect(child.parent_run_id).toBe(id);
  expect(child.activity).toEqual({ searches: 1, read_attempts: 1, reused: 4, model_dispatches: 0 });
  expect(child.sources[0]).toMatchObject({
    reused_from_run_id: id,
    checked_at: original.sources[0]!.checked_at,
    content_digest: original.sources[0]!.content_digest,
    passages: original.sources[0]!.passages
  });
  await expect(page.getByLabel("Действия исследования")).toContainText("повторно использовано: 4");
  await page.reload();
  await expect(page.getByText("Из сохранённого снимка", { exact: false }).first()).toBeVisible();
  expect((await read(childId)).activity).toEqual(child.activity);
  expect(await read(id)).toEqual(original);
});

test("an unavailable search preserves its failed report and prepares a fresh draft", async ({
  page,
  request
}) => {
  const title = "Проект недоступного поиска";
  const created = await request.post("/api/v1/projects/empty", {
    data: { title, client_project_id: randomUUID() }
  });
  const projectId = ((await created.json()) as { project: { id: string } }).project.id;
  expect(
    await request.put(`/api/v1/projects/${projectId}/autonomy-profile`, {
      data: { base_level: "A2", overrides: [], expected_version: 1 }
    })
  ).toBeOK();

  const question = "B5 сбой поиска";
  await page.goto("/research-workspace");
  await page.getByRole("combobox", { name: "Проект", exact: true }).selectOption(projectId);
  await page.getByRole("textbox", { name: "Вопрос", exact: true }).fill(question);
  await page.getByRole("button", { name: "Исследовать", exact: true }).click();
  const paused = page.getByText("Поисковая служба недоступна. Можно повторить попытку");
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(paused).toBeVisible();
    await page.getByRole("button", { name: "Продолжить", exact: true }).click();
  }
  const exhausted = page.getByText(
    "Поисковая служба недоступна. Попытки этого исследования исчерпаны"
  );
  await expect(exhausted).toBeVisible();
  const id = new URL(page.url()).searchParams.get("run_id");
  const saved = await request.get(root + id);
  expect(await saved.json()).toMatchObject({
    status: "failed",
    error_code: "SEARCH_UNAVAILABLE",
    attempts: 3,
    sources: [],
    candidates: []
  });
  await page.reload();
  await expect(exhausted).toBeVisible();
  await page.getByRole("button", { name: "Подготовить новый поиск", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Вопрос", exact: true })).toHaveValue(question);
  expect(new URL(page.url()).searchParams.get("run_id")).toBe(id);
});
