import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { formaFixtureFiles } from "./fixtures/forma-model";
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
});
async function shot(page: Page, path: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images].filter((i) => i.complete && i.naturalWidth).map((i) => i.decode())
    );
  });
  await page.getByRole("dialog", { name: "Вкладки чата" }).evaluate(async (el) => {
    await Promise.allSettled(el.getAnimations().map((a) => a.finished));
  });
  await page.screenshot({ path });
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
for (const width of [1440, 390])
  test("preserves a file across tab and chat focus changes at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto("/?mode=kosmora");
    const task = page.locator("#task");
    await task.fill("Проверь план наблюдений");
    await page.getByLabel("Текстовые файлы и код").setInputFiles({
      name: "orbit.md",
      mimeType: "text/plain",
      buffer: Buffer.from("# План наблюдений\n\n1. Выбрать дату\n2. Подготовить телескоп")
    });
    await expect(button(page, "Удалить orbit.md")).toBeVisible();
    const trigger = button(page, "Показать вкладки");
    await expect(trigger).toBeInViewport();
    await trigger.click();
    const panel = page.getByRole("dialog", { name: "Вкладки чата" });
    await expect(panel).toBeVisible();
    await shot(page, info.outputPath("list-" + width + ".png"));
    await panel.getByRole("button", { name: /orbit.md Вложение/ }).click();
    const editor = panel.getByRole("textbox", { name: "Редактор orbit.md" });
    await expect(editor).toHaveValue(/телескоп/);
    const text =
      "# План наблюдений\n\n1. Выбрать дату\n2. Подготовить телескоп\n3. Проверить видимость Юпитера";
    await editor.fill(text);
    await button(page, "В черновик").click();
    await expect(panel.getByRole("status")).toContainText("обновлено");
    await button(page, "Открыть материал").click();
    await button(page, "Новая заметка").click();
    await panel.getByRole("textbox").fill("Другая вкладка");
    await button(page, "orbit.md").click();
    await expect(editor).toHaveValue(text);
    await shot(page, info.outputPath("edit-" + width + ".png"));
    if (width > 1100) {
      const bounds = await panel.boundingBox(),
        box = await task.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(bounds!.x);
      await button(page, "Развернуть вкладки").click();
      await button(page, "Вернуть боковую панель").click();
    }
    const event = page.waitForEvent("download");
    await button(page, "Скачать").click();
    expect(await readFile(await (await event).path(), "utf8")).toEqual(text);
    await editor.press("Escape");
    await expect(task).toHaveValue("Проверь план наблюдений");
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(editor).toHaveValue(text);
    await button(page, "Свернуть панель").click();
    await button(page, "Показать вкладки").click();
    await button(page, "Свернуть панель").click();
    await page.getByRole("button", { name: "Новый чат", exact: true }).first().click();
    await trigger.click();
    await expect(panel.getByText("Пока нет материалов")).toBeVisible();
  });
