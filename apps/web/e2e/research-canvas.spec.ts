import { readFile as readDownload } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { createHash, randomUUID } from "node:crypto";
import { expect, test, type Page, type APIRequestContext, type Route } from "@playwright/test";

const timestamp = "2026-10-22T00:00:00.000Z";
const report =
  "# Исследование\n\nТочный вывод [S1:E1](https://example.org/archive)\n\n> Исходная цитата\n\n<script>window.researchUnsafe=true</script>\n";
const run = (project: string, question = "Первый отчёт") => ({
  id: randomUUID(),
  project_id: project,
  question,
  status: "completed",
  stage: "Готово",
  next_index: 1,
  candidates: [{ url: "https://example.org/archive" }],
  sources: [
    {
      title: "Архив",
      url: "https://example.org/archive",
      snippet: "Описание",
      status: "read",
      passages: ["Исходная цитата"],
      checked_at: timestamp
    }
  ],
  attempts: 1,
  error_code: null,
  created_at: timestamp,
  updated_at: timestamp
});
async function project(request: APIRequestContext) {
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Исследования в Canvas", client_project_id: randomUUID() }
  });
  expect(created.status()).toBe(201);
  return (await created.json()).project.id as string;
}
async function routes(
  page: Page,
  items: ReturnType<typeof run>[],
  exported: (route: Route) => Promise<void>
) {
  await page.route("**/api/v1/research**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes("/export/")) return exported(route);
    if (path.endsWith("/status"))
      return route.fulfill({
        json: {
          available: false,
          model_usage: "unavailable",
          limits: { maxSources: 4, maxRunMilliseconds: 45000 }
        }
      });
    return route.fulfill({ json: { items } });
  });
  await page.goto("/research-workspace");
  await expect(
    page.getByRole("button", { name: "Открыть отчёт в Canvas", exact: true })
  ).toBeVisible();
}

test("restores a selected report from its URL without launching research", async ({
  page,
  request
}) => {
  const projectId = await project(request);
  const first = run(projectId, "Свежий отчёт");
  const older = run(projectId, "Отчёт для восстановления");
  let starts = 0;
  let openedOlder = 0;
  await routes(page, [first, older], (route) => route.fulfill({ body: report }));
  await page.route("**/api/v1/research", (route) => {
    if (route.request().method() !== "GET") starts++;
    return route.fulfill({ json: { items: [first] } });
  });
  await page.route("**/api/v1/research/" + older.id, (route) => {
    expect(route.request().method()).toBe("GET");
    openedOlder++;
    return route.fulfill({ json: older });
  });
  await page.getByRole("button", { name: /Отчёт для восстановления/ }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]run_id=${older.id}`));
  await page.reload();
  await expect(page.getByRole("heading", { name: older.question, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: first.question, exact: true })).toHaveCount(0);
  expect(openedOlder).toBe(1);
  await page.getByRole("button", { name: "Обновить", exact: true }).click();
  await expect.poll(() => openedOlder).toBe(2);
  await expect(page.getByRole("heading", { name: older.question, exact: true })).toBeVisible();

  const missing = randomUUID();
  await page.route("**/api/v1/research/" + missing, (route) =>
    route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } })
  );
  await page.goto(`/research-workspace?run_id=${missing}&query=ignored&source=chat`);
  await expect(
    page.getByRole("alert").filter({ hasText: "Выбранный отчёт недоступен." })
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: first.question, exact: true })).toHaveCount(0);
  await page.goto(`/research-workspace?run_id=${older.id}#research-${older.id}-S1-E1`);
  await expect(page.locator(`#research-${older.id}-S1-E1`)).toBeFocused();
  expect(starts).toBe(0);
});

