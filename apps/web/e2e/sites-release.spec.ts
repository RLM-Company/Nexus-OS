import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
async function project(request: APIRequestContext) {
  const response = await request.post("/api/v1/projects", {
    data: { initial_message: "Sites final acceptance", client_message_id: randomUUID() }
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
const html =
  '<html lang="ru"><head><title>Студия</title></head><body><main><h1>Студия</h1><button id="menu-button" data-site-action="toggle:menu">Меню</button><section id="menu" hidden>Открыто</section><a href="about.html">О нас</a><img src="resources/logo.png" alt="Логотип"><form action="https://invalid.example/submit"><label>Email<input name="email" type="email" required></label></form></main></body></html>';
const source = JSON.stringify({
  format: "kosmora.site-project.v1",
  title: "Приёмка",
  html,
  blocks: [{ id: "hero", title: "Главная", html: "<h1>Студия</h1>" }],
  pages: [
    {
      slug: "about",
      title: "О нас",
      html: "<html><head><title>О нас</title></head><body><h1>О студии</h1></body></html>"
    }
  ],
  resources: [],
  stylesheet: "h1 { color: red; }"
});
test("S08–S13: bounded runtime, resource upload, form test, audit and verified release", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  const canvas = page.getByRole("region", { name: "Редактор Canvas" });
  await canvas.getByRole("combobox", { name: "Формат", exact: true }).selectOption("code");
  const input = canvas.getByLabel("Содержимое", { exact: true });
  await input.fill(source);
  await canvas.getByLabel("Загрузить файл ресурса (PNG, JPEG, WebP, TXT)").setInputFiles({
    name: "logo.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF8sAAAAASUVORK5CYII=",
      "base64"
    )
  });
  await expect.poll(async () => JSON.parse(await input.inputValue()).resources.length).toBe(1);
  await canvas.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(
    canvas.frameLocator('iframe[title="Статический предпросмотр сайта"]').getByRole("heading", {
      name: "Студия",
      exact: true
    })
  ).toBeVisible();
  const runtime = canvas.getByRole("region", { name: "Интерактивный просмотр сайта" });
  await runtime.getByRole("button", { name: "Запустить интерактивный просмотр" }).click();
  const iframe = runtime.locator("iframe");
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
  const frame = runtime.frameLocator("iframe");
  await expect(frame.getByText("Открыто")).toBeHidden();
  await frame.getByRole("button", { name: "Меню" }).click();
  await expect(frame.getByText("Открыто")).toBeVisible();
  await expect(runtime.getByText(/toggle:menu/)).toBeVisible();
  await runtime.getByRole("button", { name: "Остановить" }).click();
  const forms = canvas.getByRole("region", { name: "Тестирование форм" });
  await forms.getByRole("button", { name: "Найти формы страницы" }).click();
  await forms.getByRole("textbox").fill("demo@example.com");
  await forms.getByRole("button", { name: "Проверить отправку локально" }).click();
  await expect(forms.getByRole("status")).toContainText("Данные не отправлены");
  const quality = canvas.getByRole("region", { name: "Контроль качества сайта" });
  await quality.getByRole("button", { name: "Проверить весь сайт" }).click();
  await expect(quality.getByRole("status")).toContainText("Замечаний:");
  const release = canvas.getByRole("region", { name: "Экспорт и публикация сайта" });
  await release.getByRole("button", { name: "Подготовить релизный ZIP" }).click();
  await expect(release.getByRole("status")).toContainText("ZIP проверен");
  await expect(release.getByText(/SHA-256:/)).toBeVisible();
  const downloaded = page.waitForEvent("download");
  page.once("dialog", (dialog) => void dialog.accept());
  await release.getByRole("button", { name: "Скачать проверенный ZIP" }).click();
  expect((await downloaded).suggestedFilename()).toMatch(
    /^kosmora-site-release-[a-f0-9]{12}\.zip$/u
  );
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status").filter({ hasText: "Артефакт создан" })).toBeVisible();
});
test("S10: Work proposes one CSS edit, displays diff, and applies only after explicit action", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  const canvas = page.getByRole("region", { name: "Редактор Canvas" });
  await canvas.getByRole("combobox", { name: "Формат", exact: true }).selectOption("code");
  const input = canvas.getByLabel("Содержимое", { exact: true });
  await input.fill(source);
  await canvas.getByRole("button", { name: "styles.css", exact: true }).click();
  await canvas.getByText("ИИ-агент: правка выбранного файла", { exact: true }).click();
  await canvas.getByLabel("Задача агенту").fill("E2E_WEBSITE_WORK_EDIT: make heading blue");
  page.once("dialog", (dialog) => void dialog.accept());
  await canvas.getByRole("button", { name: "Предложить правку ИИ" }).click();
  await expect(canvas.getByRole("button", { name: "Применить предложение ИИ" })).toBeVisible({
    timeout: 25000
  });
  expect(JSON.parse(await input.inputValue()).stylesheet).toBe("h1 { color: red; }");
  await canvas.getByRole("button", { name: "Применить предложение ИИ" }).click();
  await expect
    .poll(async () => JSON.parse(await input.inputValue()).stylesheet)
    .toBe("h1 { color: blue; }");
  expect(JSON.parse(await input.inputValue()).html).toBe(html);
});
