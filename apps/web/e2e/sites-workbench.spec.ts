import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Request } from "@playwright/test";

async function project(request: APIRequestContext) {
  const response = await request.post("/api/v1/projects", {
    data: { initial_message: "Website acceptance", client_message_id: randomUUID() }
  });
  expect(response.ok()).toBe(true);
  const id = ((await response.json()) as { project: { id: string } }).project.id;
  expect(
    (
      await request.put(`/api/v1/projects/${id}/autonomy-profile`, {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).ok()
  ).toBe(true);
  return id;
}

test("addressable website history previews exact saved HTML and restores without overwriting the current draft", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  const canvas = page.getByRole("region", { name: "Редактор Canvas", exact: true });
  await canvas.getByRole("combobox", { name: "Формат", exact: true }).selectOption("code");
  const html = "<!doctype html><html><body><main><h1>Сайт первой версии</h1></main></body></html>";
  const original = JSON.stringify({
    format: "kosmora.site-project.v1",
    title: "Сайт с историей",
    blocks: [],
    resources: [],
    html
  });
  const current = original.replace("первой", "второй");
  const source = canvas.getByLabel("Содержимое", { exact: true });
  const preview = page.frameLocator('iframe[title="Статический предпросмотр сайта"]');
  await source.fill(original);
  await expect(preview.getByRole("heading", { name: "Сайт первой версии" })).toBeVisible();
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status").filter({ hasText: "Артефакт создан" })).toBeVisible();
  await source.fill(current);
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(
    canvas.getByRole("status").filter({ hasText: "Сохранена новая версия" })
  ).toBeVisible();
  await expect(preview.getByRole("heading", { name: "Сайт второй версии" })).toBeVisible();
  const first = canvas.locator("ol > li").filter({ hasText: /^v1 ·/u });
  await first.getByRole("button", { name: "Посмотреть", exact: true }).click();
  await expect(canvas.getByRole("heading", { name: "Просмотр версии 1" })).toBeVisible();
  await expect(preview.getByRole("heading", { name: "Сайт первой версии" })).toBeVisible();
  await expect(source).toHaveValue(current);
  await canvas.getByRole("button", { name: "К текущему тексту", exact: true }).click();
  await expect(preview.getByRole("heading", { name: "Сайт второй версии" })).toBeVisible();
  await first.getByRole("button", { name: "Восстановить новой версией", exact: true }).click();
  await canvas.getByRole("button", { name: "Подтвердить восстановление v1", exact: true }).click();
  await expect(source).toHaveValue(original);
  await expect(preview.getByRole("heading", { name: "Сайт первой версии" })).toBeVisible();
  await page.reload();
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  await canvas
    .getByRole("navigation", { name: "Артефакты проекта" })
    .getByRole("button", { name: /v3/ })
    .click();
  await expect(source).toHaveValue(original);
  await expect(preview.getByRole("heading", { name: "Сайт первой версии" })).toBeVisible();
});

test("creates, previews, edits, downloads and restores a website without changing the main chat", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  await page
    .getByLabel("Что создаём?", { exact: true })
    .fill("E2E_WEBSITE_WORK: сайт студии архитектуры");
  await page.getByRole("button", { name: "Создать сайт", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Сайт подготовлен" })).toBeVisible();
  await page.getByRole("button", { name: "Открыть сайт в редакторе", exact: true }).click();
  const canvas = page.getByRole("region", { name: "Редактор Canvas", exact: true });
  const preview = page.frameLocator('iframe[title="Статический предпросмотр сайта"]');
  await expect(preview.getByRole("heading", { name: "Студия Альфа" })).toBeVisible();
  await page.getByRole("button", { name: "Телефон", exact: true }).click();
  expect(
    (await page.locator('iframe[title="Статический предпросмотр сайта"]').boundingBox())!.width
  ).toBe(375);
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status")).toContainText("Артефакт создан");
  const source = canvas.getByLabel("Содержимое", { exact: true });
  const edited = (await source.inputValue()).replace("Студия Альфа", "Студия Космора");
  await source.fill(edited);
  await expect(preview.getByRole("heading", { name: "Студия Космора" })).toBeVisible();
  // Clicking the same Work result again must not reset an unsaved Canvas draft.
  await page.getByRole("button", { name: "Открыть сайт в редакторе", exact: true }).click();
  await expect(source).toHaveValue(edited);
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status")).toContainText("Сохранена новая версия");
  const downloaded = page.waitForEvent("download");
  await canvas.getByRole("button", { name: "Скачать", exact: true }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toMatch(/\.html$/);
  expect(await readFile(await file.path(), "utf8")).toBe(edited);
  await page.screenshot({ path: "../../qa/sites-workbench.png", fullPage: true });
  await page.reload();
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  await canvas
    .getByRole("navigation", { name: "Артефакты проекта" })
    .getByRole("button", { name: /Тестовый сайт.*v2/ })
    .click();
  await expect(source).toHaveValue(edited);
  await expect(preview.getByRole("heading", { name: "Студия Космора" })).toBeVisible();
});

test("static preview removes active markup and cannot fetch external resources", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  const canvas = page.getByRole("region", { name: "Редактор Canvas", exact: true });
  await canvas.getByRole("combobox", { name: "Формат", exact: true }).selectOption("html");
  const requests: Request[] = [];
  page.on("request", (req) => {
    if (req.url().includes("blocked-site-preview.invalid")) requests.push(req);
  });
  await canvas
    .getByLabel("Содержимое", { exact: true })
    .fill(
      `<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://blocked-site-preview.invalid/refresh"><style>@import url(https://blocked-site-preview.invalid/css);h1{background:url(https://blocked-site-preview.invalid/pixel)}</style></head><body onload="fetch('https://blocked-site-preview.invalid/onload')"><h1>Безопасный заголовок</h1><script>parent.document.body.textContent='BROKEN'</script><img src="https://blocked-site-preview.invalid/image"><iframe src="https://blocked-site-preview.invalid/frame"></iframe><a href="https://blocked-site-preview.invalid/link" ping="https://blocked-site-preview.invalid/ping">Ссылка</a><svg onload="alert(1)"></svg></body></html>`
    );
  const frame = page.frameLocator('iframe[title="Статический предпросмотр сайта"]');
  await expect(frame.getByRole("heading", { name: "Безопасный заголовок" })).toBeVisible();
  await expect(frame.locator("script,iframe,svg,meta[http-equiv=refresh]")).toHaveCount(0);
  await expect(frame.locator("a")).not.toHaveAttribute("href");
  await expect(page.locator('iframe[title="Статический предпросмотр сайта"]')).toHaveAttribute(
    "sandbox",
    ""
  );
  await page.waitForTimeout(700);
  // Chromium can expose a request attempt even when CSP prevents network dispatch.
  // An actual response, DNS/proxy failure or a pending request must not pass this check.
  for (const attempted of requests) expect(attempted.failure()?.errorText).toMatch(/csp/i);
  await expect(page.getByRole("heading", { name: "Сайты", exact: true, level: 1 })).toBeVisible();
});

test("a lost website creation response is recovered without creating a second paid task", async ({
  page,
  request
}) => {
  const id = await project(request);
  let posts = 0;
  await page.route(`**/api/v1/projects/${id}/work`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    await route.fetch();
    await route.fulfill({ status: 503, body: "response lost" });
  });
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  await page
    .getByLabel("Что создаём?", { exact: true })
    .fill("E2E_WEBSITE_WORK: восстановление ответа");
  await page.getByRole("button", { name: "Создать сайт", exact: true }).click();
  await expect(page.getByRole("button", { name: "Проверить запуск", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Проверить запуск", exact: true }).click();
  await expect(page.getByRole("button", { name: "Проверить запуск", exact: true })).toHaveCount(0);
  const result = await request.get(`/api/v1/projects/${id}/work`);
  const works = (
    (await result.json()) as { items: { request: { output_contract?: { kind: string } } }[] }
  ).items;
  expect(works.filter((work) => work.request.output_contract?.kind === "website")).toHaveLength(1);
  expect(posts).toBe(1);
});

test("warns before switching projects with an unsaved site draft and restores it on return", async ({
  page,
  request
}) => {
  const first = await project(request);
  const second = await project(request);
  await page.goto(`/?surface=sites&project=${first}`);
  const picker = page.getByRole("combobox", { name: "Проект сайта", exact: true });
  await picker.selectOption(first);
  const source = page
    .getByRole("region", { name: "Редактор Canvas", exact: true })
    .getByRole("textbox", { name: "Содержимое", exact: true });
  await expect(source).toBeEnabled();
  const unsaved = "<h1>Не терять эту правку</h1>";
  await source.fill(unsaved);
  page.once("dialog", (dialog) => {
    expect(dialog.message()).toContain("Несохранённые изменения");
    void dialog.dismiss();
  });
  await picker.selectOption(second);
  await expect(picker).toHaveValue(first);
  await expect(source).toHaveValue(unsaved);
  page.once("dialog", (dialog) => void dialog.accept());
  await picker.selectOption(second);
  await expect(picker).toHaveValue(second);
  await picker.selectOption(first);
  await expect(source).toHaveValue(unsaved);
});

test("audits inert HTML source and invalidates stale findings", async ({ page, request }) => {
  const id = await project(request);
  await page.goto("/?surface=sites&project=" + id);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  const editor = page.getByRole("region", { name: "Редактор Canvas", exact: true });
  await editor.getByRole("combobox", { name: "Формат", exact: true }).selectOption("html");
  const source = editor.getByRole("textbox", { name: "Содержимое", exact: true });
  const html = [
    "<h1 id='same'>Страница</h1><div id='same'>Повтор</div>",
    "<a href='#missing'>Переход</a><img src='photo.jpg'>",
    "<script>window.evil = true</script><form><input></form>",
    "<iframe src='https://blocked-site-preview.invalid/frame'></iframe>"
  ].join("");
  await source.fill(html);
  const audit = page.getByRole("region", { name: "Диагностика сайта", exact: true });
  await audit.getByRole("button", { name: "Проверить HTML", exact: true }).click();
  await expect(audit).toContainText("Скрипты (1)");
  await expect(audit).toContainText("Формы и элементы ввода (2)");
  await expect(audit).toContainText("Повторяющиеся id: same");
  await expect(audit).toContainText("#missing");
  await expect(audit).toContainText("Изображения без атрибута alt: 1");
  await expect(audit).toContainText("Внешние ссылки на ресурсы");
  await expect(source).toHaveValue(html);
  await expect(page.locator('iframe[title="Статический предпросмотр сайта"]')).toHaveAttribute(
    "sandbox",
    ""
  );
  await source.fill("<h1>Чистая статическая страница</h1>");
  await expect(audit).toContainText("Исходник изменился");
  await audit.getByRole("button", { name: "Проверить HTML", exact: true }).click();
  await expect(audit).toContainText("Явных ограничений");
  await expect(audit).not.toContainText("Скрипты (1)");
});

test("embeds an image in site HTML, rejects SVG and preserves it through export and reload", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto("/?surface=sites&project=" + id);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  const canvas = page.getByRole("region", { name: "Редактор Canvas", exact: true });
  await canvas.getByRole("combobox", { name: "Формат", exact: true }).selectOption("html");
  const source = canvas.getByRole("textbox", { name: "Содержимое", exact: true });
  const original = "<!doctype html><html><body><h1>Атлас</h1></body></html>";
  await source.fill(original);
  const assets = canvas.getByRole("region", { name: "Изображения сайта", exact: true });
  const fileInput = assets.getByLabel("Файл изображения сайта", { exact: true });
  const alt = assets.getByRole("textbox", { name: "Описание изображения (alt)", exact: true });
  const insert = assets.getByRole("button", { name: "Встроить изображение", exact: true });
  await fileInput.setInputFiles({
    name: "unsafe.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from("<svg><script>alert(1)</script></svg>")
  });
  await insert.click();
  await expect(assets.getByRole("alert")).toContainText("PNG, JPEG и WebP");
  await expect(source).toHaveValue(original);

  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Nv0AAAAASUVORK5CYII=",
    "base64"
  );
  await fileInput.setInputFiles({ name: "mark.png", mimeType: "image/png", buffer: image });
  await alt.fill("Знак студии");
  await insert.click();
  await expect(source).toHaveValue(/data:image\/png;base64,/);
  const current = await source.inputValue();
  expect(current).toContain('alt="Знак студии"');
  const preview = page.frameLocator('iframe[title="Статический предпросмотр сайта"]');
  await expect(preview.getByRole("img", { name: "Знак студии" })).toHaveAttribute(
    "src",
    /^data:image\/png;base64,/
  );
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status")).toContainText("Артефакт создан");
  const downloaded = page.waitForEvent("download");
  await canvas.getByRole("button", { name: "Скачать", exact: true }).click();
  expect(await readFile(await (await downloaded).path(), "utf8")).toBe(current);
  await page.reload();
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  await canvas
    .getByRole("navigation", { name: "Артефакты проекта" })
    .getByRole("button", { name: /v1/ })
    .click();
  await expect(source).toHaveValue(current);
});

test("studio panes use real project files and preserve the draft across view switches", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  const studio = page.getByRole("region", { name: "Рабочая область Sites" });
  const canvas = studio.getByRole("region", { name: "Редактор Canvas" });
  const tree = canvas.getByRole("region", { name: "Дерево файлов сайта" });
  const mode = canvas.getByRole("group", { name: "Режим редактора сайта" });
  await expect(studio.getByRole("complementary", { name: "Агент разработки сайта" })).toBeVisible();
  await canvas.getByRole("combobox", { name: "Формат", exact: true }).selectOption("code");
  const source = canvas.getByLabel("Содержимое", { exact: true });
  const doc = JSON.stringify({
    format: "kosmora.site-project.v1",
    title: "Тест студии",
    html: "<html><body><h1>Главная</h1></body></html>",
    blocks: [{ id: "hero", title: "Главная", html: "<h1>Главная</h1>" }],
    pages: [{ slug: "about", title: "О нас", html: "<html><body><h1>О студии</h1></body></html>" }],
    resources: []
  });
  await source.fill(doc);
  await expect(tree.getByRole("button", { name: "about.html", exact: true })).toBeVisible();
  await tree.getByRole("button", { name: "Страницы" }).click();
  await expect(tree.getByRole("button", { name: "about.html", exact: true })).toHaveCount(0);
  await tree.getByRole("button", { name: "Страницы" }).click();
  await tree.getByRole("button", { name: "about.html", exact: true }).click();
  await expect(
    canvas
      .getByRole("group", { name: "Режим редактора сайта" })
      .getByRole("button", { name: "Preview", exact: true })
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    canvas
      .frameLocator('iframe[title="Статический предпросмотр сайта"]')
      .getByRole("heading", { name: "О студии" })
  ).toBeVisible();
  await mode.getByRole("button", { name: "Code", exact: true }).click();
  await expect(source).toHaveValue(doc);
  await mode.getByRole("button", { name: "Diff", exact: true }).click();
  await expect(
    canvas.getByText("Сохраните первую версию сайта, чтобы сравнить изменения.")
  ).toBeVisible();
  await canvas.getByRole("button", { name: "Скрыть файлы" }).click();
  await expect(tree).toBeHidden();
  await canvas.getByRole("button", { name: "Показать файлы" }).click();
  await expect(tree).toBeVisible();
  await studio.getByRole("button", { name: "Скрыть агента" }).click();
  await expect(studio.getByRole("complementary", { name: "Агент разработки сайта" })).toBeHidden();
  await mode.getByRole("button", { name: "Обзор" }).click();
  await expect(source).toHaveValue(doc);
});

test("generates a multi-page Work bundle and opens the actual project and shared stylesheet", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  await page
    .getByLabel("Что создаём?", { exact: true })
    .fill("E2E_WEBSITE_WORK_MULTI: сайт студии");
  await page.getByRole("button", { name: "Структура и стиль", exact: true }).click();
  await page.getByRole("combobox", { name: "Тип сайта" }).selectOption("multi");
  await page.getByLabel("Дополнительные страницы (адреса)").fill("about");
  await page.getByLabel("Целевая аудитория").fill("Архитекторы");
  await page.getByRole("button", { name: "Создать сайт", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Сайт подготовлен" })).toBeVisible();
  await page.getByRole("button", { name: "Открыть сайт в редакторе", exact: true }).click();
  const canvas = page.getByRole("region", { name: "Редактор Canvas" });
  const tree = canvas.getByRole("region", { name: "Дерево файлов сайта" });
  await expect(tree.getByRole("button", { name: "styles.css", exact: true })).toBeVisible();
  await tree.getByRole("button", { name: "about.html", exact: true }).click();
  const heading = canvas
    .frameLocator('iframe[title="Статический предпросмотр сайта"]')
    .getByRole("heading", { name: "О студии" });
  await expect(heading).toBeVisible();
  await expect(heading).toHaveCSS("color", "rgb(25, 50, 75)");
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status").filter({ hasText: "Артефакт создан" })).toBeVisible();
});

test("selects a design direction and reference and submits the actual structured brief", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  await page.getByLabel("Что создаём?", { exact: true }).fill("E2E_WEBSITE_WORK: портфолио");
  await page.getByRole("button", { name: "Структура и стиль", exact: true }).click();
  await page.getByText("Дизайн и референсы", { exact: true }).click();
  await page.getByLabel("Использовать дизайн-бриф").check();
  await page.getByLabel("Шаблон", { exact: true }).selectOption("portfolio");
  await page.getByRole("button", { name: /Редакционный/ }).click();
  const panel = page.locator("details").filter({ hasText: "Дизайн и референсы" });
  await panel.getByLabel("Название", { exact: true }).fill("Архитектурный референс");
  await panel.getByLabel("URL референса").fill("https://example.com/design");
  await panel.getByLabel("Что взять из референса").fill("Строгая сетка и крупные заголовки");
  await panel.getByRole("button", { name: "Добавить референс" }).click();
  await expect(panel.getByText("Архитектурный референс", { exact: true })).toBeVisible();
  const outgoing = page.waitForRequest(
    (req) =>
      req.method() === "POST" && new URL(req.url()).pathname === `/api/v1/projects/${id}/work`
  );
  await page.getByRole("button", { name: "Создать сайт", exact: true }).click();
  const payload = (await outgoing).postDataJSON();
  expect(payload.output_contract.design).toMatchObject({
    template: "portfolio",
    direction: "editorial",
    typography: "serif",
    references: [
      { kind: "link", label: "Архитектурный референс", url: "https://example.com/design" }
    ]
  });
  await expect(page.getByRole("status").filter({ hasText: "Сайт подготовлен" })).toBeVisible();
});

test("visual selection changes source and moves adjacent elements without executing page scripts", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  const canvas = page.getByRole("region", { name: "Редактор Canvas" });
  const source = canvas.getByLabel("Содержимое", { exact: true });
  const html = "<html><body><main><h1>Первый</h1><p>Второй</p></main></body></html>";
  await source.fill(html);
  await canvas.getByRole("button", { name: "Выбрать элемент на сайте" }).click();
  const iframe = canvas.locator('iframe[title="Статический предпросмотр сайта"]');
  await expect(iframe).toHaveAttribute("sandbox", "allow-same-origin");
  const frame = canvas.frameLocator('iframe[title="Статический предпросмотр сайта"]');
  await frame.getByRole("heading", { name: "Первый" }).click();
  const inspector = canvas.getByRole("region", { name: "Визуальные свойства элемента" });
  await expect(inspector.getByText("Выбран: h1")).toBeVisible();
  await inspector.getByLabel("Текст элемента").fill("Изменённый");
  await inspector.getByRole("button", { name: "Применить свойства" }).click();
  await expect(source).toHaveValue(html.replace("Первый", "Изменённый"));
  await frame.getByRole("heading", { name: "Изменённый" }).click();
  await inspector.getByRole("button", { name: "Ниже" }).click();
  await expect(source).toHaveValue(
    "<html><body><main><p>Второй</p><h1>Изменённый</h1></main></body></html>"
  );
  await canvas.getByRole("button", { name: "Завершить выбор" }).click();
  await expect(iframe).toHaveAttribute("sandbox", "");
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status").filter({ hasText: "Артефакт создан" })).toBeVisible();
});