test("rechecks a selected research source without replacing saved excerpts", async ({
  page,
  request
}) => {
  const projectId = await project(request);
  const saved = run(projectId);
  saved.sources.push({
    ...saved.sources[0]!,
    url: "https://example.org/second",
    title: "Второй источник"
  });
  await routes(page, [saved], (route) => route.fulfill({ body: report }));
  await page.route("**/api/v1/research/" + saved.id + "/recheck-source", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ source_index: 1 });
    await route.fulfill({
      json: {
        status: "changed",
        checked_at: timestamp,
        previous_digest: "a".repeat(64),
        content_digest: "b".repeat(64),
        missing_excerpts: ["E1"],
        new_passages: ["Новая выдержка из перепроверки"]
      }
    });
  });
  await page.getByText("Перепроверить источник", { exact: true }).click();
  await page.getByRole("combobox", { name: "Источник для перепроверки" }).selectOption("1");
  await page.getByRole("button", { name: "Проверить сейчас" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Прочитанный текст изменился" })
  ).toBeVisible();
  await expect(page.getByText("Исходная цитата", { exact: false }).first()).toBeVisible();
  const result = page.getByRole("status").filter({ hasText: "Прочитанный текст изменился" });
  await expect(result).toContainText("S2:E1");
  await expect(result).toContainText("a".repeat(64));
  await expect(result).toContainText("b".repeat(64));
  await expect(result).toContainText("Новая выдержка из перепроверки");
});

test("compares stored evidence within a project and clears the comparison on navigation", async ({
  page,
  request
}) => {
  const projectId = await project(request);
  const before = run(projectId, "Предыдущий отчёт");
  const after = run(projectId, "Текущий отчёт");
  const source = before.sources[0]!;
  const earlier = {
    ...before,
    answer: {
      summary: [{ text: "Старая цена", citations: [{ source_id: "S1", excerpt_id: "E1" }] }],
      disagreements: [
        { text: "Спор по второй странице", citations: [{ source_id: "S3", excerpt_id: "E1" }] }
      ],
      gaps: []
    },
    sources: [
      { ...source, content_digest: "a".repeat(64) },
      { ...source, title: "Старый адрес", url: "https://example.org/old" },
      { ...source, title: "Проверка доступа", url: "https://example.org/access" }
    ]
  };
  const current = {
    ...after,
    answer: {
      summary: [{ text: "Новая цена", citations: [{ source_id: "S1", excerpt_id: "E1" }] }],
      disagreements: [],
      gaps: []
    },
    sources: [
      { ...source, content_digest: "b".repeat(64), passages: ["Новая цитата"] },
      { ...source, title: "Новый адрес", url: "https://example.org/new" },
      {
        ...source,
        title: "Проверка доступа",
        url: "https://example.org/access",
        status: "unavailable",
        passages: []
      }
    ]
  };
  const foreign = run(randomUUID(), "Отчёт другого проекта");
  await routes(page, [current, earlier, foreign], (route) => route.fulfill({ body: report }));
  await page.getByText("Сравнить источники", { exact: true }).click();
  const select = page.getByRole("combobox", { name: "Отчёт для сравнения" });
  await expect(select.getByRole("option")).toHaveCount(2);
  await select.selectOption(earlier.id);
  await expect(page.getByText("Изменился прочитанный текст · Изменились выдержки")).toBeVisible();
  await expect(page.getByText("Отсутствует в текущем отчёте", { exact: true })).toBeVisible();
  await expect(page.getByText("Добавлен", { exact: true })).toBeVisible();
  await expect(page.getByText("Прочитан → Недоступен", { exact: true })).toBeVisible();
  const comparison = select.locator("xpath=../..");
  await expect(comparison.getByText("Старая цена", { exact: true })).toBeVisible();
  await expect(comparison.getByText("Спор по второй странице", { exact: true })).toBeVisible();
  await expect(comparison.getByText("Новая цена", { exact: false })).toBeVisible();
  await expect(comparison.getByText("страница недоступна", { exact: false }).last()).toBeVisible();
  await expect(comparison.getByText("a".repeat(64), { exact: true })).toBeVisible();
  await expect(comparison.getByText("b".repeat(64), { exact: true })).toBeVisible();
  await page
    .getByRole("listitem")
    .filter({ hasText: "Изменился прочитанный текст" })
    .getByText("Сохранённые выдержки")
    .click();
  await expect(page.getByText("Новая цитата", { exact: true }).last()).toBeVisible();

  await page.getByRole("button", { name: /Предыдущий отчёт/ }).click();
  await expect(page.getByText("Изменился прочитанный текст · Изменились выдержки")).toHaveCount(0);
});

