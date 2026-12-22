import { test, expect, type Page, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";

const draft = "Презентация о звёздах и орбитах";
const file = {
  name: "facts.md",
  mimeType: "text/plain",
  buffer: Buffer.from("# Архив\nРовно 42 орбиты")
};

async function openSkill(page: Page, label: string) {
  await page.getByRole("button", { name: "Добавить в чат", exact: true }).click();
  await page
    .getByRole("group", { name: "Навыки", exact: true })
    .getByRole("button", { name: label, exact: true })
    .click();
  await expect(page.getByRole("button", { name: "Вернуться в чат", exact: true })).toBeVisible();
}

async function makeProject(request: APIRequestContext, title: string) {
  const result = await request.post("/api/v1/projects/empty", {
    data: { title, client_project_id: randomUUID() }
  });
  expect(result.status()).toBe(201);
  return (await result.json()).project.id as string;
}
async function chat(request: APIRequestContext, projectId: string, confidential = false) {
  const created = await request.post("/api/v1/chats", {
    data: {
      initial_message: "Тест привязки проекта",
      client_message_id: randomUUID(),
      project_id: projectId
    }
  });
  expect(created.status()).toBe(201);
  const { chat, stream_url } = await created.json();
  await request.get(stream_url);
  if (confidential)
    expect(
      (await request.patch("/api/v1/chats/" + chat.id, { data: { confidential: true } })).status()
    ).toBe(200);
  return "/?chat=" + chat.id;
}
function watchWrites(page: Page) {
  const events: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (
      r.method() === "POST" &&
      /\/api\/v1\/(?:chats|research|presentations|projects\/[^/]+\/(?:canvas|messages|runs))/.test(
        path
      )
    )
      events.push(path);
  });
  return events;
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
});

test("copies only an explicit file to Canvas, preserves the chat and scopes the project", async ({
  page,
  request
}, info) => {
  const id = await makeProject(request, "Орбиты");
  const path = await chat(request, id);
  const other = await makeProject(request, "Приватный архив");
  const events = watchWrites(page);
  await page.goto(path);
  const input = page.locator("#task");
  await input.fill(draft);
  await page.getByLabel("Текстовые файлы и код").setInputFiles(file);
  await expect(page.getByRole("button", { name: "Удалить facts.md" })).toBeVisible();
  await openSkill(page, "Canvas");
  const project = page.getByRole("combobox", { name: "Проект", exact: true });
  await expect(project).toHaveValue(id);
  const pick = page.getByText("Взять из чата", { exact: true });
  await project.selectOption(other);
  await expect(pick).toHaveCount(0);
  await project.selectOption(id);
  await pick.click();
  const copy = page.getByRole("button", { name: "facts.md", exact: true });
  await expect(copy).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: info.outputPath("canvas-import.png") });
  const editor = page.getByLabel("Содержимое", { exact: true });
  await expect(editor).toHaveValue("");
  await copy.click();
  await expect(editor).toHaveValue(file.buffer.toString());
  await pick.click();
  await page.getByRole("button", { name: "Текст сообщения", exact: true }).click();
  await expect(page.getByText(/Сначала сохраните текущий черновик/)).toBeVisible();
  await expect(editor).toHaveValue(file.buffer.toString());
  await page.getByRole("button", { name: "Вернуться в чат", exact: true }).click();
  await expect(page).toHaveURL(path);
  await expect(input).toHaveValue(draft);
  await expect(input).toBeFocused();
  await expect(page.getByRole("button", { name: "Удалить facts.md" })).toBeVisible();
  expect(events).toEqual([]);
});

test("an agent receives a copy on request, never sends it, keeps edits on reload", async ({
  page
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const events = watchWrites(page);
  await page.goto("/?mode=work");
  await page.locator("#task").fill(draft);
  await openSkill(page, "Презентации");
  const field = page.getByLabel("Сообщение агенту", { exact: true });
  await expect(field).toHaveValue("");
  await field.fill("Мои заметки");
  await page.getByText("Взять из чата", { exact: true }).click();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: info.outputPath("agent-import.png") });
  await page.getByRole("button", { name: "Текст сообщения", exact: true }).click();
  const edited = "Мои заметки\n\n" + draft;
  await expect(field).toHaveValue(edited);
  await page.getByRole("button", { name: "Вернуться в чат", exact: true }).click();
  await expect(page).toHaveURL("/?mode=work");
  await expect(page.locator("#task")).toHaveValue(draft);
  await openSkill(page, "Презентации");
  await expect(field).toHaveValue(edited);
  await page.reload();
  await expect(field).toHaveValue(edited);
  await expect(page.getByText("Взять из чата", { exact: true })).toHaveCount(0);
  expect(events).toEqual([]);
});

test("linked Research inherits the chat project and never picks a different project by default", async ({
  page,
  request
}) => {
  const id = await makeProject(request, "Проект доклада");
  const path = await chat(request, id);
  const other = await makeProject(request, "Новый проект");
  await page.goto(path);
  await openSkill(page, "Deep Research");
  await page.getByRole("button", { name: "Рабочая область", exact: true }).click();
  const select = page.getByRole("combobox", { name: "Проект", exact: true });
  await expect(select).toHaveValue(id);
  await page.route("**/api/v1/projects", (route) =>
    route.fulfill({ json: { items: [{ id: other, title: "Новый проект" }] } })
  );
  await page.reload();
  await page.getByRole("button", { name: "Рабочая область", exact: true }).click();
  await expect(select.getByRole("option", { name: "Новый проект" })).toHaveCount(1);
  await expect(select).toHaveValue("");
});

test("a confidential chat offers return without exporting a draft or persisting agent text", async ({
  page,
  request
}) => {
  const path = await chat(request, await makeProject(request, "Конфиденциально"), true);
  await page.goto(path);
  await page.locator("#task").fill(draft);
  await openSkill(page, "Презентации");
  await expect(page.getByText("Взять из чата", { exact: true })).toHaveCount(0);
  await page.getByLabel("Сообщение агенту", { exact: true }).fill("Только на время сессии");
  await page.getByRole("button", { name: "Вернуться в чат", exact: true }).click();
  await expect(page.locator("#task")).toHaveValue(draft);
  expect(
    await page.evaluate(() => localStorage.getItem("kosmora:studio-agent-drafts:v1"))
  ).toBeNull();
});
