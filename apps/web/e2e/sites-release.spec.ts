import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { expect, test, type APIRequestContext } from "@playwright/test";
const readProject = (source: string) =>
  JSON.parse(source) as {
    html: string;
    stylesheet: string;
    resources: [{ media_type: string; data_base64: string }];
  };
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
  '<html lang="ru"><head><title>Студия</title></head><body><main><h1>Студия</h1><button data-site-action="toggle:menu">Меню</button><section id="menu" hidden>Открыто</section><a href="./about.html#studio">О нас</a><img src="resources/logo.png" alt="Логотип"><form action="https://invalid.example/submit"><label>Email<input name="email" type="email" required></label><label>Количество<input name="quantity" type="number" min="2" max="10" required></label><label>Тариф<select name="plan" required><option value="basic">Базовый</option></select></label></form></main></body></html>';
const source = JSON.stringify({
  format: "kosmora.site-project.v1",
  title: "Приёмка",
  html,
  blocks: [{ id: "hero", title: "Главная", html: "<h1>Студия</h1>" }],
  pages: [
    {
      slug: "about",
      title: "О нас",
      html: '<html><head><title>О нас</title></head><body><h1 id="studio">О студии</h1><a href="index.html">На главную</a></body></html>'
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
  await expect
    .poll(
      async () =>
        (JSON.parse(await input.inputValue()) as { resources: unknown[] }).resources.length
    )
    .toBe(1);
  await canvas.getByText("Дополнительные страницы", { exact: true }).click();
  await canvas.getByRole("button", { name: "Добавить калькулятор" }).click();
  await expect(canvas.getByRole("textbox", { name: "HTML страницы", exact: true })).toHaveValue(
    /data-site-form/
  );
  await canvas.getByText("Дополнительные страницы", { exact: true }).click();
  await canvas.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(
    canvas
      .frameLocator('iframe[title="Статический предпросмотр сайта"]:visible')
      .getByRole("heading", {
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
  await frame.getByRole("link", { name: "О нас", exact: true }).click();
  await expect(frame.getByRole("heading", { name: "О студии" })).toBeVisible();
  await frame.getByRole("link", { name: "На главную", exact: true }).click();
  await expect(frame.getByRole("button", { name: "Меню" })).toBeVisible();
  await runtime.getByRole("button", { name: "Остановить" }).click();
  let externalSubmissions = 0;
  await page.route("https://invalid.example/**", async (route) => {
    externalSubmissions++;
    await route.abort();
  });
  const forms = canvas.getByRole("region", { name: "Тестирование форм" });
  await forms.getByRole("button", { name: "Найти формы страницы" }).click();
  await forms.getByRole("textbox", { name: "email", exact: true }).fill("demo@example.com");
  await forms.getByRole("spinbutton", { name: "quantity" }).fill("1");
  await forms.getByRole("combobox", { name: "plan" }).selectOption("basic");
  await forms.getByRole("button", { name: "Проверить отправку локально" }).click();
  await expect(forms.getByRole("status")).toHaveCount(0);
  await forms.getByRole("spinbutton", { name: "quantity" }).fill("2");
  await forms.getByRole("button", { name: "Проверить отправку локально" }).click();
  await expect(forms.getByRole("status")).toContainText("Данные не отправлены");
  expect(externalSubmissions).toBe(0);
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
  const hostingDownload = page.waitForEvent("download");
  page.once("dialog", (dialog) => void dialog.accept());
  await release.getByRole("button", { name: "Скачать файлы для хостинга" }).click();
  const hosting = await hostingDownload;
  expect(hosting.suggestedFilename()).toMatch(/^kosmora-site-hosting-[a-f0-9]{12}\.zip$/u);
  const hostedFiles = unzipSync(await readFile(await hosting.path()));
  expect(hostedFiles["project.json"]).toBeUndefined();
  expect(hostedFiles["README.txt"]).toBeUndefined();
  expect(hostedFiles["index.html"]).toBeDefined();
  expect(hostedFiles["estimate.html"]).toBeDefined();
  expect(hostedFiles["resources/logo.png"]).toBeDefined();
  const deployed = await page.context().newPage();
  await deployed.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const name = url.pathname.slice(1);
    const data = hostedFiles[name];
    if (url.origin !== "http://localhost:5000" || !data || route.request().method() !== "GET")
      return route.abort();
    return route.fulfill({
      body: Buffer.from(data),
      contentType: name.endsWith(".js")
        ? "text/javascript"
        : name.endsWith(".css")
          ? "text/css"
          : "text/html; charset=utf-8"
    });
  });
  await deployed.goto("http://localhost:5000/estimate.html");
  await deployed.locator("select").selectOption("1500");
  await deployed.locator("input").fill("3");
  await deployed.getByRole("button", { name: "Рассчитать" }).click();
  await expect(deployed.locator("output")).toHaveText(/4\s?500/);
  await deployed.close();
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
  expect(readProject(await input.inputValue()).stylesheet).toBe("h1 { color: red; }");
  await canvas.getByRole("button", { name: "Применить предложение ИИ" }).click();
  await expect
    .poll(async () => readProject(await input.inputValue()).stylesheet)
    .toBe("h1 { color: blue; }");
  expect(readProject(await input.inputValue()).html).toBe(html);
});

test("B01: gallery import optimizes a large raster locally without a new generation", async ({
  page,
  request
}) => {
  const id = await project(request);
  await page.goto(`/?surface=sites&project=${id}`);
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    const ctx = canvas.getContext("2d")!;
    const image = ctx.createImageData(512, 512);
    let state = 123456;
    for (let i = 0; i < image.data.length; i += 4) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      image.data[i] = state >>> 24;
      image.data[i + 1] = state >>> 16;
      image.data[i + 2] = state >>> 8;
      image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  const image = Buffer.from(data, "base64");
  expect(image.length).toBeGreaterThan(65536);
  const job = randomUUID();
  await page.route("**/api/v1/media/jobs", async (route) => {
    expect(route.request().method()).toBe("GET");
    await route.fulfill({
      json: {
        items: [
          {
            id: job,
            kind: "image",
            status: "done",
            error_code: null,
            created_at: "2026-12-10T00:00:00Z",
            asset: { mime: "image/png", extension: "png", bytes: image.length }
          }
        ]
      }
    });
  });
  await page.route("**/api/v1/media/assets/" + job, async (route) => {
    expect(route.request().method()).toBe("GET");
    await route.fulfill({ contentType: "image/png", body: image });
  });
  await page.getByRole("combobox", { name: "Проект сайта", exact: true }).selectOption(id);
  const canvas = page.getByRole("region", { name: "Редактор Canvas" });
  await canvas.getByRole("combobox", { name: "Формат", exact: true }).selectOption("code");
  const input = canvas.getByLabel("Содержимое", { exact: true });
  await input.fill(source);
  const picker = canvas
    .locator("details")
    .filter({ has: page.getByText("Импорт из Image Studio", { exact: true }) });
  await picker.getByText("Импорт из Image Studio", { exact: true }).click();
  await picker.getByRole("button", { name: "Загрузить галерею" }).click();
  await picker.getByRole("combobox").selectOption(job);
  await picker.getByRole("button", { name: "Оптимизировать и добавить", exact: true }).click();
  await expect
    .poll(
      async () =>
        (JSON.parse(await input.inputValue()) as { resources: unknown[] }).resources.length
    )
    .toBe(1);
  const asset = readProject(await input.inputValue()).resources[0];
  expect(asset.media_type).toBe("image/webp");
  expect(Buffer.from(asset.data_base64, "base64").length).toBeLessThanOrEqual(65536);
  expect(readProject(await input.inputValue()).html).toBe(html);
});
