import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { unzipSync, strFromU8 } from "fflate";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

test.setTimeout(120000);

async function activeProject(request: APIRequestContext) {
  const result = await request.post("/api/v1/projects", {
    data: { initial_message: "Games/Sites acceptance", client_message_id: randomUUID() }
  });
  expect(result.ok()).toBe(true);
  const id = ((await result.json()) as { project: { id: string } }).project.id;
  expect(
    (
      await request.put(`/api/v1/projects/${id}/autonomy-profile`, {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).ok()
  ).toBe(true);
  return id;
}

async function openSiteEditor(page: Page, request: APIRequestContext) {
  const id = await activeProject(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  await page.getByLabel("Что создаём?", { exact: true }).fill("E2E_WEBSITE_WORK: витрина игры");
  await page.getByRole("button", { name: "Создать сайт", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Сайт подготовлен" })).toBeVisible();
  await page.getByRole("button", { name: "Открыть сайт в редакторе", exact: true }).click();
  const canvas = page.getByRole("region", { name: "Редактор Canvas", exact: true });
  await expect(canvas.getByRole("textbox", { name: "Содержимое", exact: true })).toBeEnabled();
  return { id, canvas, compose: canvas.getByLabel("Адресный проект сайта") };
}

test("site project: one addressable section changes, export is publication state, offline reopen works", async ({
  page,
  request,
  browser
}, testInfo) => {
  const { canvas, compose } = await openSiteEditor(page, request);

  // The generated page becomes the addressable project; the panel edits sections.
  await compose
    .getByRole("button", { name: "Преобразовать в адресный проект", exact: true })
    .click();
  const panel = page.getByLabel("Адресные разделы сайта");
  await expect(panel.getByText("Разделы сайта")).toBeVisible();
  const section = panel.getByLabel("Разметка раздела");
  await section.fill("<p>Обновлённый раздел сайта</p>");
  await expect(canvas.getByRole("textbox", { name: "Содержимое", exact: true })).toHaveValue(
    /Обновлённый раздел сайта/
  );

  // Export collects the current publication state; unzip and verify alignment.
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Скачать сайт ZIP", exact: true }).click();
  const file = await download;
  const files = unzipSync(await readFile(await file.path()));
  expect(Object.keys(files).sort()).toEqual(["README.txt", "index.html", "project.json"]);
  const project = JSON.parse(strFromU8(files["project.json"]!)) as {
    html: string;
    blocks: Array<{ html: string }>;
  };
  expect(project.html).toContain("Обновлённый раздел сайта");
  expect(project.blocks.some((block) => block.html === "<p>Обновлённый раздел сайта</p>")).toBe(
    true
  );
  const html = testInfo.outputPath("site-index.html");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(html, files["index.html"]!);

  // Reopen offline: the exported publication renders without any server.
  const offline = await browser.newContext({ offline: true });
  try {
    const local = await offline.newPage();
    await local.goto(pathToFileURL(html).href);
    await expect(local.getByText("Обновлённый раздел сайта")).toBeVisible();
  } finally {
    await offline.close();
  }
});

test("site export navigates between pages and submits a local GET form offline", async ({
  page,
  request,
  browser
}, testInfo) => {
  const { compose } = await openSiteEditor(page, request);
  await compose
    .getByRole("button", { name: "Преобразовать в адресный проект", exact: true })
    .click();
  const panel = page.getByRole("region", { name: "Адресные разделы сайта" });
  await panel.getByText("Дополнительные страницы", { exact: true }).click();
  await panel.getByRole("textbox", { name: "Адрес новой страницы" }).fill("catalog");
  await panel.getByRole("button", { name: "Добавить страницу" }).click();
  await panel
    .getByRole("textbox", { name: "HTML страницы" })
    .fill(
      '<!doctype html><html lang="ru"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>main{width:min(90%,40rem);margin:auto}input{max-width:100%}</style></head><body><main><h1>Каталог</h1><form action="catalog.html" method="get"><label>Запрос <input name="q" required></label><button>Найти</button></form></main></body></html>'
    );
  await panel.getByRole("button", { name: "Применить HTML страницы" }).click();
  const secondary = panel.getByRole("region", { name: "Редактор дополнительной страницы" });
  const phone = secondary.getByRole("button", { name: "Телефон", exact: true });
  await phone.click();
  await expect(phone).toHaveAttribute("aria-pressed", "true");
  const frame = secondary.frameLocator('iframe[title="Статический предпросмотр сайта"]');
  await expect(frame.getByRole("heading", { name: "Каталог" })).toBeVisible();
  expect((await secondary.locator("iframe").boundingBox())!.width).toBe(375);
  const started = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Скачать сайт ZIP" }).click();
  const file = await started;
  await file.saveAs(testInfo.outputPath("studio-site.zip"));
  const files = unzipSync(await readFile(await file.path()));
  const { writeFile } = await import("node:fs/promises");
  for (const name of ["index.html", "catalog.html"])
    await writeFile(testInfo.outputPath(name), files[name]!);
  const offline = await browser.newContext({
    offline: true,
    viewport: { width: 375, height: 700 }
  });
  try {
    const local = await offline.newPage();
    await local.goto(pathToFileURL(testInfo.outputPath("index.html")).href);
    await local.getByRole("link", { name: "catalog", exact: true }).click();
    await expect(local.getByRole("heading", { name: "Каталог" })).toBeVisible();
    await local.getByRole("button", { name: "Найти" }).click();
    await expect(local).toHaveURL(/catalog\.html$/);
    await local.getByRole("textbox", { name: "Запрос" }).fill("studio");
    await local.getByRole("button", { name: "Найти" }).click();
    await expect(local).toHaveURL(/catalog\.html\?q=studio$/);
    await expect(local.getByRole("heading", { name: "Каталог" })).toBeVisible();
    await local
      .getByRole("navigation", { name: "Страницы сайта" })
      .getByRole("link")
      .first()
      .click();
    await expect(local).toHaveURL(/index\.html$/);
  } finally {
    await offline.close();
  }
});

test("agent repair loop: runtime error returns to the agent, fixed version runs", async ({
  page,
  request
}) => {
  const id = await activeProject(request);
  await page.goto(`/?surface=games&project=${id}`);
  await page.getByRole("button", { name: "Разработка игры", exact: true }).click();
  await page.getByRole("combobox", { name: "Проект игры", exact: true }).selectOption(id);
  await page.getByRole("button", { name: "Движок и стиль", exact: true }).click();
  await page.getByRole("combobox", { name: "Движок игры" }).selectOption("legacy");
  await page
    .getByRole("textbox", { name: "Что создаём?", exact: true })
    .fill("E2E_GAME_SOURCE: платформер про лунного робота");
  await page.getByRole("button", { name: "Создать игру", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Прототип готов" })).toBeVisible({
    timeout: 30000
  });
  await page.getByRole("button", { name: "Открыть игру в редакторе", exact: true }).click();
  const canvas = page.getByRole("region", { name: "Редактор Canvas", exact: true });
  const code = canvas.getByRole("textbox", { name: "game.js", exact: true });
  await expect(code).toHaveValue(/game.onUpdate/);
  const frame = page.frameLocator('iframe[title="Проект игры Kosmora"]');

  // Break game.js: the exact runtime error with its source version appears.
  await code.fill('throw new Error("Сломанный запуск");');
  await canvas.getByRole("button", { name: "Запустить игру", exact: true }).click();
  const alert = canvas.getByLabel("Диагностика последнего запуска игры");
  await expect(alert).toContainText("Ошибка запуска: game.js");
  await expect(alert).toContainText("Сломанный запуск");
  await expect(alert).toContainText("Версия исходника с ошибкой:");

  // One explicit action returns the diagnostic to the agent as a repair task.
  // The editor holds an unsaved broken draft, so reopening the repaired result
  // asks for confirmation: dialogs are accepted on purpose.
  page.on("dialog", (dialog) => void dialog.accept());
  await alert.getByRole("button", { name: "Исправить ошибку агентом", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Задача исправления создана" })
  ).toBeVisible();

  // The repair task runs through the same pipeline and completes.
  await expect(
    page.getByLabel("Задачи создания игр").getByRole("status").filter({ hasText: "Прототип готов" })
  ).toBeVisible({ timeout: 60000 });

  // The repair task arrives via polling without changing the local selection,
  // so resolve its id through the API and select it explicitly.
  let repairTask: { id: string; status: string } | undefined;
  await expect
    .poll(
      async () => {
        const works = await request.get(`/api/v1/projects/${id}/work`);
        expect(works.ok()).toBe(true);
        repairTask = (
          (await works.json()) as {
            items: Array<{ id: string; request: { goal: string }; status: string }>;
          }
        ).items.find(
          (item) =>
            item.request.goal.includes("Исправь ошибку запуска") && item.status === "completed"
        );
        return repairTask;
      },
      { timeout: 60000 }
    )
    .toBeTruthy();
  const tasks = page.getByLabel("Задачи создания игр");
  const chooser = tasks.getByRole("combobox", { name: "Сохранённые задачи" });
  await chooser.selectOption(repairTask!.id);
  await expect(chooser).toHaveValue(repairTask!.id);
  await tasks.getByRole("button", { name: "Открыть игру в редакторе", exact: true }).click();
  await expect(code).toHaveValue(/game.onUpdate/, { timeout: 30000 });
  await canvas.getByRole("button", { name: "Запустить игру", exact: true }).click();
  await expect(frame.locator("#game-status")).toHaveText("Игра запущена");
  await expect(frame.getByRole("list", { name: "Консоль игры" })).toContainText(
    "Source game ready"
  );
});

test("corrupted resource is refused without overwriting the stored site project", async ({
  page,
  request
}) => {
  const { compose } = await openSiteEditor(page, request);
  await compose
    .getByRole("button", { name: "Преобразовать в адресный проект", exact: true })
    .click();
  const panel = page.getByLabel("Адресные разделы сайта");
  await expect(panel.getByText("Разделы сайта")).toBeVisible();
  await panel.getByLabel("Имя ресурса (png/jpg/webp/txt)").fill("broken.png");
  await panel.getByLabel("Данные в base64").fill("!!not-base64!!");
  await panel.getByRole("button", { name: "Добавить или заменить ресурс", exact: true }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  // The stored project stays valid: the export succeeds and holds no such resource.
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Скачать сайт ZIP", exact: true }).click();
  const file = await download;
  const files = unzipSync(await readFile(await file.path()));
  const project = JSON.parse(strFromU8(files["project.json"]!)) as {
    resources: Array<{ name: string }>;
  };
  expect(project.resources.some((resource) => resource.name === "broken.png")).toBe(false);
});