test("research launch retries an unchanged form with the original request ID", async ({
  page,
  request
}) => {
  const projectId = await project(request);
  const question = "Как менялась промышленность?";
  const saved = run(projectId, question);
  const posts: unknown[] = [];
  await page.route("**/api/v1/research**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/status"))
      return route.fulfill({
        json: {
          available: true,
          model_usage: "unavailable",
          limits: { maxSources: 4, maxRunMilliseconds: 45000 }
        }
      });
    if (route.request().method() === "POST") {
      posts.push(route.request().postDataJSON());
      if (posts.length === 1) return route.abort("connectionreset");
      return route.fulfill({ status: 200, json: saved });
    }
    return route.fulfill({ json: { items: posts.length ? [saved] : [] } });
  });
  await page.goto("/research-workspace");
  await page.getByRole("combobox", { name: "Проект", exact: true }).selectOption(projectId);
  const field = page.getByRole("textbox", { name: "Вопрос", exact: true });
  const start = page.getByRole("button", { name: "Исследовать", exact: true });
  await field.fill(question);
  await start.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Связь прервалась");
  await expect(field).toHaveValue(question);
  await start.click();
  await expect(field).toHaveValue("");
  expect(posts).toHaveLength(2);
  expect(posts[0]).toMatchObject({
    project_id: projectId,
    question,
    client_request_id: expect.any(String)
  });
  expect(posts[1]).toEqual(posts[0]);
});

test("research copy keeps citations, saves real Canvas revisions and reopens edits without a model call", async ({
  page,
  request
}) => {
  const id = await project(request),
    research = run(id);
  let exports = 0,
    writes = 0,
    modelCalls = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === `/api/v1/projects/${id}/canvas`)
      writes++;
    if (r.method() === "POST" && /research|\/messages|\/runs/.test(new URL(r.url()).pathname))
      modelCalls++;
  });
  await routes(page, [research], async (route) => {
    exports++;
    expect(route.request().headers()["x-research-updated-at"]).toBe(timestamp);
    await route.fulfill({ contentType: "text/markdown; charset=utf-8", body: report });
  });
  expect(exports).toBe(0);
  const open = page.getByRole("button", { name: "Открыть отчёт в Canvas", exact: true });
  await open.click();
  const modal = page.getByRole("dialog", { name: "Документ в Canvas", exact: true });
  const content = modal.getByLabel("Содержимое", { exact: true });
  await expect(content).toHaveValue(report);
  expect(writes).toBe(0);
  expect(await page.evaluate(() => Reflect.get(window, "researchUnsafe"))).toBeUndefined();
  const edited = report + "\nРедакция владельца.";
  await content.fill(edited);
  await expect(modal.getByRole("button", { name: "Создать презентацию" })).toBeDisabled();
  await modal.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(modal.getByRole("status")).toContainText("Артефакт создан");
  const list = await (await request.get(`/api/v1/projects/${id}/canvas`)).json();
  expect(list.items).toHaveLength(1);
  const artifactId = list.items[0].id as string;
  await content.fill(edited + "\nВторая версия.");
  await modal.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(modal.getByRole("status")).toContainText("Сохранена новая версия");
  const first = await (
    await request.get(`/api/v1/projects/${id}/canvas/${artifactId}/revisions/1`)
  ).json();
  expect(first.content).toBe(edited);
  await modal.getByRole("button", { name: "Закрыть документ Canvas", exact: true }).click();
  await page.reload();
  await open.click();
  await expect(content).toHaveValue(edited + "\nВторая версия.");
  const downloading = page.waitForEvent("download");
  await modal.getByRole("button", { name: "Скачать", exact: true }).click();
  const download = await downloading;
  const { readFile } = await import("node:fs/promises");
  expect((await readFile((await download.path())!)).toString()).toBe(edited + "\nВторая версия.");
  expect(writes).toBe(1);
  expect(modelCalls).toBe(0);
  await page.screenshot({ path: "../../qa/research-canvas.png", fullPage: true });
});