test("visual selection preserves structured blocks and refuses ambiguous markup", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  const canvas = page.getByRole("region", { name: "Редактор Canvas" });
  await canvas.getByRole("combobox", { name: "Формат", exact: true }).selectOption("code");
  const source = canvas.getByLabel("Содержимое", { exact: true });
  const first = "<section><h1>Главная</h1></section>";
  const second = "<section><h2>О нас</h2></section>";
  const projectSource = JSON.stringify({
    format: "kosmora.site-project.v1",
    title: "Тест",
    html: "<html><body>" + first + second + "</body></html>",
    blocks: [
      { id: "first", title: "Главная", html: first },
      { id: "second", title: "О нас", html: second }
    ],
    resources: []
  });
  await source.fill(projectSource);
  await canvas.getByRole("button", { name: "Выбрать элемент на сайте" }).click();
  const iframe = canvas.frameLocator('iframe[title="Статический предпросмотр сайта"]');
  await iframe.getByRole("heading", { name: "Главная" }).click();
  const inspector = canvas.getByRole("region", { name: "Визуальные свойства элемента" });
  await inspector.getByLabel("Текст элемента").fill("Новая главная");
  await inspector.getByRole("button", { name: "Применить свойства" }).click();
  await expect
    .poll(async () => JSON.parse(await source.inputValue()).blocks[0].html)
    .toContain("Новая главная");
  const after = JSON.parse(await source.inputValue());
  expect(after.blocks[1]).toEqual({ id: "second", title: "О нас", html: second });
  expect(after.html).toContain(after.blocks[0].html);
  await canvas.getByRole("button", { name: "Завершить выбор" }).click();
  await canvas.getByRole("combobox", { name: "Формат", exact: true }).selectOption("html");
  const duplicate = "<html><body><p>Повтор</p><p>Повтор</p></body></html>";
  await source.fill(duplicate);
  await canvas.getByRole("button", { name: "Выбрать элемент на сайте" }).click();
  await iframe.getByText("Повтор", { exact: true }).first().click();
  await expect(inspector.getByText("Элемент не выбран.")).toBeVisible();
  await expect(source).toHaveValue(duplicate);
});

