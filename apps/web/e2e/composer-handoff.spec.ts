import { strFromU8, unzipSync } from "fflate";
import { readFile } from "node:fs/promises";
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
  return ((await result.json()) as { project: { id: string } }).project.id;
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
  const { chat, stream_url } = (await created.json()) as {
    chat: { id: string };
    stream_url: string;
  };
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
      /\/api\/v1\/(?:chats|research|presentations|media|projects\/[^/]+\/(?:canvas|messages|runs))/.test(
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

test("uses a single named CSV in the data worker and verifies the safe exported rows", async ({
  page
}, info) => {
  const writes = watchWrites(page);
  // Exercise the real enabled picker. setInputFiles alone can bypass a disabled input.
  const profile = page.waitForResponse("**/api/v1/ui/composer-draft-scope");
  await page.goto("/?mode=kosmora");
  expect((await profile).status()).toBe(200);
  const add = page.getByRole("button", { name: "Добавить в чат", exact: true });
  await expect(add).toBeEnabled();
  await expect(page.getByLabel("Текстовые файлы и код")).toBeEnabled();
  const table = {
    name: "orbits.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("name,notes\nMercury,=1+2\nSaturn,Кольца\n")
  };
  await add.click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Прикрепить файл", exact: true }).click();
  await (await chooser).setFiles([file, table]);
  await expect(page.getByRole("button", { name: "Удалить facts.md" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Удалить orbits.csv" })).toBeVisible();
  await openSkill(page, "Таблицы");
  await page.getByText("Взять из чата", { exact: true }).click();
  await expect(page.getByRole("button", { name: "facts.md", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "orbits.csv", exact: true }).click();
  await expect(page.getByRole("cell", { name: "Mercury", exact: true })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Выгрузить CSV", exact: true }).click();
  const csv = await download;
  await csv.saveAs(info.outputPath("orbits.csv"));
  const text = await readFile(await csv.path(), "utf8");
  expect(text).toContain("'=1+2");
  expect(text).toContain("Кольца");
  expect(text).not.toContain("Ровно 42");
  expect(writes).toEqual([]);
});

test("keeps the original CSV in the chat when the profile cannot be confirmed", async ({
  page
}) => {
  const writes = watchWrites(page);
  await page.route("**/api/v1/ui/composer-draft-scope", (route) => route.abort());
  const gate = Promise.withResolvers<void>();
  await page.route("**/api/v1/model-runtime", async (route) => {
    await gate.promise;
    await route.continue();
  });
  const requested = page.waitForRequest("**/api/v1/model-runtime");
  const add = page.getByRole("button", { name: "Добавить в чат", exact: true });
  try {
    await page.goto("/?mode=kosmora", { waitUntil: "domcontentloaded" });
    await requested;
    await expect(add).toBeDisabled();
    await expect(page.getByLabel("Текстовые файлы и код")).toBeDisabled();
  } finally {
    gate.resolve();
  }
  await page.locator("#task").fill(draft);
  await page.getByLabel("Текстовые файлы и код").setInputFiles({
    name: "private.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("name,notes\nMercury,42\n")
  });
  const chip = page.getByRole("button", { name: "Удалить private.csv" });
  await expect(chip).toBeVisible();
  await openSkill(page, "Таблицы");
  await expect(page.getByText("Перенос из чата недоступен", { exact: false })).toBeVisible();
  await expect(page.getByRole("region", { name: "Data Workbench" })).toBeVisible();
  await expect(page.getByText("Взять из чата", { exact: true })).toHaveCount(0);
  await expect(page.getByText("private.csv", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Вернуться в чат", exact: true }).click();
  await expect(page.locator("#task")).toHaveValue(draft);
  await expect(chip).toBeVisible();
  expect(writes).toEqual([]);
});

test("reads a named Markdown attachment in File Analysis without sending the message", async ({
  page
}) => {
  const writes = watchWrites(page);
  await page.goto("/?mode=kosmora");
  await page.locator("#task").fill(draft);
  await page.getByLabel("Текстовые файлы и код").setInputFiles(file);
  await expect(page.getByRole("button", { name: "Удалить facts.md" })).toBeVisible();
  await openSkill(page, "Анализ файлов");
  await page.getByText("Взять из чата", { exact: true }).click();
  await page.getByRole("button", { name: "facts.md", exact: true }).click();
  await expect(page.locator("#studio-document-preview")).toHaveText(file.buffer.toString());
  await page.getByRole("button", { name: "Вернуться в чат", exact: true }).click();
  await expect(page.locator("#task")).toHaveValue(draft);
  expect(writes).toEqual([]);
});

for (const [skill, label] of [
  ["Создать изображение", "Описание изображения"],
  ["Создать видео", "Описание сцены"]
] as const) {
  test(
    "stages " + skill + " without submitting a job or losing existing text",
    async ({ page }, info) => {
      const writes = watchWrites(page);
      await page.goto("/?mode=kosmora");
      await page.locator("#task").fill(draft);
      const png = await page.evaluate(
        () => document.createElement("canvas").toDataURL().split(",")[1]!
      );
      await page.getByLabel("Текстовые файлы и код").setInputFiles({
        name: "planet.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64")
      });
      await expect(page.getByRole("button", { name: /Удалить planet/ })).toBeVisible();
      await openSkill(page, skill);
      const prompt = page.getByLabel(label, { exact: true });
      await prompt.fill("От руки");
      const picker = page.getByText("Взять из чата", { exact: true });
      await picker.click();
      await page.getByRole("button", { name: "Текст сообщения", exact: true }).click();
      await expect(prompt).toHaveValue("От руки\n\n" + draft);
      await picker.click();
      const ref = page.getByRole("button", { name: /^planet\./ });
      if (skill === "Создать изображение") {
        await ref.click();
        await expect(page.getByRole("button", { name: /Убрать референс planet/ })).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: info.outputPath("reference.png") });
      } else await expect(ref).toHaveCount(0);
      await page.reload();
      await expect(prompt).toHaveValue("От руки\n\n" + draft);
      await expect(page.getByRole("button", { name: /Убрать референс planet/ })).toHaveCount(0);
      expect(writes).toEqual([]);
    }
  );
}

test("making a chat confidential purges prior agent and media drafts in this tab", async ({
  page,
  request
}) => {
  const path = await chat(request, await makeProject(request, "Смена режима"));
  const id = new URLSearchParams(path.slice(2)).get("chat")!;
  await page.goto(path);
  await expect(page.locator("#task")).toBeEnabled();
  await openSkill(page, "Презентации");
  await page.getByLabel("Сообщение агенту", { exact: true }).fill("Старый текст агента");
  await page.getByRole("button", { name: "Вернуться в чат", exact: true }).click();
  await openSkill(page, "Создать изображение");
  await page.getByLabel("Описание изображения", { exact: true }).fill("Старый текст сцены");
  const snapshots = () =>
    page.evaluate(() =>
      [
        localStorage.getItem("kosmora:studio-agent-drafts:v1"),
        ...Object.keys(sessionStorage)
          .filter((key) => key.startsWith("kosmora:studio-settings:"))
          .map((key) => sessionStorage.getItem(key))
      ].join(" ")
    );
  await expect.poll(snapshots).toContain("Старый текст агента");
  await expect.poll(snapshots).toContain("Старый текст сцены");
  expect(
    (await request.patch("/api/v1/chats/" + id, { data: { confidential: true } })).status()
  ).toBe(200);
  await page.goto(path);
  await expect(page.locator("#task")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Добавить в чат", exact: true })).toBeVisible();
  await expect.poll(snapshots).not.toContain("Старый текст");
  await openSkill(page, "Презентации");
  await expect(page.getByLabel("Сообщение агенту", { exact: true })).toHaveValue("");
  await expect.poll(snapshots).not.toContain("Старый текст");
});

test("Documents exports an edited chat copy without publishing it or changing the original", async ({
  page,
  request
}, info) => {
  const id = await makeProject(request, "Записка");
  const path = await chat(request, id);
  const events = watchWrites(page);
  await page.goto(path);
  await page.locator("#task").fill(draft);
  await openSkill(page, "Документы");
  const editor = page.getByRole("region", { name: "Редактор Canvas", exact: true });
  await expect(editor).toHaveCount(0);
  const create = page.getByRole("button", { name: "Создать документ из чата", exact: true });
  await expect(create).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await create.scrollIntoViewIfNeeded();
    await create.click({ trial: true });
    await page.screenshot({ path: info.outputPath("document-" + width + ".png") });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
  }
  await create.click();
  await editor.getByText("Взять из чата", { exact: true }).click();
  await editor.getByRole("button", { name: "Текст сообщения", exact: true }).click();
  const body = editor.getByLabel("Содержимое", { exact: true });
  await expect(body).toHaveValue(draft);
  await body.fill(draft + "\nАвторская правка <17> & документ");
  const done = page.waitForEvent("download");
  await editor.getByRole("button", { name: "Скачать DOCX", exact: true }).click();
  const download = await done;
  await download.saveAs(info.outputPath("chat.docx"));
  const xml = strFromU8(unzipSync(await readFile(await download.path()))["word/document.xml"]!);
  expect(xml).toContain(draft);
  expect(xml).toContain("Авторская правка &lt;17&gt; &amp; документ");
  await page.getByRole("button", { name: "Вернуться в чат", exact: true }).click();
  await expect(page.locator("#task")).toHaveValue(draft);
  expect(events).toEqual([]);
});

test("Forma validates only an explicit source in its own project and protects edited code", async ({
  page,
  request
}) => {
  const id = await makeProject(request, "Мастерская");
  const path = await chat(request, id);
  const other = await makeProject(request, "Другая мастерская");
  const writes = watchWrites(page);
  await page.goto(path);
  const text = "body = box(3, 4, 5)";
  const code = "body = box(6, 7, 8)";
  const editor = page.getByRole("textbox", { name: "Исходник Forma-Pipe" });
  await page.locator("#task").fill(text);
  await page
    .getByLabel("Текстовые файлы и код")
    .setInputFiles([
      file,
      { name: "copy.forma", mimeType: "text/plain", buffer: Buffer.from(code) },
      { name: "blocked.forma", mimeType: "text/plain", buffer: Buffer.from('load("remote")') }
    ]);
  await expect(page.getByRole("button", { name: "Удалить copy.forma" })).toBeVisible();
  await openSkill(page, "3D-модели");
  const region = page.getByRole("region", { name: "3D-моделирование Forma" });
  const project = page.getByRole("combobox", { name: "Проект", exact: true });
  const pick = region.getByText("Взять из чата", { exact: true });
  await expect(project).toHaveValue(id);
  await expect(editor).toHaveValue(/bevel/);
  await project.selectOption(other);
  await expect(pick).toHaveCount(0);
  await project.selectOption(id);
  await pick.click();
  await expect(region.getByRole("button", { name: "facts.md", exact: true })).toHaveCount(0);
  await region.getByRole("button", { name: "blocked.forma", exact: true }).click();
  await expect(region.getByText(/Не удалось прочитать исходник/)).toBeVisible();
  await expect(editor).toHaveValue(/bevel/);
  await pick.click();
  await region.getByRole("button", { name: "copy.forma", exact: true }).click();
  await expect(editor).toHaveValue(code);
  const changed = code + " | bevel(0.1)";
  await editor.fill(changed);
  await pick.click();
  page.once("dialog", (dialog) => dialog.dismiss());
  await region.getByRole("button", { name: "Текст сообщения", exact: true }).click();
  await expect(editor).toHaveValue(changed);
  page.once("dialog", (dialog) => dialog.dismiss());
  await project.selectOption(other);
  await expect(project).toHaveValue(id);
  await expect(editor).toHaveValue(changed);
  await pick.click();
  page.once("dialog", (dialog) => dialog.accept());
  await region.getByRole("button", { name: "Текст сообщения", exact: true }).click();
  await expect(editor).toHaveValue(text);
  await page.getByRole("button", { name: "Вернуться в чат", exact: true }).click();
  await expect(page.locator("#task")).toHaveValue(text);
  await expect(page.getByRole("button", { name: "Удалить copy.forma" })).toBeVisible();
  expect(writes).toEqual([]);
});

test("Forma never offers material from a confidential chat", async ({ page, request }) => {
  const id = await makeProject(request, "Личная мастерская");
  await page.goto(await chat(request, id, true));
  await page.locator("#task").fill("body = box(1,2,3)");
  await openSkill(page, "3D-модели");
  await expect(page.getByRole("textbox", { name: "Исходник Forma-Pipe" })).toHaveValue(/bevel/);
  await expect(page.getByText("Взять из чата", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Вернуться в чат", exact: true }).click();
  await expect(page.locator("#task")).toHaveValue("body = box(1,2,3)");
});

for (const tool of ["Сайты", "Games", "Deep Research", "Галерея"]) {
  test(
    "stages one named attachment in " + tool + " and returns to the original project chat",
    async ({ page, request }) => {
      const id = await makeProject(request, "Передача " + tool);
      const path = await chat(request, id);
      const writes = watchWrites(page);
      const hidden = "other.txt";
      await page.goto(path);
      await page.locator("#task").fill(draft);
      await page
        .getByLabel("Текстовые файлы и код")
        .setInputFiles([
          file,
          { name: hidden, mimeType: "text/plain", buffer: Buffer.from("Оставить только в чате") }
        ]);
      await expect(page.getByRole("button", { name: "Удалить " + hidden })).toBeVisible();
      await openSkill(page, tool);
      if (tool === "Галерея") {
        await page
          .getByRole("group", { name: "Раздел изображений" })
          .getByRole("button", { name: "Создать", exact: true })
          .click();
      }
      const field = page.getByLabel(
        tool === "Галерея" ? "Описание изображения" : "Сообщение агенту",
        { exact: true }
      );
      await expect(field).toHaveValue("");
      await page.getByText("Взять из чата", { exact: true }).click();
      await page.getByRole("button", { name: file.name, exact: true }).click();
      await expect(field).toHaveValue(file.buffer.toString());
      await page.getByRole("button", { name: "Вернуться в чат", exact: true }).click();
      await expect(page).toHaveURL(path);
      await expect(page.locator("#task")).toHaveValue(draft);
      for (const name of [file.name, hidden])
        await expect(page.getByRole("button", { name: "Удалить " + name })).toBeVisible();
      expect(writes).toEqual([]);
    }
  );
}