test("distinguishes browser evidence from links and never loads websites on its own", async ({
  page
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() =>
    Object.assign(window, {
      kosmoraStarsBrowser: {
        agentPages: () =>
          Promise.resolve({
            status: "ready",
            pages: [{ id: "tab-a", generation: 7, origin: "https://example.org" }]
          }),
        preview: (target?: { id: string }) =>
          Promise.resolve({
            status: "ready",
            origin: "https://example.org",
            agentOpened: true,
            excerpt: target?.id === "tab-a" ? "Проверенный фрагмент" : "Другой фрагмент"
          })
      }
    })
  );
  const id = "f04a0000-0000-4000-8000-000000000022";
  const chat = {
    id,
    title: "Наблюдения за Юпитером",
    created_at: "2026-12-04T10:00:00Z",
    updated_at: "2026-12-04T10:00:00Z",
    last_message_preview: "План"
  };
  let requests = 0;
  await page.route("https://example.org/**", (route) => {
    requests++;
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: "<h1>План наблюдений</h1>"
    });
  });
  await page.route("**/api/v1/chats", (r) => r.fulfill({ json: { items: [chat] } }));
  await page.route("**/api/v1/chats/" + id, (r) =>
    r.fulfill({
      json: {
        chat,
        messages: [
          {
            id: "sample",
            chat_id: id,
            role: "assistant",
            content_type: "text",
            content:
              "Для наблюдений выберите ясную ночь.\n\n```js\nconst target = 'Jupiter';\n```\n\nНайденные источники · 2026-12-04\n\n1. [Календарь наблюдений](<https://example.org/sky>)",
            attachments: [],
            status: "completed",
            run_id: null,
            error_code: null,
            created_at: chat.created_at,
            updated_at: chat.updated_at
          }
        ]
      }
    })
  );
  await page.goto("/?chat=" + id + "&mode=work");
  await expect(page.locator("#task")).toBeEnabled();
  await button(page, "Показать вкладки").click();
  const panel = page.getByRole("dialog", { name: "Вкладки чата" });
  await panel.getByRole("button", { name: /Код 1.js/ }).click();
  await expect(panel.getByRole("textbox")).toHaveValue(/Jupiter/);
  await panel.getByRole("textbox").fill("const target = 'Mars';");
  await button(page, "Прикрепить").click();
  await expect(button(page, "Удалить Код 1.js")).toBeVisible();
  await expect(panel.getByRole("status")).toContainText("Копия добавлена");
  await button(page, "Открыть материал").click();
  await panel.getByRole("button", { name: /Календарь наблюдений/ }).click();
  await expect(button(page, "Показать страницу")).toBeVisible();
  expect(requests).toBe(0);

  await button(page, "Показать страницу").click();
  await expect.poll(() => requests).toBe(1);

  await expect(
    page.frameLocator("iframe[title='Календарь наблюдений']").getByText("План наблюдений")
  ).toBeVisible();
  await shot(page, info.outputPath("web.png"));
  await button(page, "Открыть материал").click();
  await button(page, "Вкладки агента").click();
  await panel.getByRole("button", { name: /Вкладка 1 · показать фрагмент/ }).click();
  await expect(panel.getByText("Проверенный фрагмент")).toBeVisible();
  await expect(panel.getByText(/Вкладка агента/)).toBeVisible();
  await shot(page, info.outputPath("agent.png"));
  expect(requests).toBe(1);
});
test("rejects malformed GLB and displays a local 3D file", async ({ page }, info) => {
  await page.goto("/?mode=coscode");
  await expect(page.locator("#task")).toBeEnabled();
  await button(page, "Показать вкладки").click();
  const input = page.getByLabel("Открыть локальный файл");
  await input.setInputFiles({
    name: "broken.glb",
    mimeType: "model/gltf-binary",
    buffer: Buffer.from("empty")
  });
  await expect(page.getByText(/Нужна корректная модель/)).toBeVisible();
  const glb = formaFixtureFiles().find((f) => f.name === "model.glb")!;
  await input.setInputFiles({
    name: "orbit.glb",
    mimeType: "model/gltf-binary",
    buffer: Buffer.from(glb.data, "base64")
  });
  const host = page.getByRole("img", { name: "Интерактивный просмотр 3D-модели" });
  await expect(host).toBeVisible();
  const gpu = await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  if (gpu) {
    await button(page, "Вращать модель").click({ timeout: 15000 });
    await button(page, "Пауза").click();
    await expect(host.locator("canvas")).toBeVisible();
  } else await expect(host.getByText(/WebGL/)).toBeVisible();
  await shot(page, info.outputPath("model.png"));
  if (!gpu) return;
  await button(page, "Открыть материал").click();
  await input.setInputFiles({
    name: "motion.glb",
    mimeType: "model/gltf-binary",
    buffer: animatedTriangle(Buffer.from(glb.data, "base64"))
  });
  await button(page, "Воспроизвести анимацию").click();
  await expect(button(page, "Пауза")).toHaveAttribute("aria-pressed", "true");
  const frame = await host.locator("canvas").screenshot();
  await expect
    .poll(async () => frame.equals(await host.locator("canvas").screenshot()))
    .toBe(false);
  await button(page, "Пауза").click();
  await shot(page, info.outputPath("motion.png"));
});

function animatedTriangle(source: Buffer) {
  const n = source.readUInt32LE(12);
  const scene = JSON.parse(source.subarray(20, 20 + n).toString());
  const bin = Buffer.concat([source.subarray(28 + n), Buffer.alloc(32)]);
  [0, 1, 0, 0, 0, 0.35, 0, 0].forEach((v, i) => bin.writeFloatLE(v, 36 + i * 4));
  scene.buffers[0].byteLength = bin.length;
  scene.bufferViews.push(
    { buffer: 0, byteOffset: 36, byteLength: 8 },
    { buffer: 0, byteOffset: 44, byteLength: 24 }
  );
  scene.accessors.push(
    { bufferView: 1, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] },
    { bufferView: 2, componentType: 5126, count: 2, type: "VEC3" }
  );
  scene.animations = [
    {
      samplers: [{ input: 1, output: 2, interpolation: "LINEAR" }],
      channels: [{ sampler: 0, target: { node: 0, path: "translation" } }]
    }
  ];
  const json = JSON.stringify(scene);
  const data = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4, " "));
  const glb = Buffer.concat([source.subarray(0, 20), data, source.subarray(20 + n, 28 + n), bin]);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(data.length, 12);
  glb.writeUInt32LE(bin.length, 20 + data.length);
  return glb;
}

test("long filenames, replacing a draft, and protecting unsaved work", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 760 });
  await page.goto("/?mode=kosmora");
  await expect(page.locator("#task")).toBeEnabled();
  const file = page.getByLabel("Текстовые файлы и код");
  const name = "orbit".repeat(26) + ".txt";
  const upload = (text: string) =>
    file.setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  const panel = page.getByRole("dialog", { name: "Вкладки чата" });
  const editor = panel.getByRole("textbox");
  await upload("first");
  await button(page, "Показать вкладки").click();
  await panel.getByRole("button", { name: /orbit.*Вложение/ }).click();
  await editor.fill("keep me");
  page.once("dialog", (dialog) => dialog.dismiss());
  await button(page, "Закрыть " + name).click();
  await expect(editor).toHaveValue("keep me");
  await button(page, "Удалить " + name).click();
  await upload("second");
  await button(page, "Открыть материал").click();
  await panel.getByRole("button", { name: /orbit.*Вложение/ }).click();
  await expect(editor).toHaveValue("second");
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await panel.getByRole("button", { name: /orbit.*•/ }).click();
  await expect(editor).toHaveValue("keep me");
});
