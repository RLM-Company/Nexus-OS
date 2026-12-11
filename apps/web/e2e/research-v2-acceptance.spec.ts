import { randomUUID } from "node:crypto";
import type { ResearchRun } from "@cosmora/core";
import { expect, test } from "@playwright/test";

const root = "/api/v1/research";
const question = "Закупка Orion: какая цена указана с 1 декабря?";
const revised = "Закупка Orion: какая цена действует с 10 декабря и кто её подтверждает?";
const scope = { max_queries: 1, max_sources: 4 };

test("Deep Research v2 preserves plan, structured evidence and explicit continuation", async ({
  page,
  request
}) => {
  test.setTimeout(120_000);
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Deep Research v2 acceptance", client_project_id: randomUUID() }
  });
  expect(created.status()).toBe(201);
  const projectId = ((await created.json()) as { project: { id: string } }).project.id;
  expect(
    await request.put("/api/v1/projects/" + projectId + "/autonomy-profile", {
      data: { base_level: "A2", overrides: [], expected_version: 1 }
    })
  ).toBeOK();

  const read = async (id: string) => {
    const response = await request.get(root + "/" + id);
    expect(response).toBeOK();
    return (await response.json()) as ResearchRun;
  };
  const ready = async (id: string) => {
    await expect.poll(async () => (await read(id)).status, { timeout: 45_000 }).toBe("completed");
    return read(id);
  };
  const start = await request.post(root, {
    data: {
      project_id: projectId,
      question,
      search_mode: "deep_research",
      scope,
      planned_queries: [question],
      synthesize: false,
      client_request_id: randomUUID()
    }
  });
  expect(start.status(), await start.text()).toBe(201);
  const before = await ready(((await start.json()) as ResearchRun).id);
  expect(before.search_queries).toEqual([question]);
  expect(before.sources.some((source) => source.status === "read")).toBe(true);
  expect(before.answer ?? null).toBeNull();

  const originalMarkdown = await (await request.get(root + "/" + before.id + "/export/md")).text();
  const originalHtml = await (await request.get(root + "/" + before.id + "/export/html")).text();
  expect(originalMarkdown).toContain("[Методология](#report-method)");
  expect(originalHtml).toContain('id="report-evidence"');
  await page.goto("/research-workspace?run_id=" + before.id);
  const report = page.getByRole("region", { name: "Структурированный отчёт" });
  await expect(report).toBeVisible();
  const markdown = page.getByRole("link", { name: "Markdown ↓", exact: true });
  await expect(markdown).toHaveAttribute(
    "href",
    root + "/" + before.id + "/export/md?version=" + encodeURIComponent(before.updated_at)
  );
  const saved = await request.get((await markdown.getAttribute("href"))!);
  expect(saved).toBeOK();
  expect(await saved.text()).toBe(originalMarkdown);
  expect((await request.get(root + "/" + before.id + "/export/md?version=stale")).status()).toBe(
    412
  );
  await expect(
    report.getByRole("link", { name: "Реестр свидетельств", exact: true })
  ).toHaveAttribute("href", "#report-" + before.id + "-evidence");
  await expect(report.getByText("Сохранённых аналитических выводов нет.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Продолжение исследования" })).toBeVisible();

  await page.getByRole("button", { name: "Уточнить вопрос", exact: true }).click();
  const form = page.locator("form").filter({ hasText: "Уточнение вопроса" });
  await expect(
    form.getByRole("checkbox", { name: /Синтезировать ответ моделью/ })
  ).not.toBeChecked();
  const longDraft = revised + " " + "Уточнить подтверждение источниками. ".repeat(9);
  await form.getByRole("textbox", { name: "Вопрос", exact: true }).fill(longDraft);
  await page.reload();
  await expect(form.getByRole("textbox", { name: "Вопрос", exact: true })).toHaveValue(longDraft);
  await form.getByText("Расширенные настройки исследования", { exact: true }).click();
  await expect(form.getByRole("combobox", { name: "Максимум запросов" })).toHaveValue("1");
  await expect(form.getByRole("combobox", { name: "Максимум прочитанных страниц" })).toHaveValue(
    "4"
  );
  await form.getByRole("textbox", { name: "Вопрос", exact: true }).fill(revised);
  await form.getByRole("checkbox", { name: /Утвердить собственный план поиска/ }).check();
  await form.getByRole("textbox", { name: /Запросы плана/ }).fill(revised);
  const queued = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === root && response.request().method() === "POST"
  );
  await form.getByRole("button", { name: "Исследовать", exact: true }).click();
  const opened = await queued;
  expect(opened.status()).toBe(201);
  const after = await ready(((await opened.json()) as ResearchRun).id);
  expect(after.parent_run_id).toBe(before.id);
  expect(after.scope).toEqual(scope);
  expect(after.model_requested).toBeFalsy();
  await expect(
    page.getByRole("region", { name: "Изменения относительно исходного исследования" })
  ).toBeVisible();
  expect(await (await request.get(root + "/" + before.id + "/export/md")).text()).toBe(
    originalMarkdown
  );
});
