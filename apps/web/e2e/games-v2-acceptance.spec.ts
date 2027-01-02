import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { unzipSync } from "fflate";
import { test, expect, type Page, type APIRequestContext } from "@playwright/test";
async function open(
  page: Page,
  request: APIRequestContext,
  mode: "canvas2d_worker" | "web3d_sandbox",
  marker: string
) {
  const response = await request.post("/api/v1/projects", {
    data: { initial_message: "Games v2 acceptance", client_message_id: randomUUID() }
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
  await page.goto(`/?surface=games&project=${id}`);
  await page.getByRole("combobox", { name: "Проект игры", exact: true }).selectOption(id);
  await page.getByRole("textbox", { name: "Что создаём?", exact: true }).fill(marker);
  await page.getByRole("button", { name: "Движок и стиль", exact: true }).click();
  await page.getByRole("combobox", { name: "Движок игры" }).selectOption(mode);
  await page.getByRole("button", { name: "Создать игру", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Прототип готов" })).toBeVisible({
    timeout: 30000
  });
  await page.getByRole("button", { name: "Открыть игру в редакторе", exact: true }).click();
  return page.getByRole("region", { name: "Редактор Canvas", exact: true });
}
test("v2 source generation, file editing, scene and asset intake, actual Worker launch", async ({
  page,
  request
}) => {
  const canvas = await open(page, request, "canvas2d_worker", "E2E_GAME_SOURCE_V2");
  const code = canvas.getByRole("textbox", { name: "game.js", exact: true });
  await expect(code).toHaveValue(/game.onUpdate/);
  const initial = await code.inputValue();
  await code.fill(initial + "\n// updated");
  await canvas.getByRole("button", { name: "Отменить правку файла", exact: true }).click();
  await expect(code).toHaveValue(initial);
  await canvas.getByRole("button", { name: "Повторить правку файла", exact: true }).click();
  await expect(code).toHaveValue(initial + "\n// updated");
  await canvas.getByRole("button", { name: "Добавить сцену", exact: true }).click();
  await canvas.getByRole("button", { name: "Добавить объект", exact: true }).click();
  await expect(
    canvas
      .getByRole("region", { name: "Визуальная карта 2D-сцены" })
      .getByLabel("Тип", { exact: true })
  ).toHaveValue("decor");
  await canvas
    .getByLabel("Загрузить ресурс", { exact: true })
    .setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("asset") });
  await expect(canvas.getByText("notes.txt — text/plain", { exact: true })).toBeVisible();
  await canvas.getByRole("button", { name: "Запустить игру", exact: true }).click();
  await expect(
    page.frameLocator('iframe[title="Проект игры Kosmora"]').locator("#game-status")
  ).toHaveText("Игра запущена");
  const frame = page.frameLocator('iframe[title="Проект игры Kosmora"]');
  await frame.getByLabel("Игровое поле", { exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(frame.getByLabel("Игровое поле", { exact: true })).not.toBeFocused();
  await canvas.getByRole("button", { name: "Остановить игру", exact: true }).click();
  await canvas.getByRole("button", { name: "Проверить игру", exact: true }).click();
  await expect(
    canvas.getByRole("region", { name: "Проверка игрового проекта" }).getByRole("status")
  ).toContainText("проверены");
  const download = page.waitForEvent("download");
  await canvas.getByRole("button", { name: "Скачать проект ZIP", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("kosmora-game-source.zip");
});
test("generated 3D world can be played to goal and restarted", async ({
  page,
  request,
  browser
}, info) => {
  const canvas = await open(page, request, "web3d_sandbox", "E2E_GAME_SOURCE_WORLD");
  await canvas.getByRole("button", { name: "Запустить 3D-игру", exact: true }).click();
  const game = canvas.getByRole("region", { name: "Игровая 3D-среда" });
  await expect(game.getByRole("status")).toContainText(/Дойдите|WebGL/);
  await game.focus();
  await page.keyboard.down("ArrowRight");
  try {
    await expect(game.getByRole("status")).toContainText("Цель достигнута!", { timeout: 8000 });
  } finally {
    await page.keyboard.up("ArrowRight");
  }
  await game.getByRole("button", { name: "Начать заново", exact: true }).click();
  await expect(game.getByRole("status")).not.toContainText("Цель достигнута!");
  await canvas.getByRole("button", { name: "Остановить игру", exact: true }).click();
  await expect(game).toHaveCount(0);
  const downloading = page.waitForEvent("download");
  await canvas.getByRole("button", { name: "Скачать проект ZIP", exact: true }).click();
  const files = unzipSync(await readFile(await (await downloading).path()));
  const localPath = info.outputPath("world-offline.html");
  await writeFile(localPath, files["index.html"]!);
  const offline = await browser.newContext({ offline: true });
  try {
    const local = await offline.newPage();
    await local.goto(pathToFileURL(localPath).href);
    await expect(local.getByRole("status")).toHaveText("Игра запущена");
    const right = local.getByRole("button", { name: "Движение вправо", exact: true });
    await right.focus();
    await local.keyboard.down("Space");
    try {
      await expect(local.getByRole("status")).toHaveText("Цель достигнута!", { timeout: 8000 });
    } finally {
      await local.keyboard.up("Space");
    }
    await local.getByRole("button", { name: "Начать заново", exact: true }).click();
    await expect(local.getByRole("status")).toHaveText("Игра запущена");
    await right.scrollIntoViewIfNeeded();
    const bounds = await right.boundingBox();
    expect(bounds).not.toBeNull();
    await local.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
    await local.mouse.down();
    try {
      await expect(local.getByRole("status")).toHaveText("Цель достигнута!", { timeout: 8000 });
    } finally {
      await local.mouse.up();
    }
  } finally {
    await offline.close();
  }
});
test("pinned game source proposal is explicit and preserves other files", async ({
  page,
  request
}) => {
  const canvas = await open(page, request, "canvas2d_worker", "E2E_GAME_SOURCE_V2");
  const code = canvas.getByRole("textbox", { name: "game.js", exact: true });
  const old = await code.inputValue();
  await canvas.getByText("ИИ-агент: правка выбранного файла", { exact: true }).click();
  await canvas.getByLabel("Задача агенту").fill("E2E_GAME_SOURCE_EDIT: revise game logic");
  page.once("dialog", (d) => void d.accept());
  await canvas.getByRole("button", { name: "Предложить правку ИИ", exact: true }).click();
  await expect(
    canvas.getByRole("button", { name: "Применить предложение ИИ", exact: true })
  ).toBeVisible({ timeout: 30000 });
  await expect(code).toHaveValue(old);
  await canvas.getByRole("button", { name: "Применить предложение ИИ", exact: true }).click();
  await expect(code).toHaveValue(/fillRect\(0,0,20,20\)/);
});

test("exports a Godot world on desktop and mobile", async ({ page, request }, info) => {
  const canvas = await open(page, request, "web3d_sandbox", "E2E_GAME_SOURCE_WORLD");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const godot = canvas.getByRole("button", { name: "Скачать мир Godot 4" });
    await godot.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("godot-" + width + ".png") });
    const pending = page.waitForEvent("download");
    await godot.click();
    const result = await pending;
    expect(result.suggestedFilename()).toBe("kosmora-world-godot.zip");
    const archive = unzipSync(await readFile(await result.path()));
    expect(archive["world.gd"]).toBeDefined();
    expect(JSON.parse(new TextDecoder().decode(archive["world.json"]))).toMatchObject({
      world: { goal: { x: 2, z: 0 } }
    });
  }
});