test("file editor applies CSS independently, supports undo redo and guards unapplied changes", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  const canvas = page.getByRole("region", { name: "Редактор Canvas" });
  await canvas.getByRole("combobox", { name: "Формат", exact: true }).selectOption("code");
  const source = canvas.getByLabel("Содержимое", { exact: true });
  const doc = {
    format: "kosmora.site-project.v1",
    title: "Тест",
    html: "<html><head><title>Главная</title></head><body><h1>Главная</h1></body></html>",
    blocks: [{ id: "hero", title: "Главная", html: "<h1>Главная</h1>" }],
    resources: [],
    stylesheet: "h1 { color: red; }"
  };
  await source.fill(JSON.stringify(doc));
  await canvas.getByRole("button", { name: "styles.css", exact: true }).click();
  const editor = canvas.getByRole("region", { name: "Редактор файла сайта" });
  await editor.getByRole("button", { name: "Контрольная точка" }).click();
  await editor.getByLabel("Код выбранного файла").fill("h1 { color: blue; }");
  await expect(
    canvas.getByRole("button", { name: "Сохранить версию", exact: true })
  ).toBeDisabled();
  await expect(editor.getByText("Правка не применена к проекту.")).toBeVisible();
  await editor.getByRole("button", { name: "Применить файл" }).click();
  await expect
    .poll(async () => JSON.parse(await source.inputValue()).stylesheet)
    .toBe("h1 { color: blue; }");
  expect(JSON.parse(await source.inputValue()).html).toBe(doc.html);
  await editor.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(async () => JSON.parse(await source.inputValue()).stylesheet)
    .toBe(doc.stylesheet);
  await editor.getByRole("button", { name: "Redo", exact: true }).click();
  await expect
    .poll(async () => JSON.parse(await source.inputValue()).stylesheet)
    .toBe("h1 { color: blue; }");
  await editor.getByRole("button", { name: "Подсветка" }).click();
  await expect(editor.getByLabel("Подсветка синтаксиса")).toContainText("blue");
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status").filter({ hasText: "Артефакт создан" })).toBeVisible();
});