test("a stale report cannot silently become a Canvas draft", async ({ page, request }) => {
  const id = await project(request);
  await routes(page, [run(id)], async (route) => {
    await route.fulfill({ status: 412, json: { error: { code: "RESEARCH_CHANGED" } } });
  });
  await page.getByRole("button", { name: "Открыть отчёт в Canvas", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Исследование изменилось" })
  ).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Документ в Canvas", exact: true })).toBeHidden();
  expect((await (await request.get(`/api/v1/projects/${id}/canvas`)).json()).items).toEqual([]);
});

test("switching reports cancels loading and a late response cannot open in another project", async ({
  page,
  request
}) => {
  const firstProject = await project(request),
    secondProject = await project(request);
  const first = run(firstProject),
    second = run(secondProject, "Другой отчёт");
  let held: Route | undefined;
  const failures: string[] = [];
  page.on("requestfailed", (r) => {
    if (r.url().includes("/export/md")) failures.push(r.url());
  });
  await routes(page, [first, second], async (route) => {
    held = route;
  });
  await page.getByRole("button", { name: "Открыть отчёт в Canvas", exact: true }).click();
  await expect.poll(() => Boolean(held)).toBe(true);
  await page.getByRole("button", { name: /Другой отчёт/ }).click();
  await expect.poll(() => failures.length).toBe(1);
  await expect(page.getByRole("heading", { name: "Другой отчёт", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Документ в Canvas", exact: true })).toBeHidden();
  expect(
    (await (await request.get(`/api/v1/projects/${firstProject}/canvas`)).json()).items
  ).toEqual([]);
  expect(
    (await (await request.get(`/api/v1/projects/${secondProject}/canvas`)).json()).items
  ).toEqual([]);
});

test("shows Research evidence and excludes a source using the existing project API", async ({
  page,
  request
}) => {
  const projectId = await project(request);
  const saved = {
    ...run(projectId),
    receipts: [
      {
        title: "Архив предложений",
        source_id: "S1",
        excerpt_id: "E1",
        content_digest: "c".repeat(64),
        url: "https://example.org/archive",
        quote: "Итого 19 700, кроме доставки.",
        claim: "Доставка оплачивается отдельно.",
        checked_at: timestamp,
        excerpt_sha256: "a".repeat(64),
        project_source_id: "b".repeat(64)
      }
    ]
  };
  const unavailableUrl = "https://example.org/missing-archive";
  const missingSource = {
    ...saved.sources[0]!,
    title: "Удалённый архив",
    url: unavailableUrl,
    status: "unavailable",
    passages: [],
    failure_reason: "HTTP_404"
  };
  saved.sources.push(missingSource);
  await routes(page, [saved], (route) => route.fulfill({ body: report }));
  const unavailable = page.getByRole("listitem").filter({ hasText: unavailableUrl });
  await expect(unavailable).toContainText("Недоступен");
  await expect(unavailable).toContainText("HTTP 404");
  await expect(unavailable.locator("time")).toHaveAttribute("datetime", timestamp);
  await expect(unavailable.getByRole("link")).toHaveAttribute("href", unavailableUrl);
  const receipts = page.getByText("Квитанции источников", { exact: true });
  await receipts.click();
  const archive = page.getByRole("link", { name: "Архив предложений" });
  await expect(archive).toHaveAttribute("href", "https://example.org/archive");
  await expect(page.getByText("Итого 19 700, кроме доставки.", { exact: true })).toBeVisible();
  await expect(page.getByText("a".repeat(64), { exact: true })).toBeVisible();
  await expect(page.getByText("c".repeat(64), { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Исключить из новых исследований" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Источник исключён" })).toBeVisible();
  const readback = await request.get(`/api/v1/projects/${projectId}/sources/exclusions`);
  expect(readback.ok()).toBe(true);
  expect((await readback.json()).items).toMatchObject([
    { source_kind: "research_page", source_id: "b".repeat(64) }
  ]);
  await expect(archive).toBeVisible();
});

test("keeps a saved source origin when an older history response arrives afterwards", async ({
  page,
  request
}) => {
  const projectId = await project(request);
  const saved = run(projectId, "Отчёт с отметкой источника");
  const historyMarker = run(projectId, "Второй отчёт в ответе истории");
  const note = "Открытый реестр станции";
  const updated = {
    ...saved,
    updated_at: "2026-10-22T00:00:01.000Z",
    sources: saved.sources.map((source) => ({ ...source, origin: { role: "primary", note } }))
  };
  await routes(page, [saved], (route) => route.fulfill({ body: report }));
  const releaseHistory = Promise.withResolvers<void>();
  const historyRequested = Promise.withResolvers<void>();
  await page.route("**/api/v1/research", async (route) => {
    historyRequested.resolve();
    await releaseHistory.promise;
    await route.fulfill({ json: { items: [saved, historyMarker] } });
  });
  await page.route(`**/api/v1/research/${saved.id}/source-origin`, async (route) => {
    expect(route.request().method()).toBe("PUT");
    expect(route.request().postDataJSON()).toEqual({ source_index: 0, role: "primary", note });
    await route.fulfill({ json: updated });
  });

  await page.getByRole("button", { name: "Обновить", exact: true }).click();
  await historyRequested.promise;
  const label = page.getByText("S1 · Первичный источник (отметка владельца)");
  try {
    await page.getByText("S1 · Происхождение не проверено").click();
    await page.getByLabel("Происхождение S1").selectOption("primary");
    await page.getByLabel("Основание S1").fill(note);
    await page.getByRole("button", { name: "Сохранить отметку S1" }).click();
    await expect(label).toBeVisible();
  } finally {
    releaseHistory.resolve();
  }
  await expect(
    page.getByRole("button", { name: new RegExp(historyMarker.question) })
  ).toBeVisible();
  await expect(label).toBeVisible();
});

test("follows up on a persisted report and restores its origin after reload", async ({
  page,
  request
}) => {
  const projectId = await project(request);
  const profile = await request.put(`/api/v1/projects/${projectId}/autonomy-profile`, {
    data: { base_level: "A1", overrides: [], expected_version: 1 }
  });
  expect(profile.ok()).toBe(true);
  const question = "Какой код указан в архиве лунной станции?";
  const revised = "Какой код архива лунной станции указан в реестре?";
  await page.goto("/research-workspace");
  await page.getByRole("combobox", { name: "Проект", exact: true }).selectOption(projectId);
  const field = page.getByRole("textbox", { name: "Вопрос", exact: true });
  const start = page.getByRole("button", { name: "Исследовать", exact: true });
  await field.fill(question);
  await start.click();
  const refine = page.getByRole("button", { name: "Уточнить вопрос", exact: true });
  await expect(refine).toBeVisible();
  await expect(page.getByText(/SELENE-047/).first()).toBeVisible();
  await page.getByText("S1 · Происхождение не проверено").click();
  await page.getByLabel("Происхождение S1").selectOption("primary");
  await page.getByLabel("Основание S1").fill("Запись владельца открытого реестра станции");
  await page.getByRole("button", { name: "Сохранить отметку S1" }).click();
  await expect(page.getByText("S1 · Первичный источник (отметка владельца)")).toBeVisible();
  const original = new URL(page.url()).searchParams.get("run_id");
  await refine.click();
  await expect(field).toHaveValue(question);
  await expect(start).toBeDisabled();
  await field.fill(revised);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Уточнение вопроса" })).toBeVisible();
  await expect(field).toHaveValue(revised);
  const started = page.waitForRequest(
    (request) =>
      request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/research"
  );
  await start.click();
  expect((await started).postDataJSON()).toMatchObject({
    project_id: projectId,
    parent_run_id: original,
    question: revised
  });
  await expect(page.getByRole("heading", { name: revised, exact: true })).toBeVisible();
  await expect(refine).toBeVisible();
  expect(new URL(page.url()).searchParams.get("run_id")).not.toBe(original);
  await page.reload();
  await expect(page.getByRole("heading", { name: revised, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Открыть исходное исследование" }).click();
  await expect(page.getByRole("heading", { name: question, exact: true })).toBeVisible();
  await expect(page.getByText("S1 · Первичный источник (отметка владельца)")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("run_id")).toBe(original);
});

test("reopens and exports bounded Research with dated claims, mirrors and a refusal", async ({
  page,
  request
}, testInfo) => {
  test.setTimeout(75_000);
  const projectId = await project(request);
  const base = `/api/v1/projects/${projectId}`;
  expect(
    (
      await request.put(base + "/autonomy-profile", {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);
  const question = "Alpha: какие цены и даты действия указаны для тарифа?";
  await page.goto("/research-workspace");
  await page.getByRole("combobox", { name: "Проект", exact: true }).selectOption(projectId);
  await page.getByRole("textbox", { name: "Вопрос", exact: true }).fill(question);
  await page.getByRole("checkbox", { name: /Синтезировать ответ моделью/ }).check();
  await page.getByRole("button", { name: "Исследовать", exact: true }).click();
  await expect(page.getByRole("heading", { name: question, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Уточнить вопрос", exact: true })).toBeVisible();
  const id = new URL(page.url()).searchParams.get("run_id")!;
  const path = "/api/v1/research/" + id;
  const saved = await request.get(path);
  expect(saved.status(), await saved.text()).toBe(200);
  const before = (await saved.json()) as {
    candidates: { url: string }[];
    sources: { url: string; status: string; failure_reason?: string; project_source_id?: string }[];
    next_index: number;
  };
  expect(before.candidates).toHaveLength(5);
  expect(before.next_index).toBe(5);
  expect(before.sources.map(({ status }) => status)).toEqual([
    "read",
    "duplicate",
    "duplicate",
    "unavailable",
    "read"
  ]);
  expect(before.sources[3]).toMatchObject({ failure_reason: "HTTP_404" });
  await expect(
    page.getByText("5 из 5 адресов проверено · 2 страниц прочитано", { exact: false })
  ).toBeVisible();
  await expect(page.getByText(/совпадает со снимком S1/)).toHaveCount(2);
  await expect(page.getByText("HTTP 404", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Нельзя установить, относятся ли две даты к одному набору условий.")
  ).toBeVisible();
  await page.getByRole("link", { name: "[S5:E1]", exact: true }).click();
  await expect(page.locator("#research-" + id + "-S5-E1")).toContainText(
    "Тариф Alpha: 5000 рублей, сравнение указывает 10 декабря."
  );
  const permalink = page.url();
  await page.reload();
  await expect(page).toHaveURL(permalink);
  await expect(page.getByRole("heading", { name: question, exact: true })).toBeVisible();

  for (const [label, format, contentType] of [
    ["Markdown ↓", "md", "text/markdown"],
    ["HTML ↓", "html", "text/html"]
  ] as const) {
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: label, exact: true }).click();
    const file = await download;
    const exported = await request.get(path + "/export/" + format);
    const bytes = await exported.body();
    expect(bytes.toString()).toContain("50 рублей, в архиве указано действие с 1 декабря");
    expect(bytes.toString()).toContain("5000 рублей, сравнение указывает 10 декабря");
    expect(bytes.toString()).toContain("HTTP_404");
    expect(bytes.toString()).toContain("Прочитано 2 из 5 кандидатов");
    expect(bytes.toString()).toContain(
      "Нельзя установить, относятся ли две даты к одному набору условий."
    );
    await testInfo.attach("Alpha." + format, { path: (await file.path())!, contentType });
  }

  const exclusions = await request.get(base + "/sources/exclusions");
  const sourceId = before.sources[4]?.project_source_id;
  expect(sourceId).toBeTruthy();
  expect(
    (
      await request.put(base + "/sources/exclusions", {
        data: {
          expected_version: (await exclusions.json()).version,
          exclusions: [
            {
              source_kind: "research_page",
              source_id: sourceId,
              excluded_at: timestamp,
              reason: "Фикстура с неподтверждёнными условиями"
            }
          ]
        }
      })
    ).status()
  ).toBe(200);
  const refined = "Alpha: что можно подтвердить по архивной цене и дате?";
  await page.getByRole("button", { name: "Уточнить вопрос", exact: true }).click();
  await page.getByRole("textbox", { name: "Вопрос", exact: true }).fill(refined);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Вопрос", exact: true })).toHaveValue(refined);
  await page.getByRole("checkbox", { name: /Синтезировать ответ моделью/ }).check();
  await page.getByRole("button", { name: "Исследовать", exact: true }).click();
  await expect(page.getByRole("heading", { name: refined, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Уточнить вопрос", exact: true })).toBeVisible();
  await expect(
    page.getByText("4 из 4 адресов проверено · 1 страниц прочитано", { exact: false })
  ).toBeVisible();
  expect(((await (await request.get(path)).json()) as typeof before).sources).toEqual(
    before.sources
  );
  const revisedId = new URL(page.url()).searchParams.get("run_id")!;
  const revisedPath = "/api/v1/research/" + revisedId;
  const revisedRun = await request.get(revisedPath);
  expect(await revisedRun.json()).toMatchObject({ parent_run_id: id, status: "completed" });
  expect(await revisedRun.text()).not.toContain("5000 рублей");

  const markdown = await request.get(revisedPath + "/export/md");
  expect(markdown.status()).toBe(200);
  const bytes = await markdown.body();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const source = { kind: "research", id: revisedId, version: 1, sha256 };
  const preview = await request.post(base + "/materials/artifacts/preview", {
    data: { source, selection: { kind: "full" } }
  });
  expect(preview.status(), await preview.text()).toBe(200);
  const snapshot = (await preview.json()) as {
    source: typeof source;
    attachment: { name: string; content: string };
    attachment_sha256: string;
  };
  expect(snapshot.source).toMatchObject(source);
  expect(snapshot.attachment.content.endsWith(bytes.toString())).toBe(true);
  const currentMaterials = (await (await request.get(base + "/materials")).json()) as {
    version: number;
  };
  const materials = await request.put(base + "/materials", {
    data: {
      version: currentMaterials.version,
      instructions: "",
      attachments: [snapshot.attachment]
    }
  });
  expect(materials.status(), await materials.text()).toBe(200);
  const work = await request.post(base + "/work", {
    data: {
      client_request_id: randomUUID(),
      goal: "Create result.md with a short complete report",
      worker_role: "analyst",
      max_model_requests: 3,
      max_input_tokens: 32000,
      max_output_tokens: 6000
    }
  });
  expect(work.status(), await work.text()).toBe(201);
  const workId = ((await work.json()) as { id: string }).id;
  const workPath = base + "/work/" + workId;
  const getWork = async () =>
    (await (await request.get(workPath)).json()) as {
      status: string;
      version: number;
    };
  await expect.poll(async () => (await getWork()).status, { timeout: 20_000 }).toBe("completed");
  const expectedVersion = (await getWork()).version;
  const accept = await request.post(workPath + "/result/accept", {
    data: { expected_version: expectedVersion }
  });
  expect(accept.status(), await accept.text()).toBe(200);
  expect(await accept.json()).toMatchObject({
    result_accepted_at: expect.any(String),
    materials: { attachments: [snapshot.attachment] }
  });
  await page.goto(`/?project=${projectId}&view=plan`);
  const inputs = page.getByRole("region", { name: "Источники запуска" });
  await expect(inputs).toContainText(snapshot.attachment_sha256);
});

test("keeps the selected report when a previous synthesis arrives late", async ({
  page,
  request
}) => {
  const projectId = await project(request);
  const old = run(projectId, "Отчёт с незавершённым синтезом");
  const selected = run(projectId, "Другой открытый отчёт");
  const completed = {
    ...old,
    updated_at: "2026-10-22T00:00:01.000Z",
    answer: {
      summary: [{ text: "Запоздалый вывод", citations: [{ source_id: "S1", excerpt_id: "E1" }] }],
      disagreements: [],
      gaps: []
    }
  };
  // React can cancel an initial request during remount. Delay only a poll
  // that started after the first report was actually rendered.
  let rendered = false;
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/api/v1/research", async (route) => {
    if (!rendered) {
      await route.fulfill({ json: { items: [{ ...old, status: "synthesizing" }, selected] } });
      return;
    }
    waiting.resolve();
    await release.promise;
    await route.fulfill({ json: { items: [completed, selected] } });
  });
  await page.goto("/research-workspace?run_id=" + old.id);
  let delivered: Promise<unknown>;
  try {
    await expect(page.getByRole("heading", { name: old.question, exact: true })).toBeVisible();
    rendered = true;
    await waiting.promise;
    delivered = page
      .waitForResponse((r) => r.url().endsWith("/api/v1/research"))
      .then((r) => r.finished());
    await page.getByRole("button", { name: new RegExp(selected.question) }).click();
    await expect(page.getByRole("heading", { name: selected.question, exact: true })).toBeVisible();
  } finally {
    release.resolve();
  }
  await delivered;
  await expect(page.getByRole("heading", { name: selected.question, exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp("[?&]run_id=" + selected.id));
  await expect(page.getByText("Запоздалый вывод", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Обновить", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(old.question) }).click();
  await expect(page.getByText("Запоздалый вывод", { exact: false })).toBeVisible();
});

test("K-chain: saved Research copy survives DOCX export and direct transfer to PPTX", async ({
  page,
  request
}) => {
  const id = await project(request);
  const marker = randomUUID().slice(0, 8);
  const source = "Точный вывод " + marker + " [S1:E1](https://example.org/archive)";
  const edited = source + "\nПравка & проверка";
  const calls: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() === "POST" && /research|\/messages|\/runs/.test(path)) calls.push(path);
  });
  await routes(page, [run(id)], async (route) =>
    route.fulfill({ contentType: "text/markdown; charset=utf-8", body: source })
  );
  const open = page.getByRole("button", { name: "Открыть отчёт в Canvas", exact: true });
  await open.click();
  const modal = page.getByRole("dialog", { name: "Документ в Canvas", exact: true });
  const content = modal.getByLabel("Содержимое", { exact: true });
  await expect(content).toHaveValue(source);
  await content.fill(edited);
  await modal.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(modal.getByRole("status")).toContainText("Артефакт создан");
  await modal.getByRole("button", { name: "Закрыть документ Canvas", exact: true }).click();
  await page.reload();
  await open.click();
  await expect(content).toHaveValue(edited);
  const doc = page.waitForEvent("download");
  await modal.getByRole("button", { name: "Скачать DOCX", exact: true }).click();
  const download = await doc;
  await download.saveAs(test.info().outputPath("canvas.docx"));
  const bytes = await readDownload(await download.path());
  const documentXml = strFromU8(unzipSync(bytes)["word/document.xml"]!);
  expect(documentXml).toContain(source);
  expect(documentXml).toContain("Правка &amp; проверка");
  const transfer = page.waitForResponse((r) => r.url().endsWith("/presentations/from-canvas"));
  await modal.getByRole("button", { name: "Создать презентацию", exact: true }).click();
  const response = await transfer;
  expect(response.status(), await response.text()).toBe(200);
  const deckId = (await response.json()).id;
  const link = modal.getByRole("link", { name: "Открыть презентацию" });
  await expect(link).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("canvas-transfer.png") });
  await link.click();
  await expect(page).toHaveURL(new RegExp("deck=" + deckId));
  const editor = page.getByRole("region", { name: "Редактор презентации", exact: true });
  const body = editor.getByLabel("Основной текст", { exact: true });
  await expect(body).toHaveValue(edited);
  await expect(editor).toContainText(createHash("sha256").update(edited).digest("hex"));
  await body.fill(edited + "\nПравка слайда");
  const save = page.getByRole("button", { name: "Сохранить", exact: true });
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/presentations/" + deckId) && r.request().method() === "PUT"
  );
  await save.click();
  expect((await saved).ok()).toBe(true);
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(body).toHaveValue(edited + "\nПравка слайда");
  const slides = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать PPTX", exact: true }).click();
  const presentation = await slides;
  await presentation.saveAs(test.info().outputPath("slides.pptx"));
  const pptx = await readDownload(await presentation.path());
  const xml = strFromU8(unzipSync(pptx)["ppt/slides/slide1.xml"]!);
  expect(xml).toContain(source);
  expect(xml).toContain("Правка &amp; проверка");
  expect(xml).toContain("Правка слайда");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await body.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath("deck-" + width + ".png") });
  }
  expect(calls).toEqual([]);
});
